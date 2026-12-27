// TESTTIERS1 (ompkit-88zln) acceptance: the checked-in tier table is complete, and the gate's tier selection runs
// tier0 plus every changed file while naming what it queues.
//
// The module under test is reached through TEST_TIERS_MODULE so scripts/plant-parent.sh can run these cases against
// the parent, where the module does not exist: the import below then fails and every case fails, which is the
// planted negative for this bead.
import { expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchRoot } from "./fresh-gate.helpers";
import { ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run.ts";
import { affectedArchive, gateFunctions, gateTree, MANIFEST_HEADER, saveFixture } from "./fresh-gate.helpers";
import { fixtureDeadlineS } from "./fixture-process";
import type * as TiersModule from "../../scripts/test-tiers.ts";

// TESTDEADLINE1: the integration case runs run_affected_tests with a bun subprocess and took ~3 s at load 82; the
// 5 s bun default sits too close to that under contention (#186105: one timeout at load 67). Declare the harness
// deadline the same way tests/cli/verify-selector-match.test.ts does, evaluated at file registration.
setDefaultTimeout(fixtureDeadlineS(30) * 1_000);

// Dynamic import is required here: scripts/plant-parent.sh selects this module at runtime through
// TEST_TIERS_MODULE so the same cases can run against the parent, where the file does not exist.
const modulePath =
	process.env.TEST_TIERS_MODULE ?? new URL("../../scripts/test-tiers.ts", import.meta.url).pathname;
const tiers: typeof TiersModule = await import(modulePath);

const REPO_ROOT = new URL("../..", import.meta.url).pathname;
const TABLE = join(REPO_ROOT, "scripts/test-tiers.json");
const CLI = join(REPO_ROOT, "scripts/test-tiers.ts");

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function writeLines(directory: string, name: string, paths: string[]): string {
	const path = join(directory, name);
	writeFileSync(path, `${paths.join("\n")}\n`);
	return path;
}

const SUITE_TS_ROOTS = ["tests/cli/", "tests/fleet-guard/", "tests/pipeline/", "extensions/", "src/"];
const SUITE_PY_ROOTS = ["tests/cli/", "tests/scripts/", "tests/kit-gate/"];

function isTrackedSuiteFile(path: string): boolean {
	if (path.includes("var/agent-tmp/")) return false;
	if (SUITE_TS_ROOTS.some((root) => path.startsWith(root)) && path.endsWith(".test.ts")) return true;
	if (path.startsWith("tests/cli/") && !path.slice("tests/cli/".length).includes("/") && path.endsWith(".test.sh")) {
		return true;
	}
	return SUITE_PY_ROOTS.some(
		(root) =>
			path.startsWith(root) &&
			!path.slice(root.length).includes("/") &&
			(path.endsWith("_test.py") || path.endsWith(".test.py")),
	);
}

function trackedSuiteFiles(): string[] {
	const tracked = runSync(["git", "ls-files", "-z"], { cwd: REPO_ROOT, deadline_s: fixtureDeadlineS(30) });
	expect(tracked.rc).toBe(0);
	let listed = text(tracked.stdout);
	// The preflight export is a fresh git init holding the judged tree in the working directory, so
	// `git ls-files` is empty there; the same tree's files are listed as untracked files.
	if (listed.length === 0) {
		const exported = runSync(["git", "ls-files", "--others", "--exclude-standard", "-z"], {
			cwd: REPO_ROOT,
			deadline_s: fixtureDeadlineS(30),
		});
		expect(exported.rc).toBe(0);
		listed = text(exported.stdout);
	}
	return listed
		.split("\0")
		.filter((path) => path.length > 0 && isTrackedSuiteFile(path))
		.sort();
}

test("every tracked test file is assigned exactly one tier and a missing assignment fails the gate", () => {
	const table = tiers.loadTable(TABLE);
	const tracked = trackedSuiteFiles();
	expect(tracked.length).toBeGreaterThan(100);
	// The table must cover the repository's real tracked suite: no file silently unrun, no tier without a file.
	expect(tiers.checkAssignments(tracked, table)).toEqual({ extra: [], missing: [] });
	// Control: the real tracked list passes the existing checker.
	const scratch = ownedTmp("test-tiers-check", { root: scratchRoot }).path;
	const declared = writeLines(scratch, "tracked-tests", tracked);
	const admitted = runSync(["bun", CLI, "check", "--declared", declared, "--table", TABLE], { cwd: REPO_ROOT, deadline_s: fixtureDeadlineS(30) });
	expect(admitted.rc).toBe(0);
	expect(text(admitted.stdout)).toContain(`test-tiers: ok ${tracked.length} declared file(s) hold exactly one tier`);
});

test("planted short table rejects a tracked test", () => {
	const table = tiers.loadTable(TABLE);
	const tracked = trackedSuiteFiles();
	const removed = "tests/cli/test-tiers.test.ts";
	expect(tracked).toContain(removed);
	expect(table.files[removed]).toBeDefined();
	const planted = {
		...table,
		declared: table.declared.filter((path) => path !== removed),
		files: { ...table.files },
	};
	delete (planted.files as Record<string, unknown>)[removed];
	expect(tiers.checkAssignments(tracked, tiers.parseTable(planted)).missing).toEqual([removed]);
	const scratch = ownedTmp("test-tiers-planted", { root: scratchRoot }).path;
	const tablePath = join(scratch, "short-table.json");
	writeFileSync(tablePath, `${JSON.stringify(planted, null, 2)}\n`);
	const declared = writeLines(scratch, "tracked-tests", tracked);
	const refused = runSync(["bun", CLI, "check", "--declared", declared, "--table", tablePath], {
		cwd: REPO_ROOT,
		deadline_s: fixtureDeadlineS(30),
	});
	expect(refused.rc).toBe(1);
	expect(text(refused.stderr)).toContain(`MISSING_TIER ${removed}`);
});

test("local gate runs tier0 plus the changed file and does not run an untouched tier2 file, naming the batch it queued", () => {
	const table = tiers.parseTable({
		declared: ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"],
		files: {
			"a.test.ts": { elapsed_s: 1, measured_at: "2026-12-18T00:00:00Z", tier: "tier0" },
			"b.test.ts": { elapsed_s: 60, measured_at: "2026-12-18T00:00:00Z", tier: "tier1" },
			"c.test.ts": { elapsed_s: 300, measured_at: "2026-12-18T00:00:00Z", tier: "tier2" },
			"d.test.ts": { elapsed_s: 400, measured_at: "2026-12-18T00:00:00Z", tier: "tier2" },
		},
		generated_at: "2026-12-18T00:00:00Z",
		schema: 1,
		source: { recorded_at: "2026-12-18T00:00:00Z", tree: "fixture" },
	});
	const selection = tiers.selectForLocal(
		["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"],
		["a.test.ts", "c.test.ts"],
		table,
	);
	// tier0 runs; the changed tier2 file runs despite its tier; untouched tier1/tier2 do not run here.
	expect(selection.local).toEqual(["a.test.ts", "c.test.ts"]);
	expect(selection.remote).toEqual(["b.test.ts"]);
	expect(selection.heavy).toEqual(["d.test.ts"]);
	expect(selection.unassigned).toEqual([]);

	// The gate prints the queue, so the reader sees coverage move rather than shrink.
	const scratch = ownedTmp("test-tiers-select", { root: scratchRoot }).path;
	const tablePath = join(scratch, "table.json");
	writeFileSync(tablePath, JSON.stringify(table));
	const files = writeLines(scratch, "selected", ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"]);
	const changed = writeLines(scratch, "changed", ["a.test.ts", "c.test.ts"]);
	const out = join(scratch, "local");
	const chosen = runSync(
		["bun", CLI, "select", "--files", files, "--changed", changed, "--table", tablePath, "--out", out],
		{ cwd: REPO_ROOT, deadline_s: fixtureDeadlineS(30) },
	);
	expect(chosen.rc).toBe(0);
	expect(text(chosen.stderr)).toContain("TIER-GATE: remote batch 1 file(s)");
	expect(text(chosen.stderr)).toContain("heavy: queued for the release batch d.test.ts");
	const local = runSync(["cat", out], { cwd: REPO_ROOT, deadline_s: fixtureDeadlineS(30) });
	expect(local.rc).toBe(0);
	expect(text(local.stdout).trim().split("\n").sort()).toEqual(["a.test.ts", "c.test.ts"]);
});

test("a selected file in no tier runs locally and is named rather than dropped", () => {
	const table = tiers.parseTable({
		declared: ["a.test.ts"],
		files: { "a.test.ts": { elapsed_s: 1, measured_at: "2026-12-18T00:00:00Z", tier: "tier0" } },
		generated_at: "2026-12-18T00:00:00Z",
		schema: 1,
		source: { recorded_at: "2026-12-18T00:00:00Z", tree: "fixture" },
	});
	const selection = tiers.selectForLocal(["a.test.ts", "new.test.ts"], [], table);
	expect(selection.local).toEqual(["a.test.ts", "new.test.ts"]);
	expect(selection.unassigned).toEqual(["new.test.ts"]);
});

// TESTTIER1 integration regression (rework from TealPuma, #185981): the tier filter must run before the gate
// captures files/focused_selection, or an untouched tier2 file is counted as selected and can reach the passed
// report as if this gate had run it.
test("fresh-gate integration: an untouched tier2 file is named and queued, never counted as selected or passed", () => {
	const source = readFileSync(join(REPO_ROOT, "scripts/fresh-gate.sh"), "utf8");
	const fx = saveFixture(0, { max_load: 1000, reserve_gib: 0 });
	const archive = affectedArchive(fx, 1, 1);
	const scripts = gateTree(fx, MANIFEST_HEADER);
	writeFileSync(
		join(scripts, "test-tiers.json"),
		JSON.stringify({
			declared: ["tests/cli/mod.test.ts", "tests/cli/heavy.test.ts"],
			files: {
				"tests/cli/mod.test.ts": { elapsed_s: 1, measured_at: "2026-12-18T00:00:00Z", tier: "tier0" },
				"tests/cli/heavy.test.ts": { elapsed_s: 400, measured_at: "2026-12-18T00:00:00Z", tier: "tier2" },
			},
			generated_at: "2026-12-18T00:00:00Z",
			schema: 1,
			source: { recorded_at: "2026-12-18T00:00:00Z", tree: "fixture" },
		}),
	);
	copyFileSync(join(REPO_ROOT, "scripts/test-tiers.ts"), join(scripts, "test-tiers.ts"));
	const work = join(fx.dir, "work");
	const quiesce = (name: string) => `"${name}"`;
	const body = `set -u
WORK=${quiesce(work)}; SCRIPT_DIR=${quiesce(scripts)}; ARCHIVE_DIR=${quiesce(archive)}; ARCHIVE_SUPPLIED=1; CHANGED=lib/mod.ts; FRESH_GATE_REMOTE=0
fail() { echo "FAIL: $*" >&2; }
run_step() { printf 'run %s\\n' "$*" >> "$WORK/run-args"; return 0; }
record_run() { printf 'record ran=%s files=%s rc=%s\\n' "$1" "$2" "$3" > "$WORK/record-args"; return 0; }
remote_select() { return 1; }
remote_settle() { remote_ok=1; remote_ran=0; remote_failed=0; remote_rc=0; return 0; }
print_budget_skip() { :; }
test_workers() { echo 1; }
apply_ci_only() { printf '%s\\n' "$@"; }
expand_changed_with_importers() { printf '%s\\n' "$@"; }
run_affected_tests tests/cli/mod.test.ts tests/cli/heavy.test.ts || true
printf 'FILES=%s\\nSEL=%s\\n' "\${files:-unset}" "\${focused_selection:-unset}"
exit 0
`;
	const probe = join(fx.dir, "tier-probe.sh");
	writeFileSync(
		probe,
		`set -u\n${gateFunctions(source, ["fail", "run_step", "print_budget_skip", "test_workers", "record_run", "select_affected_tests", "changed_code", "deleted_code", "expand_changed_with_importers", "apply_ci_only", "run_affected_tests", "tier_gate"])}\n${body}`,
	);
	const result = runSync(["sh", probe], { env: { ...process.env, ...fx.env }, deadline_s: fixtureDeadlineS(120) });
	const out = `${new TextDecoder().decode(result.stdout)}${new TextDecoder().decode(result.stderr)}`;
	expect(out).toContain("heavy: queued for the release batch tests/cli/heavy.test.ts");
	expect(out).toContain("FILES=1");
	expect(out.trim().split("\n")).toContain("SEL=tests/cli/mod.test.ts");
	expect(out).not.toContain("SEL=tests/cli/mod.test.ts tests/cli/heavy.test.ts");
	// The stub run produces no test rows, so the gate may stop before record_run; when it is reached, the kept
	// count is what it is told. FILES/SEL above are the same values both consumers read.
	if (existsSync(join(work, "record-args"))) {
		expect(readFileSync(join(work, "record-args"), "utf8")).toContain("files=1");
	}
});
