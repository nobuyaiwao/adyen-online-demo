#!/bin/sh
# Manual test for the Apple Pay token notification demo endpoints.
#
# Apple sends merchant token life-cycle notifications as:
#   GET {tokenNotificationURL}/{eventId}
# This script simulates that call and verifies the monitoring endpoint stored it.
#
# Usage:
#   ./test-token-notification.sh                                      # against http://localhost:3000
#   BASE_URL=https://your-app.herokuapp.com ./test-token-notification.sh
#   REF=my-ref ./test-token-notification.sh                           # custom correlation ref

set -eu

BASE_URL="${BASE_URL:-http://localhost:3000}"
REF="${REF:-manual-test-$(date +%s)}"
EVENT_ID="manual-test-event-$(date +%s)"

echo "==> GET fake token notification from $BASE_URL (ref=$REF, eventId=$EVENT_ID)"
curl -sS "$BASE_URL/api/applepay/token-notification/$REF/$EVENT_ID"
echo
echo

echo "==> GET stored notifications"
RESPONSE=$(curl -sS "$BASE_URL/api/applepay/token-notification-check")
echo "$RESPONSE"
echo

if echo "$RESPONSE" | grep -q "$EVENT_ID"; then
  echo "OK: notification with eventId=$EVENT_ID was stored. Monitoring is working."
else
  echo "FAIL: notification with eventId=$EVENT_ID not found in check endpoint."
  exit 1
fi
