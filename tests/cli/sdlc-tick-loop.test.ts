// tests/cli/sdlc-tick-loop.test.ts — SDLC1 C3 (ompkit-ey4i2.9).
//
// C3-degraded (planted): in an isolated HOME with no skill tree, a missing signal
// producer and a stale role prompt pointer make `tick` surface UNKNOWN and `loop`
// refuse the exact stale prompt, without touching private skill paths.
// C3-installed (control): from a foreign cwd the installed verbs reproduce known
// incumbent fixture outputs and exit semantics, including lesson level and
// convert-bead reporting; the service fixture calls only the public verbs.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { checkPrompts, evaluateLearning, evaluateTick, isPrivateSkillPath, loopContract, LOOP_POINTER,
	proveRules, TICK_LOOP_BEAD, TICK_SIGNALS, WIN_COUNTED_VALUE, WIN_FIELDS, WIN_LEDGER_BASENAME } from "../../src/tick-loop.ts";

const REPO = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

function scratch(label: string): string {
	return ownedTmp(`sdlc-tick-loop-${label}`).path;
}

function writeJson(path: string, value: unknown): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value)}\n`);
}

function writePrompt(dir: string, id: string, version: number, body: string): string {
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `${id}@v${version}.md`);
	writeFileSync(path, body);
	return path;
}

function cliEnv(home: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && key !== "CEO_STATE_DIR" && key !== "CHIEF_STATE_DIR") env[key] = value;
	}
	env.HOME = home;
	return env;
}

async function runCli(args: string[], cwd: string, home: string): Promise<{ rc: number; out: string }> {
	const result = await run([process.execPath, join(REPO, "src", "cli.ts"), ...args],
		{ deadline_s: fixtureDeadlineS(30), cwd, env: cliEnv(home), max_output_bytes: 1024 * 1024 });
	const decoder = new TextDecoder();
	return { rc: result.rc ?? 1, out: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
}

// Private skill trees stay out of every test path; keep the literal split so the
// source-level guard below can prove no such path is assembled here.
const PRIVATE_SKILL_DIR = ".claude" + "/skills";

const STALE_BODY = "# role prompt\n\nFollow the old runbook. No pointer here.\n";

test("C3-degraded: planted missing producer and stale prompt surface UNKNOWN and refusal", async () => {
	expect(TICK_LOOP_BEAD).toBe("ompkit-ey4i2.9");
	const home = scratch("degraded-home");
	const foreign = scratch("degraded-foreign");
	const state = join(home, "state", "ceo");
	mkdirSync(join(state, "signals"), { recursive: true });
	// Planted: no signal producer files, no wins ledger, no skill tree under the isolated HOME.
	expect(existsSync(join(home, ".claude"))).toBe(false);

	const evaluation = evaluateTick(state);
	expect(evaluation.overall).toBe("FINDINGS");
	expect(evaluation.unknown).toBe(TICK_SIGNALS.length);
	expect(evaluation.red).toBe(0);
	for (const signal of TICK_SIGNALS) {
		const result = evaluation.signals[signal]!;
		expect(result.status).toBe("UNKNOWN");
		expect(result.reason).toContain(join(state, "signals", `${signal}.json`));
		expect(result.supplier).toContain(TICK_LOOP_BEAD);
	}
	expect(evaluation.learning.status).toBe("MISSING_LEDGER");
	expect(evaluation.learning.reason).toContain("an error, not zero wins");

	const prompts = join(home, "prompts");
	mkdirSync(prompts, { recursive: true });
	// A sibling directory that shares the prompt dir's prefix must not count as inside it.
	const evil = join(home, "prompts-evil");
	mkdirSync(evil, { recursive: true });
	writeFileSync(join(evil, "base.md"), `# escaped\n\n${LOOP_POINTER}\n`);
	writePrompt(prompts, "director-loop-objective", 8, `${STALE_BODY}old marker\n`);
	const staleDirector = writePrompt(prompts, "director-loop-objective", 9, STALE_BODY);
	writePrompt(prompts, "worker-loop-objective", 5, "inherit: ../prompts-evil/base.md\n");
	writePrompt(prompts, "builder-loop-objective", 3, STALE_BODY);
	writePrompt(prompts, "builder-loop-objective", 4, `inherit: builder-base.md\n`);
	writePrompt(prompts, "builder-base.md", 0, "");
	writeFileSync(join(prompts, "builder-base.md"), `# base\n\n${LOOP_POINTER}\n`);
	writePrompt(prompts, "lead-chief-loop-objective", 3, `# lead\n\n${LOOP_POINTER}\n`);
	writePrompt(prompts, "peer-chief-loop-objective", 2, "# peer\n\nlearning_loop.py --contract\n");

	const checked = checkPrompts(prompts);
	expect(checked.rc).toBe(1);
	const byId = new Map(checked.checks.map(check => [check.id, check]));
	expect(byId.get("director-loop-objective")!.ok).toBe(false);
	expect(byId.get("director-loop-objective")!.line).toContain("director-loop-objective@v9.md");
	// Sibling-prefix escape (prompts-evil vs prompts) is refused, not treated as in-dir.
	expect(byId.get("worker-loop-objective")!.ok).toBe(false);
	expect(byId.get("builder-loop-objective")!.ok).toBe(true);
	expect(byId.get("lead-chief-loop-objective")!.ok).toBe(true);
	expect(byId.get("peer-chief-loop-objective")!.ok).toBe(true);

	const ticked = await runCli(["tick", "run", "--json", "--state", state], foreign, home);
	expect(ticked.rc).toBe(0);
	const payload = JSON.parse(ticked.out) as { data: { overall: string; signals: Record<string, { status: string }>; learning: { status: string } } };
	expect(payload.data.overall).toBe("FINDINGS");
	for (const signal of TICK_SIGNALS) expect(payload.data.signals[signal]!.status).toBe("UNKNOWN");
	expect(payload.data.learning.status).toBe("MISSING_LEDGER");
	expect(isPrivateSkillPath(ticked.out)).toBe(false);

	const looped = await runCli(["loop", "--check-prompts", "--prompt-dir", prompts], foreign, home);
	expect(looped.rc).toBe(1);
	expect(looped.out).toContain("director-loop-objective@v9.md");
	expect(isPrivateSkillPath(looped.out)).toBe(false);

	const source = readFileSync(join(REPO, "src", "tick-loop.ts"), "utf8");
	expect(isPrivateSkillPath(source)).toBe(false);
	expect(source).not.toContain("~/.claude");
	// The stale newest refuses even though an older version carries a pointer.
	expect(readFileSync(staleDirector, "utf8")).not.toContain("omp-kit loop --contract");
}, fixtureDeadlineS(30) * 1000);

test("C3-installed: foreign-cwd tick and loop reproduce fixture outputs and exit semantics", async () => {
	expect(TICK_LOOP_BEAD).toBe("ompkit-ey4i2.9");
	const home = scratch("installed-home");
	const foreign = scratch("installed-foreign");
	const state = join(home, "state", "ceo");
	writeJson(join(state, "signals", "disk.json"), { values: { free_pct: 42, slope_gb_h: 0, headroom_gb: 9 } });
	writeJson(join(state, "signals", "release.json"), { values: { behind: 0, age_h: 30 } });
	writeJson(join(state, "signals", "ci.json"), { status: "GREEN", reason: "main green at deadbee" });
	writeJson(join(state, "signals", "census.json"), { values: { over: 1 } });
	const ledger = join(state, "..", WIN_LEDGER_BASENAME);
	const rows = [
		{ date: "2026-12-10", title: "cut refill", gain: "9GB -> 1GB", what_we_did: "capped", evidence: "before/after", measured: WIN_COUNTED_VALUE, lesson: "cap writers" },
		{ date: "2026-12-11", title: "quiet retry", gain: "3 -> 0 pages", what_we_did: "backoff", evidence: ["p1"], measured: WIN_COUNTED_VALUE },
		{ date: "2026-12-12", title: "felt faster", gain: "fast", what_we_did: "tuned", evidence: "vibes", measured: "eyeballed" },
		{ date: "2026-12-13", title: "broken row", gain: "", what_we_did: "x", evidence: "y", measured: WIN_COUNTED_VALUE },
	];
	writeFileSync(ledger, `${rows.map(row => JSON.stringify(row)).join("\n")}\n`);

	const evaluation = evaluateTick(state);
	expect(evaluation.signals.disk!.status).toBe("GREEN");
	expect(evaluation.signals.release!.status).toBe("RED");
	expect(evaluation.signals.ci!.status).toBe("GREEN");
	expect(evaluation.signals.census!.status).toBe("RED");
	expect(evaluation.red).toBe(2);
	expect(evaluation.learning.status).toBe("OK");
	expect(evaluation.learning.measured).toBe(2);
	expect(evaluation.learning.unmeasured).toBe(1);
	expect(evaluation.learning.malformed).toBe(1);
	expect(evaluation.learning.lessonsMissing).toBe(1);
	expect(evaluation.learning.level).toBe("partial");
	expect(evaluation.learning.convertCandidates).toEqual([{ date: "2026-12-12", title: "felt faster" }]);

	const prompts = join(home, "prompts");
	mkdirSync(prompts, { recursive: true });
	for (const id of ["director-loop-objective", "worker-loop-objective", "builder-loop-objective", "lead-chief-loop-objective", "peer-chief-loop-objective"])
		writePrompt(prompts, id, 7, `# ${id}\n\n${LOOP_POINTER}\n`);
	expect(checkPrompts(prompts).rc).toBe(0);
	expect(proveRules().rc).toBe(0);
	expect(proveRules().text).toContain("signals=5");

	// Service and prompt fixtures call only the public verbs.
	const timer = readFileSync(join(REPO, "scripts", "chief", "tick-timer.sh"), "utf8");
	expect(timer).toContain("omp-kit tick run");
	expect(timer).toContain("omp-kit loop --check-prompts");
	for (const banned of ["ceo_tick", "learning_loop", "python3", PRIVATE_SKILL_DIR, "~/.claude"]) expect(timer).not.toContain(banned);
	const launchd = readFileSync(join(REPO, "scripts", "chief", "ai.zeststream.chief-tick.plist"), "utf8");
	expect(launchd).toContain("@TIMER@");
	for (const banned of [PRIVATE_SKILL_DIR, "/Users/josh"]) expect(launchd).not.toContain(banned);
	const cutover = readFileSync(join(REPO, "scripts", "chief", "loop-prompts.md"), "utf8");
	expect(cutover).toContain("omp-kit tick run");
	expect(cutover).toContain("omp-kit loop --check-prompts");

	// Incumbent parity: the same derived facts and threshold rules, asserted against
	// the checked-in implementation and contract output — never a private skill tree.
	const contractText = loopContract();
	for (const field of WIN_FIELDS) expect(contractText).toContain(`\`${field}\``);
	for (const fact of [WIN_LEDGER_BASENAME, WIN_COUNTED_VALUE]) expect(contractText).toContain(fact);
	expect(contractText).toContain("omp-kit loop --contract");
	expect(isPrivateSkillPath(contractText)).toBe(false);
	const rulesSource = readFileSync(join(REPO, "src", "tick-loop.ts"), "utf8");
	for (const clause of ['["free_pct", "<", 15]', '["top_gb", ">=", 2]', '["over", ">=", 1]', '["age_h", ">", 24]', '["fail_age_h", ">", 1]'])
		expect(rulesSource).toContain(clause);
	// No test path may reach a private skill tree, by literal or by HOME assembly.
	const selfSource = readFileSync(join(REPO, "tests", "cli", "sdlc-tick-loop.test.ts"), "utf8");
	expect(selfSource).not.toContain(PRIVATE_SKILL_DIR);

	// Installed-verb exit semantics from a foreign cwd.
	const tickedRun = await runCli(["tick", "run", "--state", state], foreign, home);
	expect(tickedRun.rc).toBe(0);
	expect(tickedRun.out).toContain("tick FINDINGS");
	expect(tickedRun.out).toContain("signal release RED");
	expect(tickedRun.out).toContain("level=partial");
	expect(tickedRun.out).toContain("convert 2026-12-12 felt faster");
	const report = await runCli(["tick", "report", "--state", state], foreign, home);
	expect(report.rc).toBe(0);
	expect(report.out.split("\n").filter(line => line.trim() !== "").length).toBe(5);
	const contract = await runCli(["loop", "--contract"], foreign, home);
	expect(contract.rc).toBe(0);
	expect(contract.out).toContain(WIN_COUNTED_VALUE);
	const missing = await runCli(["loop", "--check", "--ref", join(foreign, "nope.md")], foreign, home);
	expect(missing.rc).toBe(1);
	expect(missing.out).toContain("is missing; run --write");
	const written = await runCli(["loop", "--write", "--ref", join(foreign, "learning-loop.md")], foreign, home);
	expect(written.rc).toBe(0);
	const fresh = await runCli(["loop", "--check", "--ref", join(foreign, "learning-loop.md")], foreign, home);
	expect(fresh.rc).toBe(0);
	expect(fresh.out).toContain("matches the installed tick");
	writeFileSync(join(foreign, "learning-loop.md"), "stale\n");
	const stale = await runCli(["loop", "--check", "--ref", join(foreign, "learning-loop.md")], foreign, home);
	expect(stale.rc).toBe(1);
	expect(stale.out).toContain("is stale");
	const bare = await runCli(["loop"], foreign, home);
	expect(bare.rc).toBe(2);
	const ledgerEval = evaluateLearning(join(foreign, "absent-wins.jsonl"));
	expect(ledgerEval.status).toBe("MISSING_LEDGER");
}, fixtureDeadlineS(60) * 1000);
