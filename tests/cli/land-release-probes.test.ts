// LANDPROBE1 (ompkit-byni7): cheap read-only release probes on every landed SHA.
// Affected-test source dependencies: src/land-probes.ts, src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { BoardReservations } from "../../src/fleet-guard/board-reservations.ts";
import type * as ProbesModule from "../../src/land-probes.ts";
import type * as LandModule from "../../src/land.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import {
	LAND_DEFAULT_TIMEOUT_MS,
	commandEnvironment,
	fixture,
	git,
	landBoardUrl,
	repoRoot,
} from "./private-index-land.helpers.ts";

// plant-parent.sh runs this file against the parent tree: LAND_PROBES_MODULE points
// at a nonexistent copy for a new module (unit tests fail there) while land.ts loads
// the parent copy without the wiring (the land test fails there).
const probes = (await import(process.env.LAND_PROBES_MODULE ?? "../../src/land-probes.ts")) as typeof ProbesModule;
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(120) * 1000)));

type ProbeTree = "correct" | "bad-version" | "bad-signing" | "bad-attestation";

/** A standalone git repo whose landed tree is correct except for one planted defect. */
function probeRepo(kind: ProbeTree): { dir: string; sha: string } {
	// Owned scratch under the repo: never /tmp or the caller's TMPDIR.
	const dir = ownedTmp(`landprobes-${kind}`).path;
	mkdirSync(dir, { recursive: true });
	const run = (args: string[]) => git(dir, args);
	run(["init", "--initial-branch=main"]);
	run(["config", "user.name", "LANDPROBE1 test"]);
	run(["config", "user.email", "probe1@example.invalid"]);
	const version = kind === "bad-version" ? "not-a-version" : "1.2.3";
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "probe-fixture", version }, null, 2) + "\n");
	writeFileSync(join(dir, "scripts-release-signing.json"), "");
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "release-signing.json"),
		JSON.stringify({ schema_version: 1, darwin_signing: kind === "bad-signing" ? "adhoc" : "developer-id" }, null, 2) + "\n");
	mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
	writeFileSync(join(dir, ".github", "workflows", "release.yml"),
		kind === "bad-attestation"
			? "jobs:\n  build:\n    steps: []\n"
			: "jobs:\n  attest-local:\n    steps: []\n");
	run(["add", "-A"]);
	run(["commit", "-m", "probe fixture [test]"]);
	const sha = run(["rev-parse", "HEAD"]).trim();
	return { dir, sha };
}

test("LANDPROBE1 correct: the shared probes pass against a clean landed tree", () => {
	const { dir, sha } = probeRepo("correct");
	const row = probes.runLandReleaseProbes(dir, sha, repoRoot);
	expect(row.overall).toBe("PASS");
	expect(row.probes.map((probe) => probe.name)).toEqual(["version", "signing", "attestation"]);
	expect(row.probes.every((probe) => probe.ok)).toBe(true);
});

test("LANDPROBE1 version mismatch: a malformed tree version fails the version probe", () => {
	const { dir, sha } = probeRepo("bad-version");
	const row = probes.runLandReleaseProbes(dir, sha, repoRoot);
	expect(row.overall).toBe("FAIL");
	const version = row.probes.find((probe) => probe.name === "version");
	expect(version?.ok).toBe(false);
});

test("LANDPROBE1 signing declaration: a non-developer-id tree fails the signing probe", () => {
	const { dir, sha } = probeRepo("bad-signing");
	const row = probes.runLandReleaseProbes(dir, sha, repoRoot);
	expect(row.overall).toBe("FAIL");
	const signing = row.probes.find((probe) => probe.name === "signing");
	expect(signing?.ok).toBe(false);
});

test("LANDPROBE1 attestation: a tree without the attest-local job fails the attestation probe", () => {
	const { dir, sha } = probeRepo("bad-attestation");
	const row = probes.runLandReleaseProbes(dir, sha, repoRoot);
	expect(row.overall).toBe("FAIL");
	const attestation = row.probes.find((probe) => probe.name === "attestation");
	expect(attestation?.ok).toBe(false);
});

test("LANDPROBE1 store: a land row round-trips through the repo-local ledger by SHA", () => {
	const { dir, sha } = probeRepo("correct");
	const row = probes.runLandReleaseProbes(dir, sha, repoRoot);
	const stored = probes.recordLandReleaseProbes(dir, row);
	expect(stored?.ref).toContain(`sha=${sha}`);
	const back = probes.readLandReleaseProbes(dir, sha);
	expect(back?.overall).toBe("PASS");
	expect(back?.sha).toBe(sha);
});

async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

test("LANDPROBE1 land: a published land stores release probes beside the suite verdict", async () => {
	const f = fixture();
	// The probes judge the landed tree, so the probe fixtures ride the base commit;
	// the probe scripts ride the work tree as the kit root (kitRoot = repo at land time).
	writeFileSync(join(f.work, "package.json"), JSON.stringify({ name: "probe-fixture", version: "1.2.3" }, null, 2) + "\n");
	mkdirSync(join(f.work, "scripts"), { recursive: true });
	copyFileSync(join(repoRoot, "scripts", "release-preflight.sh"), join(f.work, "scripts", "release-preflight.sh"));
	copyFileSync(join(repoRoot, "scripts", "release-train.sh"), join(f.work, "scripts", "release-train.sh"));
	writeFileSync(join(f.work, "scripts", "release-signing.json"),
		JSON.stringify({ schema_version: 1, darwin_signing: "developer-id" }, null, 2) + "\n");
	mkdirSync(join(f.work, ".github", "workflows"), { recursive: true });
	writeFileSync(join(f.work, ".github", "workflows", "release.yml"), "jobs:\n  attest-local:\n    steps: []\n");
	writeFileSync(join(f.work, "owned.txt"), "base owned\nowner change\n");
	git(f.work, ["add", "-A"]);
	git(f.work, ["commit", "-m", "probe fixtures [test]"]);
	git(f.work, ["push", "origin", "HEAD:refs/heads/main"]);
	writeFileSync(join(f.work, "owned.txt"), "base owned\nowner change\nlanded change\n");
	const env = commandEnvironment(f.work, [], { amDir: f.fakeBin });
	const stateDir = String(env.FLEET_BOARD_RES_STATE);
	mkdirSync(stateDir, { recursive: true });
	const board = new BoardReservations({ url: landBoardUrl, stateDir, token: "t" });
	const project = realpathSync(f.work);
	const grant = await board.reserve(project, "DarkFern", ["owned.txt"], 3600, "ompkit-byni7");
	expect(grant.conflicts).toEqual([]);
	const result = await landIn(f.work, env, [
		["--paths", "owned.txt"],
		["--message", "feat(land): store release probes [test]"],
		["--apply", true],
		["--yes", true],
	]);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const data = result.data as Record<string, unknown>;
	expect(data.overall).toBe("PUSHED");
	const sha = String(data.pushed_sha);
	expect(sha).toMatch(/^[0-9a-f]{40}$/);
	// The removed-call negative: without the land.ts wiring this key is absent.
	const stored = data.release_probes as Record<string, unknown> | undefined;
	expect(stored?.sha).toBe(sha);
	expect(stored?.overall).toBe("PASS");
	expect(String(stored?.line ?? "")).toContain("RELEASE_PROBES PASS");
	const ledger = probes.readLandReleaseProbes(f.work, sha);
	expect(ledger?.overall).toBe("PASS");
	expect(ledger?.probes.length).toBe(3);
});
