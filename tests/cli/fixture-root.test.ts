import { expect, test } from "bun:test";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp, ownedTmpRoot } from "../../src/kitlib/tmp.ts";
import { mutableFixtureRoot } from "./fixture-process.ts";

function hasZeroBirthtime(path: string): boolean {
	try {
		return existsSync(path) && lstatSync(path, { bigint: true }).birthtimeNs === 0n;
	} catch {
		return false;
	}
}

test("GATETMPBIRTH1 birthtime-fallback ignores a TMPDIR on a zero-birthtime checkout", () => {
	const zero = ["/Users/josh/checkouts"].find(hasZeroBirthtime);
	if (zero === undefined) return; // no zero-birthtime mount in this environment; the gate's own env is the witness
	expect(lstatSync(ownedTmpRoot(zero), { bigint: true }).birthtimeNs).not.toBe(0n);
	const root = mutableFixtureRoot(join(zero, "no-such-repo", "var", "agent-tmp"));
	expect(lstatSync(root, { bigint: true }).birthtimeNs).not.toBe(0n);
});

test("GATETMPBIRTH1 repo-root-kept keeps a checkout root that reports a birthtime", () => {
	const owned = ownedTmp("fixture-root-kept", { root: ownedTmpRoot() });
	try {
		const repoLocal = owned.path;
		expect(lstatSync(repoLocal, { bigint: true }).birthtimeNs).not.toBe(0n);
		expect(mutableFixtureRoot(repoLocal)).toBe(realpathSync(repoLocal));
	} finally {
		owned.cleanup();
	}
});
