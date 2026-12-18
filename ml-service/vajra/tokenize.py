"""Keyed HMAC-SHA256 tokenisation of direct identifiers at the boundary (ingest / adapter)."""
from __future__ import annotations

import hashlib
import hmac


class Tokenizer:
    def __init__(self, key: str):
        if not key or len(key) < 32:
            raise ValueError("TOKEN_KEY must be at least 32 characters")
        self._key = key.encode()

    def token(self, field: str, value) -> str | None:
        if value is None or value == "":
            return None
        msg = f"{field}\x1f{value}".encode()
        return hmac.new(self._key, msg, hashlib.sha256).hexdigest()[:32]
