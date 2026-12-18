// REAPSYMLINK1: the launchd scratch-reaper followed symlinks into blocked mounts during root
// discovery and candidate enumeration, blocking in openat until the 30-minute cap. Root discovery,
// quarantine dir discovery and candidate enumeration must never call stat/realpath/readdir on a
// symlink target: lstat/isSymlink first, skip symlinks and non-directories before readdir.
//
// The modules under test arrive via env vars so scripts/plant-parent.sh can substitute the parent
// copy: with the parent code both tests fail (no guard, no export, no helper module).
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as Guards from "../../src/scratch-symlink-guards.ts";
import type * as Scratch from "../../src/scratch.ts";

// The specifiers are runtime-selected (SCRATCH_REAPER_SYMLINK_PLANT and
// SCRATCH_SYMLINK_GUARDS_PLANT swap in the parent module for the planted run); a static import cannot do that.
const scratch = (await import(process.env.SCRATCH_REAPER_SYMLINK_PLANT ?? "../../src/scratch.ts")) as typeof Scratch;
const guards = (await import(process.env.SCRATCH_SYMLINK_GUARDS_PLANT ?? "../../src/scratch-symlink-guards.ts")) as typeof Guards;

const tmpRoots: string[] = [];
afterEach(() => {
	for (const root of tmpRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function freshDir(label: string): string {
	const dir = ownedTmp(label).path;
	tmpRoots.push(dir);
	return dir;
}

test("symlinked entries are not followed", () => {
	if (typeof scratch.eachSessionDir !== "function")
		throw new Error("eachSessionDir is not exported: candidate enumeration has no symlink guard (REAPSYMLINK1)");
	const { eachSessionDir } = scratch;
	// A scratch root holding a real session entry with a nested work dir, plus a directory
	// symlink whose target holds a nested work dir of the same shape.
	const root = freshDir("reapsymlink-root-");
	const realEntry = join(root, "real-session");
	mkdirSync(join(realEntry, "omp-kit-integrations-abc123"), { recursive: true });
	const target = freshDir("reapsymlink-target-");
	mkdirSync(join(target, "omp-kit-integrations-zzz999"), { recursive: true });
	symlinkSync(target, join(root, "link-session"));
	const visited: string[] = [];
	const nested: string[] = [];
	eachSessionDir(root, dir => visited.push(dir), dir => nested.push(dir));
	// The real nested work dir still enumerates; nothing under the symlink path is scanned.
	expect(nested).toContain(join(realEntry, "omp-kit-integrations-abc123"));
	expect(nested.filter(dir => dir.startsWith(join(root, "link-session") + "/"))).toEqual([]);
	expect(nested).not.toContain(join(root, "link-session", "omp-kit-integrations-zzz999"));
});

test("guard is load-bearing", () => {
	if (typeof guards.isRealDirectoryNoFollow !== "function" || typeof guards.isSymlinkNoFollow !== "function")
		throw new Error("scratch-symlink-guards helpers missing: root discovery has no no-follow guard (REAPSYMLINK1)");
	const { isRealDirectoryNoFollow, isSymlinkNoFollow } = guards;
	const home = freshDir("reapsymlink-home-");
	const dev = join(home, "Developer");
	// A real project with a scratch root, and a symlinked project whose target holds one.
	const realAgentTmp = join(dev, "real-proj", "var", "agent-tmp");
	mkdirSync(realAgentTmp, { recursive: true });
	const linkTarget = freshDir("reapsymlink-devtarget-");
	mkdirSync(join(linkTarget, "var", "agent-tmp"), { recursive: true });
	symlinkSync(linkTarget, join(dev, "link-proj"));
	const linkCandidate = join(dev, "link-proj", "var", "agent-tmp");
	// Load-bearing proof: an unguarded stat follows the link and sees a directory, and even a
	// final-component-only lstat sees a real directory (intermediate links are traversed), so the
	// per-component isSymlink ordering in root discovery is what flips the outcome. A mutation that
	// drops the component checks and keeps only the trailing stat re-discovers the linked root.
	expect(statSync(linkCandidate).isDirectory()).toBe(true);
	expect(isRealDirectoryNoFollow(linkCandidate)).toBe(true);
	expect(isSymlinkNoFollow(join(dev, "link-proj"))).toBe(true);
	expect(isRealDirectoryNoFollow(realAgentTmp)).toBe(true);
	// Root discovery keeps the real project and skips the symlinked one before any stat under it.
	const savedOverride = process.env.OMP_KIT_SCRATCH_ROOTS;
	delete process.env.OMP_KIT_SCRATCH_ROOTS;
	try {
		const roots = scratch.resolveScratchRootEntries(home).map(entry => entry.root);
		expect(roots).toContain(realAgentTmp);
		expect(roots.filter(root => root.startsWith(join(dev, "link-proj") + "/"))).toEqual([]);
		expect(roots).not.toContain(linkCandidate);
	} finally {
		if (savedOverride === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = savedOverride;
	}
	// Quarantine discovery keeps a real local quarantine and skips a symlinked one.
	const rootA = freshDir("reapsymlink-quar-a-");
	const realQuarantine = join(rootA, scratch.QUARANTINE_LOCAL_DIR);
	mkdirSync(realQuarantine, { recursive: true });
	const rootB = freshDir("reapsymlink-quar-b-");
	const quarTarget = freshDir("reapsymlink-quartarget-");
	mkdirSync(quarTarget, { recursive: true });
	symlinkSync(quarTarget, join(rootB, scratch.QUARANTINE_LOCAL_DIR));
	const dirs = scratch.quarantineDirsFor(home, [rootA, rootB]);
	expect(dirs).toContain(realQuarantine);
	expect(dirs.filter(dir => dir.startsWith(rootB + "/"))).toEqual([]);
});
