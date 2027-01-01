// Builds throwaway APKs, app bundles and keystores, so that tests need no secrets or binary files.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { javaTool } from "../src/exec.mjs";

export const PASSWORD = "throwaway-store-password";
const exe = process.platform === "win32" ? ".exe" : "";
const sdk = process.env.ANDROID_HOME;
const newest = (dir, usable) =>
  readdirSync(dir)
    .filter((name) => existsSync(path.join(dir, name, usable)))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((name) => path.join(dir, name))
    .at(-1);
const buildTools = newest(path.join(sdk, "build-tools"), `aapt2${exe}`);
const androidJar = path.join(newest(path.join(sdk, "platforms"), "android.jar"), "android.jar");

export const call = (command, args, options) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
export const apksigner = (...args) => call(javaTool("java"), ["-jar", path.join(buildTools, "lib", "apksigner.jar"), ...args]);
export const zipalign = (...args) => call(path.join(buildTools, `zipalign${exe}`), args);

/** An APK with an uncompressed, misaligned native library of `size` bytes. */
export function createApk(file, { minSdk = 24, content = Buffer.alloc(20_000) } = {}) {
  const temp = mkdtempSync(path.join(os.tmpdir(), "fixture-"));
  const manifest = fileURLToPath(new URL("AndroidManifest.xml", import.meta.url));
  const apk = path.join(temp, "fixture.apk");
  call(path.join(buildTools, `aapt2${exe}`), [
    ...["link", "--manifest", manifest, "-I", androidJar, "-o", apk],
    ...["--min-sdk-version", String(minSdk), "--target-sdk-version", "35"],
  ]);
  mkdirSync(path.join(temp, "lib", "arm64-v8a"), { recursive: true });
  writeFileSync(path.join(temp, "lib", "arm64-v8a", "libfixture.so"), content);
  call(javaTool("jar"), ["uf0M", apk, "-C", temp, "lib/arm64-v8a/libfixture.so"]);
  mkdirSync(path.dirname(file), { recursive: true });
  rmSync(file, { force: true });
  renameSync(apk, file);
  rmSync(temp, { recursive: true });
}

/** A zip laid out like an app bundle, which is all that jarsigner looks at. */
export function createBundle(file) {
  const temp = mkdtempSync(path.join(os.tmpdir(), "fixture-"));
  mkdirSync(path.join(temp, "base", "manifest"), { recursive: true });
  writeFileSync(path.join(temp, "BundleConfig.pb"), "config");
  writeFileSync(path.join(temp, "base", "manifest", "AndroidManifest.xml"), "manifest");
  mkdirSync(path.dirname(file), { recursive: true });
  call(javaTool("jar"), ["cfM", file, "-C", temp, "BundleConfig.pb", "-C", temp, "base"]);
  rmSync(temp, { recursive: true });
}

/** A keystore with two keys, to prove that key-alias is honoured. Returns it as base64. */
export function createKeystore(file, { type = "PKCS12", keyPassword = PASSWORD } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  for (const alias of ["decoy", "release"]) {
    call(javaTool("keytool"), [
      ...["-genkeypair", "-keystore", file, "-storetype", type, "-storepass", PASSWORD, "-keypass", keyPassword],
      ...["-alias", alias, "-dname", `CN=${alias}`, "-keyalg", "RSA", "-keysize", "2048", "-validity", "1"],
    ]);
  }
  return file;
}
