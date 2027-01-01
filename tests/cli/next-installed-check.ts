/**
 * INSTALLEDNEXT1 (ompkit-rhy9.53): release check for the installed program on a synthetic tracker.
 *
 * The fixture is made-up and self-contained: a small converted plan item, an adoption receipt and enough extra
 * open beads to fill the legacy `br ready` 50-row cap. It never reads the live CFS tracker. On a broken installed
 * build the check must be red; on the repaired build it must name the exact action for the tracker, and when the
 * answer is incomplete it must say so.
 */
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { installCandidate, output } from "./package-release-fixture.ts";
import { releaseProcess } from "./release-process.ts";

export type InstalledNextCheck = {
	ok: boolean;
	detail: string;
	stage: string | null;
	action: { station?: string; bead?: string; commands?: string[] } | null;
	warnings: string[];
};

type Run = { exitCode: number; stdout: string; stderr: string };

async function runTool(argv: readonly string[], cwd: string, env: Record<string, string | undefined>): Promise<Run> {
	const result = await releaseProcess(argv, { cwd, env, deadline_s: fixtureDeadlineS(120), stdout: "pipe", stderr: "pipe" });
	return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function textSubprocessError(label: string, run: Run): string {
	return `${label} failed (rc=${String(run.exitCode)}): ${run.stdout.slice(0, 400)} ${run.stderr.slice(0, 400)}`.trim();
}

function cleanEnv(binary: string, home: string, work: string, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
	const path = [dirname(binary), process.env.PATH ?? ""].join(delimiter);
	const env: Record<string, string | undefined> = { ...process.env, HOME: home, TMPDIR: join(work, "tmp"), TMP: join(work, "tmp"), TEMP: join(work, "tmp"),
		XDG_STATE_HOME: join(home, "xdg-state"), XDG_CACHE_HOME: join(home, "xdg-cache"), PATH: path,
		OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "", AGENT_NAME: "", ...extra };
	for (const key of ["BEADS_DIR", "BEADS_DB", "BR_DB", "BR_AGENT_NAME"] as const) delete env[key];
	for (const [key, value] of Object.entries(extra)) if (value === undefined) delete env[key];
	return env;
}

function gitEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
	return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_AUTHOR_NAME: "Installed Next Fixture", GIT_AUTHOR_EMAIL: "next-fixture@example.invalid",
		GIT_COMMITTER_NAME: "Installed Next Fixture", GIT_COMMITTER_EMAIL: "next-fixture@example.invalid" };
}

const planText = `Planning-Review: {"reviewer":"FixtureReviewer","evidence":"REVIEW.md","elapsed_minutes":1,"budget_minutes":5,"open_objections":[],"marginal_value":"checked fixture","delivery":{"kind":"independent"}}
# Synthetic omp-kit next plan

\`\`\`json
{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "INSTALLEDNEXT1 synthetic fixture", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}
\`\`\`

\`\`\`text
### demo-item — Synthetic executable item
type: task
priority: 0
labels: plan:demo, mission:demo, project:demo
depends-on: (none)
existing: (new)
discovered-from: installed-next-check
WHAT: (a) The synthetic item returns a deterministic result.
WHY: The synthetic tracker needs one converted plan item.
OUTPUT: demo-output
ORACLE: ORACLE.md
ACCEPTANCE:
- [ ] [a] [build] control: synthetic item passes: \`bun test ./tests/demo.test.ts -t 'demo'\` -> 0 fail (tests/demo.test.ts:1)
- [ ] [a] [build] planted negative: synthetic item refuses missing: \`bun test ./tests/demo.test.ts -t 'other'\` -> 0 fail (tests/demo.test.ts:2)
NO-CLAIM: Fixture only.
\`\`\`
`;

const READY_INCOMPLETE_SENTENCE = "ready list may be incomplete; a more urgent job may be hidden";
const hiddenItemText = [
	"### hidden-item — Synthetic hidden urgent item",
	"type: task",
	"priority: 0",
	"labels: plan:demo, mission:demo, project:demo, hidden-p0",
	"depends-on: (none)",
	"existing: (new)",
	"discovered-from: installed-next-check",
	"WHAT: (a) The hidden item is more urgent than the shown action.",
	"WHY: The fixture proves a capped ready response flags hidden urgency.",
	"OUTPUT: hidden-output",
	"ORACLE: ORACLE.md",
	"ACCEPTANCE:",
	"- [ ] [a] [build] control: synthetic item passes: `bun test ./tests/demo.test.ts -t 'demo'` -> 0 fail (tests/demo.test.ts:1)",
	"- [ ] [a] [build] planted negative: synthetic item refuses missing: `bun test ./tests/demo.test.ts -t 'other'` -> 0 fail (tests/demo.test.ts:2)",
	"NO-CLAIM: Fixture only.",
	"",
].join("\n");
const hiddenPlanText = `${planText.replace("priority: 0", "priority: 4")}\n\`\`\`text\n${hiddenItemText}\`\`\`\n`;

function judge(result: Run, targetId: string, expectIncomplete: boolean, textResult: Run, forbiddenBead?: string): InstalledNextCheck {
	let parsed: Record<string, any>;
	try { parsed = JSON.parse(result.stdout) as Record<string, any>; }
	catch { return { ok: false, detail: `installed next did not return JSON (rc=${String(result.exitCode)}): ${result.stdout.slice(0, 300)} ${result.stderr.slice(0, 300)}`.trim(), stage: null, action: null, warnings: [] }; }
	const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.map((warning: unknown) => String(warning)) : [];
	const data = parsed.data && typeof parsed.data === "object" ? parsed.data as Record<string, any> : {};
	const stage = typeof data.stage === "string" ? data.stage : null;
	const action = data.next_action && typeof data.next_action === "object" ? data.next_action as { station?: string; bead?: string; commands?: string[] } : null;
	const incompleteNamed = warnings.filter((warning: string) => /partial native ready response|legacy array hit 50|bounded continuation|UNKNOWN producer read incomplete/i.test(warning));
	const incomplete = stage === "UNKNOWN" || /^UNKNOWN/.test(String(data.stage_fact?.status ?? ""));
	const problems: string[] = [];
	if (result.exitCode !== 0) problems.push(`rc=${String(result.exitCode)}`);
	if (parsed.ok !== true) problems.push(`ok=${String(parsed.ok)}`);
	if (Array.isArray(parsed.errors) && parsed.errors.length > 0) problems.push(`errors=${JSON.stringify(parsed.errors).slice(0, 240)}`);
	if (stage !== "beads graded and admitted") problems.push(`stage=${String(stage)}`);
	if (data.stage_fact?.status !== "KNOWN") problems.push(`stage_fact=${String(data.stage_fact?.status)}`);
	if (action?.station !== "plan-build") problems.push(`station=${String(action?.station)}`);
	if (action?.bead !== targetId) problems.push(`bead=${String(action?.bead)} (expected ${targetId})`);
	const commands = Array.isArray(action?.commands) ? action.commands.filter((command: unknown): command is string => typeof command === "string") : [];
	if (commands.length !== 1 || !commands[0]!.includes("show") || !commands[0]!.includes(targetId))
		problems.push(`commands=${JSON.stringify(commands).slice(0, 240)}`);
	if (data.worker_action_valid !== true) problems.push(`worker_action_valid=${String(data.worker_action_valid)}`);
	if (!Array.isArray(data.actions) || data.actions.length !== 1 || JSON.stringify(data.actions[0]) !== JSON.stringify(action))
		problems.push("actions!=next_action");
	if (incompleteNamed.length > 0 || incomplete)
		problems.push(`incomplete: ${incompleteNamed.join("; ") || `stage_fact=${String(data.stage_fact?.value ?? data.stage_fact?.reason ?? "")}`}`);
	const flagged = data.ready_list_incomplete === true;
	const sentenceInJson = warnings.some((warning: string) => warning.includes(READY_INCOMPLETE_SENTENCE));
	if (expectIncomplete) {
		if (!flagged) problems.push("ready_list_incomplete is not true");
		if (!sentenceInJson) problems.push("incomplete sentence missing from JSON warnings");
	} else {
		if (flagged) problems.push("ready_list_incomplete is unexpectedly true");
		if (sentenceInJson) problems.push("incomplete sentence unexpectedly present in JSON warnings");
	}
	if (textResult.exitCode !== 0) problems.push(`text rc=${String(textResult.exitCode)}`);
	const sentenceInText = textResult.stdout.includes(READY_INCOMPLETE_SENTENCE);
	if (expectIncomplete && !sentenceInText) problems.push("incomplete sentence missing from text output");
	if (!expectIncomplete && sentenceInText) problems.push("incomplete sentence unexpectedly present in text output");
	if (forbiddenBead !== undefined) {
		const cited = `${String(action?.bead ?? "")} ${commands.join(" ")}`;
		if (action?.bead === forbiddenBead || cited.includes(forbiddenBead)) problems.push(`hidden bead ${forbiddenBead} was selected`);
	}
	const ok = problems.length === 0;
	return { ok, detail: ok ? `stage=${stage} action=${String(action?.station)}:${String(action?.bead)} incomplete=${String(flagged)}` : `red: ${problems.join("; ")}`, stage, action, warnings };
}

function judgeFailedContinuation(result: Run): InstalledNextCheck {
	let parsed: Record<string, any>;
	try { parsed = JSON.parse(result.stdout) as Record<string, any>; }
	catch { return { ok: false, detail: `installed next did not return JSON (rc=${String(result.exitCode)}): ${result.stdout.slice(0, 300)} ${result.stderr.slice(0, 300)}`.trim(), stage: null, action: null, warnings: [] }; }
	const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.map((warning: unknown) => String(warning)) : [];
	const data = parsed.data && typeof parsed.data === "object" ? parsed.data as Record<string, any> : {};
	const stage = typeof data.stage === "string" ? data.stage : null;
	const action = data.next_action && typeof data.next_action === "object" ? data.next_action as InstalledNextCheck["action"] : null;
	const errors = Array.isArray(parsed.errors) ? parsed.errors.filter((error: unknown): error is Record<string, unknown> => typeof error === "object" && error !== null) : [];
	const message = errors.map(error => `${String(error.code ?? "")}: ${String(error.message ?? "")}`).join("; ");
	const combined = `${message}\n${warnings.join("\n")}`;
	const problems: string[] = [];
	if (result.exitCode !== 3) problems.push(`rc=${String(result.exitCode)}`);
	if (parsed.ok !== false) problems.push(`ok=${String(parsed.ok)}`);
	if (stage !== "UNKNOWN") problems.push(`stage=${String(stage)}`);
	if (action !== null) problems.push(`next_action=${JSON.stringify(action).slice(0, 240)}`);
	if (Array.isArray(data.actions) && data.actions.length > 0) problems.push(`actions=${JSON.stringify(data.actions).slice(0, 200)}`);
	if (!errors.some(error => error.code === "UNKNOWN")) problems.push("missing UNKNOWN error");
	if (!/UNKNOWN producer read incomplete/i.test(message)) problems.push("missing incomplete-producer message");
	if (!/\bready\b/i.test(combined)) problems.push("source ready not named");
	if (!/(?:incomplete|partial|continuation)/i.test(combined)) problems.push("incomplete continuation reason not named");
	const ok = problems.length === 0;
	return { ok, detail: ok ? "stage=UNKNOWN error=UNKNOWN source=ready incomplete=continuation" : `red: ${problems.join("; ")} | ${message.slice(0, 400)} | ${warnings.join("; ").slice(0, 400)}`, stage, action, warnings };
}

async function installCappedContinuationBr(binary: string, work: string, home: string, br: string, excludeLabel?: string): Promise<Record<string, string | undefined>> {
	const fakeBin = join(work, "fake-bin");
	mkdirSync(fakeBin, { recursive: true });
	const realBr = br.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
	const wrapperSource = join(work, "br-wrapper.c");
	const wrapperBinary = join(fakeBin, "br");
	writeFileSync(wrapperSource, `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#define REAL_BR "${realBr}"
int main(int argc, char **argv) {
	int is_ready = 0;
	static char fifty[] = "50";
	static char limit50[] = "--limit=50";
	for (int i = 1; i < argc; i++) if (strcmp(argv[i], "ready") == 0) is_ready = 1;
	if (is_ready) {
		for (int i = 1; i < argc; i++) {
			if (strcmp(argv[i], "--limit") == 0 && i + 1 < argc) {
				int requested = atoi(argv[i + 1]);
				if (requested == 0 || requested > 50) argv[i + 1] = fifty;
			} else if (strncmp(argv[i], "--limit=", 8) == 0) {
				int requested = atoi(argv[i] + 8);
				if (requested == 0 || requested > 50) argv[i] = limit50;
			}
		}
		const char *exclude = getenv("FIXTURE_READY_EXCLUDE");
		if (exclude != NULL && exclude[0] != '\0') {
			char **out = calloc((size_t)argc + 4, sizeof(char *));
			if (out == NULL) return 127;
			for (int i = 0; i < argc; i++) out[i] = argv[i];
			out[argc] = "--exclude-label";
			out[argc + 1] = (char *)exclude;
			out[argc + 2] = NULL;
			execv(REAL_BR, out);
			perror("execv real br");
			return 127;
		}
	}
	execv(REAL_BR, argv);
	perror("execv real br");
	return 127;
}
`);
	const compilers = [...new Set([process.env.CC, "cc", "clang"].filter((value): value is string => typeof value === "string" && value.length > 0))];
	let compiled = false;
	let lastError = "";
	for (const compiler of compilers) {
		const result = await runTool([compiler, "-O2", "-o", wrapperBinary, wrapperSource], work, cleanEnv(binary, home, work));
		if (result.exitCode === 0) { compiled = true; break; }
		lastError = textSubprocessError(compiler, result);
	}
	if (!compiled) throw new Error(`synthetic continuation fixture could not compile br wrapper: ${lastError}`);
	return cleanEnv(binary, home, work, { PATH: [fakeBin, dirname(binary), process.env.PATH ?? ""].join(delimiter),
		...(excludeLabel === undefined ? {} : { FIXTURE_READY_EXCLUDE: excludeLabel }) });
}

async function checkFailedContinuationFixture(binary: string, work: string, home: string, br: string): Promise<InstalledNextCheck> {
	const repo = join(work, "repo");
	for (const directory of [repo, join(repo, ".omp"), join(repo, "plan"), join(repo, ".beads"), home, join(work, "tmp")])
		mkdirSync(directory, { recursive: true });
	writeFileSync(join(repo, "plan", "PLAN.md"), "# Work plan\n");
	writeFileSync(join(repo, "plan", "KICKOFF.md"),
		"# What it is\nA tool.\n# Who uses it\nOperators.\n# End state\nOne next action.\n# Constraints\nRead only.\n");
	writeFileSync(join(repo, "plan", "decision.md"), "decision_id: J-2020-01-01-01\n");
	writeFileSync(join(repo, ".omp", "plan.toml"),
		'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n' +
		'[land]\nci_mode = "none"\nland_route = "exact-parent-no-ci"\ndecision_path = "plan/decision.md"\n');
	const env = cleanEnv(binary, home, work);
	const git = gitEnv(env);
	const db = join(repo, ".beads", "beads.db");
	for (const argv of [["git", "init", "--quiet"], ["git", "config", "user.email", "next-fixture@example.invalid"], ["git", "config", "user.name", "Installed Next Fixture"], [br, "init", "--prefix", "demo", "--db", db]]) {
		const run = await runTool(argv, repo, argv[0] === "git" ? git : env);
		if (run.exitCode !== 0) throw new Error(textSubprocessError(argv.join(" "), run));
	}
	for (let index = 0; index < 51; index++) {
		const created = await runTool([br, "create", `other ${String(index + 1)}`, "--description", "synthetic scoped-out bead", "--priority", "2", "--labels", "mission:other",
			"--no-auto-import", "--no-auto-flush", "--db", db, "--silent"], repo, env);
		if (created.exitCode !== 0) throw new Error(textSubprocessError("br create", created));
	}
	for (const argv of [["git", "add", "-A"], ["git", "commit", "--quiet", "-m", "[pending] synthetic next tracker"]]) {
		const run = await runTool(argv, repo, git);
		if (run.exitCode !== 0) throw new Error(textSubprocessError(argv.join(" "), run));
	}
	const head = await runTool(["git", "rev-parse", "HEAD"], repo, git);
	if (head.exitCode !== 0) throw new Error(textSubprocessError("git rev-parse", head));
	const ref = await runTool(["git", "update-ref", "refs/remotes/origin/main", head.stdout.trim()], repo, git);
	if (ref.exitCode !== 0) throw new Error(textSubprocessError("git update-ref", ref));
	const nextEnv = await installCappedContinuationBr(binary, work, home, br);
	const next = await runTool([binary, "next", "--role", "worker", "--repo", repo, "--agent", "FixtureSeat", "--json"], repo, nextEnv);
	return judgeFailedContinuation(next);
}

/**
 * Build one synthetic tracker with `openBeads` open beads (at least 51 fills the legacy ready cap; fewer than 50 is
 * the control), run the installed binary's `next --role worker --json`, and judge the answer by meaning.
 */
export async function checkInstalledNext(binary: string, options: { workRoot: string; openBeads: number; home?: string; failingContinuation?: boolean; hiddenP0?: boolean; expectIncomplete?: boolean }): Promise<InstalledNextCheck> {
	const brResolution = resolveRealBr(process.env.PATH);
	if (!brResolution.ok) throw new Error(`synthetic tracker needs native br: ${brResolution.reason}`);
	const br = brResolution.path;
	mkdirSync(options.workRoot, { recursive: true });
	const owned = ownedTmp("installed-next", { root: options.workRoot });
	const work = owned.path;
	try {
	if (options.failingContinuation) return await checkFailedContinuationFixture(binary, work, options.home ?? join(work, "home"), br);
	const repo = join(work, "repo");
	const home = options.home ?? join(work, "home");
	for (const directory of [repo, join(repo, ".omp"), join(repo, "plan"), join(repo, "tests"), join(repo, ".beads"), home, join(work, "tmp")])
		mkdirSync(directory, { recursive: true });
	const fixturePlan = options.hiddenP0 ? hiddenPlanText : planText;
	writeFileSync(join(repo, "plan", "PLAN.md"), fixturePlan);
	writeFileSync(join(repo, "plan", "ORACLE.md"), "synthetic oracle\n");
	writeFileSync(join(repo, "plan", "REVIEW.md"), "synthetic review evidence\n");
	writeFileSync(join(repo, "plan", "decision.md"), "decision_id: J-2020-01-01-01\n");
	writeFileSync(join(repo, ".omp", "plan.toml"), '[plan]\nname="demo"\npath="plan/PLAN.md"\nreviews="plan/reviews"\nmissions=["demo"]\n' +
		'scope_labels=[]\n[land]\nci_mode="none"\nland_route="exact-parent-no-ci"\ndecision_path="plan/decision.md"\ndecision_id="J-2020-01-01-01"\n');
	writeFileSync(join(repo, "tests", "demo.test.ts"), 'import { expect, test } from "bun:test";\ntest("demo", () => { expect(1).toBe(1); });\ntest("other", () => { expect(2).toBe(2); });\n');
	const env = cleanEnv(binary, home, work);
	const git = gitEnv(env);
	const db = join(repo, ".beads", "beads.db");
	for (const argv of [["git", "init", "--quiet"], ["git", "config", "user.email", "next-fixture@example.invalid"], ["git", "config", "user.name", "Installed Next Fixture"], [br, "init", "--prefix", "demo", "--db", db]]) {
		const run = await runTool(argv, repo, argv[0] === "git" ? git : env);
		if (run.exitCode !== 0) throw new Error(textSubprocessError(argv.join(" "), run));
	}
	const converted = await runTool([binary, "planning", "convert", "--plan", join(repo, "plan", "PLAN.md"), "--mission", "demo", "--apply", "--tracker-root", repo,
		"--actor", "FixtureWriter", "--yes", "--json"], repo, env);
	if (converted.exitCode !== 0) return { ok: false, detail: textSubprocessError("planning convert", converted), stage: null, action: null, warnings: [] };
	const listed = await runTool([br, "list", "--all", "--limit", "0", "--db", db, "--json", "--no-auto-import", "--no-auto-flush"], repo, env);
	if (listed.exitCode !== 0) return { ok: false, detail: textSubprocessError("br list", listed), stage: null, action: null, warnings: [] };
	const rows = (JSON.parse(listed.stdout) as { issues?: Array<Record<string, unknown>> }).issues ?? [];
	const target = rows.find(row => row.external_ref === "demo:demo-item");
	if (!target || typeof target.id !== "string") return { ok: false, detail: "synthetic plan item was not projected by planning convert", stage: null, action: null, warnings: [] };
	const targetId = target.id;
	const hidden = options.hiddenP0 ? rows.find(row => row.external_ref === "demo:hidden-item") : undefined;
	if (options.hiddenP0 && (!hidden || typeof hidden.id !== "string")) return { ok: false, detail: "synthetic hidden plan item was not projected by planning convert", stage: null, action: null, warnings: [] };
	const hiddenId = typeof hidden?.id === "string" ? hidden.id : undefined;
	const readyProbe = await runTool([br, "ready", "--brief", "--label-any", "mission:demo", "--limit", "0", "--db", db, "--json", "--no-auto-import", "--no-auto-flush"], repo, env);
	if (readyProbe.exitCode !== 0) throw new Error(textSubprocessError("br ready", readyProbe));
	const readyNow = (JSON.parse(readyProbe.stdout) as Array<Record<string, unknown>>).length;
	for (let index = readyNow; index < options.openBeads; index++) {
		const created = await runTool([br, "create", `extra ${String(index + 1)}`, "--description", "synthetic extra bead", "--priority", "2", "--labels", "mission:demo",
			"--no-auto-import", "--no-auto-flush", "--db", db, "--silent"], repo, env);
		if (created.exitCode !== 0) throw new Error(textSubprocessError("br create", created));
	}
	const planSha = createHash("sha256").update(fixturePlan).digest("hex");
	writeFileSync(join(repo, ".omp", "adoption.json"), JSON.stringify({ schema: 1, plan_name: "demo", plan_path: "plan/PLAN.md", plan_sha256: planSha,
		mission: "demo", missions: ["demo"], scope_labels: [], legacy_acceptance: true, legacy_rows: options.hiddenP0 ? 2 : 1,
		land: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: "J-2020-01-01-01" } }) + "\n");
	for (const argv of [["git", "add", "-A"], ["git", "commit", "--quiet", "-m", "[pending] synthetic next tracker"]]) {
		const run = await runTool(argv, repo, git);
		if (run.exitCode !== 0) throw new Error(textSubprocessError(argv.join(" "), run));
	}
	const head = await runTool(["git", "rev-parse", "HEAD"], repo, git);
	if (head.exitCode !== 0) throw new Error(textSubprocessError("git rev-parse", head));
	const ref = await runTool(["git", "update-ref", "refs/remotes/origin/main", head.stdout.trim()], repo, git);
	if (ref.exitCode !== 0) throw new Error(textSubprocessError("git update-ref", ref));
	const nextEnv = options.hiddenP0 ? await installCappedContinuationBr(binary, work, home, br, "hidden-p0") : cleanEnv(binary, home, work);
	const next = await runTool([binary, "next", "--role", "worker", "--repo", repo, "--agent", "FixtureSeat", "--json"], repo, nextEnv);
	const text = await runTool([binary, "next", "--role", "worker", "--repo", repo, "--agent", "FixtureSeat"], repo, nextEnv);
	return judge(next, targetId, options.expectIncomplete ?? false, text, hiddenId);
	} finally {
		owned.cleanup();
	}
}

test("synthetic 10-bead legacy tracker: installed next returns the exact action", async () => {
	const { home, installedBinary } = await installCandidate("installed-next-control-home");
	const result = await checkInstalledNext(installedBinary, { workRoot: output, openBeads: 10, home, expectIncomplete: false });
	expect(result.ok, result.detail).toBe(true);
}, fixtureDeadlineS(240) * 1_000);

test("synthetic 50-bead legacy tracker: installed next returns the exact action and flags the ready list", async () => {
	const { home, installedBinary } = await installCandidate("installed-next-50-home");
	const result = await checkInstalledNext(installedBinary, { workRoot: output, openBeads: 50, home, expectIncomplete: true });
	expect(result.ok, result.detail).toBe(true);
}, fixtureDeadlineS(240) * 1_000);

test("synthetic 51-bead legacy tracker: installed next returns the exact action and names any incompleteness", async () => {
	const { home, installedBinary } = await installCandidate("installed-next-51-home");
	const result = await checkInstalledNext(installedBinary, { workRoot: output, openBeads: 51, home, expectIncomplete: false });
	expect(result.ok, result.detail).toBe(true);
}, fixtureDeadlineS(240) * 1_000);

test("synthetic 51-bead tracker with hidden P0: installed next returns a valid shown P4 action and flags incompleteness", async () => {
	const { home, installedBinary } = await installCandidate("installed-next-hidden-p0-home");
	const result = await checkInstalledNext(installedBinary, { workRoot: output, openBeads: 51, home, hiddenP0: true, expectIncomplete: true });
	expect(result.ok, result.detail).toBe(true);
}, fixtureDeadlineS(240) * 1_000);

test("synthetic 51-bead legacy tracker with failing continuation: installed next returns UNKNOWN rc3 naming the source", async () => {
	const { home, installedBinary } = await installCandidate("installed-next-continuation-home");
	const result = await checkInstalledNext(installedBinary, { workRoot: output, openBeads: 51, home, failingContinuation: true });
	expect(result.ok, result.detail).toBe(true);
}, fixtureDeadlineS(240) * 1_000);
