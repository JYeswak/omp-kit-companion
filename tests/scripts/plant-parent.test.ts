/**
 * PLANTENVUNUSED1 (ompkit-plant-envvar-unused-x38kb): a planted-negative
 * helper must refuse a test file that never names ENVVAR, because a relative
 * import runs the live module on both sides and the planted run silently equals
 * the control. A test file that reads ENVVAR still gets the parent's copy and
 * returns its own exit status.
 */
import { expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

jest.setTimeout(fixtureDeadlineS(30) * 1_000);

const HELPER = join(import.meta.dir, "..", "..", "scripts", "plant-parent.sh");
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

/** A repo whose parent commit has src/mod.ts version 1 and whose HEAD has version 2. */
async function fixture(): Promise<{ dir: string; cleanup: () => void }> {
	const owned = ownedTmp("plant-parent");
	const dir = owned.path;
	await git(dir, ["init", "-q"]);
	mkdirSync(join(dir, "src"), { recursive: true });
	mkdirSync(join(dir, "tests", "cli"), { recursive: true });
	writeFileSync(join(dir, "src", "mod.ts"), "export const version = 1;\n");
	writeFileSync(join(dir, "tests", "cli", "relative.test.ts"), 'const mod = await import("../../src/mod.ts");\nvoid mod;\n');
	writeFileSync(join(dir, "tests", "cli", "envvar.test.ts"), [
		'import { expect, test } from "bun:test";',
		'import { readFileSync } from "node:fs";',
		'test("parent copy", () => {',
		'\texpect(readFileSync(process.env.MOD ?? "../../src/mod.ts", "utf8")).toBe("export const version = 1;\\n");',
		'});',
		'',
	].join("\n"));
	await git(dir, ["add", "."]);
	await git(dir, ["commit", "-qm", "base [test]"]);
	writeFileSync(join(dir, "src", "mod.ts"), "export const version = 2;\n");
	await git(dir, ["commit", "-qam", "live change [test]"]);
	return { dir, cleanup: () => owned.cleanup() };
}

test("PLANTENVUNUSED1: a test file that never names ENVVAR is refused and never runs", async () => {
	const fx = await fixture();
	try {
		// CMD would exit 9 if it ran; rc 4 is the helper's own refusal.
		const r = await run(["sh", HELPER, "src/mod.ts", "MOD", "--", "sh", "-c", "exit 9", "tests/cli/relative.test.ts"], {
			cwd: fx.dir,
			deadline_s: fixtureDeadlineS(30),
			env: childEnv(),
		});
		expect(r.rc).toBe(4);
		expect(decode(r.stderr)).toContain("PLANT_ENVVAR_UNUSED");
		expect(decode(r.stderr)).toContain("tests/cli/relative.test.ts");
		expect(existsSync(join(fx.dir, "src", "mod.plant-parent.ts"))).toBe(false);
	} finally {
		fx.cleanup();
	}
});

test("PLANTENVUNUSED1: a test file that names ENVVAR still gets the parent copy and its own status", async () => {
	const fx = await fixture();
	try {
		const r = await run(["sh", HELPER, "src/mod.ts", "MOD", "--", "bun", "test", "tests/cli/envvar.test.ts"], {
			cwd: fx.dir,
			deadline_s: fixtureDeadlineS(30),
			env: childEnv(),
		});
		expect(decode(r.stderr)).toContain("1 pass");
		expect(decode(r.stderr)).toContain("0 fail");
		expect(r.rc).toBe(0);
		expect(existsSync(join(fx.dir, "src", "mod.plant-parent.ts"))).toBe(false);
		expect(readFileSync(join(fx.dir, "src", "mod.ts"), "utf8")).toBe("export const version = 2;\n");
	} finally {
		fx.cleanup();
	}
});
