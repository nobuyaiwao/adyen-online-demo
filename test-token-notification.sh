#!/bin/sh
# Manual test for the Apple Pay token notification demo endpoints.
#
# Usage:
#   ./test-token-notification.sh                                      # against http://localhost:3000
#   BASE_URL=https://your-app.herokuapp.com ./test-token-notification.sh
#   REF=my-ref ./test-token-notification.sh                           # custom correlation ref

set -eu

BASE_URL="${BASE_URL:-http://localhost:3000}"
REF="${REF:-manual-test-$(date +%s)}"

echo "==> POST fake token notification to $BASE_URL (ref=$REF)"
curl -sS -X POST "$BASE_URL/api/applepay/token-notification?ref=$REF" \
  -H "Content-Type: application/json" \
  -d '{"eventId":"manual-test-event"}'
echo
echo

echo "==> GET stored notifications"
RESPONSE=$(curl -sS "$BASE_URL/api/applepay/token-notification-check")
echo "$RESPONSE"
echo

if echo "$RESPONSE" | grep -q "$REF"; then
  echo "OK: notification with ref=$REF was stored. Monitoring is working."
else
  echo "FAIL: notification with ref=$REF not found in check endpoint."
  exit 1
fi
