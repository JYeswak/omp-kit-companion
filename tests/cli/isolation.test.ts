// ISOCFG1 (bead ompkit-rquj6): one resolved isolation mode and bundle per project.
//
// Box [b] runs this file against the parent module (no src/isolation.ts), so
// the module loads through a seam and every test starts from the loads guard:
// a planted run fails on its assertion, never on import.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { runSync } from "../../src/kitlib/run.ts";
import { join, resolve } from "node:path";
import { planProjectAdd } from "../../src/project-add.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { makeHarness, type Harness } from "../pipeline/harness.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { mutableFixtureRoot } from "./fixture-process.ts";
import type { IsolationDeps, IsolationMode, IsolationReceipt, IsolationRouteRunner } from "../../src/isolation.ts";

// [b] seam: the module specifier is runtime-selected so the box can run this
// file against the parent module with no src/isolation.ts present.
const mod = await import(process.env.ISOLATION_MODULE ?? "../../src/isolation.ts").catch(() => null);

const KIT_ROOT = resolve(join(import.meta.dir, "..", ".."));
const scratch = mutableFixtureRoot(join(import.meta.dir, "..", "..", "var/agent-tmp"));

function envWith(repo: string, extra: Record<string, string> = {}): { env: NodeJS.ProcessEnv; repo: string; kitRoot: string } {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of ["OMP_KIT_ISOLATION"]) delete env[key];
	for (const [key, value] of Object.entries(extra)) env[key] = value;
	return { env, repo, kitRoot: KIT_ROOT };
}

function fixtureRepo(name: string, isolationToml?: string): string {
	const repo = ownedTmp(name, { root: scratch }).path;
	mkdirSync(join(repo, ".omp"), { recursive: true });
	if (isolationToml !== undefined) writeFileSync(join(repo, ".omp", "isolation.toml"), isolationToml);
	return repo;
}

function recorder() {
	const calls: { op: string; repo: string; message: string; files: { path: string; bytes: string }[]; receipt?: IsolationReceipt }[] = [];
	const route: IsolationRouteRunner = {
		save: async (repo, message, files) => { calls.push({ op: "save", repo, message, files }); return { ok: true }; },
		landCheckout: async (repo, message, files) => { calls.push({ op: "landCheckout", repo, message, files }); return { ok: true }; },
		reverse: async (repo, receipt, files) => { calls.push({ op: `reverse:${receipt.route}`, repo, message: "undo", files, receipt }); return { ok: true }; },
	};
	return { calls, route };
}

function depsWith(route: IsolationRouteRunner, over: Partial<IsolationDeps> = {}): IsolationDeps {
	return {
		gitStatus: () => [],
		boardReadable: () => true,
		fleetEnabled: () => true,
		adapterPresent: () => true,
		fileExists: () => false,
		now: () => "2026-12-16T00:00:00.000Z",
		newId: () => "test-receipt-1",
		route,
		...over,
	};
}

test("loads", () => {
	expect(mod).not.toBeNull();
});

test("[a] env wins over file, file wins over unset", () => {
	expect(mod).not.toBeNull();
	const repo = fixtureRepo("iso-env-wins", `version = 1\n\n[isolation]\nmode = "shared"\nset_by = "file"\n`);
	const fromEnv = mod!.resolveIsolation(envWith(repo, { OMP_KIT_ISOLATION: "ovnfs" }));
	expect(fromEnv.mode).toBe("ovnfs");
	expect(fromEnv.source).toBe("env");
	const fromFile = mod!.resolveIsolation(envWith(repo));
	expect(fromFile.mode).toBe("shared");
	expect(fromFile.source).toBe("file");
	expect(fromFile.setBy).toBe("file");
	const bare = fixtureRepo("iso-unset");
	const unset = mod!.resolveIsolation(envWith(bare));
	expect(unset.mode).toBe("UNSET");
	expect(unset.source).toBe("none");
});

test("[a] a bad env value is BAD_MODE, never a guess", () => {
	expect(mod).not.toBeNull();
	const repo = fixtureRepo("iso-bad-env");
	const resolved = mod!.resolveIsolation(envWith(repo, { OMP_KIT_ISOLATION: "checkout" }));
	expect(resolved.error).toBe("BAD_MODE");
	expect(resolved.mode).toBe("UNSET");
	expect(mod!.checkIsolation(envWith(repo, { OMP_KIT_ISOLATION: "checkout" }), depsWith(recorder().route)).join("\n")).toContain("BAD_MODE");
});

test("[a] shipped bundles parse and balance", () => {
	expect(mod).not.toBeNull();
	expect(mod!.checkIsolationBundles(KIT_ROOT)).toEqual([]);
	const ovnfs = mod!.readIsolationBundle(KIT_ROOT, "ovnfs");
	const shared = mod!.readIsolationBundle(KIT_ROOT, "shared");
	expect(ovnfs["workspace"]).toBe("checkout");
	expect(shared["workspace"]).toBe("canonical");
	expect(ovnfs["land_route"]).toBe("exact_parent");
	expect(shared["land_route"]).toBe("reserved_paths");
	expect(Object.keys(ovnfs).sort()).toEqual(Object.keys(shared).sort());
});

test("[a] bundle skew without a marker is refused; a marked key is exempt", () => {
	expect(mod).not.toBeNull();
	const kit = ownedTmp("iso-skew-kit", { root: scratch }).path;
	mkdirSync(join(kit, "config", "isolation"), { recursive: true });
	writeFileSync(join(kit, "config", "isolation", "ovnfs.toml"), 'workspace = "checkout"\nonly_here = "x"\n');
	writeFileSync(join(kit, "config", "isolation", "shared.toml"), 'workspace = "canonical"\n');
	expect(mod!.checkIsolationBundles(kit).join("\n")).toContain("ISOLATION_BUNDLE_SKEW");
	writeFileSync(join(kit, "config", "isolation", "ovnfs.toml"), 'workspace = "checkout"\nonly_here = "x" # mode-specific\n');
	expect(mod!.checkIsolationBundles(kit)).toEqual([]);
});

test("[a] plan then apply writes a receipt; undo reverses through the same route", async () => {
	expect(mod).not.toBeNull();
	const rec = recorder();
	const repo = fixtureRepo("iso-apply");
	const ctx = envWith(repo);
	const plan = mod!.planIsolationSet(ctx, "shared", depsWith(rec.route));
	expect(plan.writes).toEqual([".omp/isolation.toml"]);
	expect(plan.message).toBe("chore(isolation): set shared [test]");
	expect(plan.dirty).toBe(false);
	const applied = await mod!.applyIsolationSet(ctx, "shared", "test-decision", depsWith(rec.route));
	expect(applied.ok).toBe(true);
	expect(applied.receipt).toMatchObject({ mode: "shared", before: "UNSET", route: "shared" });
	expect(rec.calls.length).toBe(1);
	expect(rec.calls[0]!.op).toBe("save");
	expect(rec.calls[0]!.message).toBe("chore(isolation): set shared [test]");
	expect(rec.calls[0]!.files[0]!.bytes).toContain('mode = "shared"');
	// Undo from UNSET has no base to restore: it refuses instead of writing.
	const undoneEmpty = await mod!.undoIsolationSet(ctx, applied.receipt!, depsWith(rec.route));
	expect(undoneEmpty.ok).toBe(false);
	expect(undoneEmpty.code).toBe("ISOLATION_UNDO_NO_BASE");
	// Undo from a real mode reverses through the recorded route.
	const receipt: IsolationReceipt = { ...applied.receipt!, before: "ovnfs" as IsolationMode };
	const undone = await mod!.undoIsolationSet(ctx, receipt, depsWith(rec.route));
	expect(undone.ok).toBe(true);
	expect(rec.calls[rec.calls.length - 1]!.op).toBe("reverse:shared");
	expect(rec.calls[rec.calls.length - 1]!.files[0]!.bytes).toContain('mode = "ovnfs"');
});

test("[a] a dirty tree refuses apply before any route call", async () => {
	expect(mod).not.toBeNull();
	const rec = recorder();
	const repo = fixtureRepo("iso-dirty");
	const applied = await mod!.applyIsolationSet(envWith(repo), "ovnfs", null, depsWith(rec.route, { gitStatus: () => [" M dirty.txt"] }));
	expect(applied.ok).toBe(false);
	expect(applied.code).toBe("ISOLATION_DIRTY_TREE");
	expect(rec.calls).toEqual([]);
});

test("[a] project add plan carries the isolation write; omit leaves UNSET", () => {
	expect(mod).not.toBeNull();
	const repo = ownedTmp("iso-projadd", { root: scratch }).path;
	const home = ownedTmp("iso-projadd-home", { root: scratch }).path;
	const baseEnv: NodeJS.ProcessEnv = { ...process.env, HOME: home, OMP_KIT_RESPAWN_SEAT: "/bin/true" };
	const planned = planProjectAdd({ repo, session: "iso-test", workers: 0, profile: "default", isolation: "shared", env: baseEnv });
	expect(planned.ok).toBe(true);
	if (planned.ok) {
		expect(planned.plan.stores.isolation).toMatchObject({ action: "create" });
		expect(planned.plan.stores.isolation?.path).toBe(join(repo, ".omp", "isolation.toml"));
	}
	const plain = planProjectAdd({ repo, session: "iso-test", workers: 0, profile: "default", env: baseEnv });
	expect(plain.ok).toBe(true);
	if (plain.ok) expect(plain.plan.stores.isolation).toBeNull();
	const bad = planProjectAdd({ repo, session: "iso-test", workers: 0, profile: "default", isolation: "checkout", env: baseEnv });
	expect(bad.ok).toBe(false);
});

function sh(argv: string[], env: Record<string, string>): string {
	const r = runSync(argv, { deadline_s: fixtureDeadlineS(60), env });
	if (r.rc !== 0) throw new Error(`command failed rc=${r.rc}: ${argv.join(" ")}: ${Buffer.from(r.stderr).toString("utf8")}`);
	return Buffer.from(r.stdout).toString("utf8");
}

function git(repo: string, args: string[]): string {
	// Fixture commits prove the route, not a verification level: bypass the
	// host's commit-msg hook template (core.hooksPath=/dev/null).
	return sh(["git", "-C", repo, "-c", "core.hooksPath=/dev/null", ...args], {
		...process.env, GIT_CEILING_DIRECTORIES: repo, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });
}

function gitFixture(name: string): string {
	const repo = ownedTmp(name, { root: scratch }).path;
	sh(["git", "init", repo], { ...process.env, GIT_CEILING_DIRECTORIES: repo });
	git(repo, ["config", "user.email", "t@t"]);
	git(repo, ["config", "user.name", "t"]);
	writeFileSync(join(repo, "base.txt"), "base\n");
	// ownedTmp stamps an .owner marker in the dir; ignore it so the fixture
	// tree can be clean.
	writeFileSync(join(repo, ".gitignore"), ".owner\n");
	git(repo, ["add", "base.txt", ".gitignore"]);
	git(repo, ["commit", "-m", "base"]);
	return repo;
}

function gitPorcelain(repo: string): string[] | null {
	try {
		const out = sh(["git", "-C", repo, "status", "--porcelain"], { ...process.env, GIT_CEILING_DIRECTORIES: repo });
		return out.split("\n").filter(line => line.length > 0);
	} catch {
		return null;
	}
}

test("[d] fleet-guard-off and dirty tree are findings; the fixture git proves dirty refuses and clean commits once", async () => {
	expect(mod).not.toBeNull();
	const probe = fixtureRepo("iso-check-shared", `version = 1\n\n[isolation]\nmode = "shared"\nset_by = "probe"\n`);
	const findings = mod!.checkIsolation(envWith(probe), depsWith(recorder().route, { fleetEnabled: () => false, gitStatus: () => [" M x"] }));
	expect(findings.join("\n")).toContain("FLEET_GUARD_OFF");
	expect(findings.join("\n")).toContain("ISOLATION_DIRTY_TREE");

	const repo = gitFixture("iso-git-route");
	writeFileSync(join(repo, "dirty.txt"), "uncommitted\n");
	const dirtyDeps = depsWith(recorder().route, { gitStatus: () => gitPorcelain(repo) });
	const refused = await mod!.applyIsolationSet(envWith(repo), "shared", null, dirtyDeps);
	expect(refused.ok).toBe(false);
	expect(refused.code).toBe("ISOLATION_DIRTY_TREE");

	writeFileSync(join(repo, "dirty.txt"), "uncommitted\n");
	const before = Number(git(repo, ["rev-list", "--count", "HEAD"]).trim());
	const gitRoute: IsolationRouteRunner = {
		save: async (r, message, files) => {
			for (const f of files) {
				mkdirSync(join(r, ".omp"), { recursive: true });
				writeFileSync(join(r, f.path), f.bytes);
			}
			git(r, ["add", ".omp/isolation.toml"]);
			git(r, ["commit", "-m", message]);
			return { ok: true };
		},
		landCheckout: async () => ({ ok: false, code: "ISOLATION_ROUTE_UNUSED", detail: "not exercised here" }),
		reverse: async () => ({ ok: false, code: "ISOLATION_ROUTE_UNUSED", detail: "not exercised here" }),
	};
	// Clean the tree first: the dirty fixture file must be committed away so the
	// set is the single new commit the box asserts.
	git(repo, ["add", "dirty.txt"]);
	git(repo, ["commit", "-m", "fixture dirt"]);
	const cleanCount = Number(git(repo, ["rev-list", "--count", "HEAD"]).trim());
	expect(cleanCount).toBe(before + 1);
	const applied = await mod!.applyIsolationSet(envWith(repo), "shared", null, depsWith(gitRoute, { gitStatus: () => gitPorcelain(repo) }));
	expect(applied.ok).toBe(true);
	const after = Number(git(repo, ["rev-list", "--count", "HEAD"]).trim());
	expect(after).toBe(cleanCount + 1);
	expect(git(repo, ["log", "-1", "--format=%s"])).toContain("chore(isolation): set shared [test]");
	expect(readFileSync(join(repo, ".omp", "isolation.toml"), "utf8")).toContain('mode = "shared"');
});

test("[e] board-unreachable is a finding, never a refusal", () => {
	expect(mod).not.toBeNull();
	const probe = fixtureRepo("iso-check-board", `version = 1\n\n[isolation]\nmode = "shared"\nset_by = "probe"\n`);
	const findings = mod!.checkIsolation(envWith(probe), depsWith(recorder().route, { boardReadable: () => false }));
	expect(findings.join("\n")).toContain("BOARD_UNREACHABLE");
	const healthy = mod!.checkIsolation(envWith(probe), depsWith(recorder().route));
	expect(healthy.join("\n")).not.toContain("BOARD_UNREACHABLE");
	const nogit = mod!.checkIsolation(envWith(probe), depsWith(recorder().route, { gitStatus: () => null }));
	expect(nogit.join("\n")).toContain("ISOLATION_GIT_UNREADABLE");
});

function pipeFlags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--resultDir": h.resultDir, "--board-channel": "testchan" };
}

function readLedger(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

test("[f] a resume after the mode flipped ends BLOCKED:mode-changed naming both", async () => {
	expect(mod).not.toBeNull();
	const h = await makeHarness();
	h.mkBead("kit-isoflip");
	const first = await h.run("run", pipeFlags(h, "kit-isoflip"), {
		OMP_KIT_ISOLATION: "ovnfs",
		PIPELINE_DISK_NEED_BYTES: "2048",
		PIPELINE_FAKE_FREE_BYTES: "1024",
	});
	expect(first.data["state"]).toBe("DEFERRED:admit:disk");
	expect(readLedger(h, "kit-isoflip").isolationMode).toBe("ovnfs");
	const second = await h.run("run", pipeFlags(h, "kit-isoflip"), { OMP_KIT_ISOLATION: "shared" });
	expect(second.data["state"]).toBe("BLOCKED:mode-changed");
	const text = JSON.stringify(second.data) + JSON.stringify(readLedger(h, "kit-isoflip"));
	expect(text).toContain("ovnfs");
	expect(text).toContain("shared");
}, fixtureDeadlineS(240) * 1000);
