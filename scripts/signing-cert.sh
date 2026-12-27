#!/usr/bin/env bash
# Creates a local code-signing certificate called "Factory Local Signing" in
# your login keychain, once. Factory is signed with it on every install, so
# macOS sees each update as the same app and keeps permissions such as
# Screen Recording. The certificate never leaves this Mac and can only sign
# apps you build yourself.
set -euo pipefail

NAME="Factory Local Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if security find-certificate -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; then
  exit 0
fi

echo "→ Creating the \"$NAME\" certificate (one time only)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CNF

# macOS's own openssl writes a .p12 file that the keychain can read.
OPENSSL=/usr/bin/openssl
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -config "$TMP/cert.cnf" -keyout "$TMP/key.pem" -out "$TMP/cert.pem" >/dev/null 2>&1
PASS="factory-$RANDOM$RANDOM"
"$OPENSSL" pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" \
  -name "$NAME" -out "$TMP/cert.p12" -passout "pass:$PASS" >/dev/null 2>&1
security import "$TMP/cert.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null
echo "  Done. If macOS asks whether codesign may use the key, click Always Allow."
