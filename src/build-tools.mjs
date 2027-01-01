import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserError, javaTool, run } from "./exec.mjs";

const REPOSITORY = "https://dl.google.com/android/repository/";
const HOST_OS = { linux: "linux", darwin: "macosx", win32: "windows" }[process.platform];
const ZIPALIGN = process.platform === "win32" ? "zipalign.exe" : "zipalign";

const toolsIn = (dir) => ({
  zipalign: path.join(dir, ZIPALIGN),
  apksigner: path.join(dir, "lib", "apksigner.jar"),
});
const isComplete = (dir) => Object.values(toolsIn(dir)).every((file) => existsSync(file));

/** Folders that may hold build-tools versions: the runner's SDK, then our own downloads. */
function searchDirs() {
  const cache = process.env.RUNNER_TOOL_CACHE || path.join(os.tmpdir(), "apk-signer");
  const downloads = path.join(cache, "apk-signer-build-tools");
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT].filter(Boolean);
  return { downloads, all: [...sdks.map((sdk) => path.join(sdk, "build-tools")), downloads] };
}

const findInstalled = (version) =>
  searchDirs().all.map((dir) => path.join(dir, version)).find(isComplete);

const isStable = (version) => /^\d+\.\d+\.\d+$/.test(version);

/** Newest stable version that equals or starts with `wanted`; any version for "latest". */
export function newestMatch(versions, wanted) {
  return versions
    .filter((version) => isStable(version) && (wanted === "latest" || `${version}.`.startsWith(`${wanted}.`)))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
}

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw new UserError(`Could not download ${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

/** Google's package list, as a map from build-tools version to this system's download. */
async function fetchPackages() {
  const xml = (await download(`${REPOSITORY}repository2-3.xml`)).toString("utf8");
  const packages = new Map();
  for (const [, version, body] of xml.matchAll(
    /<remotePackage path="build-tools;([^"]+)"[^>]*>(.*?)<\/remotePackage>/gs,
  )) {
    for (const [, archive] of body.matchAll(/<archive>(.*?)<\/archive>/gs)) {
      const field = (name) => archive.match(new RegExp(`<${name}[^>]*>([^<]+)</${name}>`))?.[1];
      if (field("host-os") === HOST_OS) {
        packages.set(version, { url: REPOSITORY + field("url"), sha1: field("checksum") });
      }
    }
  }
  return packages;
}

async function install(version, { url, sha1 }) {
  console.log(`Downloading build-tools ${version} from ${url}`);
  const zip = await download(url);
  if (createHash("sha1").update(zip).digest("hex") !== sha1) {
    throw new UserError(`Checksum mismatch for ${url}`);
  }
  const { downloads } = searchDirs();
  const target = path.join(downloads, version);
  const temp = path.join(downloads, `.${randomUUID()}`);
  mkdirSync(temp, { recursive: true });
  try {
    writeFileSync(path.join(temp, "package.zip"), zip);
    // A JDK's jar tool unpacks zip files the same way on every system.
    await run(javaTool("jar"), ["xf", "package.zip"], { cwd: temp });
    const unpacked = readdirSync(temp).map((name) => path.join(temp, name)).find(isComplete);
    if (!unpacked) throw new UserError(`build-tools ${version} does not contain zipalign and apksigner`);
    chmodSync(toolsIn(unpacked).zipalign, 0o755);
    rmSync(target, { recursive: true, force: true });
    renameSync(unpacked, target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return target;
}

/** Resolves "36.0.0", "36" or "latest" and returns the tools, downloading them if necessary. */
export async function getBuildTools(wanted) {
  if (wanted !== "latest" && !/^\d+(\.\d+){0,2}$|^\d+\.\d+\.\d+-rc\d+$/.test(wanted)) {
    throw new UserError(`Invalid build-tools-version '${wanted}'. Use a version such as 36.0.0, 36 or latest`);
  }
  const exact = /^\d+\.\d+\.\d+/.test(wanted);
  let version = wanted;
  let dir = exact ? findInstalled(version) : undefined;
  if (!dir) {
    const packages = await fetchPackages();
    version = exact ? wanted : newestMatch([...packages.keys()], wanted);
    if (!packages.has(version)) throw new UserError(`build-tools ${wanted} does not exist`);
    dir = findInstalled(version) ?? (await install(version, packages.get(version)));
  }
  return { version, major: Number.parseInt(version, 10), ...toolsIn(dir) };
}
