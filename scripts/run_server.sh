#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_BIN="${ROOT_DIR}/build/engstud_server"
CERT_FILE="${ROOT_DIR}/certs/server.crt"
KEY_FILE="${ROOT_DIR}/certs/server.key"
STATIC_DIR="${ROOT_DIR}/frontend/dist"
DB_FILE="${ROOT_DIR}/data/engstud.db"

if [[ ! -x "${SERVER_BIN}" ]]; then
  echo "Missing backend binary: ${SERVER_BIN}" >&2
  echo "Build it first: cmake -S . -B build && cmake --build build" >&2
  exit 1
fi

if [[ ! -f "${CERT_FILE}" || ! -f "${KEY_FILE}" ]]; then
  echo "Missing TLS certificate/key in ${ROOT_DIR}/certs/" >&2
  echo "Generate them first: ./scripts/gen_cert.sh <YOUR_LAN_IP>" >&2
  exit 1
fi

if [[ ! -f "${STATIC_DIR}/index.html" ]]; then
  echo "Missing frontend build: ${STATIC_DIR}/index.html" >&2
  echo "Build it first: npm --prefix frontend run build" >&2
  exit 1
fi

exec "${SERVER_BIN}" \
  --host 0.0.0.0 \
  --port 8443 \
  --cert "${CERT_FILE}" \
  --key "${KEY_FILE}" \
  --static-dir "${STATIC_DIR}" \
  --db "${DB_FILE}" \
  "$@"
