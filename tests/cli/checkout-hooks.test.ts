import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { wireCheckoutHooks } from "../../src/bead-pipeline.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// CHECKOUTHOOKS1 (ompkit-9vgbt): a checkout's git dir starts with no hooks, so a push from it runs no
// gate. The wiring points the checkout at the source repository's installed hooks; the probe is the
// artifact a person or a seat runs to see which of the two states a checkout is in.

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

		const wired = await wireCheckoutHooks(w.checkout, w.source, w.env, fixtureDeadlineS(30));
		expect(wired).toBe(true);

		const path = w.git(w.checkout, "config", "core.hooksPath");
		expect(path.rc).toBe(0);
		expect(decode(path.stdout).trim()).toBe(w.hooks);

		const after = runFixture(["sh", probe, w.checkout], { cwd: repo, env: w.env, floor_s: fixtureDeadlineS(30) });
		expect(after.rc, `probe after wiring: ${decode(after.stdout)}${decode(after.stderr)}`).toBe(0);
		expect(decode(after.stdout)).toContain("GATED");
	} finally { w.cleanup(); }
}, fixtureDeadlineS(120) * 1000);

test("CHECKOUTHOOKS1: a source with no installed pre-push is left alone instead of pointed at a gate that cannot run", async () => {
	const w = fixture();
	try {
		const bare = join(w.home, "bare-source");
		mkdirSync(bare, { recursive: true });
		const init = w.git(bare, "init", "-q");
		expect(init.rc).toBe(0);
		expect(await wireCheckoutHooks(w.checkout, bare, w.env, fixtureDeadlineS(30))).toBe(false);
		const path = w.git(w.checkout, "config", "core.hooksPath");
		expect(path.rc).not.toBe(0);
	} finally { w.cleanup(); }
}, fixtureDeadlineS(120) * 1000);
