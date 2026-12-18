# Integrating a payment system with Vajra

This guide is for the engineers connecting a card switch, payment gateway or banking app to the Vajra decision API. Your system sends one call per transaction, before it authorises the payment, and acts on the decision it gets back.

## Contents

- [1. Get an API key](#1-get-an-api-key)
- [2. Send a transaction](#2-send-a-transaction)
- [3. Read the decision](#3-read-the-decision)
- [4. Act on it](#4-act-on-it)
- [5. Errors](#5-errors)
- [6. Retries, timeouts and fallbacks](#6-retries-timeouts-and-fallbacks)
- [7. Keys: rotation and revocation](#7-keys-rotation-and-revocation)
- [8. Getting better decisions](#8-getting-better-decisions)

## 1. Get an API key

An administrator creates it in the Vajra console: **Users and API keys → Add a client**, named after your system (for example `card-switch-prod`). The key looks like `vk_xxxxxxxx_…` and is **shown once**. Vajra stores only a keyed hash of it, so store it in your secret manager straight away.

A key can call `POST /api/v1/decisions` and nothing else. It cannot sign in to the console, and console sessions are rejected by the decision API.

New keys take up to 30 seconds to become valid.

## 2. Send a transaction

```http
POST /api/v1/decisions
Host: <vajra-host>:8000
X-API-Key: vk_xxxxxxxx_…
Content-Type: application/json
```

```json
{
  "source_system": "card-switch",
  "transaction_id": "TXN-2026-000123",
  "event_ts": "2026-12-18T10:15:00Z",
  "amount": 4999.00,
  "currency": "INR",
  "channel": "ECOM",
  "card_token": "tok_9f3a1c77e2",
  "billing_region": "560001",
  "email_domain": "gmail.com",
  "device_token": "dev-a-0001",
  "device_type": "mobile"
}
```

### Fields

Required fields are in bold. The body may be at most 1 MB. Any field not listed here is rejected; put extra vendor attributes in `ext`.

| Field | Type | Rules and meaning |
|---|---|---|
| **`source_system`** | string | 1–64 characters, `A-Z a-z 0-9 . _ -`. Which of your systems sent it. |
| **`transaction_id`** | string | 1–128 characters, `A-Z a-z 0-9 . _ : -`. Your unique ID; the idempotency key. |
| **`event_ts`** | string | ISO 8601 **with a timezone**, for example `2026-12-18T10:15:00+05:30`. When the transaction happened. |
| **`amount`** | number | 0 to 1,000,000,000, finite. |
| **`currency`** | string | ISO 4217 code, three capitals (`INR`). |
| **`channel`** | string | `ECOM`, `POS`, `ATM`, `MOBILE`, `OTHER` or `UNKNOWN`. |
| **`card_token`** | string | 8–128 characters, `A-Z a-z 0-9 _ -`. **Your token for the card, never the card number.** The same card must always get the same token; velocity rules and history depend on it. |
| `product_type` | string | ≤ 32 characters. Your product or MCC grouping. |
| `card_attrs` | object | Card attributes such as issuer, network, type. Up to 1,000 keys; values are strings, numbers, booleans or null. |
| `account_token`, `customer_token`, `merchant_token` | string | ≤ 128 characters each. Tokens, not raw identifiers. |
| `merchant_category` | string | ≤ 32 characters. |
| `billing_region` | string | ≤ 64 characters, for example a PIN code. Used by the billing-region-change rule. |
| `distance` | number | Distance between billing and transaction location, if you compute it. |
| `email_domain` | string | ≤ 128 characters. The domain only, not the address. |
| `device_token`, `device_type` | string | Device fingerprint token and type (`mobile`, `desktop`). Used by the first-seen-device rule. |
| `ext` | object | Extra attributes from your own or third-party systems, same limits as `card_attrs`. |

Do not send card numbers, names, phone numbers, email addresses or other personal data. Vajra needs stable tokens, not the underlying values.

## 3. Read the decision

A real response from the local system:

```json
{
  "decision_id": "09d6643d-1f5d-4ca8-90e7-a9cbc0ab1fad",
  "source_system": "card-switch",
  "transaction_id": "DOC-EXAMPLE-1",
  "decision": "STEP_UP",
  "score": 0.178648,
  "risk_level": "MEDIUM",
  "reason_codes": ["VENDOR_SIGNALS", "LOCATION_RISK", "AMOUNT_PATTERN", "TIME_PATTERN"],
  "customer_reason_code": "Transaction risk signals",
  "step_up_hint": "OTP",
  "model_version": "lgbm-full-20261217110858",
  "ruleset_version": "rules-2026.12.17-1@69a146c48e74",
  "policy_version": "policy-2026.12.17-1@c166c77f957f",
  "reason_catalogue_version": "reasons-2026.12.17-1@89b25186c061",
  "degraded": false,
  "degraded_reason": null,
  "explanation_status": "COMPUTED",
  "rule_hits": [
    { "rule_id": "BILLING_REGION_CHANGE", "result": "UNKNOWN", "mode": "ACTIVE" },
    { "rule_id": "HIGH_RISK_PRODUCT_AMOUNT", "result": "UNKNOWN", "mode": "ACTIVE" }
  ],
  "list_hit": null,
  "time_basis": "absolute",
  "persisted": true
}
```

| Field | Meaning |
|---|---|
| `decision` | `ALLOW`, `STEP_UP`, `REVIEW` or `BLOCK`. The only field you must act on. |
| `score` | Calibrated probability of fraud, 0–1. `null` when the model was skipped. |
| `risk_level` | `LOW`, `MEDIUM`, `HIGH` or `CRITICAL`, from the model's cut-offs. |
| `reason_codes` | Internal reasons, most important first. For your fraud staff, **not for customers**. |
| `customer_reason_code` | The only text that is safe to show a customer. |
| `step_up_hint` | The suggested challenge when the decision is `STEP_UP` (currently `OTP`). |
| `*_version` | Exactly which model, rules, policy and reason texts produced the decision. Keep them with your transaction record for disputes. |
| `degraded`, `degraded_reason` | `true` when the model was skipped, for example `MODEL_SKIPPED` when time ran short or no model is loaded. The decision is still valid; see below. |
| `explanation_status` | `COMPUTED`, or `NOT_COMPUTED` when the explanation was skipped. |
| `rule_hits` | Rules that fired (`HIT`) or could not be evaluated because data was missing (`UNKNOWN`). `UNKNOWN` never changes the decision. `SHADOW` rules are reported but never decide. |
| `list_hit` | Set when an allow-list or block-list entry decided the transaction. |
| `persisted` | `true` once the decision, the feature update and any alert are stored. |

### How the decision is made

1. **Lists first.** Lists hold cards, identities (card + billing region + email domain), email domains or devices. A block-list match returns `BLOCK`; an allow-list match returns `ALLOW`.
2. **Model.** The risk level maps to a base action: LOW → ALLOW, MEDIUM → STEP_UP, HIGH → REVIEW, CRITICAL → BLOCK.
3. **Rules escalate.** An active rule that fires can raise the action (never lower it).
4. **Degraded mode.** If the model is skipped, the base action comes from the amount: ≤ 100 → ALLOW, ≤ 1,000 → STEP_UP, otherwise REVIEW. These bands are in `config/policy.yaml` and are not currency-aware; set them for your currency before going live.

REVIEW and BLOCK decisions create an alert for an analyst.

## 4. Act on it

| Decision | What your system does |
|---|---|
| `ALLOW` | Authorise. |
| `STEP_UP` | Challenge the customer (OTP, biometric or in-app confirmation). Authorise only if it passes. |
| `REVIEW` | Your policy: hold for an analyst, or authorise and let the analyst follow up. An alert is raised either way. |
| `BLOCK` | Decline. Show `customer_reason_code`. |

Vajra does not run the payment, the challenge or the decline. It returns the decision; your system executes it.

## 5. Errors

Errors share one shape:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "body is not a valid canonical event", "fields": ["amount", "currency"] } }
```

| HTTP | `code` | Meaning | What to do |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | The body is not a valid event. `fields` lists every problem field, including unknown ones. | Fix the payload. Do not retry unchanged. |
| 401 | `UNAUTHENTICATED` | Missing, invalid or revoked key. | Check the key. |
| 403 | `FORBIDDEN` | The key lacks the `decisions:write` scope. | Ask an admin. |
| 409 | `IDEMPOTENCY_CONFLICT` | This `transaction_id` was already decided with a **different** body. | A bug on your side: IDs must be unique per transaction. |
| 409 | `IN_PROGRESS` | The same transaction is being decided by another request right now. | Retry after a short wait; you will get the stored decision. |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 1 MB. | Trim `card_attrs` / `ext`. |
| 500 | `INTERNAL` | Unexpected server error. No stack trace is returned. | Retry, then fall back. |

## 6. Retries, timeouts and fallbacks

- **Retries are safe.** Sending the same `transaction_id` with the same body returns the same stored decision, even after a timeout on your side. Retry on network errors, 409 `IN_PROGRESS` and 5xx.
- **Time budget.** The service aims to answer within 50 ms of receiving the request; measured server p95 is about 33 ms at 50 requests/s. Set your client timeout to cover network time too, for example 150–250 ms.
- **When Vajra does not answer,** your system needs its own fallback rule, for example approve below an amount and decline or challenge above it. Which way to fail is a bank policy decision.
- **Degraded answers are real answers.** Act on `decision` as usual; you may want to log `degraded` for monitoring.

## 7. Keys: rotation and revocation

- **Rotate key** in the console issues a new key while the current one keeps working, so you can deploy the new key without downtime. A client has at most two live keys; the next rotation retires the older one.
- **Revoke** disables the client and all its keys within about 30 seconds.
- Every key action is recorded in the audit trail.

## 8. Getting better decisions

The model and rules can only use what you send.

- Send `card_attrs`, `device_token`, `email_domain` and `billing_region` whenever you have them. Missing fields make rules return `UNKNOWN` and weaken the score.
- Keep tokens stable over time. A card whose token changes looks like a new card every time.
- The current model was trained on the public IEEE-CIS dataset. Tested on bank-shaped rupee transactions it over-flags ordinary payments, and on an independent dataset it was no better than chance. **Before going live, the model must be trained on your own labelled history**, then run in shadow mode against live traffic. See [MODELS.md](MODELS.md#using-vajra-with-a-banks-own-data).
