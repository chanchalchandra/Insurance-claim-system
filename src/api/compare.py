"""
compare.py
----------
Runs the single agent (insurance-agent-NMA) and the multi-agent graph on the
same claim, so the API can report both.

The systems run one after the other, not together: they share the same Groq
rate limit, so overlapping runs would distort both timings.
"""

import asyncio
import sys
import time
from pathlib import Path
from typing import Callable

from langchain_core.callbacks import get_usage_metadata_callback

from src.agents.policy_agent import _get_embedder
from src.graph.graph import compiled_graph
from src.main import initial_state

# The folder name has hyphens, so it cannot be imported as a package.
sys.path.append(str(Path(__file__).resolve().parents[2] / "insurance-agent-NMA"))

from nma_src.agents.nma_agent import arun_nma_agent  # noqa: E402
from nma_src.tools import context_fetcher  # noqa: E402

# Share the model that main.py has already loaded. Otherwise the first single-agent
# run would include the time to load a second copy.
context_fetcher._embedder = _get_embedder()


def _tokens(usage) -> int:
    return sum(u.get("total_tokens", 0) for u in usage.usage_metadata.values())


def run_single(claim_id: str) -> dict:
    async def run():
        context = await context_fetcher.fetch_nma_context(claim_id)
        if not context.get("policy"):
            # The fetcher only logs this, and the agent would then judge the claim
            # without any policy terms.
            raise RuntimeError("The policy could not be retrieved.")
        return await arun_nma_agent(context)

    started = time.perf_counter()
    with get_usage_metadata_callback() as usage:
        output = asyncio.run(run())
    return {
        "seconds": round(time.perf_counter() - started, 2),
        "tokens": _tokens(usage),
        "result": output.model_dump(),
    }


def run_multi(claim_id: str, on_node: Callable[[str, float, dict], None]) -> dict:
    started = last = time.perf_counter()
    state: dict = {}
    with get_usage_metadata_callback() as usage:
        for update in compiled_graph.stream(
            initial_state(claim_id), stream_mode="updates"
        ):
            now = time.perf_counter()
            for node, state in update.items():
                on_node(node, round(now - last, 2), state)
            last = now
    return {
        "seconds": round(time.perf_counter() - started, 2),
        "tokens": _tokens(usage),
        "state": state,
    }
