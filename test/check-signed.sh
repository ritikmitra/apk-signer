#!/usr/bin/env bash
# Usage: check-signed.sh <signed-apk> <min-sdk> <build-tools-version>
# Checks the signed APK with the runner's own, newer build-tools in $BUILD_TOOLS.
set -euo pipefail

apk="$1"
min_sdk="$2"
version="$3"

report="$("$BUILD_TOOLS/apksigner" verify --verbose --print-certs "$apk")"
echo "$report"

expect() {
  grep -Eq "$1" <<< "$report" || { echo "::error::Expected '$1' in the apksigner report"; exit 1; }
}
expect "CN=release"
# apksigner only checks the schemes that the supported Android versions rely on:
# v3 from Android 9 (API 28), v2 from Android 7 (API 24), v1 before that.
expect "v3 scheme.*: true"
if [ "$min_sdk" -lt 28 ]; then
  expect "v2 scheme.*: true"
fi
if [ "$min_sdk" -lt 24 ]; then
  expect "v1 scheme.*: true"
fi

if [ "${version%%.*}" -ge 35 ]; then
  "$BUILD_TOOLS/zipalign" -c -P 16 -v 4 "$apk"
else
  "$BUILD_TOOLS/zipalign" -c -p -v 4 "$apk"
fi

[ -O "$apk" ] || { echo "::error::$apk is not owned by the runner user"; exit 1; }
[ -z "$(find . -name '*.jks' -o -name 'keystore*')" ] || { echo "::error::Keystore left in the workspace"; exit 1; }
