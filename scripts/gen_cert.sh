#!/bin/sh
set -eu

# Local Root CA and TLS server certificate generator for EngStud_https.
# Server certificate validity is 397 days (Apple iOS/macOS trust limit).

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
CERTS_DIR="$ROOT_DIR/certs"
DAYS_CA=1825
DAYS_SERVER=397

mkdir -p "$CERTS_DIR"

# Use the IP argument if provided, otherwise detect en0 Wi-Fi IP or fall back to 127.0.0.1.
LAN_IP="${1:-}"
if [ -z "$LAN_IP" ]; then
  if command -v ipconfig >/dev/null 2>&1; then
    LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || true)"
  fi
fi
if [ -z "$LAN_IP" ]; then
  LAN_IP="127.0.0.1"
fi

echo "Generating HTTPS certificates in: $CERTS_DIR (LAN IP: $LAN_IP)"

# 1. Local Certificate Authority (Root CA), if it does not already exist.
if [ ! -f "$CERTS_DIR/ca.key" ] || [ ! -f "$CERTS_DIR/ca.crt" ]; then
  openssl genrsa -out "$CERTS_DIR/ca.key" 2048
  chmod 600 "$CERTS_DIR/ca.key"

  CA_EXT="$(mktemp)"
  cat > "$CA_EXT" <<'EOF'
[req]
distinguished_name = req_dn
x509_extensions = v3_ca
prompt = no

[req_dn]
CN = EngStud Local Root CA

[v3_ca]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
EOF

  openssl req -x509 -new -nodes \
    -key "$CERTS_DIR/ca.key" \
    -sha256 \
    -days "$DAYS_CA" \
    -config "$CA_EXT" \
    -out "$CERTS_DIR/ca.crt"
  rm -f "$CA_EXT"
  echo "Created new Root CA: $CERTS_DIR/ca.crt"
else
  echo "Keeping existing Root CA: $CERTS_DIR/ca.crt"
fi

# 2. Private key and certificate signing request (CSR) for the server.
openssl genrsa -out "$CERTS_DIR/server.key" 2048
chmod 600 "$CERTS_DIR/server.key"

openssl req -new \
  -key "$CERTS_DIR/server.key" \
  -subj "/CN=EngStud Local Server" \
  -out "$CERTS_DIR/server.csr"

# 3. TLS server extensions (SAN with localhost, 127.0.0.1, and the LAN IP).
EXT_FILE="$(mktemp)"
if [ "$LAN_IP" = "127.0.0.1" ]; then
  SAN_LINE="subjectAltName = DNS:localhost,IP:127.0.0.1"
else
  SAN_LINE="subjectAltName = DNS:localhost,IP:127.0.0.1,IP:$LAN_IP"
fi

cat > "$EXT_FILE" <<EOF
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
$SAN_LINE
EOF

openssl x509 -req \
  -in "$CERTS_DIR/server.csr" \
  -CA "$CERTS_DIR/ca.crt" \
  -CAkey "$CERTS_DIR/ca.key" \
  -CAcreateserial \
  -out "$CERTS_DIR/server.crt" \
  -days "$DAYS_SERVER" \
  -sha256 \
  -extfile "$EXT_FILE"

rm -f "$CERTS_DIR/server.csr" "$EXT_FILE"

echo "Done:"
echo "  CA (install on your phone): $CERTS_DIR/ca.crt"
echo "  Server certificate:         $CERTS_DIR/server.crt"
echo "  Server key (mode 600):      $CERTS_DIR/server.key"
