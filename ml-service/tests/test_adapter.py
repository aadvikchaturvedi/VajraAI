"""C3: canonical schema + IEEE adapter (id-01 vs id_01), round trip, relative time basis."""
import math
from datetime import timedelta

import numpy as np
import pandas as pd
import pytest
from pydantic import ValidationError

from tests.conftest import IEEE, ieee_available
from vajra.adapter_ieee import DEFAULT_REFERENCE, flat_to_event, load_canonical, normalise_identity_columns
from vajra.features import FeatureEncoder, columns_from_df, offline_state_features
from vajra.schema import CanonicalEvent, event_to_flat
from vajra.tokenize import Tokenizer

TOK = Tokenizer("test-token-key-0123456789abcdef0123456789")
needs_ieee = pytest.mark.skipif(not ieee_available(), reason="IEEE data not present")


def test_identity_column_normalisation():
    assert normalise_identity_columns(["TransactionID", "id-01", "id_02", "id-38", "DeviceType"]) == [
        "TransactionID", "id_01", "id_02", "id_38", "DeviceType"]


@needs_ieee
def test_test_identity_file_uses_dashes_and_is_joined():
    raw_id = pd.read_csv(IEEE / "test_identity.csv", nrows=5)
    assert "id-01" in raw_id.columns
    df, rej, total = load_canonical(str(IEEE / "test_transaction.csv"), str(IEEE / "test_identity.csv"), TOK, nrows=2000)
    assert "x_id_01" in df.columns and "x_id-01" not in df.columns
    ids = pd.read_csv(IEEE / "test_identity.csv", usecols=["TransactionID"])
    joined = df.transaction_id.astype(int).isin(ids.TransactionID)
    assert joined.sum() > 0
    assert df.loc[joined, "device_type"].notna().sum() + df.loc[joined, "x_id_01"].notna().sum() > 0
    assert df.loc[~joined, "x_id_01"].isna().all()
    assert "is_fraud" not in df.columns


@pytest.fixture(scope="module")
def ieee1000():
    if not ieee_available():
        pytest.skip("IEEE data not present")
    df, rej, total = load_canonical(str(IEEE / "train_transaction.csv"), str(IEEE / "train_identity.csv"), TOK, nrows=1000)
    return df


@needs_ieee
def test_adapter_mapping_r3_12(ieee1000):
    df = ieee1000
    assert len(df) == 1000
    assert set(df.channel) == {"UNKNOWN"} and set(df.currency) == {"XXX"}
    assert set(df.product_type.dropna()) <= {"W", "C", "H", "R", "S"}
    assert df.card_token.str.len().eq(32).all()
    ts = df.event_ts.to_numpy()
    assert np.all(np.diff(ts) >= 0), "rows must be in ingestion (event time) order"


def _same(a, b):
    if a is None or (isinstance(a, float) and math.isnan(a)):
        return b is None or (isinstance(b, float) and math.isnan(b))
    if isinstance(a, (float, np.floating)) or isinstance(b, (float, np.floating)):
        return b is not None and abs(float(a) - float(b)) < 1e-9
    return a == b


@needs_ieee
def test_round_trip_1000_rows(ieee1000):
    df = ieee1000.drop(columns=["is_fraud"])
    cols = list(df.columns)
    for rec in df.to_dict("records"):
        ev = CanonicalEvent.model_validate(flat_to_event(rec)).model_dump(mode="json", exclude_none=True)
        back = event_to_flat(ev)
        for c in cols:
            assert _same(rec[c], back.get(c)), (c, rec[c], back.get(c))


def test_non_canonical_payload_rejected():
    good = {"source_system": "bank1", "transaction_id": "t1", "event_ts": "2018-01-01T00:00:00Z", "amount": 10.0,
            "currency": "INR", "channel": "ECOM", "card_token": "abcdefgh1234"}
    CanonicalEvent.model_validate(good)
    for bad in ({**good, "isFraud": 1}, {**good, "channel": "WEB"}, {**good, "amount": -1},
                {**good, "event_ts": "2018-01-01T00:00:00"}, {k: v for k, v in good.items() if k != "card_token"},
                {**good, "currency": "rupees"}):
        with pytest.raises(ValidationError):
            CanonicalEvent.model_validate(bad)


@needs_ieee
def test_reference_shift_3_days_changes_no_feature():
    df1, _, _ = load_canonical(str(IEEE / "train_transaction.csv"), None, TOK, nrows=3000)
    df2, _, _ = load_canonical(str(IEEE / "train_transaction.csv"), None, TOK, nrows=3000,
                               reference=DEFAULT_REFERENCE + timedelta(days=3))
    s1, s2 = offline_state_features(df1), offline_state_features(df2)
    pd.testing.assert_frame_equal(s1, s2)
    enc = FeatureEncoder.fit(df1, "full")
    X1 = enc.transform(columns_from_df(df1, s1), len(df1))
    X2 = enc.transform(columns_from_df(df2, s2), len(df2))
    np.testing.assert_array_equal(np.nan_to_num(X1, nan=-999), np.nan_to_num(X2, nan=-999))


def test_validation_rejects_bad_rows(tmp_path):
    p = tmp_path / "tx.csv"
    p.write_text("TransactionID,isFraud,TransactionDT,TransactionAmt,ProductCD,card1\n"
                 "1,0,100,10.5,W,1000\n2,0,,5,W,1000\n3,1,200,-4,C,1001\nx,0,300,1,W,1\n5,0,400,7,H,1002\n1,0,500,3,W,1000\n")
    df, rej, total = load_canonical(str(p), None, TOK)
    assert total == 6 and len(df) == 2
    assert sorted(r["row"] for r in rej) == [3, 4, 5, 7]
