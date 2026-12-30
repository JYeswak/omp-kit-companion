// DCGMVSCRATCH1 (ompkit-u92eb): sanctioned reclamation route. `scratch move` performs an in-process same-device
// rename into a live owned scratch dir after verifying its .owner capability before and after; repo sources,
// free-text tails, bad capabilities, outside-scratch sources and cross-device renames stay refused, and the
// reaper retires dead-owner commit-preflight-export kit roots under checkout var/agent-tmp while keeping live ones.
import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultLiveness, inspectOne, type InspectDeps } from "../../src/scratch.ts";
import { moveScratch } from "../../src/scratch-move.ts";
import { cleanupAllOwnedTmp, ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { worldBase } from "./scratch-world.ts";

const companion = resolve(import.meta.dir, "../..");
const cliPath = process.env.CLI_MODULE ?? join(companion, "src", "cli.ts");
const owned: OwnedTmp[] = [];
const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
afterEach(() => {
	for (const tmp of owned.splice(0)) tmp.cleanup();
	if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
	else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
});
afterAll(cleanupAllOwnedTmp);

interface World { tmp: OwnedTmp; repo: string; home: string; root: string }

function world(label: string): World {
	const tmp = ownedTmp(`scratch-move-${label}`, { root: worldBase() });
	owned.push(tmp);
	const repo = join(tmp.path, "repo"), home = join(tmp.path, "home"), root = join(repo, "var", "agent-tmp");
	mkdirSync(join(repo, ".git"), { recursive: true });
	mkdirSync(root, { recursive: true });
	mkdirSync(join(home, "state"), { recursive: true });
	return { tmp, repo, home, root };
}

function envFor(w: World, extra: Record<string, string> = {}): Record<string, string | undefined> {
	const env: Record<string, string | undefined> = { ...process.env };
	for (const key of ["AGENT_NAME", "BR_ACTOR", "BR_AGENT_NAME", "OMP_KIT_SCRATCH_CAPABILITY", "PI_SESSION_FILE"]) delete env[key];
	return { ...env, HOME: w.home, XDG_STATE_HOME: join(w.home, "state"), OMP_KIT_SCRATCH_ROOTS: w.root, ...extra };
}

type Envelope = { data?: Record<string, unknown>; errors?: { code: string; message: string; remediation: string }[] };
async function cli(w: World, args: string[], extra: Record<string, string> = {}): Promise<{ code: number | null; envelope: Envelope | null; stdout: string; stderr: string }> {
	const out = await runFixtureAsync([process.execPath, cliPath, ...args, "--json"], {
		cwd: w.repo, env: envFor(w, extra), floor_s: fixtureDeadlineS(30),
	});
	const stdout = new TextDecoder().decode(out.stdout), stderr = new TextDecoder().decode(out.stderr);
	let envelope: Envelope | null = null;
	try { envelope = JSON.parse(stdout) as Envelope; } catch { envelope = null; }
	return { code: out.rc, envelope, stdout, stderr };
}

async function newOwned(w: World, label: string): Promise<{ dir: string; capability: string }> {
	const made = await cli(w, ["scratch", "new", "--label", label]);
	expect(made.code, made.stdout + made.stderr).toBe(0);
	const dir = String(made.envelope?.data?.dir ?? "");
	const capability = String(made.envelope?.data?.capability ?? "");
	expect(dir.startsWith(w.root + "/")).toBe(true);
	expect(capability.length).toBe(64);
	return { dir, capability };
}

function plantedSource(w: World, relative = join("exp", "c68")): string {
	const source = join(w.root, relative);
	mkdirSync(source, { recursive: true });
	writeFileSync(join(source, "work.txt"), "owned work\n");
	return source;
}

function deadLiveness(pid: number, start: string): InspectDeps["liveness"] {
	return {
		signalAlive: () => false, psVisible: () => false, processStart: () => null,
		probe: () => ({ state: "dead", evidence: { pid, recorded_start: start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }),
	};
}

function liveLiveness(pid: number, start: string): InspectDeps["liveness"] {
	return {
		signalAlive: () => true, psVisible: () => true, processStart: () => start,
		probe: () => ({ state: "live", evidence: { pid, recorded_start: start, observed_start: start, stat: "S", signal0: null, reason: "planted live" } }),
	};
}

test("control: an owned tree moves into a live owned scratch dir and the destination .owner is unchanged", async () => {
	const w = world("control");
	const dest = await newOwned(w, "retire");
	const before = readFileSync(join(dest.dir, ".owner"), "utf8");
	const source = plantedSource(w);
	const moved = await cli(w, ["scratch", "move", source, "--into", dest.dir, "--capability", dest.capability]);
	expect(moved.code, moved.stdout + moved.stderr).toBe(0);
	expect(moved.envelope?.data).toMatchObject({ action: "MOVED", into: dest.dir });
	expect(existsSync(source)).toBe(false);
	expect(readFileSync(join(dest.dir, "c68", "work.txt"), "utf8")).toBe("owned work\n");
	expect(readFileSync(join(dest.dir, ".owner"), "utf8")).toBe(before);
}, fixtureDeadlineS(120) * 1000);

test("planted negatives: bad capability and malformed destination .owner are refused with named reasons", async () => {
	const w = world("capability");
	const dest = await newOwned(w, "retire");
	const source = plantedSource(w, join("exp", "badcap"));
	const wrong = dest.capability.slice(0, -1) + (dest.capability.endsWith("0") ? "1" : "0");
	const bad = await cli(w, ["scratch", "move", source, "--into", dest.dir, "--capability", wrong]);
	expect(bad.code).not.toBe(0);
	expect(bad.envelope?.errors?.[0]?.message).toContain("move-capability-refused");
	expect(existsSync(source)).toBe(true);
	expect(existsSync(join(dest.dir, "badcap"))).toBe(false);

	const malformed = join(w.root, "broken-dest");
	mkdirSync(malformed, { recursive: true });
	writeFileSync(join(malformed, ".owner"), "not-an-owner-record\n");
	const source2 = plantedSource(w, join("exp", "malformed"));
	const refused = await cli(w, ["scratch", "move", source2, "--into", malformed, "--capability", dest.capability]);
	expect(refused.code).not.toBe(0);
	expect(refused.envelope?.errors?.[0]?.message).toContain("move-destination-owner-malformed");
	expect(existsSync(source2)).toBe(true);
	expect(existsSync(join(malformed, "malformed"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("planted negatives: a git repo source, outside-scratch source, and Joshua home source are refused", async () => {
	const w = world("sources");
	const dest = await newOwned(w, "retire");
	const repoSource = join(w.root, "repo-copy");
	mkdirSync(join(repoSource, ".git"), { recursive: true });
	writeFileSync(join(repoSource, "file.txt"), "x");
	const fromRepo = await cli(w, ["scratch", "move", repoSource, "--into", dest.dir, "--capability", dest.capability]);
	expect(fromRepo.code).not.toBe(0);
	expect(fromRepo.envelope?.errors?.[0]?.message).toContain("move-source-git-repo");
	expect(existsSync(repoSource)).toBe(true);

	const outside = join(w.repo, "outside-tree");
	mkdirSync(outside, { recursive: true });
	const fromOutside = await cli(w, ["scratch", "move", outside, "--into", dest.dir, "--capability", dest.capability]);
	expect(fromOutside.code).not.toBe(0);
	expect(fromOutside.envelope?.errors?.[0]?.message).toContain("move-source-outside-scratch-root");
	expect(existsSync(outside)).toBe(true);

	const homeTree = join(w.home, "Documents", "joshua-tree");
	mkdirSync(homeTree, { recursive: true });
	const fromHome = await cli(w, ["scratch", "move", homeTree, "--into", dest.dir, "--capability", dest.capability]);
	expect(fromHome.code).not.toBe(0);
	expect(fromHome.envelope?.errors?.[0]?.message).toContain("move-source-joshua-owned");
	expect(existsSync(homeTree)).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("planted negative: a free-text tail after --into is refused by argv parsing before any move", async () => {
	const w = world("tail");
	const dest = await newOwned(w, "retire");
	const source = plantedSource(w, join("exp", "tail"));
	const tail = await cli(w, ["scratch", "move", source, "--into", dest.dir, "--capability", dest.capability, "rm", "-rf", "~"]);
	expect(tail.code).not.toBe(0);
	expect(tail.stdout + tail.stderr).toContain("UNKNOWN_FLAG");
	expect(existsSync(source)).toBe(true);
	expect(existsSync(join(dest.dir, "tail"))).toBe(false);
	const words = await cli(w, ["scratch", "move", source, "--into", dest.dir, "--capability", dest.capability, "rm", "~"]);
	expect(words.code).not.toBe(0);
	expect(existsSync(source)).toBe(true);
	expect(existsSync(join(dest.dir, "tail"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("planted negative: a cross-device rename is refused with a named reason and leaves the source", async () => {
	const w = world("exdev");
	const dest = await newOwned(w, "retire");
	const source = plantedSource(w, join("exp", "exdev"));
	process.env.OMP_KIT_SCRATCH_ROOTS = w.root;
	const deps: InspectDeps = {
		home: w.home, liveness: defaultLiveness(), run: () => ({ code: 1, stdout: "", stderr: "" }),
		renamePath: () => { const error = new Error("EXDEV: cross-device link not permitted") as NodeJS.ErrnoException; error.code = "EXDEV"; throw error; },
	};
	const result = moveScratch([source], dest.dir, w.home, deps, { capability: dest.capability });
	expect(result.ok).toBe(false);
	expect(result.reason).toBe("move-cross-device");
	expect(existsSync(source)).toBe(true);
	expect(existsSync(join(dest.dir, "exdev"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("scratch release refuses a directory containing .git with --bin throwaway", async () => {
	const w = world("release-git");
	const dest = await newOwned(w, "repo-dir");
	mkdirSync(join(dest.dir, "nested", ".git"), { recursive: true });
	writeFileSync(join(dest.dir, "nested", ".git", "HEAD"), "ref: refs/heads/main\n");
	const refused = await cli(w, ["scratch", "release", dest.dir, "--capability", dest.capability, "--bin", "throwaway", "--now"]);
	expect(refused.code).not.toBe(0);
	expect(refused.envelope?.errors?.[0]?.message).toContain("directory-contains-git-repo");
	expect(existsSync(dest.dir)).toBe(true);
	// --bin evidence is the only route that may retire a repository, and it still needs its committed+pushed ref.
	const evidence = await cli(w, ["scratch", "release", dest.dir, "--capability", dest.capability, "--bin", "evidence", "--now"]);
	expect(evidence.code).not.toBe(0);
	expect(evidence.envelope?.errors?.[0]?.message).not.toContain("directory-contains-git-repo");
	expect(existsSync(dest.dir)).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("reaper retires dead-owner commit-preflight-export kit roots under a checkout root and keeps live ones", () => {
	const w = world("kit-roots");
	const repo = join(w.tmp.path, "checkouts", "co1");
	const root = join(repo, "var", "agent-tmp");
	const start = "Sun Dec 20 01:50:53 2026";
	const plant = (name: string, pid: number, ownerStart: string) => {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, ".owner"), [
			`pid=${pid}`, `process_start=${ownerStart}`, "label=commit-preflight-export",
			`repo=${repo}`, "created_at=2026-12-20T08:51:14.972Z", "argv0=/usr/bin/python3",
		].join("\n") + "\n", { mode: 0o600 });
		return dir;
	};
	const dead = plant("commit-preflight-export.999001.abcdef", 999001, start);
	const live = plant("commit-preflight-export.999002.ghijkl", 999002, start);
	const base = { home: w.home, run: () => ({ code: 1, stdout: "", stderr: "" }), checkoutProbe: () => "co1", checkoutNameCache: new Map<string, string | null>() };
	const deadVerdict = inspectOne(dead, root, { ...base, liveness: deadLiveness(999001, start) } as InspectDeps);
	expect(deadVerdict?.action).toBe("REAP");
	expect(deadVerdict?.reason).not.toBe("checkout-owned-scratch");
	const liveVerdict = inspectOne(live, root, { ...base, liveness: liveLiveness(999002, start) } as InspectDeps);
	expect(liveVerdict?.action).toBe("LIVE");
	expect(liveVerdict?.reason).toBe("owner-alive");
	// A plain non-kit dir under the same checkout root remains checkout-owned.
	mkdirSync(join(root, "work.999003"), { recursive: true });
	expect(inspectOne(join(root, "work.999003"), root, { ...base, liveness: deadLiveness(999003, start) } as InspectDeps)?.reason).toBe("checkout-owned-scratch");
});
