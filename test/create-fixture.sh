#!/usr/bin/env bash
# Usage: create-fixture.sh <min-sdk>
# Creates unsigned.apk in the current directory and a throwaway keystore at $RUNNER_TEMP/test.jks.
set -euo pipefail

min_sdk="$1"
build_tools="$(printf '%s\n' "$ANDROID_HOME"/build-tools/* | sort -V | tail -n 1)"
android_jar="$(printf '%s\n' "$ANDROID_HOME"/platforms/android-*/android.jar | sort -V | tail -n 1)"

"$build_tools/aapt2" link --manifest "$(dirname "$0")/AndroidManifest.xml" -I "$android_jar" \
  --min-sdk-version "$min_sdk" --target-sdk-version 35 -o unsigned.apk

# An uncompressed native library, so that page alignment has something to act on.
lib_dir="$(mktemp -d)"
mkdir -p "$lib_dir/lib/arm64-v8a"
head -c 20000 /dev/zero > "$lib_dir/lib/arm64-v8a/libfixture.so"
(cd "$lib_dir" && zip -q -0 "$OLDPWD/unsigned.apk" lib/arm64-v8a/libfixture.so)

if "$build_tools/zipalign" -c -P 16 4 unsigned.apk; then
  echo "::error::The fixture is already aligned to 16 KB, so it cannot test alignment"
  exit 1
fi

# Two keys, to prove that key-alias is honoured.
for alias in decoy release; do
  keytool -genkeypair -keystore "$RUNNER_TEMP/test.jks" -storepass "$STORE_PASSWORD" \
    -alias "$alias" -dname "CN=$alias" -keyalg RSA -keysize 2048 -validity 1
done

{
  echo "keystore=$(base64 -w 0 "$RUNNER_TEMP/test.jks")"
  echo "build-tools=$build_tools"
} >> "$GITHUB_OUTPUT"
