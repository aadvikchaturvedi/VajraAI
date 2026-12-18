#!/usr/bin/env bash
# Decision API load test (CORE_SCOPE C4) on the honest holdout, per ARCH R3-03:
#   fresh stack -> register the full-data champion -> seed online state ONLY with events before
#   the holdout start -> replay holdout events (event-time order) through POST /decisions at a
#   fixed open-loop rate -> report p50/p95/p99.
# WARNING: wipes the compose database (docker compose down -v) so no holdout/test event is in the
# online state before replay. Usage: scripts/loadtest.sh [rate_rps] [events]
set -euo pipefail
cd "$(dirname "$0")/.."
RATE=${1:-50}; N=${2:-6000}
set -a; . ./.env; set +a
MODEL_DIR=$(ls -d artifacts/models/lgbm-full-* | sort | tail -1)
[ -n "$MODEL_DIR" ] || { echo "train the full model first (see README)"; exit 1; }
mkdir -p data/ieee docs/reports
docker compose down -v
docker compose up -d postgres migrate platform-api decision-service batch-worker
until curl -fs localhost:3000/health >/dev/null 2>&1 && curl -fs localhost:8000/health >/dev/null 2>&1; do sleep 2; done
docker compose stop batch-worker >/dev/null  # no concurrent batch job in this run
# full-file seed/replay run from the host venv (the 650 MB CSV does not fit comfortably in the Docker VM)
export DATABASE_URL="postgresql://vajra:${POSTGRES_PASSWORD}@localhost:5433/vajra"
(cd ml-service && .venv/bin/python -m vajra.cli register --dir "../$MODEL_DIR" --champion)
(cd ml-service && .venv/bin/python -m vajra.cli seed-online --tx ../ieee-fraud-detection/train_transaction.csv \
   --identity ../ieee-fraud-detection/train_identity.csv --model-dir "../$MODEL_DIR")
TOKEN=$(curl -fs -X POST localhost:3000/api/v1/auth/login -H 'content-type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
KEY=$(curl -fs -X POST localhost:3000/api/v1/api-clients -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"loadtest"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["api_key"])')
until [ "$(curl -s localhost:8000/ready)" = '{"status":"ready"}' ] && \
      [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST localhost:8000/api/v1/decisions -H "X-API-Key: $KEY" -H 'content-type: application/json' -d '{}')" = 400 ]; do sleep 2; done
(cd ml-service && .venv/bin/python -m vajra.cli replay --tx ../ieee-fraud-detection/train_transaction.csv \
   --identity ../ieee-fraud-detection/train_identity.csv --model-dir "../$MODEL_DIR" --limit "$N" --rate "$RATE" \
   --concurrency 64 --url http://localhost:8000 --api-key "$KEY" --out "../artifacts/loadtest_${RATE}rps.json")
