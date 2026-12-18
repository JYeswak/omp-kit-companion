/**
 * VERIFYPARENT1 (ompkit-nqc79): verify at a later export plants boxes against the
 * export's HEAD~1, not the bead's own landed parent, so a landed bead's planted box
 * passes vacuously and verify fails.
 *
 * The module under test arrives via VERIFY_MODULE (plant-parent points it at the
 * parent commit's copy, which has no resolvePlantParentRef); a static import would
 * hide the regression. The descendant export must resolve to the bound commit's
 * first parent, the bound commit itself likewise, and a non-descendant to null
 * (keep plant-parent.sh's HEAD~1 default).
 */
import { expect, jest, test } from "bun:test";

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Exception to ts-no-dynamic-import: the specifier is genuinely runtime-selected —
// plant-parent runs this test with VERIFY_MODULE pointed at the parent commit's copy.
const modPath = process.env.VERIFY_MODULE ?? "../../src/verify.ts";
const mod = (await import(modPath)) as {
	resolvePlantParentRef: (repo: string, boundCommit: string, exportCommit: string, env: Record<string, string>) => Promise<string | null>;
};

jest.setTimeout(fixtureDeadlineS(30) * 1_000);

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

async function git(dir: string, args: string[]): Promise<string> {
	const r = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", "-c", "init.defaultBranch=main", "-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, deadline_s: fixtureDeadlineS(30), env: { ...(process.env as Record<string, string>), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
	if (r.rc !== 0) throw new Error(`git ${args.join(" ")} rc ${r.rc}: ${decode(r.stderr).slice(0, 500)}`);
	return decode(r.stdout).trim();
}

test("VERIFYPARENT1 descendant export plants against the bead's own landed parent", async () => {
	expect(typeof (mod as Record<string, unknown>).resolvePlantParentRef, "resolvePlantParentRef is exported (parent has no fix)").toBe("function");
	const owned = ownedTmp("verify-plant-parent");
	const dir = owned.path;
	const env = { ...(process.env as Record<string, string>), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
	await git(dir, ["init", "-q"]);
	writeFileSync(join(dir, "f.txt"), "base\n");
	await git(dir, ["add", "f.txt"]);
	await git(dir, ["commit", "-qm", "base [test]"]);
	const base = await git(dir, ["rev-parse", "HEAD"]);
	writeFileSync(join(dir, "f.txt"), "bound\n");
	await git(dir, ["commit", "-qam", "land the change [test]\n\nBead: kit-1"]);
	const bound = await git(dir, ["rev-parse", "HEAD"]);
	writeFileSync(join(dir, "f.txt"), "tip\n");
	await git(dir, ["commit", "-qam", "follow-on work [test]\n\nBead: kit-2"]);
	const tip = await git(dir, ["rev-parse", "HEAD"]);

	// A descendant export resolves to the bound commit's first parent (the pre-change tree).
	await expect(mod.resolvePlantParentRef(dir, bound, tip, env)).resolves.toBe(base.toLowerCase());
	// The bound commit itself resolves to its own first parent (same as HEAD~1 there).
	await expect(mod.resolvePlantParentRef(dir, bound, bound, env)).resolves.toBe(base.toLowerCase());
	// A non-descendant export keeps the default: null means plant-parent.sh uses HEAD~1.
	await expect(mod.resolvePlantParentRef(dir, tip, bound, env)).resolves.toBeNull();
});
