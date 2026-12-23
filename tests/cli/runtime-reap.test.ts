#!/bin/sh
// 2>/dev/null; if [ "${1:-}" = "--plant" ]; then OMP_KIT_REAP_FORCE_LIVE=1 exec bun test "$0" -t "creating pid is gone"; fi
import { strict as assert } from "node:assert";
import { mkdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "bun:test";
import { reapRuntimeSandboxes } from "../../src/runtime.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";

let cases: OwnedTmp[] = [];
afterEach(() => {
	for (const c of cases) {
		try {
			c.cleanup();
		} catch { /* best-effort */ }
	}
	cases = [];
});

function caseRoot(): string {
	const c = ownedTmp("runtime-reap-case");
	cases.push(c);
	return c.path;
}

/** A pid that has exited and has not been reused: verified ESRCH at call time. */
function deadPid(): number {
	for (let i = 0; i < 25; i++) {
		const result = runSync(["sh", "-c", "echo $$"], { deadline_s: fixtureDeadlineS() });
		const pid = Number(new TextDecoder().decode(result.stdout).trim());
		if (!Number.isSafeInteger(pid) || pid <= 1) continue;
		try {
			process.kill(pid, 0);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") return pid;
		}
	}
	throw new Error("could not find a dead pid for the reap fixture");
}

/** tempsafe: fixture content inside an ownedTmp root, not a temp dir itself. */
function plantSandbox(root: string, name: string, aged: boolean): string {
	const full = join(root, name);
	mkdirSync(full, { mode: 0o700 });
	if (aged) {
		const old = new Date(Date.now() - 20 * 60 * 1000);
		utimesSync(full, old, old);
	}
	return full;
}

function exists(path: string): boolean {
	try {
		statSync(path);
		return true;
	} catch {
		return false;
	}
}

test("orphan with creating pid is gone is removed and reported", () => {
	const root = caseRoot();
	const pid = deadPid();
	const name = `omp-kit-runtime.${pid}.abcdef`;
	const full = plantSandbox(root, name, true);
	const removed = reapRuntimeSandboxes(root);
	assert.ok(removed.includes(name), `expected ${name} in removed, got ${JSON.stringify(removed)}`);
	assert.equal(exists(full), false);
});

test("sandbox whose creator is still alive is kept", () => {
	const root = caseRoot();
	const name = `omp-kit-runtime.${process.pid}.abcdef`;
	const full = plantSandbox(root, name, true);
	const removed = reapRuntimeSandboxes(root);
	assert.equal(removed.includes(name), false);
	assert.equal(exists(full), true);
});

test("dead sandbox inside the grace period is kept", () => {
	const root = caseRoot();
	const pid = deadPid();
	const name = `omp-kit-runtime.${pid}.abcdef`;
	const full = plantSandbox(root, name, false);
	const removed = reapRuntimeSandboxes(root);
	assert.equal(removed.includes(name), false);
	assert.equal(exists(full), true);
});

test("directory that is not this kit's shape is never touched", () => {
	const root = caseRoot();
	const pid = deadPid();
	const foreign = plantSandbox(root, "some-other-tool-output", true);
	const wrongSuffix = plantSandbox(root, `omp-kit-runtime.${pid}.ABCDEF`, true);
	const removed = reapRuntimeSandboxes(root);
	assert.deepEqual(removed, []);
	assert.equal(exists(foreign), true);
	assert.equal(exists(wrongSuffix), true);
});
