"""Postgres helpers (psycopg 3). Python never runs DDL; the schema comes from server/migrations."""
from __future__ import annotations

import json
import os
from typing import Optional

import psycopg
from psycopg.types.json import Jsonb

from .model import ModelBundle, sha256_text


def connect(url: Optional[str] = None, **kw) -> psycopg.Connection:
    return psycopg.connect(url or os.environ["DATABASE_URL"], **kw)


def audit(conn: psycopg.Connection, actor: str, action: str, target: Optional[str], details: dict) -> None:
    conn.execute("INSERT INTO audit_log (actor, action, target, details) VALUES (%s, %s, %s, %s)",
                 (actor, action, target, Jsonb(details)))


def register_model(conn: psycopg.Connection, model_dir: str, champion: bool = False, actor: str = "system:cli") -> int:
    from pathlib import Path
    d = Path(model_dir)
    text = (d / "model.txt").read_text()
    meta = json.loads((d / "metadata.json").read_text())
    ev = json.loads((d / "evaluation.json").read_text())
    ModelBundle(text, meta)  # verifies sha256 and loadability before registering
    with conn.transaction():
        row = conn.execute("SELECT id FROM models WHERE version = %s", (meta["version"],)).fetchone()
        if row:
            mid = row[0]
        else:
            mid = conn.execute(
                "INSERT INTO models (version, variant, model_text, model_sha256, metadata, evaluation, trained_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id",
                (meta["version"], meta["variant"], text, sha256_text(text), Jsonb(meta), Jsonb(ev), meta.get("trained_at"))).fetchone()[0]
            audit(conn, actor, "model.registered", f"model:{mid}", {"version": meta["version"], "variant": meta["variant"]})
        if champion:
            conn.execute("UPDATE models SET is_champion = false WHERE is_champion AND id <> %s", (mid,))
            conn.execute("UPDATE models SET is_champion = true WHERE id = %s", (mid,))
            audit(conn, actor, "model.champion_set", f"model:{mid}", {"version": meta["version"]})
    return mid


def load_model(conn: psycopg.Connection, model_id: Optional[int] = None) -> Optional[tuple[int, ModelBundle]]:
    if model_id is None:
        row = conn.execute("SELECT id, model_text, metadata, model_sha256 FROM models WHERE is_champion").fetchone()
    else:
        row = conn.execute("SELECT id, model_text, metadata, model_sha256 FROM models WHERE id = %s", (model_id,)).fetchone()
    if not row:
        return None
    return row[0], ModelBundle(row[1], row[2], expected_sha256=row[3])
