"""
record_demo.py
--------------
Runs real comparisons (single agent, then multi-agent) and saves everything the
dashboard needs to frontend/public/demo/data.json. A build with VITE_DEMO=1 then
replays these recordings, so a public demo needs no API keys or database.

    python -m scripts.record_demo [--per-scenario 2]

This makes real Groq calls: about 6,000 tokens per claim.
"""

import argparse
import json
import logging
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from src.api.routes import app

OUT = Path(__file__).resolve().parents[1] / "frontend" / "public" / "demo" / "data.json"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--per-scenario", type=int, default=2)
    args = parser.parse_args()
    logging.basicConfig(level=logging.WARNING)

    client = TestClient(app)
    get = lambda path: client.get(f"/api{path}").raise_for_status().json()  # noqa: E731

    seeded = get("/claims")
    custom = get("/custom-claims")
    by_scenario: dict[str, list] = defaultdict(list)
    for claim in sorted(seeded, key=lambda c: c["claim_id"]):
        by_scenario[claim["scenario"]].append(claim)
    chosen = [c for group in by_scenario.values() for c in group[: args.per_scenario]]

    recordings: dict[str, list] = {}
    details: dict[str, dict] = {}
    targets = chosen + custom
    for n, claim in enumerate(targets, 1):
        cid = claim["claim_id"]
        print(f"[{n}/{len(targets)}] {cid} ({claim.get('scenario')})", flush=True)
        details[cid] = get(f"/claims/{cid}")
        response = client.post("/api/compare/stream", json={"claim_id": cid})
        events = [json.loads(line) for line in response.text.splitlines() if line]
        failed = [e for e in events if e["type"] in ("error", "single_error")]
        if failed:
            print("   failed, left out:", failed[0].get("message"), flush=True)
            continue
        recordings[cid] = events

    data = {
        "recorded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "health": get("/health"),
        "claims": [c for c in chosen if c["claim_id"] in recordings],
        "custom_claims": [c for c in custom if c["claim_id"] in recordings],
        "customers": get("/customers"),
        "details": {k: v for k, v in details.items() if k in recordings},
        "recordings": recordings,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=1, default=str), encoding="utf-8")
    print(f"Saved {len(recordings)} of {len(targets)} claims to {OUT}")
    if len(recordings) < len(targets):
        sys.exit(1)


if __name__ == "__main__":
    main()
