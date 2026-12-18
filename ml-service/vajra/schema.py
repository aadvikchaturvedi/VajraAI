"""Canonical event schema (P1-DATA-5). Bank-agnostic; the decision API accepts only this."""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator

CHANNELS = ("UNKNOWN", "ECOM", "POS", "ATM", "MOBILE", "OTHER")
Scalar = Union[str, float, int, bool, None]


class CanonicalEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source_system: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")
    transaction_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:-]+$")
    event_ts: datetime
    amount: float = Field(ge=0, le=1e9)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    channel: Literal[CHANNELS]  # type: ignore[valid-type]
    product_type: Optional[str] = Field(default=None, max_length=32)
    card_token: str = Field(min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    card_attrs: Optional[dict[str, Scalar]] = None
    account_token: Optional[str] = Field(default=None, max_length=128)
    customer_token: Optional[str] = Field(default=None, max_length=128)
    merchant_token: Optional[str] = Field(default=None, max_length=128)
    merchant_category: Optional[str] = Field(default=None, max_length=32)
    billing_region: Optional[str] = Field(default=None, max_length=64)
    distance: Optional[float] = None
    email_domain: Optional[str] = Field(default=None, max_length=128)
    device_token: Optional[str] = Field(default=None, max_length=128)
    device_type: Optional[str] = Field(default=None, max_length=32)
    ext: Optional[dict[str, Scalar]] = None

    @field_validator("event_ts")
    @classmethod
    def _utc(cls, v: datetime) -> datetime:
        if v.tzinfo is None:
            raise ValueError("event_ts must include a timezone")
        return v.astimezone(timezone.utc)

    @field_validator("amount", "distance")
    @classmethod
    def _finite(cls, v):
        if v is not None and not math.isfinite(v):
            raise ValueError("must be finite")
        return v

    @field_validator("card_attrs", "ext")
    @classmethod
    def _bounded(cls, v):
        if v is not None:
            if len(v) > 1000:
                raise ValueError("too many keys")
            for k, x in v.items():
                if len(k) > 64:
                    raise ValueError("key too long")
                if isinstance(x, str) and len(x) > 256:
                    raise ValueError("value too long")
                if isinstance(x, float) and not math.isfinite(x):
                    raise ValueError("non-finite value")
        return v


def event_to_flat(ev: dict) -> dict:
    """Canonical event (dict, as from model_dump) -> flat row used by vajra.features.

    Flat naming: canonical fields keep their names; card_attrs.<k> -> ca_<k>; ext.<k> -> x_<k>;
    event_ts -> epoch seconds (float)."""
    ts = ev["event_ts"]
    if isinstance(ts, str):
        ts = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    flat = {k: v for k, v in ev.items() if k not in ("card_attrs", "ext", "event_ts")}
    flat["event_ts"] = ts.timestamp()
    for k, v in (ev.get("card_attrs") or {}).items():
        flat[f"ca_{k}"] = v
    for k, v in (ev.get("ext") or {}).items():
        flat[f"x_{k}"] = v
    return flat
