#!/usr/bin/env bash
# Usage: check-failures.sh <image>
# Checks that bad inputs fail with the intended message. The cases run in parallel.
set -euo pipefail

image="$1"
logs="$(mktemp -d)"
names=()
pids=()

# expect_failure <name> <expected message> <VAR=value that breaks the run>
expect_failure() {
  names+=("$1")
  (
    status=0
    docker run --rm --volume "$PWD:/github/workspace" --workdir /github/workspace \
      --env GITHUB_WORKSPACE=/github/workspace --env GITHUB_OUTPUT=/dev/null \
      --env APK_PATH=unsigned.apk --env KEYSTORE_BASE64 --env KEY_ALIAS=release \
      --env KEYSTORE_PASSWORD="$STORE_PASSWORD" --env KEY_PASSWORD="$STORE_PASSWORD" \
      --env "$3" "$image" > "$logs/$1" 2>&1 || status=$?
    [ "$status" -ne 0 ] && grep -qF "::error::$2" "$logs/$1"
  ) &
  pids+=("$!")
}

expect_failure empty-secret "Input 'keystore-base64' is required" KEYSTORE_BASE64=
expect_failure missing-apk "APK not found" APK_PATH=missing.apk
expect_failure bad-base64 "Input 'keystore-base64' is not valid base64" KEYSTORE_BASE64=@@@
expect_failure bad-sdk-version "Unknown sdk-version" SDK_VERSION=99
expect_failure bad-build-tools "Invalid build-tools-version" BUILD_TOOLS_VERSION=latest
expect_failure absent-build-tools "Could not install build-tools" BUILD_TOOLS_VERSION=36.9.9
expect_failure wrong-alias "Signing failed" KEY_ALIAS=missing
expect_failure wrong-password "Signing failed" KEYSTORE_PASSWORD=wrong-password

failed=0
for i in "${!pids[@]}"; do
  if wait "${pids[$i]}"; then
    echo "ok    ${names[$i]}"
  else
    echo "FAIL  ${names[$i]}"
    # Shown with a prefix so that the runner does not treat expected errors as annotations.
    sed 's/^/      | /' "$logs/${names[$i]}"
    failed=1
  fi
done
exit "$failed"
