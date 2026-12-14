/**
 * BUNBUILD1 (ompkit-774u.9.9): a standalone Bun compile must keep its intermediates inside owned scratch,
 * and a root-level `.bun-build` that belongs to nobody is reported, never unlinked.
 *
 * The defect this protects: a 34.4 GB root leak from `bun build --compile` writing `.<name>-00000000.bun-build`
 * into the repository root, plus a reaper that removed such a file because it merely looked old and unheld.
 * Deleting bytes with no owner record is the part that must never come back.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { applyScratch, inspectBunBuildFiles, planScratch, type ScratchRootEntry } from "../../src/scratch.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const DEADLINE = fixtureDeadlineS(240) * 1000;
const BUN_BUILD = /^\.[A-Za-z0-9_-]+-00000000\.bun-build$/;

afterAll(() => { cleanupAllOwnedTmp(); });

/** A fleet-repo-shaped fixture: `<repo>/var/agent-tmp` is the registered scratch root for `<repo>`. */
function repoFixture(root: string, name: string): { repo: string; scratch: string; entries: ScratchRootEntry[] } {
	const repo = join(root, name);
	const scratch = join(repo, "var", "agent-tmp");
	mkdirSync(scratch, { recursive: true });
	const entries = [{ root: scratch }] as unknown as ScratchRootEntry[];
	return { repo, scratch, entries };
}

const noLsof = { run: (() => ({ code: 1, stdout: "", stderr: "" })) as never, lsofSnapshot: new Set<string>() };

test("BUNBUILD1 compile: a real standalone compile leaves no .bun-build at the repository root, and a killed one does not either", () => {
	const held = ownedTmp("bunbuild1-compile", { root: process.env.TMPDIR });
	try {
		const { repo, scratch } = repoFixture(held.path, "repo");
		const entry = join(scratch, "entry.ts");
		writeFileSync(entry, 'console.log("bunbuild1");\n');

		// A real compiler run whose cwd and TMPDIR are the owned scratch root: the intermediates it creates
		// while linking belong to that lifetime, not to the repository root.
		const built = Bun.spawnSync([process.execPath, "build", "--compile", entry, "--outfile", join(scratch, "entry-bin")], {
			cwd: scratch,
			env: { ...process.env, TMPDIR: scratch },
			stdin: "ignore", stdout: "pipe", stderr: "pipe",
		});
		expect(built.exitCode, Buffer.from(built.stderr).toString()).toBe(0);
		expect(existsSync(join(scratch, "entry-bin"))).toBe(true);

		// A compile that is killed while live must not leave a root-level intermediate either. The compile
		// writes inside the owned scratch, so whatever state the kill leaves, the repository root gains none.
		const killed = Bun.spawn([process.execPath, "build", "--compile", entry, "--outfile", join(scratch, "killed-bin")], {
			cwd: scratch,
			env: { ...process.env, TMPDIR: scratch },
			stdin: "ignore", stdout: "pipe", stderr: "pipe",
		});
		killed.kill(9);
		Bun.spawnSync([process.execPath, "-e", "0"]); // let the kill land before the census

		const rootFiles = readdirSync(repo).filter((name) => BUN_BUILD.test(name));
		expect(rootFiles).toEqual([]);
		// And the re-observation sees the same thing: the reaper's own scan of that repo root finds nothing.
		expect(inspectBunBuildFiles([{ root: scratch }] as unknown as ScratchRootEntry[], { ...noLsof, now: Date.now() })).toEqual([]);

		// A rerun after the killed build still delivers a bootable fixture executable.
		const rerun = Bun.spawnSync([process.execPath, "build", "--compile", entry, "--outfile", join(scratch, "killed-bin")], {
			cwd: scratch, env: { ...process.env, TMPDIR: scratch }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
		});
		expect(rerun.exitCode, Buffer.from(rerun.stderr).toString()).toBe(0);
		const boot = Bun.spawnSync([join(scratch, "killed-bin")], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		expect(boot.exitCode).toBe(0);
		expect(Buffer.from(boot.stdout).toString().trim()).toBe("bunbuild1");
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
}, DEADLINE);

test("BUNBUILD1 custody: an unowned old root-level .bun-build is KEEP in dry-run and apply, and the file survives", () => {
	const held = ownedTmp("bunbuild1-custody", { root: process.env.TMPDIR });
	try {
		const { repo, scratch, entries } = repoFixture(held.path, "repo");
		const unowned = join(repo, ".cafebabe-00000000.bun-build");
		writeFileSync(unowned, "unowned bytes");
		const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
		utimesSync(unowned, old, old);

		// No open handles at all: the strongest possible case for the old delete branch.
		const dry = inspectBunBuildFiles(entries, { ...noLsof, now: Date.now() });
		expect(dry).toEqual([{ path: unowned, action: "KEEP", reason: "bun-build-unowned-survives", sizeBytes: 13 }]);

		// The lsof-unavailable and open-fd observations still report KEEP, so a live compile is visible.
		const unknown = inspectBunBuildFiles(entries, { run: noLsof.run, lsofSnapshot: null, now: Date.now() });
		expect(unknown[0]?.action).toBe("KEEP");
		expect(unknown[0]?.reason).toBe("bun-build-lsof-unavailable");

		process.env.OMP_KIT_SCRATCH_ROOTS = scratch;
		try {
			const applied = applyScratch(held.path, { home: held.path, now: Date.now(), run: noLsof.run } as never);
			expect(applied.bunBuilds).toEqual(expect.arrayContaining([
				expect.objectContaining({ path: unowned, action: "KEEP", reason: "bun-build-unowned-survives" }),
			]));
		} finally {
			delete process.env.OMP_KIT_SCRATCH_ROOTS;
		}
		// The bytes are still there: reporting is not authority to unlink.
		expect(existsSync(unowned)).toBe(true);
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
}, DEADLINE);

test("BUNBUILD1 planted: the parent module classifies the same unowned file as REAP, so this test fires on it", async () => {
	const held = ownedTmp("bunbuild1-plant", { root: process.env.TMPDIR });
	try {
		const { repo, entries } = repoFixture(held.path, "repo");
		const unowned = join(repo, ".deadbeef-00000000.bun-build");
		writeFileSync(unowned, "unowned bytes");
		const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
		utimesSync(unowned, old, old);

		// Marker 1 - the current module, entered from allocation, keeps the specimen.
		const current = inspectBunBuildFiles(entries, { ...noLsof, now: Date.now() });
		expect(current).toEqual([{ path: unowned, action: "KEEP", reason: "bun-build-unowned-survives", sizeBytes: 13 }]);

		// Marker 2 - the PARENT's real module on the same controlled fixture still says REAP. It is loaded from
		// the repository's own parent revision, so the marker is the parent's executable behaviour, not prose.
		// A static import cannot work here: the specifier is a temp path written from `git show` at run time,
		// and the point is to execute a different revision's module beside this one.
		const parentSource = Bun.spawnSync(["git", "-C", join(import.meta.dir, "../.."), "show", "8f9a73578f14d05ba3e2a85a766c2568928f8449:src/scratch.ts"], {
			stdin: "ignore", stdout: "pipe", stderr: "pipe",
		});
		expect(parentSource.exitCode, Buffer.from(parentSource.stderr).toString()).toBe(0);
		// The copy lives INSIDE src/ so the parent module's own relative imports resolve; a copy in the temp
		// fixture cannot find `./kitlib/proc.ts` and the marker would fail for the wrong reason.
		const parentPath = join(import.meta.dir, "../../src", `.bunbuild1-parent.${process.pid}.${Date.now()}.ts`);
		writeFileSync(parentPath, Buffer.from(parentSource.stdout).toString());
		try {
			const parent = await import(parentPath) as { inspectBunBuildFiles: typeof inspectBunBuildFiles };
			const parentRows = parent.inspectBunBuildFiles(entries, { ...noLsof, now: Date.now() });
			expect(parentRows.map((row) => [row.action, row.reason])).toEqual([["REAP", "bun-build-stale-no-open-fd"]]);
		} finally {
			rmSync(parentPath, { force: true });
		}
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
}, DEADLINE);
