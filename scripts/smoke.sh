#!/usr/bin/env bash
# VajraAI core smoke test (CORE_SCOPE C8):
#   compose up -> ingest a 10K IEEE sample -> load (or train) the model -> score ->
#   POST /decisions -> every analytics endpoint returns data -> audit chain verifies.
# Usage: scripts/smoke.sh            (from the repo root; needs docker + the IEEE CSVs)
set -euo pipefail
cd "$(dirname "$0")/.."
API=http://localhost:3000/api/v1
DEC=http://localhost:8000
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
step() { echo; echo "== $*"; }
need() { command -v "$1" >/dev/null || fail "missing tool: $1"; }
need docker; need curl; need python3
[ -f ieee-fraud-detection/train_transaction.csv ] || fail "IEEE data missing in ieee-fraud-detection/"

step "env"
if [ ! -f .env ]; then
  cp .env.example .env
  r() { python3 -c 'import secrets;print(secrets.token_hex(24))'; }
  python3 - "$(r)" "$(r)" "$(r)" "$(r)" <<'PY'
import sys, re
pw, jwt, pep, tok = sys.argv[1:]
s = open('.env').read()
for k, v in (("POSTGRES_PASSWORD", "pg" + pw[:20]), ("JWT_SECRET", jwt), ("API_KEY_PEPPER", pep), ("TOKEN_KEY", tok), ("ADMIN_PASSWORD", "Adm1n-" + pw[:16])):
    s = re.sub(rf"^{k}=.*$", f"{k}={v}", s, flags=re.M)
open('.env', 'w').write(s)
PY
  echo "generated .env with random secrets"
fi
set -a; . ./.env; set +a
mkdir -p data/samples data/ieee artifacts/models

step "compose up"
docker compose up -d --build postgres migrate platform-api decision-service batch-worker
for i in $(seq 1 60); do
  curl -fs localhost:3000/health >/dev/null 2>&1 && curl -fs $DEC/health >/dev/null 2>&1 && break
  sleep 2; [ "$i" = 60 ] && fail "services did not become healthy"
done
echo "platform-api and decision-service healthy"

j() { python3 -c "import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1], {}, {'d': d}))" "$1"; }

step "login as seeded admin"
TOKEN=$(curl -fs -X POST $API/auth/login -H 'content-type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | j "d['token']") || fail "admin login"
AUTH="Authorization: Bearer $TOKEN"

step "10K IEEE sample"
if [ ! -f data/samples/smoke_transaction.csv ]; then
  docker compose run --rm -T -v "$PWD/data:/data/out" batch-worker python -m vajra.cli make-sample \
    --tx /data/in/ieee/train_transaction.csv --identity /data/in/ieee/train_identity.csv --rows 10000 \
    --out /data/out/samples --tx-name smoke_transaction.csv --id-name smoke_identity.csv
fi
wc -l data/samples/smoke_transaction.csv

step "model: load trained champion, or train on the sample"
MODEL_DIR=$(ls -d artifacts/models/lgbm-full-* 2>/dev/null | sort | tail -1 || true)
if [ -z "$MODEL_DIR" ]; then
  echo "no trained model in artifacts/models; training a canonical model on the 10K sample (demo quality only)"
  docker compose run --rm -T batch-worker python -m vajra.cli train --tx /data/in/samples/smoke_transaction.csv \
    --identity /data/in/samples/smoke_identity.csv --variants canonical --out /artifacts/models --max-rounds 300
  MODEL_DIR=$(ls -d artifacts/models/lgbm-canonical-* | sort | tail -1)
fi
echo "using $MODEL_DIR"
docker compose run --rm -T batch-worker python -m vajra.cli register --dir "/artifacts/models/$(basename "$MODEL_DIR")" --champion

wait_job() {
  for i in $(seq 1 300); do
    S=$(curl -fs "$API/jobs/$1" -H "$AUTH" | j "d['status']")
    case "$S" in SUCCEEDED) return 0;; FAILED|CANCELLED) curl -fs "$API/jobs/$1" -H "$AUTH"; fail "job $1 $S";; esac
    sleep 2
  done; fail "job $1 timed out"
}

step "INGEST job"
JOB=$(curl -fs -X POST $API/jobs -H "$AUTH" -H 'content-type: application/json' -d \
  '{"type":"INGEST","params":{"dataset_name":"smoke-10k","transaction_file":"samples/smoke_transaction.csv","identity_file":"samples/smoke_identity.csv","force":true}}' | j "d['id']")
wait_job "$JOB"
DS=$(curl -fs "$API/jobs/$JOB" -H "$AUTH" | j "d['result']['dataset_id']")
echo "dataset $DS: $(curl -fs "$API/jobs/$JOB" -H "$AUTH" | j "d['result']")"

step "SCORE job"
JOB=$(curl -fs -X POST $API/jobs -H "$AUTH" -H 'content-type: application/json' -d "{\"type\":\"SCORE\",\"params\":{\"dataset_id\":$DS}}" | j "d['id']")
wait_job "$JOB"
echo "$(curl -fs "$API/jobs/$JOB" -H "$AUTH" | j "d['result']")"

step "API client + decision-service"
KEY=$(curl -fs -X POST $API/api-clients -H "$AUTH" -H 'content-type: application/json' -d "{\"name\":\"smoke-$(date +%s)\"}" | j "d['api_key']")
EVENT='{"source_system":"smoke","transaction_id":"smoke-'$(date +%s%N)'","event_ts":"2018-03-01T12:00:00Z","amount":129.5,"currency":"XXX","channel":"UNKNOWN","product_type":"W","card_token":"smokecard000001","billing_region":"315:87","email_domain":"gmail.com","device_type":"desktop"}'
for i in $(seq 1 40); do  # decision-service refreshes keys + champion every 30 s
  CODE=$(curl -s -o /tmp/vajra_smoke_dec.json -w '%{http_code}' -X POST $DEC/api/v1/decisions -H "X-API-Key: $KEY" -H 'content-type: application/json' -d "$EVENT")
  READY=$(curl -s $DEC/ready | j "d['status']")
  [ "$CODE" = 200 ] && [ "$READY" = ready ] && break
  sleep 2; [ "$i" = 40 ] && fail "decision-service not ready (http $CODE, ready=$READY)"
done
cat /tmp/vajra_smoke_dec.json; echo
python3 - <<'PY' || fail "decision response"
import json; b = json.load(open('/tmp/vajra_smoke_dec.json'))
assert b["persisted"] is True and b["decision"] in ("ALLOW","STEP_UP","REVIEW","BLOCK"), b
for k in ("score","risk_level","reason_codes","model_version","ruleset_version","policy_version","degraded"): assert k in b, k
PY
R2=$(curl -fs -X POST $DEC/api/v1/decisions -H "X-API-Key: $KEY" -H 'content-type: application/json' -d "$EVENT")
echo "$R2" | python3 -c "import sys,json; assert json.load(sys.stdin)==json.load(open('/tmp/vajra_smoke_dec.json'))" || fail "idempotent replay differs"
echo "idempotent replay: identical response"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST $DEC/api/v1/decisions -H "$AUTH" -H 'content-type: application/json' -d "$EVENT")" = 401 ] || fail "human JWT accepted by decision-service"
echo "human JWT on decision-service: 401"

step "replay 300 sample events through POST /decisions"
docker compose run --rm -T batch-worker python -m vajra.cli replay --tx /data/in/samples/smoke_transaction.csv \
  --identity /data/in/samples/smoke_identity.csv --before-ts 0 --limit 300 --rate 50 \
  --url http://decision-service:8000 --api-key "$KEY" | tail -25

step "analytics endpoints return data"
check() {
  OUT=$(curl -fs "$API$1" -H "$AUTH") || fail "GET $1"
  echo "$OUT" | python3 -c "
import sys, json; d = json.load(sys.stdin); p = sys.argv[1]
ok = (d.get('volume', 0) > 0) or (d.get('total', 0) > 0) or bool(d.get('items')) or bool(d.get('evaluation')) or bool(d.get('active')) or bool(d.get('shadow'))
assert ok, (p, str(d)[:300]); print('ok  ', p)" "$1" || fail "no data from $1"
}
for SRC in "source=dataset&dataset_id=$DS" "source=live"; do
  check "/analytics/overview?$SRC"
  check "/analytics/risk-distribution?$SRC"
  check "/analytics/score-histogram?$SRC"
  check "/analytics/timeseries?$SRC&interval=day"
  check "/analytics/breakdown?$SRC&dimension=product_type"
  check "/analytics/top-entities?$SRC&entity=card"
  check "/analytics/rule-hits?$SRC"
done
check "/models/champion/evaluation"
check "/decisions?limit=5"
check "/predictions?dataset_id=$DS&sort=score&limit=5"
check "/alerts?limit=5"
DID=$(curl -fs "$API/decisions?limit=1" -H "$AUTH" | j "d['items'][0]['id']")
curl -fs "$API/decisions/$DID" -H "$AUTH" | j "d['reason_codes']" >/dev/null || fail "decision detail"
echo "ok   /decisions/$DID"

step "audit chain"
V=$(curl -fs "$API/audit/verify" -H "$AUTH")
echo "$V"
echo "$V" | j "d['ok']" | grep -q True || fail "audit chain broken"

echo; echo "SMOKE PASS"
