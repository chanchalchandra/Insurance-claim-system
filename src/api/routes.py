import json
import logging
import queue
import threading
import uuid
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Callable, Literal

from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from src.api.compare import run_multi, run_single
from src.main import process_claim
from src.tools.groq_client import GROQ_MODEL
from src.tools.mongo_client import find_claim, get_db, get_pinecone_index

logger = logging.getLogger(__name__)

app = FastAPI(title="Car Insurance MAS API")
router = APIRouter()

# The agents report technical failures (rate limits, network errors) through the
# same `errors` list as genuine denial reasons. These markers tell them apart, so
# the UI never presents an outage as a denied claim.
_SYSTEM_ERROR_MARKERS = (
    "LLM failed after",
    "Decision agent failed",
    "agent exception:",
    "query failed",
    "embedding failed",
    "not found in vector store",
)


class ClaimRequest(BaseModel):
    claim_id: str


class CustomClaim(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    customer_id: str
    incident_type: str = Field(min_length=1, max_length=60)
    narrative: str = Field(min_length=20, max_length=2000)
    estimated_loss: float = Field(gt=0, le=1_000_000)
    repair_total: float = Field(ge=0, le=1_000_000)
    repair_shop: str = Field(min_length=1, max_length=120)
    expected: Literal["approved", "denied"] | None = None


def _public_result(state: dict) -> dict:
    errors = state.get("errors") or []
    return {
        "claim_id": state.get("claim_id"),
        "final_payout": state.get("final_payout"),
        "final_decision": state.get("final_decision"),
        "errors": errors,
        "warnings": state.get("warnings") or [],
        "verification": state.get("verification_output"),
        "policy_verdict": state.get("policy_verdict"),
        "fraud_report": state.get("fraud_report"),
        "system_errors": [
            e for e in errors if any(m in e for m in _SYSTEM_ERROR_MARKERS)
        ],
    }


@router.get("/claims")
def list_claims(scenario: str | None = None):
    db = get_db()
    query = {"fraud_scenario": scenario} if scenario else {}
    customers = {
        c["customer_id"]: c for c in db["Customer_Profiles"].find({}, {"_id": 0})
    }
    claims = []
    for claim in db["Active_Claims"].find(query, {"_id": 0}):
        customer = customers.get(claim["customer_id"], {})
        claims.append({
            "claim_id": claim["claim_id"],
            "customer_name": customer.get("full_name", "Unknown"),
            "incident_type": claim.get("incident_type"),
            "incident_date": claim.get("incident_date"),
            "estimated_loss": claim.get("estimated_loss"),
            "scenario": claim.get("fraud_scenario"),
        })
    return claims


@router.get("/claims/{claim_id}")
def get_claim(claim_id: str):
    db = get_db()
    claim = find_claim(claim_id)
    if not claim:
        raise HTTPException(status_code=404, detail="Claim not found")
    claim.pop("_id")
    by_customer = {"customer_id": claim["customer_id"]}
    return {
        "claim": claim,
        "customer": db["Customer_Profiles"].find_one(by_customer, {"_id": 0}),
        "history": list(
            db["Claim_History"].find(by_customer, {"_id": 0}).sort("incident_date", -1)
        ),
    }


@router.post("/process-claim")
def process(req: ClaimRequest):
    try:
        return _public_result(process_claim(req.claim_id))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def _ndjson(work: Callable[[Callable[[dict], None]], None]) -> StreamingResponse:
    """Run `work` in a thread and send each event it emits as one JSON line."""
    events: queue.Queue = queue.Queue()

    def run():
        try:
            work(events.put)
        except Exception as exc:
            logger.exception("Streaming run failed")
            events.put({"type": "error", "message": str(exc)})
        finally:
            events.put(None)

    threading.Thread(target=run, daemon=True).start()

    def lines():
        while (event := events.get()) is not None:
            yield json.dumps(event, default=str) + "\n"

    return StreamingResponse(lines(), media_type="application/x-ndjson")


def _emit_multi(claim_id: str, emit: Callable[[dict], None]) -> None:
    outcome = run_multi(
        claim_id,
        lambda node, seconds, state: emit({
            "type": "node",
            "node": node,
            "seconds": seconds,
            "result": _public_result(state),
        }),
    )
    emit({
        "type": "done",
        "seconds": outcome["seconds"],
        "tokens": outcome["tokens"],
        "result": _public_result(outcome["state"]),
    })


@router.post("/process-claim/stream")
def process_stream(req: ClaimRequest):
    """
    Same pipeline as /process-claim, sent as one JSON object per line:
    a `node` event as each graph node finishes, then `done` or `error`.
    """
    return _ndjson(lambda emit: _emit_multi(req.claim_id, emit))


@router.post("/compare/stream")
def compare_stream(req: ClaimRequest):
    """
    Runs the single agent, then the multi-agent graph, on one claim. Sends `single`
    or `single_error`, followed by the same events as /process-claim/stream.
    """
    def work(emit):
        try:
            emit({"type": "single", **run_single(req.claim_id)})
        except Exception as exc:
            logger.exception("Single agent failed for claim %s", req.claim_id)
            emit({"type": "single_error", "message": str(exc)})
        _emit_multi(req.claim_id, emit)

    return _ndjson(work)


@lru_cache(maxsize=2)
def _policy_terms(policy_ids: tuple[str, ...]) -> dict[str, dict]:
    """
    Policy metadata by ID. A filtered query is used because fetch() also downloads
    every vector. Terms never change for a given ID, so they can be cached.
    """
    matches = get_pinecone_index().query(
        vector=[0.01] * 384,
        top_k=len(policy_ids),
        filter={"policy_id": {"$in": list(policy_ids)}},
        include_metadata=True,
    )["matches"]
    return {m["metadata"]["policy_id"]: m["metadata"] for m in matches}


@router.get("/customers")
def list_customers():
    """Customers with their policy terms, for writing a scenario."""
    db = get_db()
    customers = list(db["Customer_Profiles"].find({}, {"_id": 0}))
    refused: dict[str, int] = {}
    for record in db["Claim_History"].find(
        {"claim_status": {"$in": ["Denied", "Fraud_Flagged"]}}, {"customer_id": 1}
    ):
        refused[record["customer_id"]] = refused.get(record["customer_id"], 0) + 1
    if not customers:
        return []
    policies = _policy_terms(tuple(c["policy_id"] for c in customers))
    result = []
    for c in customers:
        terms = policies.get(c["policy_id"])
        if not terms:
            continue
        result.append({
            "customer_id": c["customer_id"],
            "name": c["full_name"],
            "risk_rating": c["risk_rating"],
            "refused_claims": refused.get(c["customer_id"], 0),
            "coverage": terms["coverage_scope"],
            "exclusions": terms["exclusions"],
            "deductible": terms["deductible"],
            "remaining_limit": terms["aggregate_limit"] - terms["total_historical_payout"],
        })
    return result


def _custom_summary(claim: dict) -> dict:
    return {
        "claim_id": claim["claim_id"],
        "customer_name": claim["title"],
        "incident_type": claim["incident_type"],
        "incident_date": claim["incident_date"],
        "estimated_loss": claim["estimated_loss"],
        "scenario": "custom",
        "expected": claim.get("expected"),
    }


@router.get("/custom-claims")
def list_custom_claims():
    db = get_db()
    # Re-seeding replaces every customer, which leaves older scenarios unusable.
    current = db["Customer_Profiles"].distinct("customer_id")
    claims = db["Custom_Claims"].find({"customer_id": {"$in": current}})
    return [_custom_summary(c) for c in claims.sort("created_at", -1)]


@router.post("/custom-claims", status_code=201)
def create_custom_claim(req: CustomClaim):
    db = get_db()
    customer = db["Customer_Profiles"].find_one({"customer_id": req.customer_id})
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")
    now = datetime.now(timezone.utc)
    today = datetime.now().strftime("%Y-%m-%d")
    claim = {
        "claim_id": str(uuid.uuid4()),
        "title": req.title,
        "policy_id": customer["policy_id"],
        "customer_id": req.customer_id,
        "incident_type": req.incident_type,
        "incident_date": today,
        "narrative": req.narrative,
        "ocr_extraction": {
            "PolicyNumber": customer["policy_id"][:8].upper(),
            "ClaimantName": customer["full_name"],
            "LossDate": today,
            "RepairShopName": req.repair_shop,
            "TotalEstimate": req.repair_total,
        },
        "estimated_loss": req.estimated_loss,
        "expected": req.expected,
        "created_at": now,
    }
    db["Custom_Claims"].insert_one(claim)
    return _custom_summary(claim)


@router.get("/health")
def health():
    return {"status": "ok", "model": GROQ_MODEL}


app.include_router(router)
app.include_router(router, prefix="/api", include_in_schema=False)

# Serve the built frontend, so one command runs the whole project.
_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _DIST.is_dir():
    app.mount("/", StaticFiles(directory=_DIST, html=True), name="frontend")
