import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getBuildTools } from "./build-tools.mjs";
import { UserError, javaTool, run } from "./exec.mjs";

const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
const relative = (file) => path.relative(workspace, file).replaceAll(path.sep, "/");
const isApk = (file) => file.toLowerCase().endsWith(".apk");
const isSignable = (file) => /\.(apk|aab)$/i.test(file);
// Keeps tool messages in English, because some of them are matched below.
const ENGLISH = "-J-Duser.language=en";

const input = (name) => (process.env[`INPUT_${name.toUpperCase()}`] ?? "").trim();

function requiredInput(name) {
  const value = input(name);
  // GitHub does not enforce `required: true`, and an unset secret arrives as an empty string.
  if (!value) throw new UserError(`Input '${name}' is required`);
  return value;
}

/** Expands paths, folders and glob patterns into a sorted list of APK and AAB files. */
function findFiles(patterns, outputDir) {
  const found = new Set();
  for (const pattern of patterns) {
    const literal = path.resolve(workspace, pattern);
    const stat = statSync(literal, { throwIfNoEntry: false });
    let matches;
    if (stat?.isFile()) {
      if (!isSignable(literal)) throw new UserError(`'${pattern}' is not an APK or AAB`);
      matches = [literal];
    } else {
      const glob = process.platform === "win32" ? pattern.replaceAll("\\", "/") : pattern;
      matches = globSync(stat?.isDirectory() ? "**/*" : glob, { cwd: stat?.isDirectory() ? literal : workspace })
        .map((match) => path.resolve(stat?.isDirectory() ? literal : workspace, match))
        // Files signed by an earlier run are not inputs.
        .filter((file) => isSignable(file) && !file.startsWith(outputDir + path.sep) && statSync(file).isFile());
    }
    if (matches.length === 0) throw new UserError(`No APK or AAB found for '${pattern}'`);
    matches.forEach((file) => found.add(file));
  }
  return [...found].sort();
}

/** Decides where each signed file goes: app-release-unsigned.apk becomes signed/app-release.apk. */
function planOutputs(files, outputDir, outputName) {
  if (outputName && files.length > 1) {
    throw new UserError(`'output-name' works with a single file, but ${files.length} files were found`);
  }
  if (outputName && path.basename(outputName) !== outputName) {
    throw new UserError("'output-name' must be a file name. Use 'output-dir' for the folder");
  }
  const sources = new Map();
  return files.map((source) => {
    const extension = path.extname(source);
    let name = path.basename(source, extension).replace(/-unsigned$/, "") + extension;
    if (outputName) name = outputName.toLowerCase().endsWith(extension.toLowerCase()) ? outputName : outputName + extension;
    const target = path.join(outputDir, name);
    if (target === source) throw new UserError(`'${relative(source)}' would be overwritten. Use another 'output-dir'`);
    const clash = sources.get(target.toLowerCase());
    if (clash) {
      throw new UserError(`'${relative(clash)}' and '${relative(source)}' would both become '${relative(target)}'. Sign them in separate steps`);
    }
    sources.set(target.toLowerCase(), source);
    return { source, target };
  });
}

/** Reads the certificate, which also checks the keystore, password and alias before any signing. */
async function readCertificate({ keystore, alias, env }, tempDir) {
  const file = path.join(tempDir, "certificate.der");
  try {
    await run(
      javaTool("keytool"),
      [ENGLISH, "-exportcert", "-keystore", keystore, "-storepass:env", "KEYSTORE_PASSWORD", "-alias", alias, "-file", file],
      { env },
    );
  } catch (error) {
    if (/password was incorrect/i.test(error.output)) throw new UserError("Wrong 'keystore-password'");
    if (/alias .* does not exist/i.test(error.output)) throw new UserError(`The keystore has no key with the alias '${alias}'`);
    if (/keystore format|toDerInputStream|DerInputStream|short read|EOFException/i.test(error.output ?? "")) {
      throw new UserError("'keystore-base64' is not a keystore");
    }
    throw error;
  }
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function signApk({ source, target }, key, tools, tempDir, certificate) {
  const aligned = path.join(tempDir, `${randomUUID()}.apk`);
  // Google Play requires 16 KB alignment of native libraries for apps targeting Android 15 or later.
  await run(tools.zipalign, [...(tools.major >= 35 ? ["-P", "16"] : ["-p"]), "4", source, aligned]);
  const apksigner = (...args) => run(javaTool("java"), ["-jar", tools.apksigner, ...args], { env: key.env });
  await apksigner(
    "sign",
    ...["--ks", key.keystore, "--ks-key-alias", key.alias],
    ...["--ks-pass", "env:KEYSTORE_PASSWORD", "--key-pass", "env:KEY_PASSWORD"],
    // A v4 signature is a separate .idsig file that only `adb install --incremental` uses.
    ...["--v4-signing-enabled", "false", "--out", target, aligned],
  );
  rmSync(aligned);
  const report = await apksigner("verify", "--print-certs", target);
  if (!report.includes(certificate)) throw new Error(`${relative(target)} is signed with another certificate`);
}

async function signBundle({ source, target }, key) {
  const jar = (tool, ...args) => run(javaTool(tool), [ENGLISH, ...args], { env: key.env });
  // jarsigner would add a second signature, which Google Play rejects.
  if (/^META-INF\/[^/]+\.(RSA|DSA|EC)\s*$/im.test(await jar("jar", "tf", source))) {
    throw new UserError(`'${relative(source)}' is already signed. Build it without a signing config`);
  }
  await jar(
    "jarsigner",
    ...["-sigalg", "SHA256withRSA", "-digestalg", "SHA-256", "-keystore", key.keystore],
    ...["-storepass:env", "KEYSTORE_PASSWORD", "-keypass:env", "KEY_PASSWORD"],
    ...["-signedjar", target, source, key.alias],
  );
  // jarsigner -verify also exits with 0 for an unsigned file.
  if (!/jar verified/.test(await jar("jarsigner", "-verify", target))) {
    throw new Error(`${relative(target)} could not be verified`);
  }
}

/** Runs `task` for every item, at most one per CPU at a time, and returns the errors. */
async function forEachParallel(items, task) {
  const queue = [...items];
  const errors = [];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      await task(item).catch((error) => errors.push(error));
    }
  };
  await Promise.all(Array.from({ length: Math.min(os.availableParallelism(), items.length) }, worker));
  return errors;
}

function writeOutputs(targets, certificate, version) {
  const files = targets.map(relative);
  if (process.env.GITHUB_OUTPUT) {
    const end = randomUUID();
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `signed-files<<${end}\n${files.join("\n")}\n${end}\n` +
        `signed-file=${files.length === 1 ? files[0] : ""}\ncertificate-sha256=${certificate}\n`,
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = targets.map((file) => `| \`${relative(file)}\` | ${(statSync(file).size / 1e6).toFixed(2)} MB |`);
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Signed Android files\n\n| File | Size |\n|---|---|\n${rows.join("\n")}\n\n` +
        `Certificate SHA-256: \`${certificate}\`${version ? `<br>Build-tools: ${version}` : ""}\n\n`,
    );
  }
}

async function main(tempDir) {
  const patterns = requiredInput("files").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const keystoreBase64 = requiredInput("keystore-base64").replace(/\s/g, "");
  const keystorePassword = requiredInput("keystore-password");
  const alias = requiredInput("key-alias");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(keystoreBase64)) throw new UserError("Input 'keystore-base64' is not valid base64");
  const expected = input("expected-certificate-sha256").replace(/[:\s]/g, "").toLowerCase();

  const outputDir = path.resolve(workspace, input("output-dir") || "signed");
  const jobs = planOutputs(findFiles(patterns, outputDir), outputDir, input("output-name"));

  const key = {
    keystore: path.join(tempDir, "keystore"),
    alias,
    env: { KEYSTORE_PASSWORD: keystorePassword, KEY_PASSWORD: input("key-password") || keystorePassword },
  };
  writeFileSync(key.keystore, Buffer.from(keystoreBase64, "base64"), { mode: 0o600 });

  // App bundles are signed by the JDK alone, so build-tools are only needed for APKs.
  const needsBuildTools = jobs.some((job) => isApk(job.source));
  const [certificate, tools] = await Promise.all([
    readCertificate(key, tempDir),
    needsBuildTools ? getBuildTools(input("build-tools-version") || "36.0.0") : undefined,
  ]);
  if (expected && expected !== certificate) {
    throw new UserError(`The signing certificate is ${certificate}, but 'expected-certificate-sha256' is ${expected}`);
  }
  if (tools) console.log(`Using build-tools ${tools.version}`);
  if (tools?.major < 35) {
    console.log(`::warning::build-tools ${tools.version} aligns native libraries to 4 KB only. Use 35.0.0 or later for the 16 KB alignment that Google Play requires`);
  }

  mkdirSync(outputDir, { recursive: true });
  const errors = await forEachParallel(jobs, async (job) => {
    try {
      await (isApk(job.source) ? signApk(job, key, tools, tempDir, certificate) : signBundle(job, key));
    } catch (error) {
      // Never leave a half-finished file that a later step could publish.
      rmSync(job.target, { force: true });
      if (error.output) console.log(error.output);
      if (error instanceof UserError) throw error;
      throw new UserError(`Could not sign '${relative(job.source)}': ${error.message}. If the log mentions a key password, check 'key-password'`);
    }
    console.log(`Signed ${relative(job.source)} -> ${relative(job.target)}`);
  });
  if (errors.length > 0) throw new UserError(errors.map((error) => error.message).join("\n"));
  writeOutputs(jobs.map((job) => job.target), certificate, tools?.version);
}

// The keystore lives outside the workspace, so that it can never end up in an artifact.
const tempDir = mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "apk-signer-"));
const cleanUp = () => rmSync(tempDir, { recursive: true, force: true });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanUp();
    process.exit(1);
  });
}

try {
  await main(tempDir);
} catch (error) {
  process.exitCode = 1;
  if (!(error instanceof UserError)) console.log(error.output ?? error.stack);
  console.log(`::error::${error.message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
} finally {
  cleanUp();
}
