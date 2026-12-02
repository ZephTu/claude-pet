#!/bin/bash
# Create, once, the local code-signing certificate that scripts/build-app.sh signs with.
#
#   ./scripts/make-signing-cert.sh            create it in the login keychain (once per Mac)
#   ./scripts/make-signing-cert.sh --remove   delete it again
#
# Why: an ad-hoc signature (codesign -s -) changes with every build, and macOS keys its privacy
# grants (Files and Folders, Automation) and the firewall's "accept incoming connections" on the
# signature, so every reinstall asked for all of them again. A build signed by one fixed
# certificate keeps the same designated requirement (identifier + certificate leaf hash) from build
# to build, and the grants stick.
#
# The certificate is self-signed and never marked trusted: codesign signs with it all the same,
# and nothing that checks the pet needs a trusted chain (a local build carries no quarantine flag,
# so Gatekeeper never looks). Trusting it would mean an admin password prompt for nothing. It
# signs only code, lives only in this Mac's login keychain, and the private key never leaves it.
set -euo pipefail

NAME="ClaudePet Local Signing"
# The login keychain by path: `security login-keychain` fails in some sessions.
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
[ -f "$KEYCHAIN" ] || { echo "No login keychain at $KEYCHAIN." >&2; exit 1; }

existing() {
  # Every keychain codesign searches, as build-app.sh looks, not just the login keychain: one
  # anywhere is the one builds use. Without -v: an untrusted self-signed identity is "matching"
  # but never "valid".
  security find-identity -p codesigning 2>/dev/null \
    | awk -v n="\"$NAME\"" 'index($0, n) { print $2 }' | sort -u
}

if [ "${1:-}" = "--remove" ]; then
  hashes=$(existing)
  [ -n "$hashes" ] || { echo "No \"$NAME\" certificate found."; exit 0; }
  for h in $hashes; do
    security delete-identity -Z "$h" >/dev/null
    echo "Removed \"$NAME\" ($h). Builds are ad-hoc signed again."
  done
  exit 0
fi
[ $# -eq 0 ] || { echo "usage: $0 [--remove]" >&2; exit 2; }

# Sign a throwaway copy of /usr/bin/true. The first use of the key is also when macOS asks, once,
# whether codesign may use it: an imported key starts with no app the keychain lets use it
# without asking. "Always Allow" there, and builds never ask again.
probe() {
  local dir
  dir=$(mktemp -d)
  echo "If macOS asks whether codesign may use the key: enter your login password and choose"
  echo "\"Always Allow\" (once; later builds sign without asking)."
  cp /usr/bin/true "$dir/probe"
  if ! codesign --force --timestamp=none -s "$1" "$dir/probe" 2>/dev/null \
     || ! codesign --verify "$dir/probe" 2>/dev/null; then
    rm -rf "$dir"
    echo "codesign could not sign with \"$NAME\" ($1). Run this script again and choose" >&2
    echo "\"Always Allow\", or unlock the keychain (security unlock-keychain) first." >&2
    exit 1
  fi
  rm -rf "$dir"
}

HASH=$(existing | head -1)
if [ -n "$HASH" ]; then
  # Checked again rather than trusted: a run that ended at the keychain dialog (Deny, plain
  # Allow, killed) leaves the certificate in place but codesign unable to use it.
  echo "\"$NAME\" already exists ($HASH); checking codesign can use it."
  probe "$HASH"
  echo "It can. Nothing to do: a second certificate would change the signature and bring the"
  echo "permission prompts back."
  exit 0
fi

# The system's LibreSSL, not a Homebrew OpenSSL first on PATH: OpenSSL 3+ writes PKCS#12 files
# the keychain cannot read ("MAC verification failed") unless told -legacy.
OPENSSL=/usr/bin/openssl
LEGACY=""
"$OPENSSL" version | grep -q LibreSSL || LEGACY="-legacy"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/req.cnf" <<EOF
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
EOF

# 20 years: when it expires, macOS does not stop the signed app from running, but a new
# certificate means one more round of permission prompts, so make that far away.
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$TMP/req.cnf" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
PASS=$("$OPENSSL" rand -hex 16)
"$OPENSSL" pkcs12 -export $LEGACY -name "$NAME" -inkey "$TMP/key.pem" -in "$TMP/cert.pem" \
  -out "$TMP/id.p12" -passout "pass:$PASS"

# -T: codesign may use the key without asking each time.
security import "$TMP/id.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null

HASH=$(existing | head -1)
if [ -z "$HASH" ]; then
  echo "Imported into $KEYCHAIN, but codesign cannot see \"$NAME\": is that keychain on the" >&2
  echo "search list (security list-keychains)?" >&2
  exit 1
fi

# Prove it signs before saying so.
probe "$HASH"

echo "Created \"$NAME\" ($HASH) in $KEYCHAIN."
echo "scripts/build-app.sh now signs with it. The first install signed this way asks for each"
echo "permission once more; later reinstalls keep them."
