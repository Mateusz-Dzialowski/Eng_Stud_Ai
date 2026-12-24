#!/bin/sh
set -eu

# Runs the backend test binary twice in a row against the same SQLite test file
# to confirm idempotency and absence of leftover state between runs.

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
TEST_BIN="$ROOT_DIR/build/engstud_tests"
TEST_DB="$ROOT_DIR/tmp/test_engstud.db"

if [ ! -x "$TEST_BIN" ]; then
  echo "Missing test binary: $TEST_BIN" >&2
  echo "Build it first (from the repository root): cmake -S . -B build && cmake --build build" >&2
  exit 1
fi

mkdir -p "$ROOT_DIR/tmp"
rm -f "$TEST_DB" "$TEST_DB-wal" "$TEST_DB-shm" "$TEST_DB-journal"

for n in 1 2; do
  LOG="$(mktemp)"
  set +e
  "$TEST_BIN" "$TEST_DB" > "$LOG" 2>&1
  CODE=$?
  set -e
  tail -n 3 "$LOG"
  if [ "$CODE" -ne 0 ] || grep -q 'FAIL' "$LOG"; then
    echo "RUN $n: FAILED (exit code $CODE, log: $LOG)"
    exit 1
  fi
  rm -f "$LOG"
  echo "RUN $n: OK"
done
