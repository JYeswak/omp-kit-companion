import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const preloadPath = process.env.TEST_PRELOAD ?? resolve(repoRoot, "tests/test-preload.ts");
const wrapperPath = resolve(repoRoot, "tests/fixtures/bin/launchctl");
const scratchRoots: string[] = [];

afterEach(() => {
	while (scratchRoots.length > 0) {
		const root = scratchRoots.pop()!;
		try {
			chmodSync(join(root, "state", "registered"), 0o755);
		} catch {
			// registry directory may not exist in a given case
		}
		rmSync(root, { recursive: true, force: true });
	}
});

function scratch(label: string): string {
	const base = resolve(repoRoot, "var/agent-tmp");
	mkdirSync(base, { recursive: true });
	const root = ownedTmp(`launchdsafe-${label}`, { root: base, autoCleanup: false }).path;
	scratchRoots.push(root);
	return root;
}

function writePlist(root: string, label: string): string {
	const path = join(root, `${label}.plist`);
	writeFileSync(path, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>/bin/true</string></array>
</dict></plist>
`);
	return path;
}

function writeFakeDownstream(root: string): string {
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const path = join(bin, "launchctl");
	writeFileSync(path, `#!/bin/sh
LOG="\${FAKE_LAUNCHCTL_LOG:-}"
if [ -n "$LOG" ]; then printf '%s\\n' "$*" >>"$LOG"; fi
last=""
for arg in "$@"; do
	case "$arg" in
		-*) ;;
		*) last=$arg ;;
	esac
done
label=$(basename "$last")
case "$label" in *.plist) label=\${label%.plist} ;; esac
case "$1" in
	list)
		printf 'PID\\tStatus\\tLabel\\n'
		if [ -n "\${FAKE_LAUNCHCTL_OPTIN_LISTED:-}" ] && [ -f "$FAKE_LAUNCHCTL_OPTIN_LISTED" ]; then
			while IFS= read -r listed; do
				[ -n "$listed" ] && printf -- '-\\t0\\t%s\\n' "$listed"
			done <"$FAKE_LAUNCHCTL_OPTIN_LISTED"
		fi
		exit 0
		;;
	bootstrap|load)
		if [ -n "\${FAKE_LAUNCHCTL_OPTIN_LISTED:-}" ]; then
			mkdir -p "$(dirname "$FAKE_LAUNCHCTL_OPTIN_LISTED")"
			printf '%s\\n' "$label" >>"$FAKE_LAUNCHCTL_OPTIN_LISTED"
		fi
		exit 0
		;;
	bootout|unload|remove)
		if [ -n "\${FAKE_LAUNCHCTL_OPTIN_LISTED:-}" ] && [ -f "$FAKE_LAUNCHCTL_OPTIN_LISTED" ]; then
			grep -vxF "$label" "$FAKE_LAUNCHCTL_OPTIN_LISTED" >"$FAKE_LAUNCHCTL_OPTIN_LISTED.tmp" || true
			mv "$FAKE_LAUNCHCTL_OPTIN_LISTED.tmp" "$FAKE_LAUNCHCTL_OPTIN_LISTED"
		fi
		exit 0
		;;
	*) exit 0 ;;
esac
`, { mode: 0o755 });
	chmodSync(path, 0o755);
	return bin;
}

interface ChildRun {
	exitCode: number;
	stdout: string;
	stderr: string;
	output: string;
}

function runChild(root: string, testSource: string, env: Record<string, string> = {}): ChildRun {
	const testFile = join(root, "child.test.ts");
	writeFileSync(testFile, testSource);
	const childEnv: Record<string, string> = { ...process.env } as Record<string, string>;
	delete childEnv.OMP_KIT_LAUNCHD_ALLOW_REAL;
	const result = runSync([process.execPath, "test", "--preload", preloadPath, "--timeout", "30000", testFile], {
		cwd: root, env: { ...childEnv, ...env }, deadline_s: fixtureDeadlineS(30),
	});
	const stdout = Buffer.from(result.stdout).toString("utf8");
	const stderr = Buffer.from(result.stderr).toString("utf8");
	return { exitCode: result.rc ?? 1, stdout, stderr, output: `${stdout}${stderr}` };
}

function baseChildEnv(root: string, fakeBin: string, stateDir: string): Record<string, string> {
	return {
		PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
		OMP_KIT_LAUNCHD_STATE_DIR: stateDir,
		FAKE_LAUNCHCTL_LOG: join(root, "downstream.log"),
		FAKE_LAUNCHCTL_OPTIN_LISTED: join(root, "optin-listed"),
	};
}

test("a failing child test that bootstraps com.omp-kit.test.* is booted out by preload and names the label", () => {
	const root = scratch("cleanup");
	const fakeBin = writeFakeDownstream(root);
	const stateDir = join(root, "state");
	const label = "com.omp-kit.test.child-cleanup";
	const plist = writePlist(root, label);
	const child = runChild(root, `
import { test, expect } from "bun:test";
test("bootstraps then fails", async () => {
	const { runSync } = await import(${JSON.stringify(join(repoRoot, "src/kitlib/run.ts"))});
	const r = runSync(["launchctl", "bootstrap", "gui/501", ${JSON.stringify(plist)}], { env: process.env, deadline_s: 10 });
	expect(r.rc).toBe(0);
	throw new Error("intentional child failure after bootstrap");
});
`, baseChildEnv(root, fakeBin, stateDir));

	expect(child.exitCode).not.toBe(0);
	expect(child.output).toContain("intentional child failure after bootstrap");
	expect(child.output).toContain(`[LAUNCHDSAFE1] booted out launchd label ${label}`);
	expect(child.output).not.toContain("still listed after cleanup");
	expect(readFileSync(join(stateDir, "recorded"), "utf8")).toContain(label);
	expect(readdirSync(join(stateDir, "registered"))).not.toContain(label);
	// Read-only list was delegated through the wrapper to the controlled downstream launchctl.
	expect(readFileSync(join(root, "downstream.log"), "utf8")).toContain("list");
});

test("explicit OMP_KIT_LAUNCHD_ALLOW_REAL opt-in reaches downstream and its label is left alone", () => {
	const root = scratch("optin");
	const fakeBin = writeFakeDownstream(root);
	const stateDir = join(root, "state");
	const label = "com.omp-kit.test.optin";
	const plist = writePlist(root, label);
	const child = runChild(root, `
import { test, expect } from "bun:test";
test("opt-in bootstrap passes through", async () => {
	const { runSync } = await import(${JSON.stringify(join(repoRoot, "src/kitlib/run.ts"))});
	const r = runSync(["launchctl", "bootstrap", "gui/501", ${JSON.stringify(plist)}], { env: process.env, deadline_s: 10 });
	expect(r.rc).toBe(0);
});
`, {
		...baseChildEnv(root, fakeBin, stateDir),
		OMP_KIT_LAUNCHD_ALLOW_REAL: "1",
	});

	expect(child.exitCode).toBe(0);
	expect(child.output).toContain("1 pass");
	expect(readFileSync(join(root, "optin-listed"), "utf8")).toContain(label);
	expect(readFileSync(join(root, "downstream.log"), "utf8")).toContain("bootstrap");
	expect(readFileSync(join(root, "downstream.log"), "utf8")).not.toContain("bootout");
	expect(existsSync(join(stateDir, "recorded"))).toBe(false);
});

test("planted negative with parent preload leaves the label registered and fails the run", () => {
	const root = scratch("planted");
	const fakeBin = writeFakeDownstream(root);
	const stateDir = join(root, "state");
	const label = "com.omp-kit.test.planted-remains";
	const plist = writePlist(root, label);
	const registeredDir = join(stateDir, "registered");
	const child = runChild(root, `
import { test, expect } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
test("bootstraps then replaces the registered marker with an undeletable directory", async () => {
	const { runSync } = await import(${JSON.stringify(join(repoRoot, "src/kitlib/run.ts"))});
	const r = runSync(["launchctl", "bootstrap", "gui/501", ${JSON.stringify(plist)}], { env: process.env, deadline_s: 10 });
	expect(r.rc).toBe(0);
	const marker = ${JSON.stringify(join(registeredDir, label))};
	rmSync(marker, { force: true });
	mkdirSync(marker);
});
`, baseChildEnv(root, fakeBin, stateDir));

	expect(child.exitCode).not.toBe(0);
	expect(child.output).toContain(`[LAUNCHDSAFE1] recorded launchd label(s) still listed after cleanup: ${label}`);
	expect(readdirSync(registeredDir)).toContain(label);
});
