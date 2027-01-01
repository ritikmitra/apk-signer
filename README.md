# Sign Android APK and AAB – GitHub Action

[![CI](https://github.com/ritikmitra/apk-signer/actions/workflows/ci.yml/badge.svg)](https://github.com/ritikmitra/apk-signer/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ritikmitra/apk-signer)](https://github.com/ritikmitra/apk-signer/releases)
[![License: MIT](https://img.shields.io/github/license/ritikmitra/apk-signer)](LICENSE)

Sign Android APKs and app bundles (AAB) in GitHub Actions with your own keystore. The action aligns, signs
and verifies your release files with Google's `zipalign` and `apksigner` and Java's `jarsigner`.

- **Fast:** signs a 100 MB APK in under two seconds on GitHub's Linux runners. There is no Docker image to build.
- **APK and AAB:** sign one file or many at once, in parallel.
- **Ready for Google Play:** aligns native libraries to 16 KB pages.
- **Works everywhere:** Linux, macOS and Windows runners.
- **Careful with your keystore:** it never enters the workspace and is deleted after signing.

It works with any tool that builds an APK or AAB, such as Gradle, Flutter or React Native.

## Usage

```yaml
name: Release
on: [push]

jobs:
  sign:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      - run: ./gradlew assembleRelease bundleRelease

      - name: Sign APK and AAB
        uses: ritikmitra/apk-signer@v1
        with:
          files: |
            app/build/outputs/apk/release/*.apk
            app/build/outputs/bundle/release/*.aab
          keystore-base64: ${{ secrets.KEYSTORE_BASE64 }}
          keystore-password: ${{ secrets.KEYSTORE_PASSWORD }}
          key-alias: ${{ secrets.KEY_ALIAS }}
          key-password: ${{ secrets.KEY_PASSWORD }}

      - uses: actions/upload-artifact@v7
        with:
          name: signed
          path: signed/
```

Signed files go to the `signed` folder, without the `-unsigned` suffix that Gradle adds. For example,
`app-release-unsigned.apk` becomes `signed/app-release.apk`.

App bundles must be built without a signing config, because Google Play rejects a bundle with two signatures.

### Create the keystore secret

Encode your keystore, then add the result as `KEYSTORE_BASE64` under
**Settings → Secrets and variables → Actions**:

```bash
base64 -w 0 release.jks   # Linux
base64 -i release.jks     # macOS
```

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("release.jks"))   # Windows
```

## Inputs

| Input                         | Required | Default               | Description                                                            |
|-------------------------------|----------|-----------------------|------------------------------------------------------------------------|
| `files`                       | yes      |                       | APKs and AABs to sign: paths, folders or glob patterns, one per line   |
| `keystore-base64`             | yes      |                       | Base64-encoded keystore (JKS or PKCS12)                                |
| `keystore-password`           | yes      |                       | Keystore password                                                      |
| `key-alias`                   | yes      |                       | Alias of the key to sign with                                          |
| `key-password`                | no       | the keystore password | Password for the key                                                   |
| `build-tools-version`         | no       | `36.0.0`              | See [Build-tools version](#build-tools-version)                        |
| `output-dir`                  | no       | `signed`              | Folder for the signed files                                            |
| `output-name`                 | no       |                       | File name for the signed file, when signing a single file              |
| `expected-certificate-sha256` | no       |                       | Fail unless the signing certificate has this SHA-256 fingerprint       |

## Outputs

| Output               | Description                                                                |
|----------------------|----------------------------------------------------------------------------|
| `signed-files`       | Paths of all signed files, one per line, relative to the workspace         |
| `signed-file`        | Path of the signed file. Empty when several files were signed              |
| `certificate-sha256` | SHA-256 fingerprint of the signing certificate                             |

## Build-tools version

Most projects can leave this out. It only chooses the version of Google's signing tools. The Android versions
your app supports come from `minSdk` and `targetSdk` in your own build.

| Value      | Result                                         |
|------------|------------------------------------------------|
| not set    | `36.0.0`                                       |
| `"35.0.1"` | Exactly that version                           |
| `"36"`     | The newest stable 36.x version                 |
| `"latest"` | The newest stable version                      |

If the runner does not have the version, the action downloads it from Google and checks it against Google's
published checksum. By using a downloaded version you accept the
[Android SDK license](https://developer.android.com/studio/terms).

### 16 KB page sizes

Google Play requires apps with native code that target Android 15 or later to support 16 KB memory pages.
With build-tools 35 or later, which includes the default, the action aligns uncompressed native libraries
(`.so` files) in APKs to 16 KB. The libraries must also be built for 16 KB pages, which signing cannot change. See
[Android's guide](https://developer.android.com/guide/practices/page-sizes).

## Requirements

GitHub's Linux x64, macOS and Windows runners have everything. Self-hosted runners need a JDK, for example from
`actions/setup-java`. Google provides no build-tools for Linux on ARM, so APKs cannot be signed there.

## Troubleshooting

| Message                                   | What to do                                                                 |
|-------------------------------------------|----------------------------------------------------------------------------|
| `Input '…' is required`                   | The secret is missing or misspelled, or the run comes from a fork          |
| `No APK or AAB found for '…'`             | Check the path, and that the build step ran in the same job                |
| `The keystore has no key with the alias`  | List the aliases with `keytool -list -keystore release.jks`                |
| `'keystore-base64' is not a keystore`     | Encode the keystore again and update the secret                            |

## Versioning

- `@v1` always points to the newest release. Use this to get fixes automatically.
- `@v1.5.0` is a fixed release and never moves.

### Releasing (maintainers)

Work on a short-lived branch and merge it into `main` through a pull request. Then tag the release:

```bash
git switch main && git pull
git tag -a v1.5.1 -m "v1.5.1"
git push origin v1.5.1
```

Pushing the tag publishes the GitHub release and moves `v1` to it. Nothing is published from a branch.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## License

[MIT](LICENSE)
