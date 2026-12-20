// Coverage: src/commands.ts, src/cli.ts, src/kitlib/tmp.ts, src/kitlib/run.ts, scripts/bead_lint.py
import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import { runSync } from "../../src/kitlib/run.ts";
export type ApplyPlanItem = { slug: string; existing: string; dependsOn?: string[]; parent?: string };

/** A frozen product tree for native projection tests. Each old assertion text is retained; these
 * commands exercise the fixture product independently of the tracker behavior under test. */
export function planningFixtureParent(cwd: string, extraFiles: readonly string[] = []) {
	mkdirSync(join(cwd, "tests"), { recursive: true });
	writeFileSync(join(cwd, "tests/fixture.test.ts"), [
		'import { expect, test } from "bun:test";',
		'export const enabled = true;',
		'test("fixture baseline", () => expect(enabled).toBe(true));',
		'test("fixture planned behavior", () => expect(enabled).toBe(false));',
	].join("\n"));
	const git = (...args: string[]): string => {
		const result = runFixture(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
			{ cwd, env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dirname(cwd) } });
		if (result.rc !== 0) throw new Error(Buffer.from(result.stderr).toString());
		return Buffer.from(result.stdout).toString().trim();
	};
	for (const path of extraFiles) {
		const target = join(cwd, path);
		mkdirSync(dirname(target), { recursive: true });
		copyFileSync(resolve(import.meta.dir, "../..", path), target);
	}
	git("init", "-q", "-b", "main");
	git("add", "--", "tests/fixture.test.ts", ...extraFiles);
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture parent");
	return git("rev-parse", "HEAD");
}

export function boundFixturePlan(source: string, cwd: string, parent: string, tracker: string): string {
	return source.split("\n").map(line => {
		const text = line.trimStart();
		if (text.startsWith("WHAT:"))
			return `repo: ${basename(cwd)}\ntracker: ${tracker}\nland: reviewed exact-source native land\nparent-commit: ${parent}\n` + line;
		if (!text.startsWith("- [") || text.includes("`")) return line;
		const planted = text.toLowerCase().includes("planted negative");
		return line + (planted
			? " `bun test ./tests/fixture.test.ts -t '^fixture planned behavior$'` -> rc 1"
			: " `bun test ./tests/fixture.test.ts -t '^fixture baseline$'` -> rc 0");
	}).join("\n");
}
export function planningFixture(extraFiles: readonly string[] = []) {
const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-convert-test", { root: scratchRoot }).path;
const productCwd = join(scratch, "product");
const cli = join(repoRoot, "src", "cli.ts");
const validPlan = join(import.meta.dir, "../fixtures/planning-convert/valid.md");
const negativePlan = join(import.meta.dir, "../fixtures/planning-convert/negative.md");
const childEnv = { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch };

// A serial case between groups drains Bun's concurrent queue. Keep at most
// three private trackers active, without extending any existing test deadline.
let registeredCases = 0;
function isolatedTest(name: string, body: () => void | Promise<void>, timeout?: number) {
	const register = ++registeredCases % 4 === 0 ? test : test.concurrent;
	register(name, body, timeout ?? fixtureDeadlineS(45) * 1000);
}

type CliRunResult = { exitCode: number; stdout: string; stderr: string; planPath?: string };
let fixtureProduct: { cwd: string; parent: string } | undefined;
let planSerial = 0;

async function runCli(args: string[], overrides: Record<string, string> = {}, cwd?: string): Promise<CliRunResult> {
	const planIndex = args.indexOf("--plan") + 1;
	const sourcePlan = args[planIndex];
	if (!cwd && planIndex && sourcePlan && args[0] === "planning" && args[1] === "convert" && !args.includes("--admit")) {
		fixtureProduct ??= { cwd: productCwd, parent: planningFixtureParent(productCwd, extraFiles) };
		cwd = fixtureProduct.cwd;
		const rootIndex = args.indexOf("--tracker-root");
		const root = rootIndex < 0 ? null : args[rootIndex + 1] ?? null;
		const trackerName = root ? basename(root.endsWith("/.beads") ? dirname(root) : root) : "fixture-tracker";
		// Standalone plans may have skills sidecars beside them: keep test-owned plans in that directory.
		const parentDir = sourcePlan === validPlan || sourcePlan === negativePlan ? scratch : dirname(sourcePlan);
		const materialized = join(parentDir, `rehearsal-${++planSerial}-${basename(sourcePlan)}`);
		writeFileSync(materialized, boundFixturePlan(readFileSync(sourcePlan, "utf8"), cwd, fixtureProduct.parent, trackerName));
		args = args.map((arg, index) => index === planIndex ? materialized : arg);
	}
	const result = await runFixtureAsync([process.execPath, cli, ...args], { cwd: cwd ?? repoRoot, env: { ...childEnv, ...overrides }, floor_s: 120 });
	const stdout = Buffer.from(result.stdout).toString(), stderr = Buffer.from(result.stderr).toString();
	if (!stdout.trim()) throw new Error("planning convert returned no stdout; stderr=" + stderr);
	if (result.rc === null) throw new Error("planning convert was not reaped");
	return { exitCode: result.rc, stdout, stderr, ...(planIndex && args[planIndex] ? { planPath: args[planIndex] } : {}) };
}

function nativeOutput(args: string[], dbDir: string): string {
	const result = runSync(["br", ...args, "--db", join(dbDir, ".beads", "beads.db"), "--no-auto-import", "--no-auto-flush", "--no-daemon", "--json", "--no-color"], {
		cwd: dbDir, env: childEnv, deadline_s: 30,
	});
	if (result.rc !== 0) throw new Error("br command failed: " + Buffer.from(result.stdout).toString() + Buffer.from(result.stderr).toString());
	return Buffer.from(result.stdout).toString();
}

function nativeJson(args: string[], dbDir: string): unknown {
	return JSON.parse(nativeOutput(args, dbDir));
}

type NativeIssueRow = {
	id: string;
	title: string;
	description: string;
	acceptance_criteria: string;
	status: string;
	priority: number;
	issue_type: string;
	labels: string[];
	dependency_count: number;
	external_ref?: string;
};

function issueRows(dbDir: string): NativeIssueRow[] {
	const value = nativeJson(["list"], dbDir);
	let candidates: unknown[];
	if (Array.isArray(value)) candidates = value;
	else if (typeof value === "object" && value !== null && "issues" in value && Array.isArray(value.issues)) candidates = value.issues;
	else throw new Error("br list JSON did not contain an issue array");
	return candidates.map((row, index) => {
		if (typeof row !== "object" || row === null || Array.isArray(row) ||
			!("id" in row) || typeof row.id !== "string" ||
			!("title" in row) || typeof row.title !== "string" ||
			!("description" in row) || typeof row.description !== "string" ||
			!("acceptance_criteria" in row) || typeof row.acceptance_criteria !== "string" ||
			!("status" in row) || typeof row.status !== "string" ||
			!("priority" in row) || typeof row.priority !== "number" ||
			!("issue_type" in row) || typeof row.issue_type !== "string" ||
			!("labels" in row) || !Array.isArray(row.labels) ||
			!("dependency_count" in row) || typeof row.dependency_count !== "number")
			throw new Error("br list JSON issue " + index + " has an invalid shape");
		const labels: string[] = [];
		for (const label of row.labels) {
			if (typeof label !== "string") throw new Error("br list JSON issue " + index + " has a non-string label");
			labels.push(label);
		}
		const issue: NativeIssueRow = {
			id: row.id, title: row.title, description: row.description, acceptance_criteria: row.acceptance_criteria,
			status: row.status, priority: row.priority, issue_type: row.issue_type, labels, dependency_count: row.dependency_count,
		};
		if ("external_ref" in row && typeof row.external_ref === "string") issue.external_ref = row.external_ref;
		return issue;
	});
}

function median(values: number[]): number | null {
	if (!values.length) return null;
	const ordered = [...values].sort((left, right) => left - right);
	const middle = Math.floor(ordered.length / 2);
	return ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
}

function planSource(items: ApplyPlanItem[], mission = "core8"): string {
	return items.map((item) => [
		"```text",
		"### " + item.slug + " — " + item.slug.replaceAll("-", " "),
		"type: task priority: 1",
		"labels: plan:" + mission + ", mission:" + mission + ", test:planning-convert",
		"depends-on: " + (item.dependsOn?.join(", ") || "(none)"),
		"existing: " + item.existing,
		...(item.parent ? ["parent: " + item.parent] : []),
		"discovered-from: planning-convert-test",
		"WHAT: (a) " + item.slug + " is applied to the selected tracker.",
		"WHY: The selected tracker must retain unrelated state.",
		"ACCEPTANCE:",
		"- [a] " + item.slug + " contributes its positive acceptance criterion.",
		"- [a] Planted negative: " + item.slug + " is not applied twice.",
		"NO-CLAIM: This fixture does not certify unrelated tracker state.",
		"```",
	].join("\n")).join("\n\n");
}

function writePlan(name: string, items: ApplyPlanItem[], mission = "core8"): string {
	const path = join(scratch, name + ".md");
	writeFileSync(path, planSource(items, mission));
	return path;
}

function initializeTracker(trackerRoot: string): void {
	mkdirSync(trackerRoot, { recursive: true });
	nativeOutput(["init", "--prefix", "core8"], trackerRoot);
}

function createNativeIssue(trackerRoot: string, title: string, options: {
	externalRef?: string; parent?: string; acceptance?: string; type?: string;
} = {}): string {
	const args = ["create", "--title", title, "--type", options.type ?? "task", "--priority", "1",
		"--labels", "mission:core8,test:planning-convert", "--description", "Seeded for planning-convert apply tests",
		"--acceptance-criteria", options.acceptance ?? "- [ ] Original tracker acceptance."];
	if (options.parent) args.push("--parent", options.parent);
	if (options.externalRef) args.push("--external-ref", options.externalRef);
	const result = nativeJson(args, trackerRoot);
	const row = Array.isArray(result) ? result[0] : result;
	if (typeof row !== "object" || row === null || !("id" in row) || typeof row.id !== "string")
		throw new Error("br create did not return an issue id");
	return row.id;
}

function showNativeIssue(trackerRoot: string, id: string): Record<string, unknown> {
	const result = nativeJson(["show", id], trackerRoot);
	const row = Array.isArray(result) ? result[0] : result;
	if (typeof row !== "object" || row === null || Array.isArray(row))
		throw new Error("br show did not return an issue");
	return row as Record<string, unknown>;
}

function applyResult(result: CliRunResult): Record<string, any> {
	return JSON.parse(result.stdout).data;
}

function applyArgs(plan: string, trackerRoot: string, mission = "core8", actor = "PlanningWriter", extra: string[] = []): string[] {
	return ["planning", "convert", "--plan", plan, "--mission", mission, "--apply", "--tracker-root", trackerRoot, "--actor", actor, "--yes", ...extra, "--json"];
}

function amendPlanSource(slug: string, existing: string, acceptance: string[], mission = "core8"): string {
	return [
		"```text",
		"### " + slug + " — " + slug.replaceAll("-", " "),
		"type: task priority: 1",
		"labels: plan:" + mission + ", mission:" + mission + ", test:planning-convert",
		"depends-on: (none)",
		"existing: " + existing,
		"discovered-from: planning-convert-test",
		"WHAT: (a) " + slug + " reconciles a changed acceptance.",
		"WHY: The selected tracker must never silently drop a changed acceptance.",
		"ACCEPTANCE:",
		...acceptance,
		"NO-CLAIM: This fixture does not certify unrelated tracker state.",
		"```",
	].join("\n");
}

function writeAmendPlan(name: string, slug: string, existing: string, acceptance: string[]): string {
	const path = join(scratch, name + ".md");
	writeFileSync(path, amendPlanSource(slug, existing, acceptance));
	return path;
}

const amendAcceptanceV1 = [
	"- [a] amend-target contributes its positive acceptance criterion.",
	"- [a] Planted negative: amend-target is not applied twice.",
];
const amendAcceptanceV2 = [
	"- [a] amend-target now requires a changed acceptance criterion.",
	"- [a] Planted negative: the changed criterion is never silently dropped.",
];

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

function concurrentWriteFixture(trackerRoot: string, targetId: string): Record<string, string> {
	const resolved = resolveRealBr(process.env.PATH);
	if (!resolved.ok) throw new Error(resolved.reason);
	const realBr = resolved.path;
	const bin = join(trackerRoot, "concurrent-bin");
	mkdirSync(bin, { recursive: true });
	const sentinel = join(bin, "tripped");
	const injection = join(bin, "inject.ts");
	writeFileSync(join(bin, "br"), `#!/bin/sh\nif [ "$1" = update ]; then exec ${shellQuote(process.execPath)} ${shellQuote(injection)} "$@"; fi\nexec ${shellQuote(realBr)} "$@"\n`, { mode: 0o755 });
	writeFileSync(injection, `#!/usr/bin/env bun
const args = process.argv.slice(2);
const dbIndex = args.indexOf("--db");
const db = dbIndex >= 0 ? args[dbIndex + 1] : "";
if (args[0] === "update" && args[1] === process.env.CONCURRENT_TARGET && !(await Bun.file(process.env.CONCURRENT_SENTINEL).exists())) {
	await Bun.write(process.env.CONCURRENT_SENTINEL, "tripped\\n");
	const concurrent = Bun.spawnSync([${JSON.stringify(realBr)}, "update", process.env.CONCURRENT_TARGET, "--append-notes", "concurrent-probe", "--db", db, "--actor", "ConcurrentWriter", "--no-auto-import", "--no-auto-flush", "--no-daemon", "--no-color", "--json"], { stdout: "pipe", stderr: "pipe" });
	if (concurrent.exitCode !== 0) {
		process.stderr.write("concurrent probe write failed: " + concurrent.stderr.toString());
		process.exit(1);
	}
}
const result = Bun.spawnSync([${JSON.stringify(realBr)}, ...args], { stdout: "pipe", stderr: "pipe" });
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.exitCode ?? 1);
`, { mode: 0o755 });
	return { PATH: bin + ":" + childEnv.PATH, CONCURRENT_TARGET: targetId, CONCURRENT_SENTINEL: sentinel };
}

function nativeShapeFixture(trackerRoot: string, targetId: string, mode: string): Record<string, string> {
	const resolved = resolveRealBr(process.env.PATH);
	if (!resolved.ok) throw new Error(resolved.reason);
	const realBr = resolved.path;
	const bin = join(trackerRoot, "shape-bin");
	mkdirSync(bin, { recursive: true });
	const wrapper = join(bin, "br");
	const injection = join(bin, "shape.ts");
	writeFileSync(wrapper, `#!/bin/sh\ncase "$1" in list|show) exec ${shellQuote(process.execPath)} ${shellQuote(injection)} "$@" ;; esac\nexec ${shellQuote(realBr)} "$@"\n`, { mode: 0o755 });
	writeFileSync(injection, `#!/usr/bin/env bun
const args = process.argv.slice(2);
const result = Bun.spawnSync([${JSON.stringify(realBr)}, ...args], { stdout: "pipe", stderr: "pipe" });
process.stderr.write(result.stderr);
if (result.exitCode !== 0 || !["list", "show"].includes(args[0])) {
  process.stdout.write(result.stdout);
  process.exit(result.exitCode ?? 1);
}
const value = JSON.parse(result.stdout.toString());
const rows = Array.isArray(value) ? value : value.issues;
for (const row of rows ?? []) {
  if (row.id !== process.env.SHAPE_TARGET) continue;
  const [phase, field, kind] = process.env.SHAPE_MODE.split(":");
  if (phase !== "both" && phase !== args[0]) continue;
  if (kind === "missing") delete row[field];
  else if (kind === "null") row[field] = null;
  else if (kind === "number") row[field] = 17;
  else if (kind === "string") row[field] = "wrong-shape";
  else if (kind === "element") row[field] = [17];
  else if (kind === "identity") row[field] = "another-issue";
  else if (kind === "null-text") {
    row.description = null;
    row.acceptance_criteria = null;
    delete row.labels;
  }
}
process.stdout.write(JSON.stringify(value));
`, { mode: 0o755 });
	return { PATH: bin + ":" + childEnv.PATH, SHAPE_TARGET: targetId, SHAPE_MODE: mode };
}

function registerRehearsalTests() {
	function rehearsalFixture(label: string) {
		const cwd = join(scratch, label, "product"), trackerRoot = join(scratch, label, "tracker");
		mkdirSync(join(cwd, "scripts"), { recursive: true });
		mkdirSync(join(cwd, "tests"), { recursive: true });
		initializeTracker(trackerRoot);
		const git = (...args: string[]) => {
			const result = runFixture(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
				cwd, env: { PATH: process.env.PATH, HOME: scratch, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: scratch },
			});
			expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
			return new TextDecoder().decode(result.stdout).trim();
		};
		writeFileSync(join(cwd, "scripts/check.sh"), "set -eu\n. ./scripts/helper.sh\n");
		writeFileSync(join(cwd, "scripts/helper.sh"), "test -f ./tests/behavior.test.ts\n");
		writeFileSync(join(cwd, "tests/behavior.test.ts"),
			'import { expect, test } from "bun:test";\ntest("planned behavior", () => { expect(false).toBe(true); });\n'
			+ 'test("unrelated behavior", () => { expect(true).toBe(true); });\n');
		git("init", "-q", "-b", "main");
		git("add", ".");
		git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Frozen parent");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		const parent = git("rev-parse", "HEAD");
		const planPath = join(cwd, "PLAN.md");
		function plan(existing: string, overrides: { route?: string; pin?: string; control?: string; witness?: string; prose?: boolean } = {}) {
			const metadata = [
				"repo: product", "tracker: tracker", "land: " + (overrides.route ?? "reviewed exact-source native land"),
				"parent-commit: " + (overrides.pin ?? parent), "paths: scripts/check.sh scripts/helper.sh tests/behavior.test.ts",
			].join("\n");
			writeFileSync(planPath, planSource([{ slug: "new-neighbor", existing: "(new)" }, { slug: "intended", existing }])
				.split("\n").map(line => {
					if (line.startsWith("WHY:")) return metadata + "\n" + line;
					if (line.includes("contributes its positive acceptance criterion") && !overrides.prose)
						return "- [ ] [a] [build] control: setup works: `" + (overrides.control ?? "sh ./scripts/check.sh") + "` -> rc 0";
					if (line.includes("is not applied twice")) {
						const command = (line.includes("intended") ? overrides.witness : undefined)
							?? "bun test ./tests/behavior.test.ts -t '^planned behavior$'";
						return "- [ ] [a] [build] planted: the intended assertion fails: `" + command + "` -> rc 1";
					}
					return line;
				}).join("\n"));
		}
		return { cwd, parent, trackerRoot, planPath, plan };
	}

	isolatedTest("PLANREHEARSE1 closed amend and setup-only plant refuse before creation", async () => {
		// The plant injects the same module from the exact checkout parent.
		const { runPlanningConvert } = await import(process.env.PLAN_CONVERT_MODULE ?? "../../src/planning-convert.ts");
		const fixture = rehearsalFixture("closed-rehearsal");
		const target = createNativeIssue(fixture.trackerRoot, "Target closed after the plan was written");
		nativeOutput(["close", target, "--reason", "fixture: closed between planning and conversion"], fixture.trackerRoot);
		const before = nativeOutput(["list", "--all", "--limit", "0"], fixture.trackerRoot);
		fixture.plan(`${target} (amend)`);
		const dbDir = join(scratch, "closed-projection");
		const closed = await runPlanningConvert({ ...fixture, mission: "core8", dbDir });
		expect(closed.data).toMatchObject({
			overall: "REFUSED", beads_created: 0,
			item_findings: [expect.objectContaining({ slug: "intended", code: "AMEND_TARGET_NOT_OPEN", parent: fixture.parent })],
		});
		expect(existsSync(join(dbDir, ".beads", "beads.db"))).toBe(false);
		expect(nativeOutput(["list", "--all", "--limit", "0"], fixture.trackerRoot)).toBe(before);

		// The helper exists only in the working tree, so an isolated parent command cannot source it.
		writeFileSync(join(fixture.cwd, "scripts/untracked.sh"), "exit 1\n");
		fixture.plan("(new)", { witness: "sh ./scripts/untracked.sh" });
		const setup = await runPlanningConvert({ ...fixture, mission: "core8", dbDir: join(scratch, "setup-projection") });
		expect(setup.data).toMatchObject({
			overall: "REFUSED", beads_created: 0,
			item_findings: [expect.objectContaining({ slug: "intended", box: 2, code: "REHEARSAL_PATH_MISSING", parent: fixture.parent })],
		});
		expect(nativeOutput(["list", "--all", "--limit", "0"], fixture.trackerRoot)).toBe(before);
	}, fixtureDeadlineS(15) * 1000);

	isolatedTest("PLANREHEARSE1 exact parent commands and live open target qualify", async () => {
		const fixture = rehearsalFixture("open-rehearsal");
		const target = createNativeIssue(fixture.trackerRoot, "Live and open");
		const liveDb = join(fixture.trackerRoot, ".beads", "beads.db");
		const before = readFileSync(liveDb);
		fixture.plan(`${target} (amend)`);
		const dbDir = join(scratch, "open-projection");
		const result = await runCli(["planning", "convert", "--plan", fixture.planPath, "--mission", "core8",
			"--dry-run", "--db", dbDir, "--tracker-root", fixture.trackerRoot, "--json"], {}, fixture.cwd);
		const report = applyResult(result);
		expect(result.exitCode, JSON.stringify({ findings: report.item_findings, refusal: report.db_refusal, creates: report.create_failures })).toBe(0);
		expect(report).toMatchObject({
			overall: "CLEAN", beads_created: 2,
			rehearsal_boxes: [
				{ slug: "new-neighbor", box: 1, parent: fixture.parent, rc: 0, parent_pass: true, assertion: false },
				{ slug: "new-neighbor", box: 2, parent: fixture.parent, rc: 1, parent_pass: true, assertion: true },
				{ slug: "intended", box: 1, parent: fixture.parent, rc: 0, parent_pass: true, assertion: false },
				{ slug: "intended", box: 2, parent: fixture.parent, rc: 1, parent_pass: true, assertion: true },
			],
		});
		expect(readFileSync(liveDb)).toEqual(before);
		expect(showNativeIssue(fixture.trackerRoot, target).status).toBe("open");
	}, fixtureDeadlineS(15) * 1000);

	isolatedTest("PLANREHEARSE1 refusal names the item and failing box", async () => {
		const fixture = rehearsalFixture("refuse-rehearsal");
		const target = createNativeIssue(fixture.trackerRoot, "Live neighbor");
		const before = nativeOutput(["list", "--all", "--limit", "0"], fixture.trackerRoot);
		for (const [overrides, code, box, slug] of [
			[{ route: "manual bypass" }, "REHEARSAL_ROUTE_INVALID", null, "new-neighbor"],
			[{ pin: "0".repeat(40) }, "REHEARSAL_PARENT_MISMATCH", null, "new-neighbor"],
			[{ control: "sh ./scripts/absent-helper.sh" }, "REHEARSAL_PATH_MISSING", 1, "new-neighbor"],
			[{ witness: "bun test ./tests/behavior.test.ts -t '^no test matches$'" }, "REHEARSAL_TEST_NOT_SELECTED", 2, "intended"],
			[{ prose: true }, "REHEARSAL_BOX_UNRUNNABLE", 1, "new-neighbor"],
		] as const) {
			fixture.plan(`${target} (amend)`, overrides);
			const result = await runCli(applyArgs(fixture.planPath, fixture.trackerRoot), {}, fixture.cwd);
			expect(result.exitCode).toBe(1);
			expect(applyResult(result)).toMatchObject({
				overall: "REFUSED", beads_created: 0,
				item_findings: [expect.objectContaining({ slug, box, code, parent: fixture.parent })],
			});
			expect(nativeOutput(["list", "--all", "--limit", "0"], fixture.trackerRoot)).toBe(before);
		}
	}, fixtureDeadlineS(40) * 1000);

	isolatedTest("PLANREHEARSE1 stock missing runner refuses with exact setup and zero writes", async () => {
		const fixture = rehearsalFixture("no-sandbox");
		fixture.plan("(new)");
		const dbDir = join(scratch, "no-sandbox-projection"), bin = join(scratch, "no-sandbox-bin");
		mkdirSync(bin);
		for (const tool of ["git", "tar", "bun"]) {
			const executable = Bun.which(tool);
			if (!executable) throw new Error(`fixture requires ${tool}`);
			symlinkSync(executable, join(bin, tool));
		}
		const resolved = resolveRealBr(process.env.PATH);
		if (!resolved.ok) throw new Error(resolved.reason);
		symlinkSync(resolved.path, join(bin, "br"));
		const result = await runCli(["planning", "convert", "--plan", fixture.planPath, "--mission", "core8",
			"--dry-run", "--db", dbDir, "--json"], { PATH: bin }, fixture.cwd);
		expect(result.exitCode, result.stdout + result.stderr).toBe(1);
		expect(applyResult(result)).toMatchObject({
			overall: "REFUSED", beads_created: 0, rehearsal_boxes: [],
			item_findings: [{ slug: "new-neighbor", box: 1, parent: fixture.parent, code: "REHEARSAL_SANDBOX_UNAVAILABLE",
				message: expect.stringContaining(process.platform === "linux" ? "sudo apt-get install bubblewrap" : "docker pull oven/bun@sha256:") }],
		});
		expect(existsSync(dbDir)).toBe(false);
	});
}

return { repoRoot, productCwd, scratch, cli, validPlan, negativePlan, childEnv, isolatedTest, runCli, nativeOutput, nativeJson, issueRows, median, planSource, writePlan, initializeTracker, createNativeIssue, showNativeIssue, applyResult, applyArgs, amendPlanSource, writeAmendPlan, amendAcceptanceV1, amendAcceptanceV2, concurrentWriteFixture, nativeShapeFixture, registerRehearsalTests };
}
