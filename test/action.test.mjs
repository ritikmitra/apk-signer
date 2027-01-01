import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { getBuildTools, newestMatch } from "../src/build-tools.mjs";
import { javaTool } from "../src/exec.mjs";
import { PASSWORD, apksigner, call, createApk, createBundle, createKeystore, zipalign } from "./fixture.mjs";

const MAIN = fileURLToPath(new URL("../src/main.mjs", import.meta.url));
const KEY_PASSWORD = "throwaway-key-password";
const MIN_SDKS = [21, 24, 28, 33];
const VERSIONS = ["33.0.2", "34.0.0", "35.0.1", "36.0.0", "37.0.0"];

const root = mkdtempSync(path.join(os.tmpdir(), "apk-signer-test-"));
const shared = path.join(root, "shared");
const base64 = (file) => readFileSync(file).toString("base64");
let keystore;
let jksKeystore;

before(() => {
  for (const minSdk of MIN_SDKS) createApk(path.join(shared, `min${minSdk}.apk`), { minSdk });
  createBundle(path.join(shared, "app.aab"));
  keystore = base64(createKeystore(path.join(shared, "test.p12")));
  jksKeystore = base64(createKeystore(path.join(shared, "test.jks"), { type: "JKS", keyPassword: KEY_PASSWORD }));
});
after(() => rmSync(root, { recursive: true, force: true }));

/** Runs the action in a new workspace holding `files`, a map from path to shared fixture. */
async function runAction(inputs, files = { "app-release-unsigned.apk": "min24.apk" }, workspace) {
  const home = workspace ? path.dirname(workspace) : mkdtempSync(path.join(root, "run-"));
  workspace ??= path.join(home, "workspace");
  const temp = path.join(home, "temp");
  mkdirSync(temp, { recursive: true });
  for (const [name, fixture] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(workspace, name)), { recursive: true });
    writeFileSync(path.join(workspace, name), readFileSync(path.join(shared, fixture)));
  }
  const all = {
    files: "app-release-unsigned.apk",
    "keystore-base64": keystore,
    "keystore-password": PASSWORD,
    "key-alias": "release",
    ...inputs,
  };
  const outputFile = path.join(home, "output");
  const summaryFile = path.join(home, "summary");
  writeFileSync(outputFile, "");
  writeFileSync(summaryFile, "");
  const child = spawn(process.execPath, [MAIN], {
    cwd: workspace,
    env: {
      ...process.env,
      ...{ GITHUB_WORKSPACE: workspace, RUNNER_TEMP: temp, GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile },
      ...Object.fromEntries(Object.entries(all).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value])),
    },
  });
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  const status = await new Promise((resolve) => child.on("close", resolve));

  // These hold for every run, whether it succeeds or fails.
  assert.deepEqual(readdirSync(temp), [], "temporary files were left behind");
  assert.ok(!log.includes(PASSWORD) && !log.includes(KEY_PASSWORD), "a password was printed");
  const output = readFileSync(outputFile, "utf8");
  return {
    status,
    log,
    workspace,
    signedFiles: output.match(/signed-files<<(\S+)\n(.*?)\n\1/s)?.[2].split("\n"),
    signedFile: output.match(/^signed-file=(.*)$/m)?.[1],
    certificate: output.match(/^certificate-sha256=(.*)$/m)?.[1],
    summary: readFileSync(summaryFile, "utf8"),
  };
}

async function expectSuccess(...args) {
  const result = await runAction(...args);
  assert.equal(result.status, 0, result.log);
  return result;
}

async function expectFailure(message, ...args) {
  const result = await runAction(...args);
  assert.equal(result.status, 1, result.log);
  const errors = result.log.split("\n").filter((line) => line.startsWith("::error::"));
  assert.equal(errors.length, 1, result.log);
  assert.match(errors[0], message);
  assert.equal(result.signedFiles, undefined);
  return result;
}

function checkApk(file, { minSdk = 24, pageSize = 16 } = {}) {
  const report = apksigner("verify", "--verbose", "--print-certs", file);
  assert.match(report, /CN=release/);
  // apksigner only reports the schemes that the supported Android versions rely on.
  assert.match(report, /v3 scheme.*: true/);
  if (minSdk < 28) assert.match(report, /v2 scheme.*: true/);
  if (minSdk < 24) assert.match(report, /v1 scheme.*: true/);
  zipalign("-c", "-P", String(pageSize), "4", file);
}

const checkBundle = (file) =>
  assert.match(call(javaTool("jarsigner"), ["-verify", "-verbose", "-certs", file]), /CN=release[^]*jar verified/);

const concurrency = os.availableParallelism();

test("the fixture is not aligned yet, so the alignment checks mean something", () => {
  assert.throws(() => zipalign("-c", "-P", "4", "4", path.join(shared, "min24.apk")));
});

describe("every build-tools version with every minSdk", { concurrency }, () => {
  for (const version of VERSIONS) {
    test(`build-tools ${version}`, async () => {
      const files = Object.fromEntries(MIN_SDKS.map((minSdk) => [`min${minSdk}.apk`, `min${minSdk}.apk`]));
      const { workspace, log } = await expectSuccess({ files: "*.apk", "build-tools-version": version }, files);
      const pageSize = Number.parseInt(version, 10) >= 35 ? 16 : 4;
      for (const minSdk of MIN_SDKS) checkApk(path.join(workspace, "signed", `min${minSdk}.apk`), { minSdk, pageSize });
      assert.match(log, new RegExp(`Using build-tools ${version}`));
      assert.equal(log.includes("::warning::"), pageSize === 4);
    });
  }
});

describe("signing", { concurrency }, () => {
  test("one APK with the default settings", async () => {
    const result = await expectSuccess({});
    assert.deepEqual(result.signedFiles, ["signed/app-release.apk"]);
    assert.equal(result.signedFile, "signed/app-release.apk");
    assert.match(result.certificate, /^[0-9a-f]{64}$/);
    assert.match(result.summary, /signed\/app-release\.apk/);
    assert.deepEqual(readdirSync(path.join(result.workspace, "signed")), ["app-release.apk"]);
    checkApk(path.join(result.workspace, result.signedFile));
  });

  test("APKs and bundles together, from a folder, a pattern and a path", async () => {
    const result = await expectSuccess(
      { files: "apks\nbundles/**/*.aab\n\n  one [x] file.apk  " },
      {
        "apks/arm64/a-unsigned.apk": "min21.apk",
        "apks/x86/b.apk": "min24.apk",
        "bundles/release/app.aab": "app.aab",
        "one [x] file.apk": "min24.apk",
      },
    );
    assert.deepEqual(result.signedFiles, ["signed/a.apk", "signed/b.apk", "signed/app.aab", "signed/one [x] file.apk"]);
    assert.equal(result.signedFile, "");
    checkApk(path.join(result.workspace, "signed/a.apk"), { minSdk: 21 });
    checkApk(path.join(result.workspace, "signed/one [x] file.apk"));
    checkBundle(path.join(result.workspace, "signed/app.aab"));
  });

  test("a second run does not sign its own output again", async () => {
    const { workspace } = await expectSuccess({ files: "**/*.apk" });
    const second = await expectSuccess({ files: "**/*.apk" }, {}, workspace);
    assert.deepEqual(second.signedFiles, ["signed/app-release.apk"]);
  });

  test("output-dir and output-name", async () => {
    const result = await expectSuccess({ "output-dir": "out/final", "output-name": "my-app-1.0" });
    assert.equal(result.signedFile, "out/final/my-app-1.0.apk");
    checkApk(path.join(result.workspace, result.signedFile));
  });

  test("a JKS keystore whose key has its own password", async () => {
    const result = await expectSuccess(
      { files: "*", "keystore-base64": jksKeystore, "key-password": KEY_PASSWORD },
      { "a.apk": "min24.apk", "b.aab": "app.aab" },
    );
    checkApk(path.join(result.workspace, "signed/a.apk"));
    checkBundle(path.join(result.workspace, "signed/b.aab"));
  });

  test("the expected certificate, in the format keytool prints", async () => {
    const { certificate, workspace } = await expectSuccess({});
    const fingerprint = certificate.toUpperCase().match(/../g).join(":");
    await expectSuccess({ "expected-certificate-sha256": fingerprint }, {}, workspace);
  });

  test("the version forms '36' and 'latest', and base64 with line breaks", async () => {
    const wrapped = keystore.replace(/(.{76})/g, "$1\n");
    const [major, latest] = await Promise.all([
      expectSuccess({ "build-tools-version": "36", "keystore-base64": wrapped }),
      expectSuccess({ "build-tools-version": "latest" }),
    ]);
    assert.match(major.log, /Using build-tools 36\.\d+\.\d+/);
    assert.match(latest.log, /Using build-tools \d+\.\d+\.\d+\n/);
  });
});

describe("clear failures", { concurrency }, () => {
  for (const name of ["files", "keystore-base64", "keystore-password", "key-alias"]) {
    test(`missing ${name}`, () => expectFailure(new RegExp(`Input '${name}' is required`), { [name]: "" }));
  }
  test("no matching file", () => expectFailure(/No APK or AAB found for 'nope\/\*\.apk'/, { files: "nope/*.apk" }));
  test("a file of another type", () => expectFailure(/is not an APK or AAB/, { files: "a.txt" }, { "a.txt": "app.aab" }));
  test("invalid base64", () => expectFailure(/not valid base64/, { "keystore-base64": "@@@" }));
  test("base64 that is not a keystore", () =>
    expectFailure(/is not a keystore/, { "keystore-base64": Buffer.from("hello there").toString("base64") }));
  test("wrong keystore password", () => expectFailure(/Wrong 'keystore-password'/, { "keystore-password": "wrong-one" }));
  test("wrong alias", () => expectFailure(/no key with the alias 'nope'/, { "key-alias": "nope" }));
  test("wrong key password", async () => {
    const files = { "a.apk": "min24.apk", "b.aab": "app.aab" };
    const inputs = { files: "*", "keystore-base64": jksKeystore, "key-password": "wrong-one" };
    const { workspace } = await expectFailure(/Could not sign 'a\.apk'.*Could not sign 'b\.aab'|Could not sign 'b\.aab'.*Could not sign 'a\.apk'/, inputs, files);
    assert.deepEqual(readdirSync(path.join(workspace, "signed")), []);
  });
  test("unexpected certificate", () =>
    expectFailure(/The signing certificate is/, { "expected-certificate-sha256": "00".repeat(32) }));
  test("a bundle that is already signed", async () => {
    const { workspace } = await expectSuccess({ files: "app.aab" }, { "app.aab": "app.aab" });
    await expectFailure(/already signed/, { files: "signed/app.aab", "output-dir": "again" }, {}, workspace);
  });
  test("output-name with several files", () =>
    expectFailure(/works with a single file/, { files: "*.apk", "output-name": "x" }, { "a.apk": "min24.apk", "b.apk": "min24.apk" }));
  test("output-name with a folder", () => expectFailure(/must be a file name/, { "output-name": "../x" }));
  test("two files with the same name", () =>
    expectFailure(/would both become/, { files: "**/*.apk" }, { "a/app.apk": "min24.apk", "b/app.apk": "min24.apk" }));
  test("an output that would overwrite its input", () =>
    expectFailure(/would be overwritten/, { files: "a.apk", "output-dir": "." }, { "a.apk": "min24.apk" }));
  test("invalid version", () => expectFailure(/Invalid build-tools-version/, { "build-tools-version": "newest" }));
  test("version that does not exist", () => expectFailure(/36\.9\.9 does not exist/, { "build-tools-version": "36.9.9" }));
});

describe("build-tools", () => {
  test("newestMatch ignores previews and similar majors", () => {
    const versions = ["3.6.0", "36.0.0", "36.1.0", "36.10.0", "36.2.0", "37.0.0", "38.0.0-rc2"];
    assert.equal(newestMatch(versions, "36"), "36.10.0");
    assert.equal(newestMatch(versions, "36.1"), "36.1.0");
    assert.equal(newestMatch(versions, "latest"), "37.0.0");
    assert.equal(newestMatch(versions, "3"), "3.6.0");
    assert.equal(newestMatch(versions, "99"), undefined);
  });

  test("a download with the wrong checksum is rejected and not kept", async (t) => {
    const hosts = ["linux", "macosx", "windows"];
    const archives = hosts.map((host) => `<archive><checksum type="sha1">00</checksum><url>x.zip</url><host-os>${host}</host-os></archive>`);
    const list = `<remotePackage path="build-tools;99.0.0">${archives.join("")}</remotePackage>`;
    t.mock.method(globalThis, "fetch", async (url) => new Response(url.endsWith(".xml") ? list : "tampered"));
    const cache = mkdtempSync(path.join(root, "cache-"));
    const previous = process.env.RUNNER_TOOL_CACHE;
    process.env.RUNNER_TOOL_CACHE = cache;
    t.after(() => (previous === undefined ? delete process.env.RUNNER_TOOL_CACHE : (process.env.RUNNER_TOOL_CACHE = previous)));
    await assert.rejects(getBuildTools("99.0.0"), /Checksum mismatch/);
    assert.ok(!existsSync(path.join(cache, "apk-signer-build-tools", "99.0.0")));
  });
});
