"""Smoke tests for the ML service using the committed weights and dummy.csv."""

import csv
import sys
from collections import Counter, defaultdict
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import ml_transformer_service as svc  # noqa: E402


def dummy_payload():
    rows = list(csv.DictReader(open(ROOT.parent / "dummy.csv")))
    count = Counter(r["vendor_id"] for r in rows)
    total = defaultdict(float)
    for r in rows:
        total[r["vendor_id"]] += float(r["amount"])
    return [
        {
            "transaction_id": i,
            "amount": float(r["amount"]),
            "frequency": count[r["vendor_id"]],
            "avg_amount": total[r["vendor_id"]] / count[r["vendor_id"]],
            "department": r["department"],
            "location": r["location"],
            "vendor_id": r["vendor_id"],
        }
        for i, r in enumerate(rows)
    ]


@pytest.fixture(scope="module")
def client():
    with TestClient(svc.app) as c:
        yield c


def test_health_reports_loaded_model(client):
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert body["model_loaded"] is True


def test_detect_returns_one_score_per_row(client):
    payload = dummy_payload()
    out = client.post("/detect", json=payload).json()
    assert [o["transaction_id"] for o in out] == [p["transaction_id"] for p in payload]
    assert all(0.0 <= o["anomaly_score"] <= 1.0 for o in out)
    assert {o["risk_level"] for o in out} <= {"LOW", "MEDIUM", "HIGH", "LOW_CONFIDENCE"}


def test_detect_is_deterministic(client):
    payload = dummy_payload()
    a = client.post("/detect", json=payload).json()
    b = client.post("/detect", json=payload).json()
    assert [o["anomaly_score"] for o in a] == pytest.approx([o["anomaly_score"] for o in b])


def test_scores_vary_across_rows(client):
    scores = [o["anomaly_score"] for o in client.post("/detect", json=dummy_payload()).json()]
    assert max(scores) - min(scores) > 0.01


def test_sparse_row_is_low_confidence(client):
    payload = dummy_payload()[:5]
    payload.append({"transaction_id": 999, "amount": 100.0, "frequency": 1, "avg_amount": 100.0})
    out = {o["transaction_id"]: o for o in client.post("/detect", json=payload).json()}
    assert out[999]["risk_level"] == "LOW_CONFIDENCE"


def test_missing_required_field_is_rejected(client):
    assert client.post("/detect", json=[{"transaction_id": 1}]).status_code == 422


def test_without_model_everything_is_low_confidence(monkeypatch):
    monkeypatch.setattr(svc, "_model", None)
    data = [svc.TransactionInput(transaction_id=1, amount=1.0, frequency=1.0, avg_amount=1.0)]
    out = svc._unified_detect(data)
    assert out[0].risk_level == "LOW_CONFIDENCE"
    assert out[0].anomaly_score == 0.0
