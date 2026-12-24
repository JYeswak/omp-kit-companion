// GUARDDEADLINE1 (ompkit-9zdqgz.1, 2026-12-24): on a loaded machine `br show` takes 3-11 s and the guard
// gave up after its 3 s exec ceiling, so seats could not claim, move to in_review or comment. Tracker reads
// now use a measured 22 s budget (FLYWHEEL_EXEC_TIMEOUT_MS) with ONE attempt: two attempts took 44 s while
// omp stops an extension handler at about 30 s. Only a TIMED OUT claim or in_review read warns and proceeds;
// every other failed read (not found, non-zero exit, unparseable output) is still refused, and a close stays
// fail-closed (SELF_CLOSE_REFUSED) so no failed read can authorize self-certification.
//
// The guard module is resolved at import time by kit-flywheel-host.ts from FLYWHEEL_GUARD_MODULE, so the
// planted-parent run (FLYWHEEL_GUARD_MODULE=../../extensions/kit-flywheel-guard.plant-parent.ts) exercises
// the parent extension with this same file.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { createFlywheelHost, toolCall } from "./kit-flywheel-host.ts";
import type { ExecCall, FakeHost, Responder } from "./kit-flywheel-host.ts";

const fx = ownedTmp("guarddeadline1-capsule");
const project = join(fx.path, "project");
mkdirSync(project, { recursive: true });
// PYNOLITARG: each stub is one literal argv (`python3 stub-<mode>.py`), never a computed script path or a
// variable mode/identity argument, so the staged pysafe gate can judge the call shape.
const ROW = "print(json.dumps([{'id': 'deadline-fixture', 'title': 'deadline fixture', 'status': 'open', 'assignee': None, 'created_by': 'Filer', 'comments': []}]))";
writeFileSync(join(project, "stub-slow.py"), ["import json, time", "time.sleep(4)", ROW, ""].join("\n"));
writeFileSync(join(project, "stub-unreadable.py"), [
	"import json",
	"print(json.dumps({'error': {'code': 'TRACKER_UNAVAILABLE', 'message': 'fixture tracker unreadable'}}))",
	"raise SystemExit(3)",
	"",
].join("\n"));
afterAll(() => fx.cleanup());

/** `killed` answers the guard's read with a deadline kill immediately, as a real timeout would, so no test
 * waits the 22 s budget: the fake exec result is the observation being tested. */
type StubMode = "slow" | "unreadable" | "killed";

/** The measured budget every tracker read must now carry, in ms (22000 ms, less scheduling slop). */
const MEASURED_BUDGET_FLOOR_MS = 21340;

function stubHost(mode: StubMode): Promise<FakeHost> {
	const respond: Responder = async (call: ExecCall) => {
		if (call.command === "tmux") return { stdout: "", stderr: "no server", code: 1 };
		if (call.command === "env") return { stdout: "", stderr: "", code: 0 };
		if (call.command !== "br") return { stdout: "", stderr: "", code: 0 };
		if (call.args[0] === "show") {
			if (mode === "killed") return { code: 1, killed: true, stdout: "", stderr: "" };
			const result = mode === "slow"
				? await run(["python3", "stub-slow.py"], { cwd: project, deadline_s: (call.options?.timeout ?? fixtureDeadlineS()) / 1000, max_output_bytes: 65536 })
				: await run(["python3", "stub-unreadable.py"], { cwd: project, deadline_s: (call.options?.timeout ?? fixtureDeadlineS()) / 1000, max_output_bytes: 65536 });
			return {
				code: result.rc ?? -1,
				killed: result.killed,
				stdout: new TextDecoder().decode(result.stdout),
				stderr: new TextDecoder().decode(result.stderr),
			};
		}
		if (call.args[0] === "list") return { stdout: "[]", stderr: "", code: 0 };
		if (call.args[0] === "comments") return { stdout: "[]", stderr: "", code: 0 };
		return { stdout: "{}", stderr: "", code: 0 };
	};
	return createFlywheelHost(fx.path, { env: { AGENT_NAME: "DeadlineTester", BR_ACTOR: "DeadlineTester" }, respond });
}

function rowHost(rows: Record<string, { assignee: string | null; createdBy?: string | null }>): Promise<FakeHost> {
	const respond: Responder = (call: ExecCall) => {
		if (call.command === "tmux") return { stdout: "", stderr: "no server", code: 1 };
		if (call.command === "env") return { stdout: "", stderr: "", code: 0 };
		if (call.command !== "br") return { stdout: "", stderr: "", code: 0 };
		const id = call.args[1] ?? "";
		if (call.args[0] === "show") {
			const row = rows[id];
			if (row === undefined) return { code: 3, stdout: JSON.stringify({ error: { code: "ISSUE_NOT_FOUND", message: `Issue not found: ${id}` } }), stderr: "" };
			return { code: 0, stdout: JSON.stringify([{ id, title: "fixture", status: "open", assignee: row.assignee, created_by: row.createdBy ?? "Filer", comments: [] }]), stderr: "" };
		}
		if (call.args[0] === "list") return { stdout: "[]", stderr: "", code: 0 };
		if (call.args[0] === "comments") return { stdout: "[]", stderr: "", code: 0 };
		return { stdout: "{}", stderr: "", code: 0 };
	};
	return createFlywheelHost(fx.path, { env: { AGENT_NAME: "DeadlineTester", BR_ACTOR: "DeadlineTester" }, respond });
}

function warningText(result: { additionalContext?: string; reason?: string } | undefined, h: FakeHost): string {
	return [result?.additionalContext, result?.reason, ...h.notices].filter((part): part is string => typeof part === "string").join("\n");
}

function showsOf(h: FakeHost): ExecCall[] {
	return h.execs.filter(call => call.command === "br" && call.args[0] === "show");
}

test("planted: a slow tracker answer is judged instead of refused", async () => {
	const h = await stubHost("slow");
	const result = await toolCall(h, project, "br update guarddeadline-claim --claim --actor DeadlineTester");
	expect(result?.block).not.toBe(true);
	expect(showsOf(h).every(call => (call.options?.timeout ?? 0) >= MEASURED_BUDGET_FLOOR_MS)).toBe(true);
}, fixtureDeadlineS(60) * 1000);

test("planted: a hang read WARNs and proceeds for claim, after one attempt only", async () => {
	const h = await stubHost("killed");
	const result = await toolCall(h, project, "br update guarddeadline-claim --claim --actor DeadlineTester");
	expect(result?.block).not.toBe(true);
	const warn = warningText(result, h);
	expect(warn).toContain("TRACKER_READ_TIMEOUT");
	expect(warn).toMatch(/budget \d+ ms/i);
	expect(warn).toMatch(/elapsed \d+ ms/i);
	const hangShows = showsOf(h);
	// TRACKERREAD1: one attempt, so a claim cannot take 2 x 22 s inside omp's ~30 s handler budget.
	expect(hangShows.length).toBe(1);
	expect(hangShows.every(call => (call.options?.timeout ?? 0) >= MEASURED_BUDGET_FLOOR_MS)).toBe(true);
}, fixtureDeadlineS(20) * 1000);

// Only a TIMED OUT read may warn and proceed. "Issue not found", a non-zero exit or unparseable output is a
// definite answer from the tracker, not a slow one, so it keeps the refusal origin/main gave it.
test("planted: an unreadable tracker is still refused for claim", async () => {
	const h = await stubHost("unreadable");
	const result = await toolCall(h, project, "br update guarddeadline-claim --claim --actor DeadlineTester");
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("CLAIM_REFUSED");
	expect(result?.reason ?? "").toContain("tool_read_failure");
	expect(result?.reason ?? "").toContain("restore the native lookup for guarddeadline-claim before claiming");
	expect(warningText(result, h)).not.toContain("TRACKER_READ_TIMEOUT");
	expect(showsOf(h).length).toBe(1);
}, fixtureDeadlineS(20) * 1000);

test("planted: a hang in_review read WARNs and proceeds", async () => {
	const h = await stubHost("killed");
	const result = await toolCall(h, project, "br update guarddeadline-review --status in_review --actor DeadlineTester");
	expect(result?.block).not.toBe(true);
	const warn = warningText(result, h);
	expect(warn).toContain("TRACKER_READ_TIMEOUT");
	expect(warn).toMatch(/budget \d+ ms/i);
	expect(warn).toMatch(/elapsed \d+ ms/i);
	expect(showsOf(h).length).toBe(1);
}, fixtureDeadlineS(20) * 1000);

test("planted: an unreadable in_review bead is still refused", async () => {
	const h = await stubHost("unreadable");
	const result = await toolCall(h, project, "br update guarddeadline-review --status in_review --actor DeadlineTester");
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("SELFREPLAYGATE1");
	expect(result?.reason ?? "").toContain("cannot read guarddeadline-review to check its self-replay receipt");
	expect(result?.reason ?? "").toContain("the gate does not skip an unreadable bead");
	expect(showsOf(h).length).toBe(1);
}, fixtureDeadlineS(20) * 1000);

// SELFCLOSEREAD1: the close path is the one tracker read that stays fail-closed. A read that cannot answer,
// whatever the cause, must never let the agent that did the work certify its own close (invariant 9).
for (const [label, mode] of [
	["hang", "killed"],
	["unreadable", "unreadable"],
] as const) {
	test(`planted: ${label} close read still refuses`, async () => {
		const h = await stubHost(mode);
		const result = await toolCall(h, project, "br close guarddeadline-close --reason \"done\"");
		expect(result?.block).toBe(true);
		expect(result?.reason ?? "").toContain("SELF_CLOSE_REFUSED");
		expect(result?.reason ?? "").toContain("cannot verify authorship of guarddeadline-close");
		expect(result?.reason ?? "").toContain("invariant 9");
		expect(result?.reason ?? "").not.toContain("TRACKER_READ_TIMEOUT");
		expect(showsOf(h).length).toBe(1);
	}, fixtureDeadlineS(20) * 1000);
}

test("planted: a slow read still lets the verification comment through", async () => {
	const h = await stubHost("slow");
	const result = await toolCall(h, project, "br comments add guarddeadline-note \"PASS design record exported\"");
	expect(result?.block).not.toBe(true);
	const [show] = showsOf(h);
	expect(show?.options?.timeout ?? 0).toBeGreaterThanOrEqual(MEASURED_BUDGET_FLOOR_MS);
}, fixtureDeadlineS(60) * 1000);

test("planted: an unreadable bead still refuses the verification comment with DESIGNGATE1", async () => {
	const h = await stubHost("unreadable");
	const result = await toolCall(h, project, "br comments add guarddeadline-note \"PASS design record exported\"");
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("DESIGNGATE1");
	expect(result?.reason ?? "").toContain("No verification record was written");
}, fixtureDeadlineS(20) * 1000);

test("control: a foreign-custody record still refuses", async () => {
	const h = await rowHost({ "guarddeadline-foreign": { assignee: "Holder" } });
	const result = await toolCall(h, project, "br update guarddeadline-foreign --claim --actor DeadlineTester");
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("CLAIM_REFUSED");
	expect(result?.reason ?? "").toContain("unsafe_custody");
	expect(result?.reason ?? "").toContain("Holder");
}, fixtureDeadlineS(20) * 1000);

test("control: identity spoofing still refuses", async () => {
	const project2 = join(fx.path, "spoof");
	mkdirSync(project2, { recursive: true });
	const respond: Responder = (call: ExecCall) => {
		if (call.command === "tmux") return { stdout: "", stderr: "no server", code: 1 };
		if (call.command !== "br") return { stdout: "", stderr: "", code: 0 };
		if (call.args[0] === "show") return { code: 0, stdout: JSON.stringify([{ id: "guarddeadline-spoof", title: "fixture", status: "open", assignee: "Winner", created_by: "Filer", comments: [] }]), stderr: "" };
		if (call.args[0] === "list") return { stdout: "[]", stderr: "", code: 0 };
		return { stdout: "{}", stderr: "", code: 0 };
	};
	const h = await createFlywheelHost(fx.path, { env: { BR_ACTOR: "Loser", BR_AGENT_NAME: "Winner", AGENT_NAME: "Loser" }, respond });
	const result = await toolCall(h, project2, "br update guarddeadline-spoof --claim --actor Loser --agent-name Winner");
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("CLAIM_REFUSED");
	expect(result?.reason ?? "").toContain("unsafe_custody");
	expect(result?.reason ?? "").toContain("Winner");
}, fixtureDeadlineS(20) * 1000);
