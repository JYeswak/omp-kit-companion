// Shared CLI boundary for the backend and journey skills. The release bundles
// this module so the packaged scripts use the embedded Bun and the same kitlib.
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const bunRuntime = typeof Bun !== "undefined";
export const run = bunRuntime ? (await import("../src/kitlib/run.ts")).run : undefined;
export const ownedTmp = bunRuntime ? (await import("../src/kitlib/tmp.ts")).ownedTmp : undefined;

const runtimeFlags = ["run", "--no-env-file", "--config=/dev/null"];

// Preserve the documented `node check.mjs --selftest` source entry without a
// second subprocess implementation. In a release use the embedded runtime.
export function enterRuntime(root) {
  if (typeof Bun === "undefined") {
    const script = process.argv[1];
    const kit = join(root, "bin", "omp-kit");
    if (typeof process.execve !== "function") {
      throw new Error("Use omp-kit or Bun directly; the Node entry requires process.execve support.");
    }
    if (existsSync(join(root, "release-manifest.json"))) {
      process.execve(kit, [kit, ...runtimeFlags, script, ...process.argv.slice(2)], { ...process.env, BUN_BE_BUN: "1" });
    } else {
      process.execve("/usr/bin/env", ["env", "bun", ...runtimeFlags, script, ...process.argv.slice(2)], process.env);
    }
  }
  // Only interpreter invocations carry the embedded-runtime toggle. Do not
  // forward it to verifier argv or other tools invoked by the project.
  delete process.env.BUN_BE_BUN;
}

export function enterSkillRuntime(url) {
  enterRuntime(fileURLToPath(new URL("../../..", url)));
}

export async function runProcess(argv, { cwd, env, timeout, maxBuffer, script = false }) {
  const result = await run(script ? [process.execPath, ...runtimeFlags, ...argv] : argv, {
    cwd, env: script ? { ...(env ?? process.env), BUN_BE_BUN: "1" } : env,
    deadline_s: timeout / 1000, max_output_bytes: maxBuffer, max_total_bytes: maxBuffer,
  });
  const signal = result.rc < 0 ? Object.keys(constants.signals).find(key => constants.signals[key] === -result.rc) : null;
  const error = result.timed_out || result.killed
    ? Object.assign(new Error("process timeout"), { code: "ETIMEDOUT" })
    : result.truncated ? new Error("process output limit exceeded") : undefined;
  return { status: result.rc >= 0 && result.rc !== null ? result.rc : null, signal, error,
    stdout: Buffer.from(result.stdout.buffer, result.stdout.byteOffset, result.stdout.byteLength),
    stderr: Buffer.from(result.stderr.buffer, result.stderr.byteOffset, result.stderr.byteLength) };
}
