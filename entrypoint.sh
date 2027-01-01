#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "::error::$1"
  exit 1
}

# GitHub does not enforce `required: true`, so an unset secret arrives as an empty string.
[ -n "${APK_PATH:-}" ] || fail "Input 'apk-path' is required"
[ -n "${KEYSTORE_BASE64:-}" ] || fail "Input 'keystore-base64' is required"
[ -n "${KEYSTORE_PASSWORD:-}" ] || fail "Input 'keystore-password' is required"
[ -n "${KEY_ALIAS:-}" ] || fail "Input 'key-alias' is required"
[ -n "${KEY_PASSWORD:-}" ] || fail "Input 'key-password' is required"
[ -f "$APK_PATH" ] || fail "APK not found: $APK_PATH"

SDK_VERSION="${SDK_VERSION:-12.0}"
BUILD_TOOLS_VERSION="${BUILD_TOOLS_VERSION:-36.0.0}"
[[ "$BUILD_TOOLS_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc[0-9]+)?$ ]] \
  || fail "Invalid build-tools-version '$BUILD_TOOLS_VERSION'. Expected a version such as 36.0.0"

# Command-line tools short version -> download revision and SHA-1, both as published by Google in
# https://dl.google.com/android/repository/repository2-3.xml
declare -A sdk_tools=(
  ["20.0"]="14742923 48833c34b761c10cb20bcd16582129395d121b27"
  ["16.0"]="12266719 47e61d3bb57b5e907a74f225a767a767a8b4d7a5"
  ["13.0"]="11479570 2e1a11866ce7146dee1456152ff64d6c8158b2c0"
  ["12.0"]="11076708 d313adb7aedccf6cf0cfca51ec180f0059f5f8f8"
  ["11.0"]="10406996 87b485c7283cba69e41c10f05bf832d2fd691552"
  ["10.0"]="9862592 a787f0c35d3970f2ad634f7d91a2e7bc49e2c7f5"
  ["9.0"]="9477386 7f92d6e0783a6d73ade5396fe4cfcb58544ef14b"
  ["8.0"]="9123335 09b65ebc5aa9c5011fec9416d22711ce7ffc2260"
  ["7.0"]="8512546 5e7bf2dd563d34917d32f3c5920a85562a795c93"
)
read -r SDK_REVISION SDK_SHA1 <<< "${sdk_tools[$SDK_VERSION]:-}"
[ -n "$SDK_REVISION" ] || fail "Unknown sdk-version '$SDK_VERSION'. Supported: ${!sdk_tools[*]}"

# Steps such as setup-java export host paths that do not exist in this container.
export JAVA_HOME=/opt/java/openjdk
export ANDROID_HOME=/opt/android-sdk
unset ANDROID_SDK_ROOT

# The keystore stays out of the workspace so that it can never end up in an artifact.
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

printf '%s' "$KEYSTORE_BASE64" | base64 --decode > "$WORK_DIR/keystore" \
  || fail "Input 'keystore-base64' is not valid base64"

echo "::group::Install build-tools $BUILD_TOOLS_VERSION (command-line tools $SDK_VERSION)"
wget -q "https://dl.google.com/android/repository/commandlinetools-linux-${SDK_REVISION}_latest.zip" \
  -O "$WORK_DIR/cmdline-tools.zip" || fail "Could not download the Android command-line tools"
echo "$SDK_SHA1  $WORK_DIR/cmdline-tools.zip" | sha1sum --check --status \
  || fail "Checksum mismatch for the Android command-line tools download"
unzip -q "$WORK_DIR/cmdline-tools.zip" -d "$WORK_DIR"
mkdir -p "$ANDROID_HOME/cmdline-tools"
mv "$WORK_DIR/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"

SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
# `yes` is killed by SIGPIPE once sdkmanager exits, which pipefail reports as a failure.
yes | "$SDKMANAGER" --licenses >/dev/null 2>&1 || true
"$SDKMANAGER" "build-tools;$BUILD_TOOLS_VERSION" \
  || fail "Could not install build-tools $BUILD_TOOLS_VERSION"
BUILD_TOOLS="$ANDROID_HOME/build-tools/$BUILD_TOOLS_VERSION"
echo "::endgroup::"

# Google Play requires 16 KB alignment of native libraries for apps targeting Android 15 or later.
# zipalign supports it from build-tools 35; files aligned to 16 KB also work on 4 KB devices.
if [ "${BUILD_TOOLS_VERSION%%.*}" -ge 35 ]; then
  echo "Aligning APK (16 KB pages)..."
  page_align=(-P 16)
else
  echo "::warning::build-tools $BUILD_TOOLS_VERSION aligns native libraries to 4 KB only. Use 35.0.0 or later for the 16 KB alignment that Google Play requires."
  page_align=(-p)
fi
"$BUILD_TOOLS/zipalign" "${page_align[@]}" 4 "$APK_PATH" "$WORK_DIR/aligned.apk"

# Relative to the workspace, which has a different absolute path outside the container.
SIGNED_APK="signed.apk"

echo "Signing APK..."
"$BUILD_TOOLS/apksigner" sign \
  --ks "$WORK_DIR/keystore" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass env:KEYSTORE_PASSWORD \
  --key-pass env:KEY_PASSWORD \
  --out "$SIGNED_APK" \
  "$WORK_DIR/aligned.apk" \
  || fail "Signing failed. Check key-alias, keystore-password and key-password"

echo "Verifying signed APK..."
"$BUILD_TOOLS/apksigner" verify "$SIGNED_APK"

# The container runs as root; hand the outputs back to the runner user.
for file in "$SIGNED_APK" "$SIGNED_APK.idsig"; do
  if [ -f "$file" ]; then
    chown --reference="$GITHUB_WORKSPACE" "$file"
  fi
done

echo "signedReleaseFile=$SIGNED_APK" >> "$GITHUB_OUTPUT"
echo "APK signed and verified: $SIGNED_APK"
