import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { applyScratch, defaultLiveness, type ApplyDeps, type RootScan } from "../../src/scratch.ts";
import { scratchReaperCensus } from "../../src/cli.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

// SCRATCHPARTIAL1 (ompkit-lxfxa): a scratch root that cannot be read must not make apply report OK while a dead
// directory on a readable root is left unreaped. The readdir error used to be swallowed, so `failed` stayed 0 and
// the run called itself OK.
//
// The cursor contract is deliberately NOT changed: an earlier attempt forced the walk back to 0 whenever a root was
// unreadable, which pinned a persistently unreadable root to the first entryBudget rows forever (the reviewer's P1).
// The coverage row below is what stops that regression from coming back.

const clearRun = () => ({ code: 1, stdout: "", stderr: "" });
const memoryCursorStore = () => {
	let cursor: string | null = null;
	let roots: Record<string, RootScan> = {};
	return {
		load: () => cursor,
		save: (next: string | null) => { cursor = next; },
		loadRoots: () => roots,
		saveRoots: (next: Record<string, RootScan>) => { roots = next; },
	};
};

function deadPid(): number {
	for (let pid = 60000; pid > 1000; pid--) {
		try {
			process.kill(pid, 0);
			continue;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
			const out = runSync(["ps", "-p", String(pid), "-o", "pid="], { deadline_s: fixtureDeadlineS(), max_output_bytes: 4096 });
			if (out.rc !== 0) return pid;
		}
	}
	throw new Error("no dead pid fixture");
}

const deadOwner = (label: string, pid: number): string =>
	[
		`pid=${pid}`,
		"process_start=Thu Jan  1 00:00:00 1970",
		`label=${label}`,
		"repo=/fixture/repo",
		"created_at=2026-10-01T00:00:00Z",
		"argv0=test",
	].join("\n") + "\n";

/** One readable root holding `count` dead session dirs, plus (optionally) a file standing in for an unreadable root. */
function fixture(label: string, count: number, withUnreadableRoot: boolean): { home: string; readable: string; unreadable: string | null; owner: () => void } {
	const home = ownedTmp(label).path;
	const state = ownedTmp(`${label}-state`).path;
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	const savedState = process.env.XDG_STATE_HOME;
	const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
	process.env.XDG_STATE_HOME = state;
	const readable = join(home, "root-a");
	mkdirSync(readable, { recursive: true });
	for (let index = 0; index < count; index++) {
		const pid = deadPid();
		const dir = join(readable, `dead${index}.${pid}`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, ".owner"), deadOwner(`dead${index}`, pid));
	}
	// A file where a root belongs: readdir throws ENOTDIR, which is NOT absence and must be reported.
	const unreadable = withUnreadableRoot ? join(home, "root-b") : null;
	if (unreadable !== null) writeFileSync(unreadable, "not a directory");
	process.env.OMP_KIT_SCRATCH_ROOTS = (unreadable === null ? [readable] : [readable, unreadable]).join(delimiter);
	return {
		home, readable, unreadable,
		owner: () => {
			if (savedState === undefined) delete process.env.XDG_STATE_HOME;
			else process.env.XDG_STATE_HOME = savedState;
			if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
			else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
		},
	};
}

const depsFor = (home: string, overrides: Partial<ApplyDeps> = {}): ApplyDeps => ({
	home, liveness: defaultLiveness(), run: clearRun, systemTempBases: [], ...overrides,
});

test("SCRATCHPARTIAL1 an unreadable root is named and does not make apply report OK", () => {
	const fixtureParts = fixture("scratchpartial1", 1, true);
	try {
		const result = applyScratch(fixtureParts.home, depsFor(fixtureParts.home, { cursorStore: memoryCursorStore() }));
		// The sweep could not read every root, so it must not call itself OK.
		expect(result.overall).toBe("PARTIAL");
		// It names the root it could not read.
		expect(result.receipt.unreadable_roots).toContain(fixtureParts.unreadable!);
		// And the readable root's row was still judged on a normal first pass.
		expect(result.applied.length).toBeGreaterThan(0);
	} finally {
		fixtureParts.owner();
	}
});

test("SCRATCHPARTIAL1 control: every root readable reports OK and names none", () => {
	const fixtureParts = fixture("scratchpartial1-clean", 1, false);
	try {
		const result = applyScratch(fixtureParts.home, depsFor(fixtureParts.home, { cursorStore: memoryCursorStore() }));
		expect(result.overall).toBe("OK");
		expect(result.receipt.unreadable_roots).toEqual([]);
	} finally {
		fixtureParts.owner();
	}
});

test("SCRATCHPARTIAL1 P1 guard: a persistently unreadable root does not starve the pool", () => {
	// The reviewer's probe: with entryBudget below the pool size, a root that stays unreadable must not pin every
	// run to the first rows. Forcing the walk back to 0 covered 2 of 6 dirs; honouring the cursor covers all 6.
	const fixtureParts = fixture("scratchpartial1-starve", 6, true);
	try {
		const store = memoryCursorStore();
		const judged = new Set<string>();
		for (let run = 0; run < 6; run++) {
			const result = applyScratch(fixtureParts.home, depsFor(fixtureParts.home, { entryBudget: 2, cursorStore: store }));
			// Still honest about the unreadable root on every run.
			expect(result.overall).toBe("PARTIAL");
			for (const verdict of result.applied) judged.add(verdict.dir);
		}
		expect(judged.size).toBe(6);
	} finally {
		fixtureParts.owner();
	}
});

// REAPERREAD1 consumer gap (GapGrill, Board 157468): the receipt carried INCOMPLETE + unknown, but the
// scheduled job's own result rebuilt `overall` from failed>0 alone and dropped the count, so a reader saw
// OK/COMPLETE for a partial sweep at the only place the job records its result.
test("REAPERREAD1 [c]: the scheduled job's result carries the census verdict, not exit status alone", () => {
	const receipt = { unreadable_roots: ["/synthetic/a"] } as unknown as Parameters<typeof scratchReaperCensus>[0]["receipt"];
	// A partial sweep with no failed action must NOT read as OK, and its debt must be counted.
	expect(scratchReaperCensus({ overall: "PARTIAL", receipt }, 0)).toEqual({ overall: "PARTIAL", unknown: 1 });
	// A complete census still reads OK with zero unknown.
	expect(scratchReaperCensus({ overall: "OK", receipt: { unreadable_roots: [] } as unknown as typeof receipt }, 0))
		.toEqual({ overall: "OK", unknown: 0 });
	// A failed action still outranks the census.
	expect(scratchReaperCensus({ overall: "PARTIAL", receipt }, 2)).toEqual({ overall: "FINDINGS", unknown: 1 });
});
