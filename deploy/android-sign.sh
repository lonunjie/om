#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Signs an unsigned OM Android build (from .github/workflows/android.yml) with the operator's own key, on the operator's machine.
#
#   deploy/android-sign.sh <unsigned .apk or .aab> <keystore file> <key alias> [--signed-web <release folder>] [--out <file>]
#
#   .aab  for Google Play: signed with jarsigner by the UPLOAD key (Play re-signs it with the app-signing key Play holds).
#   .apk  for handing out directly: zipaligned, then signed with apksigner (v2+v3 schemes), then verified.
#   --signed-web <folder>  refuse unless the build carries exactly the web files of that signed web release (checked with this
#                          checkout's verify-release.mjs first). Use it for anything that leaves this machine.
#
# The keystore stays where it is (Majal's vault or an encrypted volume); its path and alias are arguments. Passwords are typed at the
# prompts of jarsigner/apksigner: never on the command line, never in the environment, never written to disk by this script.
# It refuses a keystore inside this repository. It never uploads anything.
#
# Making the upload key (once, by the operator; keep it and its password in the personal vault):
#   keytool -genkeypair -v -keystore <vault path>/om-upload.jks -alias om-upload -keyalg RSA -keysize 4096 -validity 10000 \
#           -dname "CN=OM upload key, O=SeedLife"
set -euo pipefail

die() { printf 'android-sign: %s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }

[ $# -ge 3 ] || die "usage: deploy/android-sign.sh <unsigned .apk|.aab> <keystore> <alias> [--signed-web <release folder>] [--out <file>]"
input=$1 keystore=$2 alias=$3
shift 3
signed_web="" out=""
while [ $# -gt 0 ]; do
  case $1 in
    --signed-web) [ $# -ge 2 ] || die "--signed-web needs a folder"; signed_web=$2; shift 2 ;;
    --out) [ $# -ge 2 ] || die "--out needs a file"; out=$2; shift 2 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[ -f "$input" ] || die "no such file: $input"
[ -f "$keystore" ] || die "no such keystore: $keystore"
case $input in
  *.aab) kind=aab ;;
  *.apk) kind=apk ;;
  *) die "give an .apk or an .aab" ;;
esac

om=$(cd "$(dirname "$0")/.." && pwd)
ks_real=$(cd "$(dirname "$keystore")" && pwd)/$(basename "$keystore")
case $ks_real in "$om"/*) die "the keystore is inside the OM checkout; keep it in the vault, never in a repository" ;; esac

if [ -z "$out" ]; then
  base=$(basename "$input")
  base=${base%.*}
  out="$(dirname "$input")/${base/-unsigned/}-signed.$kind"
fi
[ "$out" != "$input" ] || die "--out must differ from the input"

say "Checking tools"
command -v unzip >/dev/null || die "unzip is not installed"
command -v jarsigner >/dev/null || die "jarsigner is not installed (it comes with a JDK)"
if [ "$kind" = apk ]; then
  sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
  [ -n "$sdk" ] && [ -d "$sdk/build-tools" ] || die "set ANDROID_HOME to an Android SDK with build-tools (for zipalign and apksigner)"
  bt=$(ls -d "$sdk"/build-tools/*/ | sort -V | tail -1)
  zipalign=${bt}zipalign apksigner=${bt}apksigner
  [ -x "$zipalign" ] && [ -x "$apksigner" ] || die "zipalign or apksigner missing in $bt"
fi

# One line per file, "<sha256>  ./<path>", sorted; works with GNU sha256sum or macOS shasum and with spaces in names.
hashlist() {
  local h="sha256sum"
  command -v sha256sum >/dev/null || h="shasum -a 256"
  (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 $h)
}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [ "$kind" = aab ]; then prefix=base/assets/www; else prefix=assets/www; fi
say "Web bundle inside the build"
unzip -q "$input" "$prefix/*" -d "$work/unpacked" || die "the build carries no web bundle under $prefix"
hashlist "$work/unpacked/$prefix" > "$work/inside.sha256"
printf '%s files\n' "$(wc -l < "$work/inside.sha256")"

if [ -n "$signed_web" ]; then
  say "Checking it is exactly the signed web release in $signed_web"
  command -v node >/dev/null || die "node is not installed (Node 24 checks the release signature)"
  node "$om/apps/web/build/verify-release.mjs" "$signed_web" --require-signed
  hashlist "$signed_web/site" > "$work/release.sha256"
  diff -u "$work/release.sha256" "$work/inside.sha256" || die "the build's web files differ from the signed release; do not sign it"
  echo "same files, same bytes"
else
  echo "no --signed-web given: fine for a test build on your own phone, not for anything handed out"
fi

if [ "$kind" = aab ]; then
  say "Signing $input with the upload key (jarsigner asks for the keystore password)"
  cp "$input" "$work/app.aab"
  jarsigner -keystore "$keystore" -sigalg SHA256withRSA -digestalg SHA-256 "$work/app.aab" "$alias"
  jarsigner -verify "$work/app.aab" >/dev/null || die "the signed bundle does not verify"
  cp "$work/app.aab" "$out"
  say "Certificate"
  keytool -printcert -jarfile "$out" | grep -E "Owner|SHA256:" || true
else
  say "Aligning and signing $input (apksigner asks for the keystore password)"
  "$zipalign" -p -f 4 "$input" "$work/aligned.apk"
  "$apksigner" sign --ks "$keystore" --ks-key-alias "$alias" --out "$work/signed.apk" "$work/aligned.apk"
  "$apksigner" verify --verbose --print-certs "$work/signed.apk" | grep -E "Verified using|SHA-256 digest" || die "the signed APK does not verify"
  cp "$work/signed.apk" "$out"
fi

say "Done"
printf 'signed: %s\nsha256: %s\n' "$out" "$( (sha256sum "$out" 2>/dev/null || shasum -a 256 "$out") | cut -d' ' -f1)"
echo "The SHA-256 certificate fingerprint above goes into the site's /.well-known/assetlinks.json (apps/android/assetlinks.template.json)"
echo "only for the key that signs what people install: for Play that is the app-signing key Play shows, not the upload key."
