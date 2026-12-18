"""C2/C4: decision-service against real Postgres: API keys, validation, idempotency (R3-07),
per-card serialisation (R3-08), lists, rules, degraded mode (R3-06), persistence, alerts."""
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from tests.conftest import make_api_client
from vajra.db import register_model
from vajra.decide import InjectedDbFault
from vajra.model import ReasonCatalogue

T0 = datetime(2018, 3, 1, 12, 0, tzinfo=timezone.utc)


def event(i=1, card="cardTEST0001", amount=42.5, ts=None, **kw):
    ev = {"source_system": "bank-a", "transaction_id": f"tx-{i}", "event_ts": (ts or T0).isoformat(),
          "amount": amount, "currency": "INR", "channel": "ECOM", "product_type": "W", "card_token": card,
          "billing_region": "100:87", "email_domain": "gmail.com", "device_token": "devA", "device_type": "mobile",
          "card_attrs": {"card4": "visa", "card2": 321.0}}
    ev.update(kw)
    return ev


@pytest.fixture
def svc(conn, db_url, syn_model_dir):
    from decision_service.app import create_app
    register_model(conn, syn_model_dir, champion=True)
    cid, kid, key = make_api_client(conn)
    app = create_app(database_url=db_url, pepper=__import__("os").environ["API_KEY_PEPPER"], start_refresher=False)
    app.state.engine.budget_ms = 2000  # functional tests: no timing pressure (deadline tested separately)
    client = TestClient(app)
    client.headers.update({"X-API-Key": key})
    yield client, app, conn, key, kid
    app.state.pool.close()


def post(client, ev, **headers):
    return client.post("/api/v1/decisions", content=json.dumps(ev), headers={"content-type": "application/json", **headers})


# ----------------------------------------------------------------------------- auth

def test_health_and_ready_unauthenticated(svc):
    client, *_ = svc
    c = TestClient(client.app)
    assert c.get("/health").json() == {"status": "ok"}
    r = c.get("/ready")
    assert r.status_code == 200 and set(r.json()) == {"status"}


def test_api_key_required_and_jwt_rejected(svc):
    client, app, conn, key, kid = svc
    anon = TestClient(app)
    assert post(anon, event()).status_code == 401
    r = post(anon, event(), Authorization="Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig")
    assert r.status_code == 401 and "human tokens" in r.json()["error"]["message"]
    assert post(anon, event(), **{"X-API-Key": key + "x"}).status_code == 401


def test_missing_scope_is_403(svc):
    client, app, conn, *_ = svc
    _, _, k2 = make_api_client(conn, scopes=("labels:write",))
    app.state.refresh_all()
    r = post(TestClient(app), event(), **{"X-API-Key": k2})
    assert r.status_code == 403


def test_revoked_key_rejected_after_refresh(svc):
    client, app, conn, key, kid = svc
    assert post(client, event(1)).status_code == 200
    conn.execute("UPDATE api_client_keys SET active = false, revoked_at = now() WHERE id = %s", (kid,))
    app.state.refresh_all()
    assert post(client, event(2)).status_code == 401


def test_keys_stored_as_hmac_not_plaintext(svc):
    client, app, conn, key, kid = svc
    row = conn.execute("SELECT key_hmac FROM api_client_keys WHERE id = %s", (kid,)).fetchone()
    assert key not in row[0] and len(row[0]) == 64


# ----------------------------------------------------------------------------- validation

@pytest.mark.parametrize("bad", [
    {"isFraud": 1}, {"channel": "WEB"}, {"amount": -5}, {"amount": "lots"}, {"event_ts": "yesterday"},
    {"currency": "rupee"}, {"card_token": "x"}, {"transaction_id": "a b;drop"}, {"ext": {"k": "v" * 300}},
])
def test_invalid_bodies_are_400(svc, bad):
    client, *_ = svc
    r = post(client, {**event(), **bad})
    assert r.status_code == 400 and r.json()["error"]["code"] == "VALIDATION_ERROR"


def test_garbage_bodies_never_500(svc):
    client, *_ = svc
    for body in ["", "null", "[]", "{", "\"x\"", "1e999", json.dumps({"a": [1] * 10})]:
        r = client.post("/api/v1/decisions", content=body, headers={"content-type": "application/json"})
        assert r.status_code == 400, body
        assert "Traceback" not in r.text


def test_oversized_body_413(svc):
    client, *_ = svc
    r = client.post("/api/v1/decisions", content=b"{" + b" " * 1_100_000 + b"}", headers={"content-type": "application/json"})
    assert r.status_code == 413


# ----------------------------------------------------------------------------- decision + persistence

def test_decision_response_and_persisted_row(svc):
    client, app, conn, *_ = svc
    r = post(client, event(1))
    assert r.status_code == 200
    b = r.json()
    for k in ("decision_id", "decision", "score", "risk_level", "reason_codes", "customer_reason_code", "model_version",
              "ruleset_version", "policy_version", "degraded", "degraded_reason", "persisted", "explanation_status"):
        assert k in b, k
    assert b["decision"] in ("ALLOW", "STEP_UP", "REVIEW", "BLOCK") and 0 <= b["score"] <= 1
    assert b["persisted"] is True and b["degraded"] is False and b["explanation_status"] == "COMPUTED"
    cat = ReasonCatalogue.load()
    assert all(c in cat.codes for c in b["reason_codes"])
    row = conn.execute("SELECT decision, score, model_version, ruleset_version, contributions, rule_hits, features, response "
                       "FROM decisions WHERE id = %s", (b["decision_id"],)).fetchone()
    assert row[0] == b["decision"] and abs(row[1] - b["score"]) < 1e-6 and row[2] == b["model_version"]
    assert isinstance(row[4], list) and isinstance(row[5], list) and row[6]["card_cnt_1h"] == 0
    assert row[7] == b
    n = conn.execute("SELECT count(*) FROM entity_buckets WHERE key_type = 'card'").fetchone()[0]
    assert n == 2  # one 1-min and one 15-min bucket


def test_velocity_accumulates_across_decisions(svc):
    client, app, conn, *_ = svc
    for i in range(4):
        post(client, event(i, ts=T0 + timedelta(minutes=i)))
    f = conn.execute("SELECT features FROM decisions WHERE transaction_id = 'tx-3'").fetchone()[0]
    assert f["card_cnt_1h"] == 3 and f["card_prior_n"] == 3 and f["uid_cnt_24h"] == 3


# ----------------------------------------------------------------------------- idempotency

def test_replay_returns_identical_response_without_double_counting(svc):
    client, app, conn, *_ = svc
    r1 = post(client, event(7))
    buckets = conn.execute("SELECT sum(count) FROM entity_buckets").fetchone()[0]
    r2 = post(client, event(7))
    assert r2.status_code == 200 and r2.json() == r1.json() and r2.headers.get("x-idempotent-replay") == "true"
    assert conn.execute("SELECT sum(count) FROM entity_buckets").fetchone()[0] == buckets
    assert conn.execute("SELECT count(*) FROM decisions").fetchone()[0] == 1


def test_same_id_different_payload_409(svc):
    client, *_ = svc
    post(client, event(8, amount=10))
    r = post(client, event(8, amount=11))
    assert r.status_code == 409 and r.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"


def test_parallel_duplicates_yield_one_decision(svc):
    client, app, conn, *_ = svc
    with ThreadPoolExecutor(8) as ex:
        rs = list(ex.map(lambda _: post(client, event(9)), range(8)))
    assert all(r.status_code == 200 for r in rs), [r.status_code for r in rs]
    assert len({json.dumps(r.json(), sort_keys=True) for r in rs}) == 1
    assert conn.execute("SELECT count(*) FROM decisions").fetchone()[0] == 1
    assert conn.execute("SELECT sum(count) FROM entity_buckets WHERE key_type='card' AND granularity=60").fetchone()[0] == 1


def test_concurrent_events_same_card_are_serialised(svc):
    """R3-08: N in-flight events for one card each see a distinct number of prior events."""
    client, app, conn, *_ = svc
    n = 10
    with ThreadPoolExecutor(n) as ex:
        rs = list(ex.map(lambda i: post(client, event(100 + i, ts=T0 + timedelta(seconds=i))), range(n)))
    assert all(r.status_code == 200 for r in rs)
    seen = sorted(r[0]["card_cnt_1h"] for r in conn.execute("SELECT features FROM decisions").fetchall())
    assert seen == list(range(n))
    assert conn.execute("SELECT sum(count) FROM entity_buckets WHERE key_type='card' AND granularity=60").fetchone()[0] == n


# ----------------------------------------------------------------------------- lists

def test_block_list_and_expiry(svc):
    client, app, conn, *_ = svc
    conn.execute("INSERT INTO entity_lists (list_type, entity_type, entity_value, reason) VALUES ('BLOCK','card','cardBLOCKED1','test')")
    conn.execute("INSERT INTO entity_lists (list_type, entity_type, entity_value, reason, expires_at) VALUES ('BLOCK','card','cardEXPIRED1','old', now() - interval '1 hour')")
    app.state.refresh_all()
    b = post(client, event(20, card="cardBLOCKED1")).json()
    assert b["decision"] == "BLOCK" and b["reason_codes"][0] == "LIST_BLOCK" and b["list_hit"]["list_type"] == "BLOCK"
    assert conn.execute("SELECT count(*) FROM alerts WHERE decision_id = %s", (b["decision_id"],)).fetchone()[0] == 1
    b2 = post(client, event(21, card="cardEXPIRED1")).json()
    assert b2["list_hit"] is None and b2["score"] is not None


def test_allow_list_short_circuits(svc):
    client, app, conn, *_ = svc
    conn.execute("INSERT INTO entity_lists (list_type, entity_type, entity_value, reason) VALUES ('ALLOW','email_domain','vip.com','vip')")
    app.state.refresh_all()
    b = post(client, event(22, email_domain="vip.com", amount=9999)).json()
    assert b["decision"] == "ALLOW" and b["reason_codes"][0] == "LIST_ALLOW"


# ----------------------------------------------------------------------------- rules / alerts

def test_rule_escalation_creates_alert(svc):
    client, app, conn, *_ = svc
    for i in range(9):
        post(client, event(200 + i, ts=T0 + timedelta(seconds=10 * i), amount=5))
    b = post(client, event(300, ts=T0 + timedelta(seconds=95), amount=5)).json()
    hit = {r["rule_id"]: r for r in b["rule_hits"]}
    assert hit["CARD_VELOCITY_1H"]["result"] == "HIT"
    assert b["decision"] in ("REVIEW", "BLOCK") and "RULE_CARD_VELOCITY" in b["reason_codes"]
    a = conn.execute("SELECT decision, status FROM alerts WHERE decision_id = %s", (b["decision_id"],)).fetchone()
    assert a == (b["decision"], "OPEN")


# ----------------------------------------------------------------------------- degraded mode

def _fault(stage_to_fail, exc=RuntimeError):
    def hook(stage):
        if stage == stage_to_fail:
            raise exc("injected")
    return hook


def test_model_failure_degrades_but_persists(svc):
    client, app, conn, *_ = svc
    app.state.engine.fault_hook = _fault("model")
    b = post(client, event(30, amount=500)).json()
    assert b["degraded"] is True and b["degraded_reason"] == "MODEL_SKIPPED" and b["score"] is None
    assert b["persisted"] is True and b["decision"] == "STEP_UP" and "DEGRADED_POLICY" in b["reason_codes"]
    assert b["explanation_status"] == "NOT_COMPUTED"
    row = conn.execute("SELECT degraded, degraded_reason FROM decisions WHERE id = %s", (b["decision_id"],)).fetchone()
    assert row == (True, "MODEL_SKIPPED")
    assert conn.execute("SELECT count(*) FROM entity_buckets").fetchone()[0] > 0  # state still updated


def test_no_champion_degrades(svc):
    client, app, conn, *_ = svc
    conn.execute("UPDATE models SET is_champion = false")
    app.state.refresh_all()
    b = post(client, event(31)).json()
    assert b["degraded_reason"] == "MODEL_SKIPPED" and b["persisted"] is True
    assert TestClient(app).get("/ready").json() == {"status": "degraded"}


def test_tampered_champion_is_not_served(svc):
    client, app, conn, *_ = svc
    conn.execute("UPDATE models SET model_text = model_text || ' ', is_champion = is_champion")
    app.state.engine.model.sha = None
    app.state.refresh_all()
    assert app.state.engine.model.bundle is None
    assert post(client, event(32)).json()["degraded_reason"] == "MODEL_SKIPPED"


def test_deadline_skips_model_not_persistence(svc):
    client, app, conn, *_ = svc
    app.state.engine.budget_ms = 50
    b = post(client, event(33), **{"X-Deadline-Ms": "1"}).json()
    assert b["degraded_reason"] == "MODEL_SKIPPED" and b["persisted"] is True
    assert conn.execute("SELECT count(*) FROM decisions WHERE id = %s", (b["decision_id"],)).fetchone()[0] == 1


def test_explanation_failure_marks_not_computed(svc):
    client, app, *_ = svc
    app.state.engine.fault_hook = _fault("explain")
    b = post(client, event(34)).json()
    assert b["degraded"] is False and b["score"] is not None and b["explanation_status"] == "NOT_COMPUTED"


def test_feature_store_failure(svc):
    client, app, conn, *_ = svc
    app.state.engine.fault_hook = _fault("features")
    b = post(client, event(35, amount=50)).json()
    assert b["degraded_reason"] == "FEATURES_UNAVAILABLE" and b["persisted"] is True
    unk = {r["rule_id"] for r in b["rule_hits"] if r["result"] == "UNKNOWN"}
    assert "CARD_VELOCITY_1H" in unk


def test_db_failure_not_persisted(svc):
    client, app, conn, *_ = svc
    app.state.engine.fault_hook = _fault("commit", InjectedDbFault)
    b = post(client, event(36, amount=50)).json()
    assert b["persisted"] is False and b["degraded_reason"] == "DB_UNAVAILABLE" and b["decision"] == "ALLOW"
    assert conn.execute("SELECT count(*) FROM decisions").fetchone()[0] == 0
    assert conn.execute("SELECT count(*) FROM entity_buckets").fetchone()[0] == 0
