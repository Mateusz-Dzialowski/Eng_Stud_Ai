#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${ROOT_DIR}/build"
SERVER_BIN="${BUILD_DIR}/engstud_server"
FRONTEND_DIR="${ROOT_DIR}/frontend"
CERT_FILE="${ROOT_DIR}/certs/server.crt"
KEY_FILE="${ROOT_DIR}/certs/server.key"
STATIC_DIR="${FRONTEND_DIR}/dist"
DB_FILE="${ROOT_DIR}/data/engstud.db"

print_help() {
  cat <<'HELP'
Usage: ./scripts/run_server.sh [--no-build] [--try] [server options]

Builds the backend and the frontend, then starts the server.

Script options (any position):
  --no-build  start the last build without building again
  --try       use the practice database tmp/try.db instead of data/engstud.db
  -h, --help  show this help

All other arguments are passed to the server and override the script defaults.

Examples:
  ./scripts/run_server.sh              build and start the current code
  ./scripts/run_server.sh --no-build   start at once
  ./scripts/run_server.sh --try        try things out without touching your cards
  ./scripts/run_server.sh --port 9443  use another port

Server options: build/engstud_server --help (available after a build)
HELP
}

build=true
try=false
user_cert=false
user_key=false
user_db=false
server_args=()

# Take out the script's own options and keep everything else for the server.
while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-build) build=false ;;
    --build) ;; # The default now; still accepted because it used to be an option.
    --try) try=true ;;
    -h | --help)
      print_help
      exit 0
      ;;
    --host | --port | --cert | --key | --static-dir | --db | --llm-endpoint | --llm-model)
      # A server option and its value stay together, unchanged.
      server_args+=("$1")
      if [[ $# -gt 1 ]]; then
        case "$1" in
          --cert) user_cert=true ;;
          --key) user_key=true ;;
          --db) user_db=true ;;
        esac
        server_args+=("$2")
        shift
      fi
      ;;
    *) server_args+=("$1") ;;
  esac
  shift
done

# Always built by default, so that an old build is never started by mistake.
# "set -e" stops the script if any build step fails.
if [[ "${build}" == true ]]; then
  cmake -S "${ROOT_DIR}" -B "${BUILD_DIR}"
  cmake --build "${BUILD_DIR}" -j 4
  if [[ ! -d "${FRONTEND_DIR}/node_modules" ]]; then
    npm --prefix "${FRONTEND_DIR}" ci
  fi
  npm --prefix "${FRONTEND_DIR}" run build
fi

if [[ ! -x "${SERVER_BIN}" ]]; then
  echo "Missing backend binary: ${SERVER_BIN}" >&2
  echo "Build and start with: ./scripts/run_server.sh" >&2
  exit 1
fi

# An additional git worktree has no certs/ of its own: use the main checkout's.
# In such a worktree ".git" is a file, not a directory.
if [[ (! -f "${CERT_FILE}" || ! -f "${KEY_FILE}") && -f "${ROOT_DIR}/.git" ]]; then
  git_dir="$(git -C "${ROOT_DIR}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [[ "${git_dir}" == */.git ]]; then
    main_certs="${git_dir%/.git}/certs"
    if [[ -f "${main_certs}/server.crt" && -f "${main_certs}/server.key" ]]; then
      CERT_FILE="${main_certs}/server.crt"
      KEY_FILE="${main_certs}/server.key"
    fi
  fi
fi

# Only the default files that will really be used have to exist.
if [[ ("${user_cert}" == false && ! -f "${CERT_FILE}") ||
      ("${user_key}" == false && ! -f "${KEY_FILE}") ]]; then
  echo "Missing TLS certificate/key in ${ROOT_DIR}/certs/" >&2
  echo "Generate them first: ./scripts/gen_cert.sh <YOUR_LAN_IP>" >&2
  exit 1
fi

if [[ ! -f "${STATIC_DIR}/index.html" ]]; then
  echo "Missing frontend build: ${STATIC_DIR}/index.html" >&2
  echo "Build and start with: ./scripts/run_server.sh" >&2
  exit 1
fi

# A --db given by the user comes later on the command line, so it wins.
if [[ "${user_db}" == false ]]; then
  if [[ "${try}" == true ]]; then
    mkdir -p "${ROOT_DIR}/tmp"
    DB_FILE="${ROOT_DIR}/tmp/try.db"
    echo "Practice database: ${DB_FILE}"
  else
    echo "Database: ${DB_FILE}"
  fi
fi

# The ${array[@]+...} form keeps bash 3.2 from failing on an empty array.
exec "${SERVER_BIN}" \
  --host 0.0.0.0 \
  --port 8443 \
  --cert "${CERT_FILE}" \
  --key "${KEY_FILE}" \
  --static-dir "${STATIC_DIR}" \
  --db "${DB_FILE}" \
  ${server_args[@]+"${server_args[@]}"}
