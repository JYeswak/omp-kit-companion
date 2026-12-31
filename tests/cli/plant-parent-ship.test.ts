/**
 * PLANTSHIP1 (ompkit-puhx2v): a repo using verify gets the planted-witness
 * harness from the kit installer, so a bead adding a new module can carry a
 * discriminating planted box. Re-running the installer restores a missing or
 * altered copy.
 */
import { expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

jest.setTimeout(fixtureDeadlineS(60) * 1_000);

const INSTALLER = join(import.meta.dir, "..", "..", "scripts", "install-plant-parent.sh");
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** A verify replay exports PLANT_PARENT for the kit repo; a nested fixture must use its own HEAD~1. */
function childEnv(): Record<string, string> {
	const env = { ...(process.env as Record<string, string>) };
	delete env.PLANT_PARENT;
	return env;
}

async function git(dir: string, args: string[]): Promise<string> {
	const r = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", "-c", "init.defaultBranch=main", "-c", "core.hooksPath=/dev/null", ...args], {
		cwd: dir,
		deadline_s: fixtureDeadlineS(30),
		env: { ...childEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
	});
	if (r.rc !== 0) throw new Error(`git ${args.join(" ")} rc ${r.rc}: ${decode(r.stderr).slice(0, 500)}`);
	return decode(r.stdout).trim();
}

/** A fresh repo with no kit harness whose parent has mod v1 and HEAD has v2. */
async function fixture(): Promise<{ dir: string; cleanup: () => void }> {
	const owned = ownedTmp("plant-parent-ship");
	const dir = owned.path;
	await git(dir, ["init", "-q"]);
	mkdirSync(join(dir, "src"), { recursive: true });
	mkdirSync(join(dir, "tests", "cli"), { recursive: true });
	writeFileSync(join(dir, "src", "mod.ts"), "export const version = 1;\n");
	writeFileSync(join(dir, "tests", "cli", "mod.test.ts"), [
		'import { expect, test } from "bun:test";',
		'const mod = await import(process.env.PLANT_MOD ?? "../../src/mod.ts");',
		'test("live version", () => { expect(mod.version).toBe(2); });',
		'',
	].join("\n"));
	await git(dir, ["add", "."]);
	await git(dir, ["commit", "-qm", "base [test]"]);
	writeFileSync(join(dir, "src", "mod.ts"), "export const version = 2;\n");
	await git(dir, ["commit", "-qam", "live change [test]"]);
	return { dir, cleanup: () => owned.cleanup() };
}

test("PLANTSHIP1 planted: a kit install leaves a runnable plant-parent harness in a fresh repo", async () => {
	const fx = await fixture();
	try {
		expect(existsSync(join(fx.dir, "scripts", "plant-parent.sh"))).toBe(false);
		const installed = await run(["sh", INSTALLER, fx.dir], { deadline_s: fixtureDeadlineS(30) });
		expect(decode(installed.stdout)).toContain("installed plant-parent harness");
		expect(installed.rc).toBe(0);
		const harness = join(fx.dir, "scripts", "plant-parent.sh");
		const lib = join(fx.dir, "scripts", "kitlib-proc.sh");
		expect(existsSync(harness)).toBe(true);
		expect(existsSync(lib)).toBe(true);

		// Paired discrimination: the box passes at HEAD and fails against the parent copy.
		const control = await run(["bun", "test", "tests/cli/mod.test.ts"], { cwd: fx.dir, deadline_s: fixtureDeadlineS(30), env: childEnv() });
		expect(control.rc).toBe(0);
		const planted = await run(["sh", "scripts/plant-parent.sh", "src/mod.ts", "PLANT_MOD", "--", "bun", "test", "tests/cli/mod.test.ts"], {
			cwd: fx.dir,
			deadline_s: fixtureDeadlineS(30),
			env: childEnv(),
		});
		expect(planted.rc).toBe(1);
		expect(decode(planted.stdout) + decode(planted.stderr)).toContain("0 pass");
		expect(existsSync(join(fx.dir, "src", "mod.plant-parent.ts"))).toBe(false);

		// Re-install restores a missing helper and an altered harness.
		writeFileSync(harness, "#!/bin/sh\nexit 0\n");
		await run(["rm", "-f", lib], { cwd: fx.dir, deadline_s: fixtureDeadlineS(10) });
		const restored = await run(["sh", INSTALLER, fx.dir], { deadline_s: fixtureDeadlineS(30) });
		expect(restored.rc).toBe(0);
		expect(readFileSync(harness, "utf8")).toBe(readFileSync(join(import.meta.dir, "..", "..", "scripts", "plant-parent.sh"), "utf8"));
		expect(existsSync(lib)).toBe(true);
	} finally {
		fx.cleanup();
	}
});

test("PLANTSHIP1: installer refuses unknown flags, a non-repo, and the kit source itself", async () => {
	const fx = await fixture();
	try {
		const badFlag = await run(["sh", INSTALLER, "--bogus-xyz"], { deadline_s: fixtureDeadlineS(30) });
		expect(badFlag.rc).toBe(2);
		expect(decode(badFlag.stderr)).toContain("unknown argument");
		const kitRoot = join(import.meta.dir, "..", "..");
		const self = await run(["sh", INSTALLER, kitRoot], { deadline_s: fixtureDeadlineS(30) });
		expect(self.rc).toBe(2);
		const nonRepo = ownedTmp("plant-parent-nonrepo");
		try {
			const missing = await run(["sh", INSTALLER, nonRepo.path], { deadline_s: fixtureDeadlineS(30) });
			expect(missing.rc).toBe(2);
			expect(existsSync(join(nonRepo.path, "scripts", "plant-parent.sh"))).toBe(false);
		} finally {
			nonRepo.cleanup();
		}
	} finally {
		fx.cleanup();
	}
});
