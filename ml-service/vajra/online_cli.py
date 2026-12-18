"""CLI: seed-online (R3-03) and replay / load test against POST /api/v1/decisions."""
from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path

import numpy as np


def _load(a):
    from .adapter_ieee import load_canonical
    from .config import require_env
    from .tokenize import Tokenizer
    key = require_env("TOKEN_KEY")["TOKEN_KEY"]
    df, _, _ = load_canonical(a.tx, a.identity, Tokenizer(key), nrows=getattr(a, "nrows", None))
    return df


def _holdout_start(a) -> float:
    if a.before_ts is not None:
        return float(a.before_ts)
    meta = json.loads((Path(a.model_dir) / "metadata.json").read_text())
    return float(meta["split"]["boundaries"]["holdout_start"])


def cmd_seed(a):
    from .db import connect
    from .online import seed_state
    df = _load(a)
    cut = _holdout_start(a)
    pre = df[df.event_ts < cut]
    print(f"seeding online state with {len(pre)} events before {cut} (excluded {len(df) - len(pre)} replay/holdout events)")
    with connect() as conn:
        n = conn.execute("SELECT count(*) FROM entity_buckets").fetchone()[0]
        if n and not a.force:
            raise SystemExit(f"entity_buckets already has {n} rows; refuse to double-seed (use --force)")
        out = seed_state(conn, pre)
    print(json.dumps(out))


def cmd_replay(a):
    from .adapter_ieee import flat_to_event
    if not a.api_key:
        raise SystemExit("--api-key or VAJRA_API_KEY is required")
    df = _load(a)
    cut = _holdout_start(a)
    rep = df[df.event_ts >= cut]
    if a.limit:
        rep = rep.iloc[: a.limit]
    events = [flat_to_event(r) for r in rep.drop(columns=[c for c in ("is_fraud",) if c in rep]).to_dict("records")]
    print(f"replaying {len(events)} holdout events from ts>={cut} at {a.rate} req/s (concurrency cap {a.concurrency})", flush=True)
    res = asyncio.run(_run(events, a.url, a.api_key, a.rate, a.concurrency))
    ok = [r for r in res if r[0] == 200]
    lat = np.array([r[1] for r in ok])
    srv = np.array([r[2].get("_server_ms", np.nan) for r in ok], dtype=float)
    status: dict = {}
    mix: dict = {}
    degraded: dict = {}
    for s, _, b in res:
        status[str(s)] = status.get(str(s), 0) + 1
        if s == 200:
            mix[b["decision"]] = mix.get(b["decision"], 0) + 1
            if b.get("degraded"):
                degraded[b["degraded_reason"]] = degraded.get(b["degraded_reason"], 0) + 1
    span = (max(r[2]["_t_end"] for r in res) - min(r[2]["_t_start"] for r in res)) if res else 0
    report = {
        "requests": len(res), "target_rate_rps": a.rate, "achieved_rate_rps": round(len(res) / span, 1) if span else None,
        "concurrency_cap": a.concurrency, "status_counts": status,
        "client_latency_ms": {"p50": _pct(lat, 50), "p95": _pct(lat, 95), "p99": _pct(lat, 99), "max": _pct(lat, 100)},
        "server_latency_ms": {"p50": _pct(srv, 50), "p95": _pct(srv, 95), "p99": _pct(srv, 99)},
        "decision_mix": mix, "degraded": degraded,
    }
    print(json.dumps(report, indent=1))
    if a.out:
        Path(a.out).write_text(json.dumps(report, indent=1))


def _pct(x, q):
    x = x[~np.isnan(x)] if len(x) else x
    return round(float(np.percentile(x, q)), 2) if len(x) else None


async def _run(events, url, api_key, rate, concurrency):
    import httpx
    sem = asyncio.Semaphore(concurrency)
    out = [None] * len(events)
    limits = httpx.Limits(max_connections=concurrency, max_keepalive_connections=concurrency)
    async with httpx.AsyncClient(base_url=url, limits=limits, timeout=10.0, headers={"X-API-Key": api_key}) as cl:
        t0 = time.perf_counter()

        async def one(i, ev):
            delay = t0 + i / rate - time.perf_counter()
            if delay > 0:
                await asyncio.sleep(delay)
            async with sem:
                s = time.perf_counter()
                try:
                    r = await cl.post("/api/v1/decisions", json=ev)
                    e = time.perf_counter()
                    body = r.json() if r.status_code == 200 else {}
                    try:
                        body["_server_ms"] = float(r.headers.get("x-decision-ms", "nan"))
                    except ValueError:
                        body["_server_ms"] = float("nan")
                    body["_t_start"], body["_t_end"] = s, e
                    out[i] = (r.status_code, (e - s) * 1000.0, body)
                except Exception as ex:  # network error
                    e = time.perf_counter()
                    out[i] = (599, (e - s) * 1000.0, {"_t_start": s, "_t_end": e, "error": type(ex).__name__})

        await asyncio.gather(*(one(i, ev) for i, ev in enumerate(events)))
    return out


def add_commands(sub):
    s = sub.add_parser("seed-online", help="seed online feature state with events before the holdout (R3-03)")
    s.add_argument("--tx", required=True)
    s.add_argument("--identity")
    s.add_argument("--model-dir")
    s.add_argument("--before-ts", type=float)
    s.add_argument("--force", action="store_true")
    s.set_defaults(fn=cmd_seed)
    r = sub.add_parser("replay", help="replay holdout events through POST /decisions (load test)")
    r.add_argument("--tx", required=True)
    r.add_argument("--identity")
    r.add_argument("--model-dir")
    r.add_argument("--before-ts", type=float, help="replay events with event_ts >= this")
    r.add_argument("--limit", type=int)
    r.add_argument("--url", default="http://localhost:8000")
    r.add_argument("--api-key", default=os.environ.get("VAJRA_API_KEY"))
    r.add_argument("--rate", type=float, default=50)
    r.add_argument("--concurrency", type=int, default=32)
    r.add_argument("--out")
    r.set_defaults(fn=cmd_replay)
