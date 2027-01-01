import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** An error whose message is meant for the user, shown without a stack trace. */
export class UserError extends Error {}

const exe = process.platform === "win32" ? ".exe" : "";

/** Path of a JDK tool: from JAVA_HOME, which setup-java sets, or else from PATH. */
export function javaTool(name) {
  const inHome = process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, "bin", name + exe);
  return inHome && existsSync(inHome) ? inHome : name;
}

// Tools get the passwords they need by name, never every input.
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("INPUT_")),
);

/** Runs a program without a shell and returns its output. Rejects if it fails. */
export function run(command, args, { env = {}, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...baseEnv, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => {
      const missing = error.code === "ENOENT";
      reject(
        missing
          ? new UserError(`'${command}' was not found. Java comes from a JDK, for example with actions/setup-java`)
          : error,
      );
    });
    child.on("close", (code) => {
      if (code === 0) return resolve(output);
      const error = new Error(`${path.basename(command)} failed with exit code ${code}`);
      error.output = output.trim();
      reject(error);
    });
  });
}
