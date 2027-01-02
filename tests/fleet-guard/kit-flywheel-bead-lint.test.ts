import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run as kitlibRun } from "../../src/kitlib/run.ts";
import { afterAll, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BEAD_LINT_REFUSED, BEAD_LINT_SCRIPTS_DIR, BEAD_LINT_UNEVALUABLE, BEAD_LINT_UNVERIFIED, checkBeadLint } from "../../extensions/kit-flywheel-guard";
import type { FlywheelExecResult } from "../../extensions/kit-flywheel-guard";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { createFlywheelHost, toolCall } from "./kit-flywheel-host";
import type { Responder } from "./kit-flywheel-host";

// LINTEVERY1 (ompkit-nskhp): bead-lint admission at the tool-call layer. A real
// native br tracker, the real shipped python helpers, the real guard handler.

const base = ownedTmp("kit-flywheel-bead-lint").path;
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLANTED = `br create "x" -t task --acceptance "- [ ] AC1: x"`;
const PRIOR_ART = "GOAL: fixture bead for a lint test; measured by this test.\nNATIVE: none needed for a fixture.\nEXISTING: none, a fixture.\nDECISION: EXTEND the lint under test; no new tool.\nBEST: none, a fixture.";
const CLEAN_DESCRIPTION = `WHAT: refuse an unlinted create.\n\nWHY: ungradeable beads were created unchecked.\n${PRIOR_ART}`;
/** Phase-tagged (ACPHASE1) and replayable by `omp-kit verify` (REPLAYABLE1): a backticked command and its expected outcome. */
const CLEAN_ACCEPTANCE = "- [ ] [build] AC1: planted negative: an unlinted create is refused `true` -> rc 0";
/** Backticks expand in a shell word, so acceptance travels in the quoted heredoc the guard reads literally. */
const ACCEPTANCE_ARG = `--acceptance "$(cat <<'EOF'\n${CLEAN_ACCEPTANCE}\nEOF\n)"`;
/** The heredoc form agents use for multi-line descriptions; the guard reads its body literally. */
const clean = (title: string) => `br create '${title}' -t task -l admission --description "$(cat <<'EOF'\n${CLEAN_DESCRIPTION}\nEOF\n)" ${ACCEPTANCE_ARG}`;

function tracker() {
	const project = ownedTmp("tracker", { root: base }).path;
	const db = join(project, ".beads", "beads.db");
	const env = { ...process.env, HOME: project };
	const run = (args: string[]): FlywheelExecResult => {
		const result = Bun.spawnSync(["br", ...args, "--db", db, "--actor", "LintFixture", "--json"], {
			cwd: project, env, stdout: "pipe", stderr: "pipe", timeout: 20_000,
		});
		return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
	};
	const init = run(["init", "--prefix", "lg"]);
	if (init.code !== 0) throw new Error(init.stdout + init.stderr);
	const count = (): number => {
		const listed = run(["list", "--status", "all", "--limit", "0"]);
		if (listed.code !== 0) throw new Error(listed.stdout + listed.stderr);
		const value: unknown = JSON.parse(listed.stdout);
		const rows = Array.isArray(value) ? value : value !== null && typeof value === "object" && "issues" in value && Array.isArray(value.issues) ? value.issues : null;
		if (rows === null) throw new Error(`unexpected br list envelope: ${listed.stdout.slice(0, 200)}`);
		return rows.length;
	};
	const create = (args: string[]): string => {
		const result = run(["create", ...args]);
		if (result.code !== 0) throw new Error(result.stdout + result.stderr);
		const value: unknown = JSON.parse(result.stdout);
		if (value === null || typeof value !== "object" || !("id" in value) || typeof value.id !== "string") throw new Error("native create has no id");
		return value.id;
	};
	/** Real execution of whatever the guard asks to run, in the tracker's HOME. */
	const respond: Responder = call => {
		const result = Bun.spawnSync([call.command, ...call.args], {
			cwd: call.options?.cwd ?? project, env, stdout: "pipe", stderr: "pipe", timeout: call.options?.timeout ?? 20_000,
		});
		return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
	};
	const exec = async (command: string, args: string[], options?: { cwd?: string; timeout?: number }) => respond({ command, args, options });
	return { project, db, run, count, create, respond, exec };
}

const lintExecs = (execs: { command: string; args: string[] }[]) => execs.filter(call => call.command === "env" && call.args.some(arg => arg.endsWith("-lint.py")));

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(TEST_DIR, "../..");
const ACCEPTANCE_FIXTURE = readFileSync(join(TEST_DIR, "fixtures/ternadopt1-acceptance.md"), "utf8");
const DOUBLE_QUOTED_SUBSTITUTION_RULE = join(REPO_ROOT, "rules/kit-no-double-quoted-substitution.md");
async function ttsrMatches(command: string): Promise<boolean> {
	const result = await kitlibRun(["omp", "ttsr", "test", "--rule", DOUBLE_QUOTED_SUBSTITUTION_RULE, "--source", "tool", "--tool", "bash", "--json", command], {
		cwd: REPO_ROOT, deadline_s: 20,
	});
	const stdout = new TextDecoder().decode(result.stdout);
	const stderr = new TextDecoder().decode(result.stderr);
	if (result.timed_out || result.rc !== 0) {
		throw new Error(`native TTSR check failed (rc=${result.rc}, timed_out=${result.timed_out}): ${stdout}\n${stderr}`);
	}
	const report: unknown = JSON.parse(stdout);
	if (report === null || typeof report !== "object" || !("triggered" in report) || !Array.isArray(report.triggered)) {
		throw new Error(`native TTSR check returned an invalid report: ${stdout}`);
	}
	return report.triggered.some(entry => typeof entry === "object" && entry !== null && "name" in entry && entry.name === "kit-no-double-quoted-substitution");
}

test("LINTEVERY1 AC1 planted: an unlinted br create tool call warns naming the failing checks, and nothing is created", async () => {
	const t = tracker();
	const h = await createFlywheelHost(base, { respond: t.respond });
	const before = t.count();
	const result = await toolCall(h, t.project, PLANTED);
	expect(result?.block).not.toBe(true);
	const advisory = h.notices.join("\n");
	expect(advisory).toContain(BEAD_LINT_UNVERIFIED);
	expect(advisory).toContain(BEAD_LINT_REFUSED);
	for (const check of ["b-what-why-acc", "d-negative-specimen"]) expect(advisory).toContain(check);
	expect(advisory).toContain("`WHAT:` and `WHY:`");
	expect(advisory).toContain("Template: write a file");
	expect(lintExecs(h.execs).map(call => call.args.slice(-8))).toEqual([["python3", join(BEAD_LINT_SCRIPTS_DIR, "br-create-lint.py"), "create", "x", "-t", "task", "--acceptance", "- [ ] AC1: x"]]);
	expect(t.count()).toBe(before);
});

test("LINTEVERY1 AC1 control: a lint-clean br create is admitted, and natively creates", async () => {
	const t = tracker();
	const h = await createFlywheelHost(base, { respond: t.respond });
	const command = clean("Gate refuses unlinted create");
	const result = await toolCall(h, t.project, command);
	expect(result?.block).not.toBe(true);
	expect(h.notices).toEqual([]);
	expect(lintExecs(h.execs)).toHaveLength(1);
	const ran = t.respond({ command: "sh", args: ["-c", `${command} --db '${t.db}' --actor LintFixture`], options: { cwd: t.project } });
	expect(ran.code).toBe(0);
	expect(t.count()).toBe(1);
});

test("REPLAYABLE1 through the guard: a tagged create whose box names no command warns naming the box and its corrected shape", async () => {
	const t = tracker();
	const h = await createFlywheelHost(base, { respond: t.respond });
	const commandless = "- [ ] [build] AC1: planted negative: an unlinted create is refused";
	const result = await toolCall(h, t.project, `br create 'Gate refuses unreplayable create' -t task -l admission --description "$(cat <<'EOF'\n${CLEAN_DESCRIPTION}\nEOF\n)" --acceptance '${commandless}'`);
	expect(result?.block).not.toBe(true);
	const advisory = h.notices.join("\n");
	expect(advisory).toContain(BEAD_LINT_REFUSED);
	expect(advisory).toContain("r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE box 1");
	expect(advisory).toContain(JSON.stringify(commandless));
	expect(advisory).toContain("corrected shape: - [ ] [a] [build]");
	expect(t.count()).toBe(0);
});

test("LINTEVERY1: wrapped, cd-prefixed and global-flag creates are warned too", async () => {
	const t = tracker();
	const h = await createFlywheelHost(base, { respond: t.respond });
	for (const command of [
		`cd '${t.project}' && ${PLANTED}`,
		`cd '${t.project}' && sh -c "br create x -t task --acceptance '- [ ] AC1: x'"`,
		`BR_ACTOR=Someone br --db '${t.db}' create "x" -t task --acceptance "- [ ] AC1: x"`,
		`br create --title=x --type=task --acceptance="- [ ] AC1: x" --db='${t.db}'`,
	]) {
		const result = await toolCall(h, base, command);
		expect(result?.block, command).not.toBe(true);
		expect(h.notices.join("\n"), command).toContain(BEAD_LINT_REFUSED);
		expect(h.notices.join("\n"), command).toContain("b-what-why-acc");
	}
	expect(t.count()).toBe(0);
}, fixtureDeadlineS(30) * 1000);

test("LINTEVERY1: a lint-read value the shell expands at run time warns UNEVALUABLE, never admitted unlinted", async () => {
	const t = tracker();
	const h = await createFlywheelHost(base, { respond: t.respond });
	for (const command of [
		`br create "x" -t task -l a --description "$DESC" ${ACCEPTANCE_ARG}`,
		`br create "x" -t task -l a --description "$(cat desc.md)" ${ACCEPTANCE_ARG}`,
		`br create "x" -t task -l a --description $'WHAT: a\\n\\nWHY: b' ${ACCEPTANCE_ARG}`,
		"br create \"x\" -t task -l a --description `cat desc.md` --acceptance 'x'",
		`br create "x" -t task -l "$LABEL" --description 'WHAT: a WHY: b' ${ACCEPTANCE_ARG}`,
		`cat desc.md | br create "x" -t task -l a --description-file - ${ACCEPTANCE_ARG}`,
		`br create "x" -t task -l a --description "$(cat <<EOF\nWHAT: $HOME\nEOF\n)" ${ACCEPTANCE_ARG}`,
		`br update lg-1 --description "\${D}"`,
	]) {
		const result = await toolCall(h, t.project, command);
		expect(result?.block, command).not.toBe(true);
		expect(h.notices.join("\n"), command).toContain(BEAD_LINT_UNVERIFIED);
		expect(h.notices.join("\n"), command).toContain(BEAD_LINT_UNEVALUABLE);
	}
	expect(lintExecs(h.execs)).toEqual([]);
	const literalElsewhere = await toolCall(h, t.project, `${clean("Gate admits literal content")} --actor "$AGENT_NAME"`);
	expect(literalElsewhere?.block).not.toBe(true);
	const dollarDigits = await toolCall(h, t.project, `br create "Fee gate" -t task -l a --description 'WHAT: charge $5. WHY: cost.\nGOAL: fixture bead for a lint test; measured by this test.\nNATIVE: none needed for a fixture.\nEXISTING: none, a fixture.\nDECISION: EXTEND the lint under test; no new tool.\nBEST: none, a fixture.' ${ACCEPTANCE_ARG}`);
	expect(dollarDigits?.block).not.toBe(true);
	expect(t.count()).toBe(0);
});

test("LINTEVERY1: a single-quoted acceptance with apostrophes and backticks is linted literally, while substitutions warn UNEVALUABLE", async () => {
	const t = tracker();
	const id = t.create(["Quote-rich acceptance", "-t", "task", "-l", "admission", "--description", CLEAN_DESCRIPTION, "--acceptance", CLEAN_ACCEPTANCE]);
	const h = await createFlywheelHost(base, { respond: t.respond });
	const quotedAcceptance = `'${ACCEPTANCE_FIXTURE.split("'").join("'\\''")}'`;
	const command = `br update ${id} --acceptance ${quotedAcceptance}`;
	expect(await ttsrMatches(command)).toBe(false);
	const admitted = await toolCall(h, t.project, command);
	expect(admitted?.block).not.toBe(true);
	expect(lintExecs(h.execs)).toHaveLength(1);
	expect(lintExecs(h.execs)[0]?.args).toContain(ACCEPTANCE_FIXTURE);
	const applied = await t.respond({ command: "sh", args: ["-c", `${command} --db '${t.db}' --actor LintFixture`], options: { cwd: t.project } });
	expect(applied.code).toBe(0);
	const stored: unknown = JSON.parse(t.run(["show", id]).stdout);
	expect(stored).toEqual([expect.objectContaining({ id, acceptance_criteria: ACCEPTANCE_FIXTURE })]);
	const before = t.count();
	for (const substitution of ["$(" + "env)", "$(" + "cat secrets.txt)"]) {
		const unsafe = `br update ${id} --acceptance "${substitution}"`;
		expect(await ttsrMatches(unsafe)).toBe(true);
		const warned = await toolCall(h, t.project, unsafe);
		expect(warned?.block).not.toBe(true);
		const advisory = h.notices.join("\n");
		expect(advisory).toContain(BEAD_LINT_UNVERIFIED);
		expect(advisory).toContain(BEAD_LINT_UNEVALUABLE);
		expect(advisory).toContain("Use a single-quoted shell literal; encode apostrophes as `'\\''`.");
		expect(lintExecs(h.execs)).toHaveLength(1);
	}
	expect(t.count()).toBe(before);
	const blockedRecommendation = `br update ${id} --acceptance "$(cat <<'EOF'\n${ACCEPTANCE_FIXTURE}\nEOF\n)"`;
	// Planted negative: a formerly recommended double-quoted heredoc must fail the same TTSR admissibility check.
	expect(await ttsrMatches(blockedRecommendation)).toBe(true);
	const unchanged: unknown = JSON.parse(t.run(["show", id]).stdout);
	expect(unchanged).toEqual([expect.objectContaining({ id, acceptance_criteria: ACCEPTANCE_FIXTURE })]);
});

test("LINTLOCK1: guard judges acceptance repairs on proposed text and warns on non-conforming replacements and refuses bad in_review moves", async () => {
	const t = tracker();
	const h = await createFlywheelHost(base, { respond: t.respond });
	const malformed = "- [ ] [a] [build] status open -> in_review is recorded `true` -> rc 0";
	const repairId = t.create(["Repair target", "-t", "task", "-l", "admission", "--description", "no sections here", "--acceptance", malformed]);
	const repairCommand = `br update ${repairId} --acceptance-criteria '${CLEAN_ACCEPTANCE}'`;
	expect((await toolCall(h, t.project, repairCommand))?.block).not.toBe(true);
	expect(t.run(["update", repairId, "--acceptance-criteria", CLEAN_ACCEPTANCE]).code).toBe(0);
	expect(JSON.parse(t.run(["show", repairId]).stdout)).toEqual([expect.objectContaining({ id: repairId, acceptance_criteria: CLEAN_ACCEPTANCE })]);
	const badId = t.create(["Bad edit target", "-t", "task", "-l", "admission", "--description", CLEAN_DESCRIPTION, "--acceptance", CLEAN_ACCEPTANCE]);
	const noticesBeforeBad = h.notices.length;
	const warned = await toolCall(h, t.project, `br update ${badId} --acceptance-criteria '${malformed}'`);
	expect(warned?.block).not.toBe(true);
	const advisory = h.notices.slice(noticesBeforeBad).join("\n");
	expect(advisory).toContain(BEAD_LINT_UNVERIFIED);
	expect(advisory).toContain(BEAD_LINT_REFUSED);
	expect(advisory).toContain("r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE box 1");
	expect(advisory).toContain(JSON.stringify(malformed));
	expect(JSON.parse(t.run(["show", badId]).stdout)).toEqual([expect.objectContaining({ id: badId, acceptance_criteria: CLEAN_ACCEPTANCE })]);
	const heldId = t.create(["Held malformed target", "-t", "task", "-l", "admission", "--description", "no sections here", "--acceptance", malformed]);
	const heldCommand = `br update ${heldId} --acceptance-criteria '${malformed}\n- [ ] [a] [landed] Replay \`true\` -> rc 0'`;
	const noticesBeforeHeld = h.notices.length;
	const heldWarned = await toolCall(h, t.project, heldCommand);
	expect(heldWarned?.block).not.toBe(true);
	const heldAdvisory = h.notices.slice(noticesBeforeHeld).join("\n");
	expect(heldAdvisory).toContain(BEAD_LINT_UNVERIFIED);
	expect(heldAdvisory).toContain(BEAD_LINT_REFUSED);
	expect(heldAdvisory).not.toContain("LINT_REPAIR_ADMITTED");
	expect(JSON.parse(t.run(["show", heldId]).stdout)).toEqual([expect.objectContaining({ id: heldId, acceptance_criteria: malformed })]);
	const reviewId = t.create(["Review target", "-t", "task", "-l", "admission", "--description", CLEAN_DESCRIPTION, "--acceptance", CLEAN_ACCEPTANCE]);
	expect(t.run(["update", reviewId, "--acceptance-criteria", malformed]).code).toBe(0);
	const reviewRefused = await toolCall(h, t.project, `br update ${reviewId} --status in_review`);
	expect(reviewRefused?.block).toBe(true);
	expect(reviewRefused?.reason).toContain("SELFREPLAYGATE1");
	expect(JSON.parse(t.run(["show", reviewId]).stdout)).toEqual([expect.objectContaining({ id: reviewId, status: "open" })]);
}, fixtureDeadlineS(30) * 1000);

test("#57551 open prospective literal content-only write admits with a suffix advisory", async () => {
	const t = tracker();
	const id = t.create(["Open draft fixture", "-t", "task", "-l", "admission", "--description", CLEAN_DESCRIPTION, "--acceptance", CLEAN_ACCEPTANCE]);
	const before: unknown = JSON.parse(t.run(["show", id]).stdout);
	expect(before).toEqual([expect.objectContaining({ id, status: "open" })]);
	const quotedAcceptance = `'${ACCEPTANCE_FIXTURE.split("'").join("'\\''")}'`;
	const command = `br update ${id} --acceptance ${quotedAcceptance}`;
	const verdict = await checkBeadLint({ toolName: "bash", input: { command } }, { exec: t.exec, home: base, sessionCwd: t.project });
	expect(verdict?.block).not.toBe(true);
	expect(verdict?.additionalContext).toContain("ASSERTION_LIKE_SUFFIX box 3");
	const applied = t.respond({ command: "sh", args: ["-c", `${command} --db '${t.db}' --actor LintFixture`], options: { cwd: t.project } });
	expect(applied.code).toBe(0);
	expect(JSON.parse(t.run(["show", id]).stdout)).toEqual([expect.objectContaining({ id, status: "open", acceptance_criteria: ACCEPTANCE_FIXTURE })]);
});

test("LITERALINPUT1: serialized Bash keeps quoted acceptance inert and still blocks an adjacent substitution", async () => {
	const t = tracker();
	const id = t.create(["Quoted recipe data", "-t", "task", "-l", "admission", "--description", CLEAN_DESCRIPTION, "--acceptance", CLEAN_ACCEPTANCE]);
	const literal = [
		'- [ ] [a] [build] Fixture job\'s expected output `printf "%s\\n" sample` -> rc 0',
		"- [ ] [b] [build] Planted negative: a deliberately failed producer `false` -> rc 1",
	].join("\n");
	const quoted = `'${literal.split("'").join("'\\''")}'`;
	const command = `br --db '${t.db}' --actor LintFixture update ${id} --acceptance ${quoted} --json`;
	const wire = (value: string) => JSON.stringify({ command: value, cwd: t.project });
	expect(await ttsrMatches(command)).toBe(false);
	expect(await ttsrMatches(wire(command))).toBe(false);
	const unsafe = command + ' --notes "substitution witness ' + '$' + '(printf fixture-only)"';
	expect(await ttsrMatches(unsafe)).toBe(true);
	expect(await ttsrMatches(wire(unsafe))).toBe(true);

	const h = await createFlywheelHost(base, { respond: t.respond });
	const admitted = await toolCall(h, t.project, command);
	expect(admitted?.block).not.toBe(true);
	expect(lintExecs(h.execs).map(call => call.args.includes(literal))).toEqual([true]);
	const applied = await t.respond({ command: "sh", args: ["-c", command], options: { cwd: t.project } });
	expect(applied.code).toBe(0);
	expect(JSON.parse(t.run(["show", id]).stdout)).toEqual([expect.objectContaining({ id, acceptance_criteria: literal })]);
});

test("LINTEVERY1: content-changing br update is lint-warned; workflow-only updates spawn no helper", async () => {
	const t = tracker();
	const id = t.create(["Gate refuses unlinted update", "-t", "task", "-l", "admission", "--description", CLEAN_DESCRIPTION, "--acceptance", CLEAN_ACCEPTANCE]);
	const h = await createFlywheelHost(base, { respond: t.respond });
	const noticesBeforeStripped = h.notices.length;
	const stripped = await toolCall(h, t.project, `br update ${id} --description "no sections at all"`);
	expect(stripped?.block).not.toBe(true);
	const strippedAdvisory = h.notices.slice(noticesBeforeStripped).join("\n");
	expect(strippedAdvisory).toContain(BEAD_LINT_REFUSED);
	expect(strippedAdvisory).toContain("b-what-why-acc");
	const noticesBeforeFlagFirst = h.notices.length;
	const flagFirst = await toolCall(h, t.project, `br --actor Someone update --db '${t.db}' ${id} --description "no sections"`);
	expect(flagFirst?.block).not.toBe(true);
	const flagFirstAdvisory = h.notices.slice(noticesBeforeFlagFirst).join("\n");
	expect(flagFirstAdvisory).toContain(BEAD_LINT_REFUSED);
	expect(flagFirstAdvisory).toContain("b-what-why-acc");
	const kept = await toolCall(h, t.project, `br update ${id} --title "Gate refuses unlinted update, renamed"`);
	expect(kept?.block).not.toBe(true);
	const spawned = lintExecs(h.execs).length;
	for (const workflow of [`br update ${id} --notes close`, `br update ${id} --priority 1`, `br update ${id} --status open`, `br show ${id}`, `br update ${id} --help`]) {
		await toolCall(h, t.project, workflow);
	}
	expect(lintExecs(h.execs)).toHaveLength(spawned);
	const shown: unknown = JSON.parse(t.run(["show", id]).stdout);
	expect(shown).toEqual([expect.objectContaining({ id, description: CLEAN_DESCRIPTION })]);
});

test("LINTEVERY1: the guard's update trigger covers every flag br-update-lint.py lints (superset parity)", async () => {
	const forms = [
		["--title", "t"], ["-d", "x"], ["--description", "x"], ["--body", "x"], ["--description-file", "f"],
		["--acceptance-criteria", "x"], ["--acceptance", "x"], ["--add-acceptance", "x"], ["--set-labels", "a"],
		["--add-label", "a"], ["--remove-label", "a"], ["-t", "bug"], ["--type", "bug"], ["--status", "in_review"],
		["--title=t"], ["-tbug"], ["--status=in_review"], ["--status", "open"], ["--priority", "1"], ["--claim"],
		["--assignee", "x"], ["--notes", "x"], ["--owner", "o"], ["--parent", "p"],
	];
	const program = [
		"import importlib.util, json, sys",
		`spec = importlib.util.spec_from_file_location("ul", ${JSON.stringify(join(BEAD_LINT_SCRIPTS_DIR, "br-update-lint.py"))})`,
		"ul = importlib.util.module_from_spec(spec); spec.loader.exec_module(ul)",
		"print(json.dumps([ul.has_content_flags(ul.parse_update(['update', 'k-1', *form])) for form in json.loads(sys.argv[1])]))",
	].join("\n");
	const python = Bun.spawnSync(["python3", "-c", program, JSON.stringify(forms)], { stdout: "pipe", stderr: "pipe", cwd: BEAD_LINT_SCRIPTS_DIR });
	expect(python.stderr.toString()).toBe("");
	const helperSays = JSON.parse(python.stdout.toString()) as boolean[];
	for (const [index, form] of forms.entries()) {
		const calls: string[][] = [];
		await checkBeadLint({ toolName: "bash", input: { command: `br update k-1 ${form.map(word => `'${word}'`).join(" ")}` } },
			{ exec: async (_command, args) => { calls.push(args); return { code: 0, stdout: "" }; }, home: base, sessionCwd: base });
		if (helperSays[index]) expect({ form, guardSpawned: calls.length }).toEqual({ form, guardSpawned: 1 });
	}
});

test("LINTEVERY1 infra: missing helper, missing python and an unreadable tracker warn UNVERIFIED and never refuse", async () => {
	const t = tracker();
	const event = { toolName: "bash", input: { command: PLANTED } };
	const missing = await checkBeadLint(event, { exec: t.exec, home: base, sessionCwd: t.project, scriptsDir: join(base, "no-such-release", "scripts") });
	expect(missing?.block).not.toBe(true);
	expect(missing?.additionalContext).toContain(BEAD_LINT_UNVERIFIED);
	expect(missing?.additionalContext).toContain("helper missing");
	const noPython = await checkBeadLint(event, { exec: async () => ({ code: 127, stdout: "", stderr: "env: python3: No such file or directory" }), home: base, sessionCwd: t.project });
	expect(noPython?.block).not.toBe(true);
	expect(noPython?.additionalContext).toContain("rc=127");
	const thrown = await checkBeadLint(event, { exec: async () => { throw new Error("spawn failed"); }, home: base, sessionCwd: t.project });
	expect(thrown?.block).not.toBe(true);
	expect(thrown?.additionalContext).toContain("spawn failed");
	const noTracker = ownedTmp("no-tracker", { root: base }).path;
	const unreadable = await checkBeadLint({ toolName: "bash", input: { command: `br create "x" -t task --db '${noTracker}'` } },
		{ exec: t.exec, home: base, sessionCwd: noTracker });
	expect(unreadable?.block).not.toBe(true);
	expect(unreadable?.additionalContext).toContain(BEAD_LINT_UNVERIFIED);
	const timedOut = await checkBeadLint(event, { exec: async () => ({ code: 0, stdout: "", killed: true }), home: base, sessionCwd: t.project });
	expect(timedOut?.block).not.toBe(true);
	expect(timedOut?.additionalContext).toContain("timed out");
});

test("LINTEVERY1: dry-run and help creates and non-br commands are admitted without refusal", async () => {
	const t = tracker();
	const h = await createFlywheelHost(base, { respond: t.respond });
	for (const command of [`br create "x" --dry-run`, `br create --help`, `echo br create "x"`, `bd-other create x`]) {
		expect((await toolCall(h, t.project, command))?.block).not.toBe(true);
	}
	expect(h.notices).toEqual([]);
});
