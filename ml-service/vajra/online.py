"""Online feature state in Postgres (CORE C4): entity_buckets + entity_profiles.

Reads feed the same `windows_from_buckets` / `profile_features` used offline, so features are
identical by construction (verified by tests/test_parity.py). Writes happen in the decision's
own transaction. Callers serialise events per card with an advisory lock (ARCH R3-08)."""
from __future__ import annotations


from typing import Optional

import pandas as pd
import psycopg
from psycopg.types.json import Jsonb

from .features import (KEY_TYPES, aggregate_buckets, bucket_updates, entity_keys, offline_profile,
                       profile_features, profile_update, read_bounds, windows_from_buckets)

_READ_SQL = """
SELECT key_type, granularity, bucket_start, count, amount_sum FROM entity_buckets
WHERE ((key_type = 'card' AND key = %(card)s) OR (key_type = 'card_region' AND key = %(card_region)s)
       OR (key_type = 'uid' AND key = %(uid)s))
  AND ((granularity = 60 AND bucket_start BETWEEN %(lo60)s AND %(cur60)s)
       OR (granularity = 900 AND bucket_start BETWEEN %(lo900)s AND %(cur900)s))
"""

_UPSERT_BUCKET = """
INSERT INTO entity_buckets (key_type, key, granularity, bucket_start, count, amount_sum)
SELECT * FROM unnest(%s::text[], %s::text[], %s::int[], %s::bigint[], %s::int[], %s::float8[])
ON CONFLICT (key_type, key, granularity, bucket_start)
DO UPDATE SET count = entity_buckets.count + EXCLUDED.count, amount_sum = entity_buckets.amount_sum + EXCLUDED.amount_sum
"""


def lock_entity(conn: psycopg.Connection, card_token: str) -> None:
    """Per-card transaction lock: concurrent events for one card are serialised, so each one
    sees every previously committed event of that card (point-in-time correct)."""
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (card_token,))


def read_state(conn: psycopg.Connection, flat: dict) -> tuple[dict, dict, Optional[dict]]:
    """Returns (state features, entity keys, current card profile state)."""
    ts = float(flat["event_ts"])
    keys = entity_keys(flat.get("card_token"), flat.get("billing_region"), flat.get("email_domain"))
    b = read_bounds(ts)
    params = {**{k: keys[k] for k in KEY_TYPES}, "lo60": b[60][0], "cur60": b[60][1], "lo900": b[900][0], "cur900": b[900][1]}
    buckets: dict[str, list] = {k: [] for k in KEY_TYPES}
    for kt, g, bs, c, s in conn.execute(_READ_SQL, params).fetchall():
        buckets[kt].append((g, bs, c, s))
    row = conn.execute("SELECT state FROM entity_profiles WHERE key_type = 'card' AND key = %s", (keys["card"],)).fetchone()
    prof = row[0] if row else None
    feats = windows_from_buckets(buckets, ts, keys)
    feats.update(profile_features(prof, ts, float(flat["amount"]), flat.get("device_token"), flat.get("email_domain"), flat.get("billing_region")))
    return feats, keys, prof


def apply_event(conn: psycopg.Connection, flat: dict, keys: dict, prof: Optional[dict]) -> None:
    ts, amount = float(flat["event_ts"]), float(flat["amount"])
    ups = bucket_updates(ts, amount, keys)
    if ups:
        cols = list(zip(*ups))
        conn.execute(_UPSERT_BUCKET, [list(c) for c in cols])
    new = profile_update(prof, ts, amount, flat.get("device_token"), flat.get("email_domain"), flat.get("billing_region"))
    conn.execute(
        "INSERT INTO entity_profiles (key_type, key, state, updated_at) VALUES ('card', %s, %s, now()) "
        "ON CONFLICT (key_type, key) DO UPDATE SET state = EXCLUDED.state, updated_at = now()",
        (keys["card"], Jsonb(new)))


def seed_state(conn: psycopg.Connection, df: pd.DataFrame) -> dict:
    """Bulk-load online state as if every row of df (in ingestion order) had been decided.
    ARCH R3-03: callers pass only events BEFORE the replay window (never holdout/test events)."""
    agg = aggregate_buckets(df)
    _, states = offline_profile(df, return_states=True)
    with conn.transaction():
        conn.execute("CREATE TEMP TABLE seed_buckets (key_type text, key text, granularity int, bucket_start bigint, count int, amount_sum float8) ON COMMIT DROP")
        with conn.cursor().copy("COPY seed_buckets FROM STDIN") as cp:
            for r in agg.itertuples(index=False):
                cp.write_row((r.key_type, r.key, int(r.granularity), int(r.bucket_start), int(r.count), float(r.amount_sum)))
        conn.execute("""INSERT INTO entity_buckets SELECT * FROM seed_buckets
            ON CONFLICT (key_type, key, granularity, bucket_start) DO UPDATE
            SET count = entity_buckets.count + EXCLUDED.count, amount_sum = entity_buckets.amount_sum + EXCLUDED.amount_sum""")
        conn.execute("CREATE TEMP TABLE seed_profiles (key text, state jsonb) ON COMMIT DROP")
        with conn.cursor().copy("COPY seed_profiles FROM STDIN") as cp:
            for k, st in states.items():
                cp.write_row((k, Jsonb(st)))
        # Seeding assumes no existing profile for these cards (fresh state); an existing one is replaced.
        conn.execute("""INSERT INTO entity_profiles (key_type, key, state) SELECT 'card', key, state FROM seed_profiles
            ON CONFLICT (key_type, key) DO UPDATE SET state = EXCLUDED.state, updated_at = now()""")
    return {"bucket_rows": int(len(agg)), "profiles": len(states), "events": int(len(df))}
