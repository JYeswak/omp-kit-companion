// ompkit-774u.9.4 ROOTS1: scratch roots come from the fleet's repos, not only a ~/Developer glob. A repo that
// fleet-watch.json names outside ~/Developer is inspected, its source is recorded, a symlink alias and its target
// are one root, and a stock user without fleet-watch.json gets exactly the earlier roots.
import { createHash } from "node:crypto";
import { afterEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import * as Candidate from "../../src/scratch.ts";
import * as ColdStorage from "../../src/scratch-cold-storage.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

// The planted replay loads the exact parent's resolver; the CLI fixture still exercises the candidate.
const scratch: typeof Candidate = process.env.KIT_SCRATCH_ROOTS_MODULE
	? await import(process.env.KIT_SCRATCH_ROOTS_MODULE) : Candidate;
const { applyScratch, createScratch, defaultLiveness, fleetTestTmpBase, planScratch, resolveScratchRootEntries, resolveScratchRoots } = scratch;
const { coldConfigReads, coldStorageVolumes, onColdStorageVolume, resetColdConfigReads } = ColdStorage;

const repoRoot = resolve(import.meta.dir, "../..");
const scratchParent = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchParent, { recursive: true });
const cleanup: string[] = [];
const saved = { roots: process.env.OMP_KIT_SCRATCH_ROOTS, tmp: process.env.TMPDIR, watch: process.env.OMP_KIT_FLEET_WATCH_CONFIG, state: process.env.XDG_STATE_HOME };
afterEach(() => {
	for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
	for (const [key, value] of [["OMP_KIT_SCRATCH_ROOTS", saved.roots], ["TMPDIR", saved.tmp], ["OMP_KIT_FLEET_WATCH_CONFIG", saved.watch], ["XDG_STATE_HOME", saved.state]] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

/** A fresh owned dir under the repo's scratch parent, by real path; callers push it (or its child's parent) to cleanup. */
const fixtureDir = (label: string): string => realpathSync(ownedTmp(label, { root: scratchParent }).path);

/** A fixture HOME and an empty TMPDIR so only fixture roots, the fleet test base and the real /tmp omp-* dirs can appear. */
function fixtureHome(): string {
	const home = fixtureDir("roots-home");
	cleanup.push(home);
	const tmp = fixtureDir("roots-tmp");
	cleanup.push(tmp);
	delete process.env.OMP_KIT_SCRATCH_ROOTS;
	delete process.env.OMP_KIT_FLEET_WATCH_CONFIG;
	process.env.TMPDIR = tmp;
	// ROOTSHERMETIC1: an empty fixture state dir, so the machine's scratch-root registry (scratch new) is not read.
	process.env.XDG_STATE_HOME = join(home, ".local", "state");
	mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
	return home;
}
function repoWithScratch(parent: string, name: string): string {
	const repo = join(parent, name);
	mkdirSync(join(repo, "var", "agent-tmp"), { recursive: true });
	return repo;
}
function writeWatch(home: string, config: unknown): string {
	const path = join(home, ".config", "omp-kit", "fleet-watch.json");
	mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
	writeFileSync(path, typeof config === "string" ? config : JSON.stringify(config));
	return path;
}
const entryFor = (home: string, root: string) => resolveScratchRootEntries(home).find((entry) => entry.root === root);

/** The earlier resolver, verbatim, as the oracle for stock-runner parity. */
function earlierRoots(home: string): string[] {
	const roots: string[] = [];
	const dev = join(home, "Developer");
	let projects: string[] = [];
	try { projects = readdirSync(dev); } catch { projects = []; }
	const isLink = (path: string) => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };
	for (const project of projects) {
		const candidate = join(dev, project, "var", "agent-tmp");
		try {
			if (statSync(candidate).isDirectory() && !isLink(candidate) && !isLink(join(dev, project, "var")) && !isLink(join(dev, project))) roots.push(candidate);
		} catch { continue; }
	}
	try { if (statSync(fleetTestTmpBase()).isDirectory() && !isLink(fleetTestTmpBase())) roots.push(fleetTestTmpBase()); } catch { /* absent */ }
	const tmpdir = process.env.TMPDIR ?? "/tmp";
	for (const base of [tmpdir, "/tmp"]) {
		let entries: string[] = [];
		try { entries = readdirSync(base); } catch { continue; }
		for (const entry of entries) {
			if (!entry.startsWith("omp-")) continue;
			const candidate = join(base, entry);
			try { if (statSync(candidate).isDirectory() && !isLink(candidate)) roots.push(candidate); } catch { continue; }
		}
	}
	return [...new Set(roots)];
}

test("a fleet-watch repo outside ~/Developer is a scratch root, with its source recorded", () => {
	const home = fixtureHome();
	const outside = repoWithScratch(fixtureDir("roots-outside"), "claude-config");
	cleanup.push(join(outside, ".."));
	const root = join(outside, "var", "agent-tmp");
	// Without the fleet source the repo is invisible.
	expect(entryFor(home, root)).toBeUndefined();
	writeWatch(home, { sessions: [{ session: "omp-test", repo: outside }], herdr: [{ session: "skill-library-growth", repo: outside }], chief: { session: "omp-chief", repo: outside } });
	expect(entryFor(home, root)).toEqual({ root, sources: ["fleet-watch:omp-test", "herdr:skill-library-growth", "chief"] });
	expect(resolveScratchRoots(home)).toContain(root);
	// Planted negative: remove the source and the root disappears again.
	rmSync(join(home, ".config", "omp-kit", "fleet-watch.json"));
	expect(entryFor(home, root)).toBeUndefined();
	expect(resolveScratchRoots(home)).not.toContain(root);
});

test("scratch plan reports the fleet-watch root with its source in rootMetrics", () => {
	const home = fixtureHome();
	process.env.XDG_STATE_HOME = join(home, "state");
	mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
	const outside = repoWithScratch(fixtureDir("roots-plan"), "elsewhere");
	cleanup.push(join(outside, ".."));
	const root = join(outside, "var", "agent-tmp");
	writeWatch(home, { sessions: [{ session: "omp-test", repo: outside }] });
	const plan = planScratch(home, { liveness: defaultLiveness(), run: () => ({ code: 1, stdout: "", stderr: "" }), statfs: () => ({ bavail: 500, blocks: 1000 }) });
	expect(plan.roots).toContain(root);
	expect(plan.rootMetrics.find((metric) => metric.root === root)).toMatchObject({ root, sources: ["fleet-watch:omp-test"] });
	// Every root in the report names where it came from.
	for (const metric of plan.rootMetrics) expect({ root: metric.root, named: metric.sources.length > 0 }).toEqual({ root: metric.root, named: true });
});

test("the real CLI scratch plan lists the fleet-watch root and its source", () => {
	const home = fixtureHome();
	const outside = repoWithScratch(fixtureDir("roots-cli"), "elsewhere");
	cleanup.push(join(outside, ".."));
	const root = join(outside, "var", "agent-tmp");
	writeWatch(home, { sessions: [{ session: "omp-test", repo: outside }] });
	const run = Bun.spawnSync(["bun", "--no-env-file", "run", join(repoRoot, "src", "cli.ts"), "scratch", "plan", "--json"], {
		cwd: repoRoot, stdout: "pipe", stderr: "pipe",
		env: { ...process.env, HOME: home, XDG_STATE_HOME: join(home, "state"), TMPDIR: process.env.TMPDIR!, OMP_KIT_SCRATCH_ROOTS: "" },
	});
	expect(run.exitCode).toBe(0);
	const envelope = JSON.parse(run.stdout.toString()) as { data: { roots: string[]; rootMetrics: { root: string; sources: string[] }[] } };
	expect(envelope.data.roots).toContain(root);
	expect(envelope.data.rootMetrics.find((metric) => metric.root === root)?.sources).toEqual(["fleet-watch:omp-test"]);
});

test("a symlink alias and its real path are one root, whichever way each is named", () => {
	const home = fixtureHome();
	const real = repoWithScratch(join(home, "Developer"), "real-repo");
	const aliasParent = fixtureDir("roots-alias");
	cleanup.push(aliasParent);
	const alias = join(aliasParent, "alias-repo");
	symlinkSync(real, alias);
	const root = join(real, "var", "agent-tmp");
	// ~/Developer names the real path; fleet-watch names the alias and the real path: one root, both sources.
	writeWatch(home, { sessions: [{ session: "a", repo: alias }, { session: "b", repo: real }] });
	const matches = resolveScratchRootEntries(home).filter((entry) => { try { return realpathSync(entry.root) === root; } catch { return false; } });
	expect(matches).toEqual([{ root, sources: ["developer", "fleet-watch:a", "fleet-watch:b"] }]);
	// An alias alone, outside ~/Developer, resolves to the target's root.
	const only = fixtureHome();
	const target = repoWithScratch(fixtureDir("roots-target"), "target");
	cleanup.push(join(target, ".."));
	const link = join(aliasParent, "only-alias");
	symlinkSync(target, link);
	writeWatch(only, { sessions: [{ session: "alias-only", repo: link }] });
	const targetRoot = join(target, "var", "agent-tmp");
	expect(entryFor(only, targetRoot)).toEqual({ root: targetRoot, sources: ["fleet-watch:alias-only"] });
	expect(resolveScratchRootEntries(only, "retirement").find(entry => entry.root === targetRoot)).toBeUndefined();
	expect(resolveScratchRootEntries(home, "retirement").find(entry => entry.root === root))
		.toEqual({ root, sources: ["developer", "fleet-watch:b"] });
});

test("without fleet-watch.json the roots equal the earlier list exactly, in order", () => {
	const home = fixtureHome();
	repoWithScratch(join(home, "Developer"), "alpha");
	repoWithScratch(join(home, "Developer"), "beta");
	const linkTarget = repoWithScratch(fixtureDir("roots-link"), "linked");
	cleanup.push(join(linkTarget, ".."));
	symlinkSync(linkTarget, join(home, "Developer", "linkproj"));
	mkdirSync(join(process.env.TMPDIR!, "omp-work-1"));
	expect(resolveScratchRoots(home)).toEqual(earlierRoots(home));
	expect(resolveScratchRoots(home).some((root) => root.includes("linkproj"))).toBe(false);
	expect(resolveScratchRootEntries(home).filter((entry) => entry.root.startsWith(join(home, "Developer"))).map((entry) => entry.sources)).toEqual([["developer"], ["developer"]]);
});

/** A registry under `state` holding one registered real root (a git repo top with var/agent-tmp), as scratch new writes it. */
function plantRegisteredRoot(state: string): string {
	const parent = fixtureDir("roots-registered");
	cleanup.push(parent);
	const repo = repoWithScratch(parent, "registered");
	mkdirSync(join(repo, ".git"));
	const root = join(repo, "var", "agent-tmp");
	const registry = join(state, "omp-kit", "scratch-roots");
	mkdirSync(registry, { recursive: true });
	writeFileSync(join(registry, createHash("sha256").update(root, "utf8").digest("hex")), root);
	return root;
}

test("ROOTSHERMETIC1: an ambient registered root leaves the earlier list intact under the fixture state; without the override it leaks in", () => {
	const ambient = fixtureDir("roots-ambient-state");
	cleanup.push(ambient);
	const root = plantRegisteredRoot(ambient);
	process.env.XDG_STATE_HOME = ambient;
	const home = fixtureHome();
	repoWithScratch(join(home, "Developer"), "alpha");
	expect(resolveScratchRoots(home)).toEqual(earlierRoots(home));
	expect(resolveScratchRoots(home)).not.toContain(root);
	// Mutant: fixtureHome without the XDG override reads the ambient registry, so the earlier-list case would fail.
	process.env.XDG_STATE_HOME = ambient;
	expect(resolveScratchRoots(home)).toContain(root);
	expect(resolveScratchRoots(home)).not.toEqual(earlierRoots(home));
});

test("an unusable fleet-watch.json, a relative repo, a missing or symlinked scratch dir and the override change nothing", () => {
	const home = fixtureHome();
	const baseline = resolveScratchRoots(home);
	const parent = fixtureDir("roots-bad");
	cleanup.push(parent);
	const noScratch = join(parent, "no-scratch");
	mkdirSync(noScratch);
	const linked = join(parent, "linked-var");
	mkdirSync(join(linked, "real"), { recursive: true });
	// The symlinked `var` leads somewhere that really holds agent-tmp, so only the symlink check can refuse it.
	mkdirSync(join(parent, "elsewhere", "agent-tmp"), { recursive: true });
	symlinkSync(join(parent, "elsewhere"), join(linked, "var"));
	const linkedRepo = join(parent, "linked-repo");
	const missing = join(parent, "missing");
	const cycle = join(parent, "cycle");
	symlinkSync("linked-var", linkedRepo);
	symlinkSync("absent", missing);
	symlinkSync("cycle", cycle);
	// A relative repo that resolves against the working directory (the repository root) must still be refused.
	const relativeRepo = repoWithScratch(fixtureDir("roots-relative"), "rel");
	cleanup.push(join(relativeRepo, ".."));
	const relative = relativeRepo.slice(repoRoot.length + 1);
	for (const config of ["not json", "[]", "null", { sessions: "x" }, {
		sessions: [...[relative, noScratch, linked, linkedRepo, missing, cycle].map(repo => ({ session: "s", repo })),
			{ session: "s" }, 7, null],
	}]) {
		writeWatch(home, config);
		expect(resolveScratchRoots(home)).toEqual(baseline);
	}
	const real = repoWithScratch(parent, "fleet-repo");
	writeWatch(home, { sessions: [{ session: "s", repo: real }] });
	process.env.OMP_KIT_SCRATCH_ROOTS = `/a${delimiter}/b`;
	expect(resolveScratchRootEntries(home)).toEqual([{ root: "/a", sources: ["override"] }, { root: "/b", sources: ["override"] }]);
});

test("a fleet-watch alias into a blocked mount is not discovered", () => {
	const home = fixtureHome();
	const parent = fixtureDir("roots-mount");
	cleanup.push(parent);
	const target = repoWithScratch(parent, "mount");
	const alias = join(parent, "alias");
	symlinkSync("mount", alias);
	const targetRoot = join(target, "var", "agent-tmp");
	writeWatch(home, { sessions: [{ session: "blocked", repo: alias }] });
	expect(entryFor(home, targetRoot)?.sources).toEqual(["fleet-watch:blocked"]);
	let discovered: string[] | undefined;
	const result = applyScratch(home, {
		home, liveness: defaultLiveness(), systemTempBases: [], cursorStore: null, probeNetworkMounts: true,
		run: args => args[0] === "mount" ? { code: 0, stdout: `server:/ on ${target} (nfs, nodev)\n`, stderr: "" }
			: { code: null, stdout: "", stderr: "" },
		statfs: () => {
			discovered ??= resolveScratchRoots(home);
			// Scope the destructive walker to an empty fixture root, never to ambient temp roots.
			process.env.OMP_KIT_SCRATCH_ROOTS = join(parent, "empty");
			return { bavail: 500, blocks: 1000 };
		},
	});
	expect(result.blockedMounts?.map(mount => mount.mount)).toEqual([target]);
	expect(discovered).toBeDefined();
	expect(discovered).not.toContain(targetRoot);
});

test("roots are de-duplicated by real path even when the home directory is named through an alias", () => {
	const home = fixtureHome();
	const real = repoWithScratch(join(home, "Developer"), "project");
	const aliasHome = join(fixtureDir("roots-home-alias"), "home-link");
	cleanup.push(join(aliasHome, ".."));
	symlinkSync(home, aliasHome);
	writeWatch(aliasHome, { sessions: [{ session: "s", repo: real }] });
	const entries = resolveScratchRootEntries(aliasHome).filter((entry) => { try { return realpathSync(entry.root) === join(real, "var", "agent-tmp"); } catch { return false; } });
	// One root, spelled through the alias the ~/Developer scan used, carrying both sources.
	expect(entries).toEqual([{ root: join(aliasHome, "Developer", "project", "var", "agent-tmp"), sources: ["developer", "fleet-watch:s"] }]);
});

test("cold-storage roots are skipped and scratch new refuses them without touching the drive", () => {
	const home = fixtureHome();
	const parent = fixtureDir("roots-cold");
	cleanup.push(parent);
	// The mount is never created: detection must work when the cold target does not exist.
	const mount = join(parent, "ZestData");
	const coldRepo = join(mount, "archive", "repo");
	const coldRoot = join(coldRepo, "var", "agent-tmp");
	const savedCold = process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
	try {
		process.env.OMP_KIT_COLD_STORAGE_VOLUMES = mount;
		expect(coldStorageVolumes(home)).toEqual([mount]);
		expect(onColdStorageVolume(coldRoot, home)).toBe(true);
		expect(onColdStorageVolume(coldRepo, home)).toBe(true);
		// A franken-harvest style symlink into the missing cold target is still detected.
		const link = join(parent, "franken-harvest");
		symlinkSync(coldRepo, link);
		expect(onColdStorageVolume(join(link, "var", "agent-tmp"), home)).toBe(true);
		// Neither the lexical cold path nor the alias enters discovery; a planted registry record is skipped too.
		writeWatch(home, { sessions: [{ session: "s", repo: coldRepo }, { session: "t", repo: link }] });
		const registry = join(process.env.XDG_STATE_HOME!, "omp-kit", "scratch-roots");
		mkdirSync(registry, { recursive: true });
		writeFileSync(join(registry, createHash("sha256").update(coldRoot, "utf8").digest("hex")), coldRoot);
		expect(resolveScratchRoots(home)).not.toContain(coldRoot);
		expect(resolveScratchRootEntries(home).some(entry => entry.sources.some(s => s === "fleet-watch:s" || s === "fleet-watch:t"))).toBe(false);
		// scratch new refuses with the plain sentence and the distinct reason.
		const refused = createScratch("coldlabel", link, { liveness: defaultLiveness(), run: () => ({ code: 1, stdout: "", stderr: "" }) }, {}, false, join(parent, "budgets.json"));
		expect(refused.ok).toBe(false);
		expect(refused.reason).toBe("scratch-root-cold-storage");
		expect(refused.detail ?? "").toContain("cold-storage volume");
		expect(refused.detail ?? "").toContain(mount);
	} finally {
		if (savedCold === undefined) delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		else process.env.OMP_KIT_COLD_STORAGE_VOLUMES = savedCold;
	}
});

test("cold config leaves other volumes alone and the refusal writes nothing", () => {
	const home = fixtureHome();
	const parent = fixtureDir("roots-cold-controls");
	cleanup.push(parent);
	const coldMount = join(parent, "ZestData"); // never created
	const coldRepo = join(coldMount, "archive", "repo");
	const coldRoot = join(coldRepo, "var", "agent-tmp");
	// Controls: a sibling volume that is NOT cold, and an ordinary local repo.
	const warmRepo = repoWithScratch(join(parent, "ZestWork"), "warmrepo");
	const localRepo = repoWithScratch(parent, "localrepo");
	const savedCold = process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
	try {
		process.env.OMP_KIT_COLD_STORAGE_VOLUMES = coldMount;
		const warmRoot = join(warmRepo, "var", "agent-tmp");
		const localRoot = join(localRepo, "var", "agent-tmp");
		expect(onColdStorageVolume(warmRoot, home)).toBe(false);
		expect(onColdStorageVolume(localRoot, home)).toBe(false);
		writeWatch(home, { sessions: [
			{ session: "cold", repo: coldRepo },
			{ session: "warm", repo: warmRepo },
			{ session: "local", repo: localRepo },
		] });
		const roots = resolveScratchRoots(home);
		expect(roots).not.toContain(coldRoot);
		expect(roots).toContain(warmRoot);
		expect(roots).toContain(localRoot);
		// The refusal writes nothing: no registry record, no root dir, no budget ledger.
		const registry = join(process.env.XDG_STATE_HOME!, "omp-kit", "scratch-roots");
		const ledger = join(parent, "control-budgets.json");
		const refused = createScratch("controlcold", coldRepo, { liveness: defaultLiveness(), run: () => ({ code: 1, stdout: "", stderr: "" }) }, {}, false, ledger);
		expect(refused.ok).toBe(false);
		expect(refused.reason).toBe("scratch-root-cold-storage");
		expect(existsSync(ledger)).toBe(false);
		expect(existsSync(coldRoot)).toBe(false);
		const recorded = (() => {
			try {
				return readdirSync(registry);
			} catch {
				return [];
			}
		})();
		expect(recorded).toEqual([]);
	} finally {
		if (savedCold === undefined) delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		else process.env.OMP_KIT_COLD_STORAGE_VOLUMES = savedCold;
	}
});

test("cold config is read exactly once per resolveScratchRootEntries run", () => {
	const home = fixtureHome();
	const parent = fixtureDir("roots-cold-once");
	cleanup.push(parent);
	const repo = repoWithScratch(parent, "onerepo");
	writeWatch(home, { coldStorageVolumes: [join(parent, "ColdVol")], sessions: [{ session: "s", repo }] });
	const savedCold = process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
	try {
		delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		resetColdConfigReads();
		resolveScratchRootEntries(home);
		expect(coldConfigReads()).toBe(1);
	} finally {
		if (savedCold === undefined) delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		else process.env.OMP_KIT_COLD_STORAGE_VOLUMES = savedCold;
	}
});

test("fleet-watch.json coldStorageVolumes configures cold roots without the env override", () => {
	const home = fixtureHome();
	const parent = fixtureDir("roots-cold-config");
	cleanup.push(parent);
	const mount = join(parent, "ColdVol");
	const coldRepo = join(mount, "repo");
	const savedCold = process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
	try {
		delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		writeWatch(home, { coldStorageVolumes: [mount], sessions: [{ session: "s", repo: coldRepo }] });
		expect(coldStorageVolumes(home)).toEqual([mount]);
		expect(onColdStorageVolume(join(coldRepo, "var", "agent-tmp"), home)).toBe(true);
		expect(resolveScratchRoots(home)).not.toContain(join(coldRepo, "var", "agent-tmp"));
	} finally {
		if (savedCold === undefined) delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		else process.env.OMP_KIT_COLD_STORAGE_VOLUMES = savedCold;
	}
});

test("without cold config the resolver behaves as before", () => {
	const home = fixtureHome();
	const parent = fixtureDir("roots-cold-quiet");
	cleanup.push(parent);
	const repo = repoWithScratch(parent, "quietrepo");
	const root = join(repo, "var", "agent-tmp");
	const savedCold = process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
	try {
		delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		expect(coldStorageVolumes(home)).toEqual([]);
		expect(onColdStorageVolume(root, home)).toBe(false);
		writeWatch(home, { sessions: [{ session: "s", repo }] });
		expect(resolveScratchRoots(home)).toContain(root);
		const made = createScratch("quietlabel", repo, { liveness: defaultLiveness(), run: () => ({ code: 1, stdout: "", stderr: "" }) }, {}, false, join(parent, "budgets.json"));
		expect(made.reason).not.toBe("scratch-root-cold-storage");
	} finally {
		if (savedCold === undefined) delete process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
		else process.env.OMP_KIT_COLD_STORAGE_VOLUMES = savedCold;
	}
});

test("OMP_KIT_FLEET_WATCH_CONFIG selects the config file", () => {
	const home = fixtureHome();
	const repo = repoWithScratch(fixtureDir("roots-env"), "envrepo");
	cleanup.push(join(repo, ".."));
	const path = join(home, "custom-watch.json");
	writeFileSync(path, JSON.stringify({ sessions: [{ session: "custom", repo }] }));
	process.env.OMP_KIT_FLEET_WATCH_CONFIG = path;
	expect(entryFor(home, join(repo, "var", "agent-tmp"))?.sources).toEqual(["fleet-watch:custom"]);
});
