import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { wireCheckoutHooks } from "../../src/bead-pipeline.ts";
import { recordCreatedCheckout } from "../../src/fleet-guard/checkout-hooks.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// CHECKOUTHOOKS1 (ompkit-9vgbt): a checkout's git dir starts with no hooks, so a push from it runs no
// gate. The wiring points the checkout at the source repository's installed hooks; the probe is the
// artifact a person or a seat runs to see which of the two states a checkout is in. Git runs only an
// executable hook, so a present but non-executable pre-push counts as no gate in both the probe and the
// wiring: claiming GATED there would be a gate that never runs.

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = join(repo, "var", "agent-tmp");
mkdirSync(scratch, { recursive: true });
const probe = join(repo, "scripts", "checkout-hook-probe.sh");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function fixture() {
	const tmp = ownedTmp("checkout-hooks", { root: scratch });
	const home = tmp.path;
	const source = join(home, "source");
	const checkout = join(home, "checkout");
	const env = { ...process.env, HOME: home, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" } as Record<string, string>;
	const git = (cwd: string, ...args: string[]) => runSync(["git", "-C", cwd, ...args], { env, deadline_s: fixtureDeadlineS(30) });
	for (const dir of [source, checkout]) {
		mkdirSync(dir, { recursive: true });
		const init = git(dir, "init", "-q");
		expect(init.rc, `git init ${dir}: ${decode(init.stderr)}`).toBe(0);
	}
	const hooks = join(source, ".git", "hooks");
	mkdirSync(hooks, { recursive: true });
	writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\nexit 0\n");
	chmodSync(join(hooks, "pre-push"), 0o755);
	return { home, source, checkout, hooks, env, git, cleanup() { tmp.cleanup(); } };
}

test("CHECKOUTHOOKS1: a checkout is ungated until the wiring points it at the source hooks, then the probe agrees", async () => {
	const w = fixture();
	try {
		// Planted control: a fresh checkout's git dir carries no hooks, so the probe reports the defect.
		expect(existsSync(join(w.checkout, ".git", "hooks", "pre-push"))).toBe(false);
		const before = runFixture(["sh", probe, "--expect-missing", w.checkout], { cwd: repo, env: w.env, floor_s: fixtureDeadlineS(30) });
		expect(before.rc, `probe before wiring: ${decode(before.stdout)}${decode(before.stderr)}`).toBe(1);
		expect(decode(before.stdout)).toContain("UNGATED");

		expect(await wireCheckoutHooks(w.checkout, w.source, w.env, fixtureDeadlineS(30))).toBe("wired");

		const path = w.git(w.checkout, "config", "core.hooksPath");
		expect(path.rc).toBe(0);
		expect(decode(path.stdout).trim()).toBe(w.hooks);

		const after = runFixture(["sh", probe, w.checkout], { cwd: repo, env: w.env, floor_s: fixtureDeadlineS(30) });
		expect(after.rc, `probe after wiring: ${decode(after.stdout)}${decode(after.stderr)}`).toBe(0);
		expect(decode(after.stdout)).toContain("GATED");
	} finally { w.cleanup(); }
}, fixtureDeadlineS(120) * 1000);

test("CHECKOUTHOOKS1: cd creation lists the target repo", () => {
	const w = fixture();
	const savedState = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = join(w.home, "state");
	try {
		const row = { name: "fresh", path: w.checkout, source: w.source, dirty: false,
			created: new Date().toISOString(), touched: new Date().toISOString(), session: null };
		let seenCwd: string | undefined;
		const stamp = recordCreatedCheckout({
			command: `cd ${w.source} && ovnfs new --name fresh`,
			result: { content: [{ type: "text", text: w.checkout }] },
			session: "s1", seat: "FoggyTower", cwd: w.home, pid: 1,
			list: (cwd) => { seenCwd = cwd; return { rows: [row] }; },
		});
		expect(stamp?.name).toBe("fresh");
		expect(seenCwd).toBe(w.source);
	} finally {
		if (savedState === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedState;
		w.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("CHECKOUTHOOKS1: a source with no installed pre-push is left alone instead of pointed at a gate that cannot run", async () => {
	const w = fixture();
	try {
		const bare = join(w.home, "bare-source");
		mkdirSync(bare, { recursive: true });
		const init = w.git(bare, "init", "-q");
		expect(init.rc).toBe(0);
		expect(await wireCheckoutHooks(w.checkout, bare, w.env, fixtureDeadlineS(30))).toBe("source-has-no-hooks");
		const path = w.git(w.checkout, "config", "core.hooksPath");
		expect(path.rc).not.toBe(0);
	} finally { w.cleanup(); }
}, fixtureDeadlineS(120) * 1000);

test("CHECKOUTHOOKS1: a present but non-executable pre-push is no gate, and the probe refuses to call it GATED", async () => {
	const w = fixture();
	try {
		chmodSync(join(w.hooks, "pre-push"), 0o644);
		expect(await wireCheckoutHooks(w.checkout, w.source, w.env, fixtureDeadlineS(30))).toBe("source-has-no-hooks");
		const unset = w.git(w.checkout, "config", "core.hooksPath");
		expect(unset.rc).not.toBe(0);

		const probed = runFixture(["sh", probe, w.checkout], { cwd: repo, env: w.env, floor_s: fixtureDeadlineS(30) });
		expect(probed.rc, `probe on a non-executable hook: ${decode(probed.stdout)}${decode(probed.stderr)}`).toBe(1);
		expect(decode(probed.stderr)).toContain("no executable pre-push");

		const inverted = runFixture(["sh", probe, "--expect-missing", w.checkout], { cwd: repo, env: w.env, floor_s: fixtureDeadlineS(30) });
		expect(inverted.rc, `probe --expect-missing on a non-executable hook: ${decode(inverted.stdout)}${decode(inverted.stderr)}`).toBe(1);
	} finally { w.cleanup(); }
}, fixtureDeadlineS(120) * 1000);

test("CHECKOUTHOOKS1: a hooks directory that cannot be read is a probe error, never a GATED", async () => {
	const w = fixture();
	const checkoutHooks = join(w.checkout, ".git", "hooks");
	try {
		mkdirSync(checkoutHooks, { recursive: true });
		chmodSync(checkoutHooks, 0o000);
		const probed = runFixture(["sh", probe, w.checkout], { cwd: repo, env: w.env, floor_s: fixtureDeadlineS(30) });
		expect(probed.rc, `probe on an unreadable hooks dir: ${decode(probed.stdout)}${decode(probed.stderr)}`).toBe(2);
		expect(decode(probed.stderr)).toContain("UNREADABLE");
	} finally {
		chmodSync(checkoutHooks, 0o755);
		w.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);
