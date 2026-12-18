"""Config locations, shared enum contract and YAML loaders."""
from __future__ import annotations

import hashlib
import json
import os
from functools import lru_cache
from pathlib import Path

import yaml

_HERE = Path(__file__).resolve().parent


def _first_existing(*cands: Path) -> Path:
    for c in cands:
        if c.exists():
            return c
    return cands[0]


CONFIG_DIR = Path(os.environ.get("VAJRA_CONFIG_DIR") or _first_existing(_HERE.parent.parent / "config", Path("/app/config")))
CONTRACTS_DIR = Path(os.environ.get("VAJRA_CONTRACTS_DIR") or _first_existing(_HERE.parent.parent / "contracts", Path("/app/contracts")))


@lru_cache(maxsize=None)
def enums() -> dict[str, list[str]]:
    return json.loads((CONTRACTS_DIR / "enums.json").read_text())


def load_yaml(name: str) -> tuple[dict, str]:
    """Return (parsed yaml, content sha256 short) for a config file."""
    raw = (CONFIG_DIR / name).read_bytes()
    return yaml.safe_load(raw), hashlib.sha256(raw).hexdigest()[:12]


def require_env(*names: str) -> dict[str, str]:
    """Startup config validation: exit non-zero naming the first missing item."""
    out = {}
    for n in names:
        v = os.environ.get(n)
        if not v:
            raise SystemExit(f"FATAL: required config {n} is missing")
        if n in ("API_KEY_PEPPER", "TOKEN_KEY") and len(v) < 32:
            raise SystemExit(f"FATAL: {n} must be at least 32 characters")
        out[n] = v
    return out
