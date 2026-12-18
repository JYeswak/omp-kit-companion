// PLANBUNFS1 (ompkit-aw0oi): the plan gate must load its scorer config from the
// installed binary with PIPELINE_KIT_ROOT unset. A bundled release serves
// sources from /$bunfs/..., so the old `resolve(import.meta.dir, "..")`
// points at a virtual path with no config/planning-score.toml and the gate
// refuses SCORER_UNAVAILABLE. This test drives resolvePipelineKitRoot with a
// simulated /$bunfs module dir and fails against the parent tree (which has no
// such export) so the planted run stays red.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { resolvePipelineKitRoot } from "../../src/bead-pipeline.ts";
import { loadPlanningScoreConfig } from "../../src/planning-score.ts";

afterAll(cleanupAllOwnedTmp);

const KIT_ROOT = resolve(import.meta.dir, "../..");

function fakeReleaseRoot(): { root: string; execPath: string } {
	// Darwin: os.tmpdir() may be /tmp (a symlink to /private/tmp) while
	// releaseRoot() realpaths the prefix, so resolve the root here and the
	// expectation stays stable on either host.
	const root = realpathSync(ownedTmp("planbunfs-test").path);
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const execPath = join(bin, "omp-kit");
	writeFileSync(execPath, "#!/bin/sh\nexit 0\n");
	chmodSync(execPath, 0o755);
	mkdirSync(join(root, "config"), { recursive: true });
	cpSync(join(KIT_ROOT, "config", "planning-score.toml"), join(root, "config", "planning-score.toml"));
	return { root, execPath };
}

test("override still wins", () => {
	expect(resolvePipelineKitRoot({ PIPELINE_KIT_ROOT: "/custom/root" }, "/$bunfs/omp-kit/src", "/nope")).toBe("/custom/root");
});

test("source layout keeps import.meta.dir resolution", () => {
	expect(resolvePipelineKitRoot({}, "/repo/src")).toBe(resolve("/repo/src", ".."));
});

test("bundled /$bunfs entry resolves to the executable release root", () => {
	const { root, execPath } = fakeReleaseRoot();
	const resolved = resolvePipelineKitRoot({}, "/$bunfs/omp-kit/src", execPath);
	expect(resolved).toBe(root);
});

test("plan gate loads scorer config from the installed binary with PIPELINE_KIT_ROOT unset", () => {
	const { root, execPath } = fakeReleaseRoot();
	const resolved = resolvePipelineKitRoot({}, "/$bunfs/omp-kit/src", execPath);
	// The resolved release root carries a real scorer config.
	const loaded = loadPlanningScoreConfig(resolved, KIT_ROOT, process.env["HOME"] ?? "");
	expect(loaded.tuning.targets["plan_present"]).toBe(true);
	// The old resolution (virtual bunfs parent) carries no config and refuses.
	const stale = resolve("/$bunfs/omp-kit/src", "..");
	expect(stale).not.toBe(root);
	expect(existsSync(join(stale, "config", "planning-score.toml"))).toBe(false);
	let threw = false;
	try {
		loadPlanningScoreConfig(stale, KIT_ROOT, process.env["HOME"] ?? "");
	} catch {
		threw = true;
	}
	expect(threw).toBe(true);
});
