import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ML = Path(__file__).resolve().parents[1]
REPO = ML.parent
sys.path.insert(0, str(ML))
os.environ.setdefault("TOKEN_KEY", "test-token-key-0123456789abcdef0123456789")
os.environ.setdefault("API_KEY_PEPPER", "test-pepper-0123456789abcdef0123456789abcd")

IEEE = REPO / "ieee-fraud-detection"


def synthetic_events(n=3000, seed=0, cards=60, start=1_512_086_400.0, span_days=40, monotone=True, label=True):
    rng = np.random.default_rng(seed)
    ts = start + np.sort(rng.uniform(0, span_days * 86400, n))
    if not monotone:
        # late events: 10% of rows arrive up to 2h late in ingestion order
        late = rng.random(n) < 0.1
        ts = ts - late * rng.uniform(0, 7200, n)
    card = rng.integers(0, cards, n)
    region = rng.choice(["100:87", "200:87", None], n, p=[0.6, 0.3, 0.1])
    email = rng.choice(["gmail.com", "yahoo.com", "anon.com", None], n, p=[0.5, 0.2, 0.2, 0.1])
    device = rng.choice(["devA", "devB", "devC", None], n)
    amount = np.round(rng.lognormal(3.5, 1.2, n), 2)
    df = pd.DataFrame({
        "source_system": "synthetic", "transaction_id": [f"t{i}" for i in range(n)], "event_ts": ts,
        "amount": amount, "currency": "XXX", "channel": "UNKNOWN",
        "product_type": rng.choice(["W", "C", "H"], n), "card_token": [f"card{c:05d}tok" for c in card],
        "billing_region": region, "distance": rng.uniform(0, 100, n), "email_domain": email,
        "device_token": device, "device_type": rng.choice(["mobile", "desktop", None], n),
        "ca_card4": rng.choice(["visa", "mastercard"], n), "ca_card2": rng.integers(100, 600, n).astype(float),
    })
    df["billing_region"] = df["billing_region"].astype(object).where(df["billing_region"].notna(), None)
    if label:
        logit = -4 + 0.8 * (df.product_type == "C") + 0.6 * np.log1p(amount) / 3 + (card % 13 == 0) * 2.0
        df["is_fraud"] = (rng.random(n) < 1 / (1 + np.exp(-logit))).astype("int8")
    return df


@pytest.fixture
def syn():
    return synthetic_events()


def ieee_available():
    return (IEEE / "train_transaction.csv").exists()


# ----------------------------------------------------------------------------- real Postgres fixtures
import secrets
import subprocess


def _load_root_env():
    p = REPO / ".env"
    env = {}
    if p.exists():
        for line in p.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


def test_db_url():
    if os.environ.get("TEST_DATABASE_URL"):
        return os.environ["TEST_DATABASE_URL"]
    pw = _load_root_env().get("POSTGRES_PASSWORD", "postgres")
    return f"postgresql://vajra:{pw}@localhost:5433/vajra_test_py"


TRUNCATE = ("alerts, decisions, entity_buckets, entity_profiles, entity_lists, predictions, prediction_sets, "
            "transactions, datasets, jobs, api_client_keys, api_clients, models")


@pytest.fixture(scope="session")
def db_url():
    url = test_db_url()
    r = subprocess.run(["npm", "run", "migrate"], cwd=REPO / "server", env={**os.environ, "DATABASE_URL": url},
                       capture_output=True, text=True)
    if r.returncode != 0:
        pytest.fail(f"migrations failed: {r.stdout[-2000:]} {r.stderr[-2000:]}")
    return url


@pytest.fixture
def conn(db_url):
    import psycopg
    with psycopg.connect(db_url, autocommit=True) as c:
        c.execute(f"TRUNCATE {TRUNCATE} RESTART IDENTITY")
        yield c


def make_api_client(conn, scopes=("decisions:write",), name=None):
    from decision_service.app import key_hmac
    name = name or f"client-{secrets.token_hex(4)}"
    cid = conn.execute("INSERT INTO api_clients (name, scopes) VALUES (%s, %s) RETURNING id", (name, list(scopes))).fetchone()[0]
    key = f"vk_{secrets.token_hex(4)}_{secrets.token_urlsafe(32)}"
    kid = conn.execute("INSERT INTO api_client_keys (client_id, key_prefix, key_hmac) VALUES (%s, %s, %s) RETURNING id",
                       (cid, key[:11], key_hmac(os.environ["API_KEY_PEPPER"], key))).fetchone()[0]
    return cid, kid, key


@pytest.fixture(scope="session")
def syn_model_dir(tmp_path_factory):
    from vajra.train import data_contract, run_training
    df = synthetic_events(6000, seed=21, cards=150, span_days=120)
    out = tmp_path_factory.mktemp("svc_models")
    dirs = run_training(df, data_contract(df, len(df), 0), ["canonical"], str(out), threads=2, gap_days=7, max_rounds=60)
    return dirs["canonical"]
