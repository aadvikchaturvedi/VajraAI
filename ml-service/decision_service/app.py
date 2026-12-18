"""decision-service: POST /api/v1/decisions for bank systems (CORE C2, C4).

Auth: per-client API keys only (header X-API-Key). Keys are stored as HMAC-SHA256(pepper, key)
(ARCH R3-02) and validated against a local cache of api_clients/api_client_keys read directly
from Postgres every REFRESH_SECONDS; the last good copy is kept if a refresh fails. Human JWTs
(Authorization: Bearer ...) are rejected. No runtime dependency on platform-api.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import threading
import time
import uuid
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg_pool import ConnectionPool
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

from vajra.config import require_env
from vajra.decide import DecisionEngine
from vajra.schema import CanonicalEvent

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(message)s")
log = logging.getLogger("decision-service")

MAX_BODY = 1_000_000
REFRESH_SECONDS = float(os.environ.get("REFRESH_SECONDS", "30"))


def key_hmac(pepper: str, api_key: str) -> str:
    return hmac.new(pepper.encode(), api_key.encode(), hashlib.sha256).hexdigest()


class KeyCache:
    def __init__(self, pepper: str):
        self.pepper = pepper
        self.keys: dict[str, dict] = {}
        self.loaded_at: Optional[float] = None

    def refresh(self, conn) -> None:
        rows = conn.execute(
            "SELECT k.key_hmac, c.id, c.scopes FROM api_client_keys k JOIN api_clients c ON c.id = k.client_id "
            "WHERE k.active AND k.revoked_at IS NULL AND c.active").fetchall()
        self.keys = {h: {"client_id": cid, "scopes": set(scopes)} for h, cid, scopes in rows}
        self.loaded_at = time.time()

    def lookup(self, api_key: str) -> Optional[dict]:
        if not api_key or len(api_key) > 200:
            return None
        return self.keys.get(key_hmac(self.pepper, api_key))


def err(status: int, code: str, message: str, **extra) -> JSONResponse:
    body = {"error": {"code": code, "message": message, **extra}}
    return JSONResponse(status_code=status, content=body)


def create_app(database_url: Optional[str] = None, pepper: Optional[str] = None, start_refresher: bool = True,
               engine_kwargs: Optional[dict] = None) -> FastAPI:
    if database_url is None or pepper is None:
        env = require_env("DATABASE_URL", "API_KEY_PEPPER")
        database_url = database_url or env["DATABASE_URL"]
        pepper = pepper or env["API_KEY_PEPPER"]
    pool_size = int(os.environ.get("DB_POOL_SIZE", "8"))
    pool = ConnectionPool(database_url, min_size=min(2, pool_size), max_size=pool_size, open=True,
                          kwargs={"autocommit": True}, timeout=5)
    engine = DecisionEngine(pool, budget_ms=float(os.environ.get("DECISION_BUDGET_MS", "50")), **(engine_kwargs or {}))
    keys = KeyCache(pepper)
    app = FastAPI(title="VajraAI decision-service", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.engine, app.state.keys, app.state.pool = engine, keys, pool

    def refresh_all():
        try:
            engine.refresh()
            with pool.connection() as conn:
                keys.refresh(conn)
        except Exception as e:  # keep the last good copy
            log.error(json.dumps({"event": "cache_refresh_failed", "error": type(e).__name__}))

    refresh_all()
    app.state.refresh_all = refresh_all
    if start_refresher:
        def loop():
            while True:
                time.sleep(REFRESH_SECONDS)
                refresh_all()
        threading.Thread(target=loop, daemon=True, name="cache-refresh").start()

    @app.exception_handler(StarletteHTTPException)
    async def _http(request, exc):
        return err(exc.status_code, "NOT_FOUND" if exc.status_code == 404 else "HTTP_ERROR", str(exc.detail))

    @app.exception_handler(RequestValidationError)
    async def _val(request, exc):
        return err(400, "VALIDATION_ERROR", "invalid request")

    @app.exception_handler(Exception)
    async def _any(request, exc):
        log.error(json.dumps({"event": "unhandled", "error": type(exc).__name__, "path": request.url.path}))
        return err(500, "INTERNAL", "internal error")

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/ready")
    def ready():
        try:
            with pool.connection(timeout=2) as conn:
                conn.execute("SELECT 1")
        except Exception:
            return JSONResponse(status_code=503, content={"status": "unavailable"})
        if keys.loaded_at is None:
            return JSONResponse(status_code=503, content={"status": "unavailable"})
        return {"status": "ready" if engine.model.bundle is not None else "degraded"}

    def authenticate(request: Request, scope: str):
        api_key = request.headers.get("x-api-key")
        if not api_key:
            if request.headers.get("authorization"):
                return None, err(401, "UNAUTHENTICATED", "human tokens are not accepted; use an API key")
            return None, err(401, "UNAUTHENTICATED", "missing API key")
        client = keys.lookup(api_key)
        if client is None:
            return None, err(401, "UNAUTHENTICATED", "invalid API key")
        if scope not in client["scopes"]:
            return None, err(403, "FORBIDDEN", f"missing scope {scope}")
        return client, None

    @app.post("/api/v1/decisions")
    async def decisions(request: Request):
        client, e = authenticate(request, "decisions:write")
        if e:
            return e
        cl = request.headers.get("content-length")
        if cl and cl.isdigit() and int(cl) > MAX_BODY:
            return err(413, "PAYLOAD_TOO_LARGE", "body exceeds 1 MB")
        raw = await request.body()
        if len(raw) > MAX_BODY:
            return err(413, "PAYLOAD_TOO_LARGE", "body exceeds 1 MB")
        try:
            data = json.loads(raw)
            ev = CanonicalEvent.model_validate(data)
        except (ValueError, ValidationError) as ex:
            fields = []
            if isinstance(ex, ValidationError):
                fields = sorted({".".join(str(p) for p in er["loc"]) for er in ex.errors()})[:20]
            return err(400, "VALIDATION_ERROR", "body is not a valid canonical event", fields=fields)
        deadline = request.headers.get("x-deadline-ms")
        deadline_ms = float(deadline) if deadline and deadline.replace(".", "", 1).isdigit() else None
        from starlette.concurrency import run_in_threadpool
        status, body, meta = await run_in_threadpool(engine.decide, ev, client["client_id"], deadline_ms)
        headers = {"X-Decision-Ms": str(meta["timings"].get("total", "")), "X-Request-Id": str(uuid.uuid4())}
        if meta.get("replayed"):
            headers["X-Idempotent-Replay"] = "true"
        log.info(json.dumps({"event": "decision", "status": status, "decision": body.get("decision"),
                             "degraded_reason": body.get("degraded_reason"), "timings": meta["timings"],
                             "replayed": bool(meta.get("replayed"))}))
        return JSONResponse(status_code=status, content=body, headers=headers)

    return app


def _factory():
    return create_app()
