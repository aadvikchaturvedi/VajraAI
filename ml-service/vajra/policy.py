"""Decision policy (P1-DEC-2, simplified for core): lists -> risk level / degraded table ->
rule-severity escalation."""
from __future__ import annotations

from typing import Optional

from .config import load_yaml

ACTIONS = ["ALLOW", "STEP_UP", "REVIEW", "BLOCK"]
_RANK = {a: i for i, a in enumerate(ACTIONS)}


def max_action(*acts: str) -> str:
    return max(acts, key=lambda a: _RANK[a])


class Policy:
    def __init__(self, cfg: dict, sha: str = "inline"):
        self.version = f"{cfg['version']}@{sha}"
        self.risk_action = cfg["risk_action"]
        self.severity_floor = cfg["severity_floor"]
        self.bands = cfg["degraded"]["amount_bands"]
        self.step_up_hint = cfg.get("step_up_hint", "OTP")
        self.alert_on = set(cfg.get("alert_on", ["REVIEW", "BLOCK"]))
        for a in list(self.risk_action.values()) + list(self.severity_floor.values()) + [b["action"] for b in self.bands]:
            if a not in _RANK:
                raise ValueError(f"unknown action {a}")

    @classmethod
    def load(cls) -> "Policy":
        cfg, sha = load_yaml("policy.yaml")
        return cls(cfg, sha)

    def degraded_action(self, amount: float) -> str:
        for b in self.bands:
            if b["max"] is None or amount <= b["max"]:
                return b["action"]
        return "REVIEW"

    def decide(self, risk_level: Optional[str], rule_results: list[dict], list_hit: Optional[dict], amount: float) -> tuple[str, list[str]]:
        """Returns (action, policy reason codes). risk_level None = model skipped (degraded)."""
        if list_hit:
            return ("BLOCK", ["LIST_BLOCK"]) if list_hit["list_type"] == "BLOCK" else ("ALLOW", ["LIST_ALLOW"])
        reasons: list[str] = []
        if risk_level is None:
            action = self.degraded_action(amount)
            reasons.append("DEGRADED_POLICY")
        else:
            action = self.risk_action[risk_level]
        for r in rule_results:
            if r["mode"] == "ACTIVE" and r["result"] == "HIT":
                floor = self.severity_floor[r["severity"]]
                if _RANK[floor] > _RANK[action]:
                    action = floor
        return action, reasons
