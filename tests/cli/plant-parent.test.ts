// PLANTREFUSE1 (ompkit-p0zte): a planted box whose parent copy is byte-identical to the
// working tree cannot fail for the guarded reason, so plant-parent refuses by name and
// says which PLANT_PARENT commit to pass instead.
import { afterAll, expect, jest, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

jest.setTimeout(fixtureDeadlineS(60) * 1_000);

const ROOT = join(import.meta.dir, "..", "..");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const cleanups: (() => void)[] = [];
afterAll(() => { for (const cleanup of cleanups) cleanup(); });

function childEnv(): Record<string, string> {
	const env = { ...(process.env as Record<string, string>) };
	delete env.PLANT_PARENT;
	return env;
}

async function git(dir: string, args: string[]): Promise<string> {
	const r = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", "-c", "init.defaultBranch=main", "-c", "core.hooksPath=/dev/null", ...args], {
		cwd: dir, deadline_s: fixtureDeadlineS(30), env: { ...childEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
	});
	if (r.rc !== 0) throw new Error(`git ${args.join(" ")} rc ${r.rc}: ${decode(r.stderr).slice(0, 500)}`);
	return decode(r.stdout).trim();
}

async function fixture(): Promise<{ dir: string; parent: string }> {
	const owned = ownedTmp("plant-parent");
	cleanups.push(() => owned.cleanup());
	const dir = owned.path;
	mkdirSync(join(dir, "src"), { recursive: true });
	mkdirSync(join(dir, "tests"), { recursive: true });
	mkdirSync(join(dir, "scripts"), { recursive: true });
	for (const name of ["plant-parent.sh", "kitlib-proc.sh"]) copyFileSync(join(ROOT, "scripts", name), join(dir, "scripts", name));
	chmodSync(join(dir, "scripts", "plant-parent.sh"), 0o755);
	writeFileSync(join(dir, "src", "mod.ts"), "export const version = 1;\n");
	writeFileSync(join(dir, "src", "same.ts"), "export const same = 1;\n");
	writeFileSync(join(dir, "tests", "mod.test.ts"), [
		'import { expect, test } from "bun:test";',
		'const mod = await import(process.env.PLANT_MOD ?? "../src/mod.ts");',
		'test("live version", () => { expect(mod.version).toBe(2); });',
		"",
	].join("\n"));
	await git(dir, ["init", "-q"]);
	await git(dir, ["add", "-A"]);
	await git(dir, ["commit", "-qm", "base [test]"]);
	const parent = await git(dir, ["rev-parse", "HEAD"]);
	writeFileSync(join(dir, "src", "mod.ts"), "export const version = 2;\n");
	await git(dir, ["commit", "-qam", "live change [test]"]);
	return { dir, parent };
}

test("PLANTREFUSE1 control: a planted copy that differs from the working tree still runs and fails as designed", async () => {
	const fx = await fixture();
	const planted = await run(["sh", "scripts/plant-parent.sh", "src/mod.ts", "PLANT_MOD", "--", "bun", "test", "tests/mod.test.ts"], {
		cwd: fx.dir, deadline_s: fixtureDeadlineS(30), env: childEnv(),
	});
	expect(planted.rc, decode(planted.stdout) + decode(planted.stderr)).toBe(1);
	expect(decode(planted.stdout) + decode(planted.stderr)).toContain("0 pass");
});

test("PLANTREFUSE1 planted: a file byte-identical between HEAD~1 and the working tree is refused by name and names PLANT_PARENT", async () => {
	const fx = await fixture();
	const refused = await run(["sh", "scripts/plant-parent.sh", "src/same.ts", "SAME_MOD", "--", "true"], {
		cwd: fx.dir, deadline_s: fixtureDeadlineS(30), env: childEnv(),
	});
	const out = decode(refused.stdout) + decode(refused.stderr);
	expect(refused.rc, out).toBe(2);
	expect(out).toContain("PLANT_IDENTICAL");
	expect(out).toContain("PLANT_PARENT");
});

test("PLANTREFUSE1 planted: an explicit PLANT_PARENT whose planted copy is identical exits 3 PLANT_IDENTICAL", async () => {
	const fx = await fixture();
	const refused = await run(["sh", "scripts/plant-parent.sh", "src/same.ts", "SAME_MOD", "--", "true"], {
		cwd: fx.dir, deadline_s: fixtureDeadlineS(30), env: { ...childEnv(), PLANT_PARENT: fx.parent },
	});
	const out = decode(refused.stdout) + decode(refused.stderr);
	expect(refused.rc, out).toBe(3);
	expect(out).toContain("PLANT_IDENTICAL");
	expect(out).toContain("PLANT_PARENT");
});
