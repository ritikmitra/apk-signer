// Used by the "workflow" job in CI: `create` prepares files to sign, `check` inspects the result.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { PASSWORD, apksigner, createApk, createBundle, createKeystore, zipalign } from "./fixture.mjs";

if (process.argv[2] === "create") {
  createApk("build/app-release-unsigned.apk");
  createBundle("build/app-release.aab");
  const keystore = createKeystore(path.join(process.env.RUNNER_TEMP, "test.p12"));
  appendFileSync(process.env.GITHUB_OUTPUT, `keystore=${readFileSync(keystore).toString("base64")}\npassword=${PASSWORD}\n`);
} else {
  assert.deepEqual(process.env.SIGNED_FILES.split("\n"), ["signed/app-release.apk", "signed/app-release.aab"]);
  const report = apksigner("verify", "--print-certs", "signed/app-release.apk");
  assert.match(report, /CN=release/);
  assert.ok(report.includes(process.env.CERTIFICATE));
  zipalign("-c", "-P", "16", "4", "signed/app-release.apk");
}
