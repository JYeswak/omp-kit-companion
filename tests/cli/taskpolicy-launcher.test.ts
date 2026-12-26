import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const installer = join(root, "scripts/install-tool-launcher.sh");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// A shell that is itself inside a wrapped tool exports OMP_KIT_TASKPOLICY_ACTIVE=1. Spreading the
// caller's environment would hand that marker to the launcher (which then correctly declines to wrap
// a second time) and to the target (which then prints marker=1). Neither is what this file tests, so
// both variables are stripped from the base environment once, here.
function cleanEnv(extra: Record<string, string>): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key === "OMP_KIT_TASKPOLICY" || key === "OMP_KIT_TASKPOLICY_ACTIVE") continue;
		if (typeof value === "string") env[key] = value;
	}
	return { ...env, ...extra };
}

async function fixture() {
	const scratch = ownedTmp("taskpolicy-launcher", { bead: "ompkit-rhy9.41" });
	const bin = join(scratch.path, "bin");
	mkdirSync(bin, { recursive: true });
	const target = join(scratch.path, "target.sh");
	writeFileSync(target, '#!/bin/sh\nprintf "pid=%s marker=%s args=%s\\n" "$$" "${OMP_KIT_TASKPOLICY_ACTIVE:-}" "$*"\nexit 7\n', { mode: 0o755 });

	const tpLog = join(scratch.path, "taskpolicy.log");
	const tp = join(scratch.path, "taskpolicy");
	writeFileSync(tp, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(tpLog)}\n[ "$1" = "-a" ] || exit 91\ntarget=$2\nshift 2\nexec "$target" "$@"\n`, { mode: 0o755 });
	const install = await runFixtureAsync(["sh", installer, "demo", target, bin], { cwd: root, floor_s: 20 });
	expect(install.rc, text(install.stderr)).toBe(0);
	return { scratch, bin, target, tpLog, tp, wrapper: join(bin, "demo") };
}

test("installed launcher execs target through taskpolicy -a, preserves pid and exit code, and is idempotent", async () => {
	const f = await fixture();
	try {
		expect(statSync(f.wrapper).mode & 0o777).toBe(0o755);
		expect(readFileSync(f.wrapper, "utf8")).toContain("# OMP_KIT_TASKPOLICY_LAUNCHER=1");
		const again = await runFixtureAsync(["sh", installer, "demo", f.target, f.bin], { cwd: root, floor_s: 20 });
		expect(again.rc, text(again.stderr)).toBe(0);
		const run = await runFixtureAsync(
			["sh", "-c", 'printf "shell=%s\\n" "$$"; exec "$1" one two', "sh", f.wrapper],
			{ cwd: f.scratch.path, floor_s: 20, env: cleanEnv({ OMP_KIT_TASKPOLICY: f.tp }) },
		);
		expect(run.rc, `${text(run.stdout)}\n${text(run.stderr)}`).toBe(7);
		const out = text(run.stdout);
		const shellPid = /^shell=(\d+)$/m.exec(out)?.[1];
		const targetPid = /^pid=(\d+) /m.exec(out)?.[1];
		expect(shellPid).toBeDefined();
		expect(targetPid).toBe(shellPid);
		expect(out).toContain("marker=1 args=one two");
		expect(readFileSync(f.tpLog, "utf8").trim()).toBe(`-a ${f.target} one two`);
	} finally {
		f.scratch.cleanup();
	}
}, fixtureDeadlineS(30) * 1000);

test("planted: the active marker avoids double wrapping and a missing taskpolicy falls through to exec", async () => {
	const f = await fixture();
	try {
		const marked = await runFixtureAsync(["sh", f.wrapper, "x"], {
			cwd: f.scratch.path, floor_s: 20,
			env: cleanEnv({ OMP_KIT_TASKPOLICY: f.tp, OMP_KIT_TASKPOLICY_ACTIVE: "1" }),
		});
		expect(marked.rc).toBe(7);
		expect(text(marked.stdout)).toContain("marker=1 args=x");
		expect(existsSync(f.tpLog)).toBe(false);
		const plain = await runFixtureAsync(["sh", f.wrapper, "y"], {
			cwd: f.scratch.path, floor_s: 20,
			env: cleanEnv({ OMP_KIT_TASKPOLICY: join(f.scratch.path, "absent") }),
		});
		expect(plain.rc).toBe(7);
		expect(text(plain.stdout)).toContain("marker= args=y");
	} finally {
		f.scratch.cleanup();
	}
}, fixtureDeadlineS(30) * 1000);
