import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { applyScratch, defaultLiveness, type ApplyDeps } from "../../src/scratch.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

// SCRATCHPARTIAL1 (ompkit-lxfxa): a scratch root that cannot be read must not make apply report OK with zero
// rows while a dead directory on a readable root is left unreaped. The readdir error used to be swallowed and
// the saved cursor then skipped the readable root's rows, so a partial sweep looked exactly like a clean one.

const clearRun = () => ({ code: 1, stdout: "", stderr: "" });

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

test("SCRATCHPARTIAL1 an unreadable root is named and does not make apply report OK with zero rows", () => {
	const home = ownedTmp("scratchpartial1").path;
	const state = ownedTmp("scratchpartial1-state").path;
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	const savedState = process.env.XDG_STATE_HOME;
	const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
	process.env.XDG_STATE_HOME = state;

	const readable = join(home, "root-a");
	mkdirSync(readable, { recursive: true });
	const dead = join(readable, `dead.${deadPid()}`);
	mkdirSync(dead, { recursive: true });
	writeFileSync(join(dead, ".owner"), deadOwner("dead", deadPid()));
	// A file where a root belongs: readdir throws ENOTDIR, which is NOT absence and must be reported.
	const unreadable = join(home, "root-b");
	writeFileSync(unreadable, "not a directory");
	process.env.OMP_KIT_SCRATCH_ROOTS = [readable, unreadable].join(delimiter);

	try {
		const deps: ApplyDeps = {
			home,
			liveness: defaultLiveness(),
			run: clearRun,
			systemTempBases: [],
			// A cursor past every candidate is what turned the swallowed error into "OK, zero rows".
			cursorStore: { load: () => "zzzzzz", save: () => {}, loadRoots: () => ({}), saveRoots: () => {} },
		};
		const result = applyScratch(home, deps);

		// The sweep could not read every root, so it must not call itself OK.
		expect(result.overall).toBe("PARTIAL");
		// It names the root it could not read.
		expect(result.receipt.unreadable_roots).toContain(unreadable);
		// And the readable root's row was still judged rather than skipped by the untrustworthy cursor.
		expect(result.applied.length).toBeGreaterThan(0);
	} finally {
		if (savedState === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = savedState;
		if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
	}
});

test("SCRATCHPARTIAL1 control: every root readable reports OK and names none", () => {
	const home = ownedTmp("scratchpartial1-clean").path;
	const state = ownedTmp("scratchpartial1-clean-state").path;
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	const savedState = process.env.XDG_STATE_HOME;
	const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
	process.env.XDG_STATE_HOME = state;

	const readable = join(home, "root-a");
	mkdirSync(readable, { recursive: true });
	process.env.OMP_KIT_SCRATCH_ROOTS = readable;

	try {
		const result = applyScratch(home, {
			home,
			liveness: defaultLiveness(),
			run: clearRun,
			systemTempBases: [],
			cursorStore: { load: () => null, save: () => {}, loadRoots: () => ({}), saveRoots: () => {} },
		});
		expect(result.overall).toBe("OK");
		expect(result.receipt.unreadable_roots).toEqual([]);
	} finally {
		if (savedState === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = savedState;
		if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
	}
});
