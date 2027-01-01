# Sign Android APK

A Docker-based GitHub Action that aligns, signs and verifies an Android APK using your keystore.

## Usage

```yaml
name: Sign APK
on: [push]

jobs:
  sign:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      # ... build your unsigned release APK here ...

      - name: Sign APK
        id: sign
        uses: ritikmitra/apk-signer@v1
        with:
          apk-path: app/build/outputs/apk/release/app-release-unsigned.apk
          keystore-base64: ${{ secrets.KEYSTORE_BASE64 }}
          keystore-password: ${{ secrets.KEYSTORE_PASSWORD }}
          key-alias: ${{ secrets.KEY_ALIAS }}
          key-password: ${{ secrets.KEY_PASSWORD }}

      - uses: actions/upload-artifact@v7
        with:
          name: signed-apk
          path: ${{ steps.sign.outputs.signedReleaseFile }}
```

The action runs on Linux runners only.

To create the `KEYSTORE_BASE64` secret, encode your keystore and paste the result into
**Settings → Secrets and variables → Actions**:

```bash
base64 -w 0 release.jks   # Linux
base64 -i release.jks     # macOS
```

## Inputs

| Input                 | Required | Default  | Description                                        |
|-----------------------|----------|----------|----------------------------------------------------|
| `apk-path`            | yes      |          | Path to the APK to sign, relative to the workspace |
| `keystore-base64`     | yes      |          | Base64-encoded keystore file                       |
| `keystore-password`   | yes      |          | Keystore password                                  |
| `key-alias`           | yes      |          | Alias of the key to sign with                      |
| `key-password`        | yes      |          | Key password                                       |
| `sdk-version`         | no       | `12.0`   | Android command-line tools version                 |
| `build-tools-version` | no       | `36.0.0` | Android build-tools version                        |

Supported `sdk-version` values: `7.0`, `8.0`, `9.0`, `10.0`, `11.0`, `12.0`, `13.0`, `16.0`, `20.0`.

### 16 KB page sizes

Google Play requires apps with native code that target Android 15 or later to support 16 KB memory pages.
With `build-tools-version` 35.0.0 or later, which includes the default, the action aligns uncompressed
native libraries (`.so` files) in the APK to 16 KB. Older versions align to 4 KB and print a warning.

The libraries themselves must also be built for 16 KB pages, which signing cannot change. See
[Android's guide](https://developer.android.com/guide/practices/page-sizes).

## Outputs

| Output              | Description                                                         |
|---------------------|---------------------------------------------------------------------|
| `signedReleaseFile` | Path to the signed APK, relative to the workspace (`signed.apk`)    |

## Versioning

Releases follow [semantic versioning](https://semver.org).

- `@v1` always points to the newest `v1.x.y` release. Use this to get fixes automatically.
- `@v1.1.0` is a fixed release and never moves.

### Releasing (maintainers)

Work on a short-lived branch and merge it into `main` through a pull request. Then tag the release:

```bash
git switch main && git pull
git tag -a v1.2.3 -m "v1.2.3"
git push origin v1.2.3
```

Pushing the tag publishes the GitHub release and moves `v1` to it. Nothing is published from a branch,
and versions are always tags, never branches.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## License

[MIT](LICENSE)
