// Measures whole runs of the action and adds the median times to the job summary.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PASSWORD, createApk, createBundle, createKeystore } from "./fixture.mjs";

const RUNS = 5;
const MAIN = fileURLToPath(new URL("../src/main.mjs", import.meta.url));
const workspace = mkdtempSync(path.join(os.tmpdir(), "apk-signer-benchmark-"));
const at = (...parts) => path.join(workspace, ...parts);

createApk(at("small.apk"));
createApk(at("large.apk"), { content: randomBytes(100_000_000) });
for (let i = 1; i <= 8; i++) createApk(at("split", `split-${i}.apk`));
createBundle(at("app.aab"));
const keystore = readFileSync(createKeystore(at("test.p12"))).toString("base64");

const cases = { "1 small APK": "small.apk", "1 APK of 100 MB": "large.apk", "8 small APKs": "split", "1 small AAB": "app.aab" };
const rows = Object.entries(cases).map(([name, files]) => {
  const times = Array.from({ length: RUNS }, () => {
    const start = performance.now();
    const result = spawnSync(process.execPath, [MAIN], {
      encoding: "utf8",
      env: {
        ...process.env,
        ...{ GITHUB_WORKSPACE: workspace, GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "" },
        ...{ INPUT_FILES: files, "INPUT_KEYSTORE-BASE64": keystore, "INPUT_KEYSTORE-PASSWORD": PASSWORD, "INPUT_KEY-ALIAS": "release" },
      },
    });
    if (result.status !== 0) throw new Error(result.stdout + result.stderr);
    return (performance.now() - start) / 1000;
  }).sort((a, b) => a - b);
  return `| ${name} | ${times[Math.floor(RUNS / 2)].toFixed(2)} s | ${times[0].toFixed(2)} s | ${times.at(-1).toFixed(2)} s |`;
});
rmSync(workspace, { recursive: true });

const table = `### Benchmark\n\n| Case | Median of ${RUNS} | Fastest | Slowest |\n|---|---|---|---|\n${rows.join("\n")}\n`;
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);
