import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyReap, inspectOne, LSOF_TIMEOUT_MS, quarantineDir, snapshotClear,
	takeLsofSnapshot, type ApplyDeps, type ScratchRunner } from "../../src/scratch.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

/** HELDSCAN1 (ompkit-gjqel): each hold descriptor proves alone. A combined
 * case lets one descriptor mask a break in the other (bvjx1 attempt 3
 * rework), so the deleted-suffix hit and the prior-path hit each get their
 * own held verdict with the other descriptor provably absent. */

test("HELDSCAN1: a deleted-suffix hit alone holds the tree", () => {
	const dir = "/scratch/held";
	const run: ScratchRunner = () => ({ code: 0, stdout: `p42\nf7\nn${dir} (deleted)\n`, stderr: "" });
	const snapshot = takeLsofSnapshot(run, LSOF_TIMEOUT_MS);
	expect(snapshot).not.toBeNull();
	for (const path of snapshot ?? []) {
		// Independence: no exact hit and no under-tree hit back this verdict.
		expect(path === dir || path.startsWith(`${dir}/`), path).toBe(false);
	}
	expect(snapshotClear(snapshot, dir)).toBe(false);
	expect(snapshotClear(snapshot, "/scratch/clear")).toBe(true);
});

test("HELDSCAN1: a prior-path hit alone holds the tree", () => {
	const dir = "/scratch/held";
	const prior = "/scratch/prior";
	const run: ScratchRunner = () => ({ code: 0, stdout: `p42\nf7\nn${prior}/payload\n`, stderr: "" });
	const snapshot = takeLsofSnapshot(run, LSOF_TIMEOUT_MS);
	expect(snapshot).not.toBeNull();
	for (const path of snapshot ?? []) {
		// Independence: nothing at or under the dir, and no deleted-suffix
		// alias for it, so only the prior-path descriptor holds.
		expect(path === dir || path.startsWith(`${dir}/`) || path === `${dir} (deleted)`, path).toBe(false);
	}
	expect(snapshotClear(snapshot, prior)).toBe(false);
	expect(snapshotClear(snapshot, dir)).toBe(true);
});

test("HELDSCAN1: the retirement recheck holds on the prior path alone end to end", () => {
	const tmp = ownedTmp("scratch-held-scan");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const home = join(repo, "home");
	const dir = join(root, "held.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=held\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
	writeFileSync(join(dir, "payload"), "keep");
	const previousState = process.env.XDG_STATE_HOME;
	try {
		// The real lock rejects group-readable state; don't use the operator's or CI runner's state.
		process.env.XDG_STATE_HOME = join(repo, "state");
		const deps: ApplyDeps = { home, run: () => ({ code: 1, stdout: "", stderr: "" }),
			systemTempBases: [], liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } };
		const verdict = inspectOne(dir, root, { ...deps, lsofSnapshot: new Set() });
		expect(verdict?.action).toBe("REAP");
		if (verdict === null) throw new Error("missing fixture verdict");
		// Pipe snapshot call 1 (pre-rename proof) sees a clear tree; call 2
		// (post-rename recheck) sees an open file under the ORIGINAL dir only.
		// After the rename that original name is a prior path, and the staged
		// name has no exact, prefix, or deleted-suffix hit of its own.
		let pipes = 0;
		const pipePaths: string[] = [];
		const run: ScratchRunner = argv => {
			if (argv.join(" ") !== "lsof -nP -Fn") return { code: 1, stdout: "", stderr: "" };
			if (++pipes === 1) return { code: 0, stdout: "p1\nn/outside\n", stderr: "" };
			const stdout = `p42\nf7\nn${dir}/payload\n`;
			for (const line of stdout.split("\n")) if (line.startsWith("n/")) pipePaths.push(line.slice(1));
			return { code: 0, stdout, stderr: "" };
		};
		const held = applyReap(dir, root, verdict, { ...deps, lsofSnapshot: new Set(), run });
		expect(pipes, JSON.stringify(held)).toBe(2);
		const quarantine = quarantineDir(home);
		for (const path of pipePaths) {
			expect(path.startsWith(`${quarantine}/`), path).toBe(false);
			expect(path === dir || path.startsWith(`${dir}/`), path).toBe(true);
		}
		expect(held).toMatchObject({ dir, action: "SKIP", reason: "final-recheck-refused" });
		expect(existsSync(join(dir, "payload"))).toBe(true);
		expect(readdirSync(quarantine)).toEqual([]);
	} finally {
		if (previousState === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = previousState;
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);
