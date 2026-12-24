#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:3000}"
BASE_URL="${BASE_URL%/}"

echo "[smoke] Checking GET ${BASE_URL}/api/health ..."
HEADERS="$(curl -fsSI "${BASE_URL}/api/health")"
echo "$HEADERS" | grep -qi "^x-frame-options: DENY" || { echo "FAIL: Missing X-Frame-Options: DENY"; exit 1; }
echo "$HEADERS" | grep -qi "^x-content-type-options: nosniff" || { echo "FAIL: Missing X-Content-Type-Options: nosniff"; exit 1; }
echo "$HEADERS" | grep -qi "^content-security-policy:" || { echo "FAIL: Missing Content-Security-Policy"; exit 1; }
if echo "$HEADERS" | grep -qi "^x-powered-by:"; then echo "FAIL: X-Powered-By exposed"; exit 1; fi

BODY="$(curl -fsS "${BASE_URL}/api/health")"
echo "$BODY" | grep -q '"status":"ok"' || { echo "FAIL: Unexpected health payload: $BODY"; exit 1; }

echo "[smoke] Checking GET ${BASE_URL}/api/health/ready ..."
curl -fsS "${BASE_URL}/api/health/ready" | grep -q '"ready":true' || { echo "FAIL: Readiness check failed"; exit 1; }

echo "[smoke] Checking unauthenticated GET ${BASE_URL}/api/ops/diagnostics returns 401 ..."
CODE="$(curl -s -o /dev/null -w '%{http_code}' "${BASE_URL}/api/ops/diagnostics")"
[ "$CODE" = "401" ] || { echo "FAIL: Expected 401 for /api/ops/diagnostics, got $CODE"; exit 1; }

echo "[smoke] PASS: Health, readiness, security headers, and auth guard verified against ${BASE_URL}"
