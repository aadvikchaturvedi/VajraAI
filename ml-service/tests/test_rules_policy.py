"""C4: safe rule DSL, three-valued logic, starter ruleset, decision policy cells."""
import math

import pytest

from vajra.policy import Policy
from vajra.rules import UNKNOWN, RuleSet, RuleSyntaxError, compile_expr, evaluate

ALL = {"request", "features", "profile"}


@pytest.mark.parametrize("expr", [
    "__import__('os').system('id')", "amount.__class__", "card_cnt_1h[0]", "(lambda: 1)()",
    "open('/etc/passwd')", "amount if amount else 1", "[x for x in amount]", "secret_var > 1", "amount ** 2",
    "amount; 1", "{'a': 1}",
])
def test_dsl_rejects_code(expr):
    with pytest.raises(RuleSyntaxError):
        compile_expr(expr)


def test_three_valued_logic():
    t = compile_expr("card_cnt_1h >= 3 and amount > 10")
    assert evaluate(t, {"card_cnt_1h": 5, "amount": 20}) is True
    assert evaluate(t, {"card_cnt_1h": 1, "amount": 20}) is False
    assert evaluate(t, {"card_cnt_1h": float("nan"), "amount": 20}) is UNKNOWN
    assert evaluate(t, {"card_cnt_1h": float("nan"), "amount": 5}) is False  # False dominates and
    o = compile_expr("card_cnt_1h >= 3 or amount > 10")
    assert evaluate(o, {"card_cnt_1h": None, "amount": 20}) is True
    assert evaluate(o, {"card_cnt_1h": None, "amount": 5}) is UNKNOWN
    assert evaluate(compile_expr("not card_new_device == 1"), {}) is UNKNOWN
    assert evaluate(compile_expr("amount / card_amt_median > 2"), {"amount": 5, "card_amt_median": 0}) is UNKNOWN


RS = RuleSet.load()
BASE = {"amount": 50.0, "product_type": "W", "card_cnt_1h": 0, "uid_cnt_24h": 0, "card_prior_n": 5,
        "card_amt_median": 40.0, "card_region_changed": 0, "card_new_device": 0, "card_new_email": 0}
CASES = {
    "CARD_VELOCITY_1H": ({"card_cnt_1h": 9}, {"card_cnt_1h": 2}, {"card_cnt_1h": None}),
    "UID_VELOCITY_24H": ({"uid_cnt_24h": 20}, {"uid_cnt_24h": 3}, {"uid_cnt_24h": float("nan")}),
    "AMOUNT_VS_PROFILE_MEDIAN": ({"amount": 400.0}, {"amount": 60.0}, {"card_amt_median": None}),
    "BILLING_REGION_CHANGE": ({"card_region_changed": 1}, {"card_region_changed": 0}, {"card_region_changed": None}),
    "FIRST_SEEN_DEVICE": ({"card_new_device": 1}, {"card_new_device": 0}, {"card_new_device": None}),
    "FIRST_SEEN_EMAIL_DOMAIN": ({"card_new_email": 1}, {"card_new_email": 0}, {"card_new_email": None}),
    "HIGH_RISK_PRODUCT_AMOUNT": ({"product_type": "C", "amount": 400.0}, {"product_type": "W", "amount": 400.0}, {"product_type": None, "amount": 400.0}),
    "VERY_HIGH_AMOUNT": ({"amount": 6000.0}, {"amount": 10.0}, None),
}


def _res(ctx, rid, avail=ALL):
    return next(r for r in RS.run(ctx, avail) if r["rule_id"] == rid)


@pytest.mark.parametrize("rid", list(CASES))
def test_each_rule_positive_negative_unknown(rid):
    pos, neg, unk = CASES[rid]
    assert _res({**BASE, **pos}, rid)["result"] == "HIT"
    assert _res({**BASE, **neg}, rid)["result"] == "NO_HIT"
    if unk is not None:
        assert _res({**BASE, **unk}, rid)["result"] == "UNKNOWN"


def test_missing_input_group_is_unknown_and_disabled_slots_report_reason():
    res = {r["rule_id"]: r for r in RS.run({**BASE, "card_cnt_1h": 50}, {"request"})}
    assert res["CARD_VELOCITY_1H"]["result"] == "UNKNOWN"
    assert res["VERY_HIGH_AMOUNT"]["result"] == "NO_HIT"
    assert res["MERCHANT_RISK"]["result"] == "DISABLED" and res["MERCHANT_RISK"]["reason"] == "NO_DATA_SOURCE"
    assert res["IP_RISK"]["result"] == "DISABLED"


def test_ruleset_rejects_bad_config():
    with pytest.raises(ValueError):
        RuleSet({"version": "x", "rules": [{"id": "a", "expr": "amount > 1", "severity": "HUGE", "reason_code": "R"}]})
    with pytest.raises(RuleSyntaxError):
        RuleSet({"version": "x", "rules": [{"id": "a", "expr": "__import__('os')", "severity": "LOW", "reason_code": "R"}]})


P = Policy.load()
HIT = lambda sev, mode="ACTIVE": {"rule_id": "r", "result": "HIT", "severity": sev, "mode": mode, "reason_code": "R"}


@pytest.mark.parametrize("level,expected", [("LOW", "ALLOW"), ("MEDIUM", "STEP_UP"), ("HIGH", "REVIEW"), ("CRITICAL", "BLOCK")])
def test_policy_risk_levels(level, expected):
    assert P.decide(level, [], None, 10.0)[0] == expected


@pytest.mark.parametrize("level,sev,expected", [
    ("LOW", "LOW", "ALLOW"), ("LOW", "MEDIUM", "STEP_UP"), ("LOW", "HIGH", "REVIEW"),
    ("MEDIUM", "HIGH", "REVIEW"), ("CRITICAL", "LOW", "BLOCK"), ("HIGH", "MEDIUM", "REVIEW")])
def test_policy_rule_escalation(level, sev, expected):
    assert P.decide(level, [HIT(sev)], None, 10.0)[0] == expected


def test_policy_shadow_and_unknown_never_change_action():
    assert P.decide("LOW", [HIT("HIGH", "SHADOW")], None, 10.0)[0] == "ALLOW"
    assert P.decide("LOW", [{**HIT("HIGH"), "result": "UNKNOWN"}], None, 10.0)[0] == "ALLOW"


def test_policy_lists_short_circuit():
    assert P.decide("LOW", [], {"list_type": "BLOCK"}, 1.0) == ("BLOCK", ["LIST_BLOCK"])
    assert P.decide("CRITICAL", [HIT("HIGH")], {"list_type": "ALLOW"}, 1.0) == ("ALLOW", ["LIST_ALLOW"])


@pytest.mark.parametrize("amount,expected", [(50, "ALLOW"), (100, "ALLOW"), (500, "STEP_UP"), (5000, "REVIEW")])
def test_policy_degraded_amount_bands(amount, expected):
    action, reasons = P.decide(None, [], None, amount)
    assert action == expected and reasons == ["DEGRADED_POLICY"]
    assert P.decide(None, [HIT("HIGH")], None, amount)[0] in ("REVIEW",)
