"""Rule engine (P1-RULE-1). Safe expression DSL parsed with `ast` against a whitelist (no eval,
no calls, no attribute access, no subscripts). Three-valued logic: a missing input makes the
rule UNKNOWN, never False. Same engine online and in batch."""
from __future__ import annotations

import ast
import math
import operator
from dataclasses import dataclass
from typing import Any, Mapping, Optional

from .config import load_yaml
from .features import STATE_FEATURES

REQUEST_FIELDS = ["amount", "currency", "channel", "product_type", "billing_region", "distance",
                  "email_domain", "device_type", "merchant_category"]
INPUT_GROUPS = ("request", "features", "profile", "enrichment")
KNOWN_NAMES = set(REQUEST_FIELDS) | set(STATE_FEATURES)


class Unknown:
    _inst = None

    def __new__(cls):
        if cls._inst is None:
            cls._inst = super().__new__(cls)
        return cls._inst

    def __repr__(self):
        return "UNKNOWN"


UNKNOWN = Unknown()

_CMP = {ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt, ast.LtE: operator.le,
        ast.Gt: operator.gt, ast.GtE: operator.ge}
_BIN = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


class RuleSyntaxError(ValueError):
    pass


def _check(node: ast.AST, allowed_names: set[str]) -> None:
    if isinstance(node, ast.Expression):
        return _check(node.body, allowed_names)
    if isinstance(node, ast.BoolOp) and isinstance(node.op, (ast.And, ast.Or)):
        for v in node.values:
            _check(v, allowed_names)
        return
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.Not, ast.USub)):
        return _check(node.operand, allowed_names)
    if isinstance(node, ast.Compare) and all(type(o) in _CMP for o in node.ops):
        _check(node.left, allowed_names)
        for c in node.comparators:
            _check(c, allowed_names)
        return
    if isinstance(node, ast.BinOp) and type(node.op) in _BIN:
        _check(node.left, allowed_names)
        _check(node.right, allowed_names)
        return
    if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
        if node.id not in allowed_names:
            raise RuleSyntaxError(f"unknown name {node.id!r}")
        return
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float, str, bool)):
        return
    raise RuleSyntaxError(f"disallowed syntax: {type(node).__name__}")


def compile_expr(expr: str, allowed_names: Optional[set[str]] = None) -> ast.Expression:
    if not isinstance(expr, str) or len(expr) > 500:
        raise RuleSyntaxError("expression must be a string of <= 500 chars")
    try:
        tree = ast.parse(expr, mode="eval")
    except SyntaxError as e:
        raise RuleSyntaxError(str(e)) from None
    _check(tree, allowed_names if allowed_names is not None else KNOWN_NAMES | {n for n in _names(tree) if n.startswith("enr_")})
    return tree


def _names(tree) -> set[str]:
    return {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}


def _missing(v) -> bool:
    return v is None or v is UNKNOWN or (isinstance(v, float) and math.isnan(v))


def _eval(node, ctx: Mapping[str, Any]):
    if isinstance(node, ast.Expression):
        return _eval(node.body, ctx)
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name):
        v = ctx.get(node.id)
        return UNKNOWN if _missing(v) else v
    if isinstance(node, ast.UnaryOp):
        v = _eval(node.operand, ctx)
        if v is UNKNOWN:
            return UNKNOWN
        return (not v) if isinstance(node.op, ast.Not) else -v
    if isinstance(node, ast.BinOp):
        a, b = _eval(node.left, ctx), _eval(node.right, ctx)
        if a is UNKNOWN or b is UNKNOWN:
            return UNKNOWN
        try:
            return _BIN[type(node.op)](a, b)
        except (ZeroDivisionError, TypeError):
            return UNKNOWN
    if isinstance(node, ast.Compare):
        left = _eval(node.left, ctx)
        result: Any = True
        for op, comp in zip(node.ops, node.comparators):
            right = _eval(comp, ctx)
            if left is UNKNOWN or right is UNKNOWN:
                result = UNKNOWN if result is not False else False
            else:
                try:
                    ok = _CMP[type(op)](left, right)
                except TypeError:
                    ok = UNKNOWN
                if ok is UNKNOWN:
                    result = UNKNOWN if result is not False else False
                elif not ok:
                    result = False
            left = right
        return result
    if isinstance(node, ast.BoolOp):
        vals = [_eval(v, ctx) for v in node.values]
        if isinstance(node.op, ast.And):
            if any(v is not UNKNOWN and not v for v in vals):
                return False
            return UNKNOWN if any(v is UNKNOWN for v in vals) else True
        if any(v is not UNKNOWN and bool(v) for v in vals):
            return True
        return UNKNOWN if any(v is UNKNOWN for v in vals) else False
    raise RuleSyntaxError(type(node).__name__)


def evaluate(tree: ast.Expression, ctx: Mapping[str, Any]):
    """Returns True / False / UNKNOWN."""
    v = _eval(tree, ctx)
    return v if v is UNKNOWN else bool(v)


@dataclass
class Rule:
    id: str
    expr: str
    tree: ast.Expression
    requires: list[str]
    severity: str
    reason_code: str
    mode: str  # ACTIVE | SHADOW | DISABLED
    disabled_reason: Optional[str] = None


class RuleSet:
    def __init__(self, cfg: dict, sha: str = "inline"):
        self.version = f"{cfg['version']}@{sha}"
        self.rules: list[Rule] = []
        seen = set()
        for r in cfg["rules"]:
            if r["id"] in seen:
                raise ValueError(f"duplicate rule id {r['id']}")
            seen.add(r["id"])
            for g in r.get("requires", []):
                if g not in INPUT_GROUPS:
                    raise ValueError(f"rule {r['id']}: unknown requires group {g}")
            if r["severity"] not in ("LOW", "MEDIUM", "HIGH"):
                raise ValueError(f"rule {r['id']}: bad severity")
            mode = r.get("mode", "ACTIVE")
            if mode not in ("ACTIVE", "SHADOW", "DISABLED"):
                raise ValueError(f"rule {r['id']}: bad mode")
            self.rules.append(Rule(r["id"], r["expr"], compile_expr(r["expr"]), list(r.get("requires", [])),
                                   r["severity"], r["reason_code"], mode, r.get("disabled_reason")))

    @classmethod
    def load(cls) -> "RuleSet":
        cfg, sha = load_yaml("rules.yaml")
        return cls(cfg, sha)

    def run(self, ctx: Mapping[str, Any], available: set[str]) -> list[dict]:
        """available: input groups present for this event (enrichment absent in Phase 1)."""
        out = []
        for r in self.rules:
            if r.mode == "DISABLED":
                out.append({"rule_id": r.id, "result": "DISABLED", "reason": r.disabled_reason, "mode": r.mode,
                            "severity": r.severity, "reason_code": r.reason_code})
                continue
            if any(g not in available for g in r.requires):
                res = "UNKNOWN"
            else:
                v = evaluate(r.tree, ctx)
                res = "UNKNOWN" if v is UNKNOWN else ("HIT" if v else "NO_HIT")
            out.append({"rule_id": r.id, "result": res, "mode": r.mode, "severity": r.severity, "reason_code": r.reason_code})
        return out
