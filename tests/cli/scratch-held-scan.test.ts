import { afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyReap, inspectOne, LSOF_TIMEOUT_MS, quarantineDir, snapshotClear,
	takeLsofSnapshot, type ApplyDeps, type ScratchRunner } from "../../src/scratch.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// SCRATCH_HELD_SCAN_MODULE lets scripts/plant-parent.sh run these tests against the parent commit.
const heldScan = (await import(process.env.SCRATCH_HELD_SCAN_MODULE ?? "../../src/scratch-held-scan.ts")) as {
	scanHeldTrees: (run: ScratchRunner,
		trees: readonly { path: string; priorPaths: readonly string[]; entries: readonly { dev: number; ino: number }[] }[],
		timeoutMs: number) => Map<string, boolean | null>;
};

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

type HeldTree = { path: string; priorPaths: readonly string[]; entries: readonly { dev: number; ino: number }[] };

afterEach(cleanupAllOwnedTmp);

const LSOF_ARGV = ["lsof", "-nP", "-O", "+w", "-F0pfnDi"];

function doc(...fields: string[]): string {
	return `${fields.join("\0")}\0\n`;
}

function hexDevice(dev: number): string {
	return `D0x${dev.toString(16)}`;
}

interface FakeOpts {
	code?: number | null;
	stderr?: string;
	timedOut?: boolean;
	truncated?: boolean;
}

function fakeLsof(text: string, fake: FakeOpts = {}): ScratchRunner & { calls: number } {
	const dir = ownedTmp("heldscan");
	const file = join(dir.path, "lsof.out");
	writeFileSync(file, text);
	let calls = 0;
	const run = ((argv: readonly string[], opts?: Parameters<ScratchRunner>[1]) => {
		calls++;
		expect([...argv]).toEqual(LSOF_ARGV);
		const reader = opts?.readStdoutFile;
		if (reader !== undefined) {
			const fd = openSync(file, "r");
			try {
				reader(fd, Buffer.byteLength(text));
			} finally {
				closeSync(fd);
			}
		}
		return {
			code: fake.code ?? 0,
			stdout: "",
			stderr: fake.stderr ?? "",
			...(fake.timedOut === true ? { timedOut: true } : {}),
			...(fake.truncated === true ? { truncated: true } : {}),
		};
	}) as ScratchRunner & { calls: number };
	Object.defineProperty(run, "calls", { get: () => calls });
	return run;
}

function heldTree(path: string, extra: Partial<HeldTree> = {}): HeldTree {
	return { path, priorPaths: [], entries: [], ...extra };
}

test("HELDSCAN1 control: one scan serves three trees and a descriptor inside one holds only that tree", () => {
	const trees = [heldTree("/a"), heldTree("/b"), heldTree("/c")];
	const text = doc("p101") + doc("f3", hexDevice(0x1000010), "i99", "n/b/file.txt");
	const run = fakeLsof(text);
	const result = heldScan.scanHeldTrees(run, trees, fixtureDeadlineS(5) * 1000);
	expect(run.calls).toBe(1);
	expect(result.get("/a")).toBe(true);
	expect(result.get("/b")).toBe(false);
	expect(result.get("/c")).toBe(true);
});

test("HELDSCAN1 control: a deleted-suffix name alone holds its tree", () => {
	const trees = [heldTree("/a"), heldTree("/z")];
	const text = doc("p11") + doc("f3", hexDevice(0x1000010), "i7", "n/a (deleted)");
	const run = fakeLsof(text);
	const result = heldScan.scanHeldTrees(run, trees, fixtureDeadlineS(5) * 1000);
	expect(run.calls).toBe(1);
	expect(result.get("/a")).toBe(false);
	expect(result.get("/z")).toBe(true);
});

test("HELDSCAN1 control: a prior-path name alone holds its tree", () => {
	const trees = [heldTree("/a", { priorPaths: ["/old/a"] }), heldTree("/z")];
	const text = doc("p12") + doc("f4", "n/old/a/nested/file");
	const run = fakeLsof(text);
	const result = heldScan.scanHeldTrees(run, trees, fixtureDeadlineS(5) * 1000);
	expect(run.calls).toBe(1);
	expect(result.get("/a")).toBe(false);
	expect(result.get("/z")).toBe(true);
});

test("HELDSCAN1 control: only a descriptor whose device and inode match a listed entry holds its tree", () => {
	const trees = [
		heldTree("/h", { entries: [{ dev: 100, ino: 55 }] }),
		heldTree("/h2", { entries: [{ dev: 101, ino: 55 }] }),
		heldTree("/h3", { entries: [{ dev: 100, ino: 56 }] }),
	];
	const text = doc("p21") + doc("f5", hexDevice(100), "i55", "n/other/path");
	const run = fakeLsof(text);
	const result = heldScan.scanHeldTrees(run, trees, fixtureDeadlineS(5) * 1000);
	expect(run.calls).toBe(1);
	expect(result.get("/h")).toBe(false);
	expect(result.get("/h2")).toBe(true);
	expect(result.get("/h3")).toBe(true);
});

test("HELDSCAN1 control: timeout, truncation, bad rc, stderr and unparseable fields give null for every tree", () => {
	const heldDoc = doc("p31") + doc("f3", hexDevice(0x1000010), "i8", "n/a/held.txt");
	const trees = () => [heldTree("/a"), heldTree("/b")];
	const cases: Array<{ name: string; text: string; fake: FakeOpts }> = [
		{ name: "timeout", text: heldDoc, fake: { code: null, timedOut: true } },
		{ name: "truncation", text: heldDoc, fake: { code: null, truncated: true } },
		{ name: "bad-rc", text: heldDoc, fake: { code: 2 } },
		{ name: "stderr", text: heldDoc, fake: { code: 0, stderr: "boom" } },
		{ name: "unparseable", text: `${heldDoc}${doc("Xbogus")}`, fake: {} },
	];
	for (const failure of cases) {
		const run = fakeLsof(failure.text, failure.fake);
		const result = heldScan.scanHeldTrees(run, trees(), fixtureDeadlineS(5) * 1000);
		expect({ case: failure.name, a: result.get("/a"), b: result.get("/b") }).toEqual({
			case: failure.name,
			a: null,
			b: null,
		});
	}
});

test("HELDSCAN1 framing: a descriptor split across LF sets fails every tree", () => {
	const trees = [heldTree("/a"), heldTree("/b")];
	const text = doc("p1") + doc("f3") + doc("n/unrelated");
	const run = fakeLsof(text);
	const result = heldScan.scanHeldTrees(run, trees, fixtureDeadlineS(5) * 1000);
	expect(result.get("/a")).toBeNull();
	expect(result.get("/b")).toBeNull();
});

test("HELDSCAN1 framing: a bare n names nothing and carries no hold evidence", () => {
	const trees = [heldTree("/a")];
	const text = doc("p1") + doc("f3", "n");
	const run = fakeLsof(text);
	const result = heldScan.scanHeldTrees(run, trees, fixtureDeadlineS(5) * 1000);
	expect(result.get("/a")).toBe(true);
});
