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
BUILD_TOOLS_VERSION="${BUILD_TOOLS_VERSION:-33.0.2}"

# Command-line tools short version -> download revision
declare -A sdk_revisions=(
  ["20.0"]="14742923"
  ["16.0"]="12266719"
  ["13.0"]="11479570"
  ["12.0"]="11076708"
  ["11.0"]="10406996"
  ["10.0"]="9862592"
  ["9.0"]="9477386"
  ["8.0"]="9123335"
  ["7.0"]="8512546"
)
SDK_REVISION="${sdk_revisions[$SDK_VERSION]:-}"
[ -n "$SDK_REVISION" ] || fail "Unknown sdk-version '$SDK_VERSION'. Supported: ${!sdk_revisions[*]}"

# Steps such as setup-java export host paths that do not exist in this container.
export JAVA_HOME=/opt/java/openjdk
export ANDROID_HOME=/opt/android-sdk
unset ANDROID_SDK_ROOT

# The keystore stays out of the workspace so that it can never end up in an artifact.
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "::group::Install build-tools $BUILD_TOOLS_VERSION (command-line tools $SDK_VERSION)"
wget -q "https://dl.google.com/android/repository/commandlinetools-linux-${SDK_REVISION}_latest.zip" \
  -O "$WORK_DIR/cmdline-tools.zip"
unzip -q "$WORK_DIR/cmdline-tools.zip" -d "$WORK_DIR"
mkdir -p "$ANDROID_HOME/cmdline-tools"
mv "$WORK_DIR/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"

SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
# `yes` is killed by SIGPIPE once sdkmanager exits, which pipefail reports as a failure.
yes | "$SDKMANAGER" --licenses >/dev/null 2>&1 || true
"$SDKMANAGER" "build-tools;$BUILD_TOOLS_VERSION"
BUILD_TOOLS="$ANDROID_HOME/build-tools/$BUILD_TOOLS_VERSION"
echo "::endgroup::"

printf '%s' "$KEYSTORE_BASE64" | base64 --decode > "$WORK_DIR/keystore" \
  || fail "Input 'keystore-base64' is not valid base64"

echo "Aligning APK..."
"$BUILD_TOOLS/zipalign" -p 4 "$APK_PATH" "$WORK_DIR/aligned.apk"

# Relative to the workspace, which has a different absolute path outside the container.
SIGNED_APK="signed.apk"

echo "Signing APK..."
"$BUILD_TOOLS/apksigner" sign \
  --ks "$WORK_DIR/keystore" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass env:KEYSTORE_PASSWORD \
  --key-pass env:KEY_PASSWORD \
  --out "$SIGNED_APK" \
  "$WORK_DIR/aligned.apk"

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
