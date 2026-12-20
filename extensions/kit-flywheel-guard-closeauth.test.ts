import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FlywheelExecResult } from "./kit-flywheel-guard";
import { createFlywheelHost, toolCall, type Responder } from "../tests/fleet-guard/kit-flywheel-host";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "../tests/cli/fixture-process.ts";

// AGENTCLOSE1 (ompkit-fp72.120.16.124, C3 J-2026-11-03-49): filing a bead is not implementing it.

const base = ownedTmp("kit-flywheel-guard-closeauth").path;
afterAll(() => rmSync(base, { recursive: true, force: true }));

let seq = 0;
function project(): string {
	const dir = join(base, `proj-${process.pid}-${++seq}`);
	mkdirSync(dir);
	return dir;
}

const ACCEPTANCE = [
	"- [x] [a] [build] planted refusal `bun test a.test.ts` -> rc 0",
	"- [x] [b] [build] admitted path `bun test b.test.ts` -> rc 0",
].join("\n");
const RECORD = "PASS [a] [b] by non-author background verifier Jev96Verify (Claude family; disclosed) on export a9998f478ee0: [a] rc 0; [b] rc 0.";
const REASON = "verified by Jev96Verify (family: Claude) on export a9998f478ee0: [a] rc 0; [b] rc 0";

type Comment = { author: string; text: string; created_at?: string };

/** Comments get created_at t1, t2, ... in array order unless they carry their own. */
function row(id: string, assignee: string | null, comments: Comment[], status = "in_review"): FlywheelExecResult {
	const stamped = comments.map((comment, index) => ({ created_at: `2026-11-04T0${index + 1}:00:00Z`, ...comment }));
	return {
		stdout: JSON.stringify([{ id, title: "t", status, assignee, created_by: "PeachLeopard", acceptance_criteria: ACCEPTANCE, comments: stamped }]),
		stderr: "",
		code: 0,
	};
}

/** `br show` answers from rows; `br info` names a fixture db; sqlite3 returns that bead's rework event times. */
function table(rows: Record<string, FlywheelExecResult>, reworkAt: Record<string, string[]> = {}): Responder {
	return call => {
		if (call.command === "tmux") return { stdout: "", stderr: "no server", code: 1 };
		if (call.command === "env") return { stdout: "", stderr: "", code: 0 };
		if (call.args[0] === "info") return { stdout: '{"database_path":"/fixture/beads.db"}', stderr: "", code: 0 };
		if (call.command === "sqlite3") {
			const id = /issue_id='([^']+)'/.exec(call.args.at(-1) ?? "")?.[1] ?? "";
			return { stdout: (reworkAt[id] ?? []).map(at => `${at}\n`).join(""), stderr: "", code: 0 };
		}
		return rows[call.args[1] ?? ""] ?? { stdout: JSON.stringify({ error: { message: "Issue not found" } }), stderr: "", code: 3 };
	};
}

const DESIGN_PAGE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJj0AAAAASUVORK5CYII=", "base64");
const DESIGN_DIGEST = "sha256:" + createHash("sha256").update(DESIGN_PAGE).digest("hex");
const DESIGN_CLI = resolve(import.meta.dir, "..", "src", "cli.ts");

function designProject(judged = false) {
	const cwd = project();
	const env = { ...process.env, GIT_CEILING_DIRECTORIES: base, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };
	const git = (...args: string[]) => {
		const result = runFixture(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.net", "-c", "commit.gpgsign=false", ...args], { cwd, env });
		expect(result.rc, Buffer.from(result.stderr).toString()).toBe(0);
		return Buffer.from(result.stdout).toString().trim();
	};
	const story = { thesis: "Who checked the work went from a guess to a measured pass.", beats: [1, 2, 3].map(n => ({ finding: `finding ${n}: the verified share rose`, evidence: `PLAN.md field value ${n}`, turningPoint: "the owner chose story before pixels", cost: "two weeks of the wrong hero", visual: "a stepper that shows the share changing" })) };
	const decisions = JSON.stringify({ story, buildDir: "dist", questionsNotAsked: [{ question: "Who reads this screen first?", answer: "the night operator" }], foundations: Object.fromEntries(Array.from({ length: 30 }, (_, i) =>
		[`F${i}`, { choice: "default", ...(judged && i === 0 ? { judge: "Compare the rendered control and planted blank page" }
			: { verifier: { argv: ["sh", "-c", "exit 0"] } }) }])) });
	git("init", "--quiet", "--template=");
	mkdirSync(join(cwd, "dist", "screenshots"), { recursive: true });
	writeFileSync(join(cwd, "dist", "screenshots", "desktop.png"), DESIGN_PAGE);
	writeFileSync(join(cwd, "dist", "index.html"), "<h1>The fixture shipped and proved every check</h1>");
	writeFileSync(join(cwd, ".gitignore"), "/dist/\n/review/\n");
	writeFileSync(join(cwd, "index.html"), "<h1>fixture source</h1>");
	writeFileSync(join(cwd, "cfs.frontend.foundations.json"), decisions);
	if (!judged) writeFileSync(join(cwd, "operator.frontend.foundations.json"), decisions);
	git("add", "--", ".gitignore", "index.html", "cfs.frontend.foundations.json", ...(judged ? [] : ["operator.frontend.foundations.json"]));
	git("commit", "--quiet", "-m", "fixture source");
	return { cwd, env, sha: git("rev-parse", "HEAD") };
}

async function runDesignCheck(target: { cwd: string; env: Record<string, string | undefined> }, ...flags: string[]) {
	const result = await runFixtureAsync([process.execPath, DESIGN_CLI, "frontend", "check", ...flags], target);
	expect(result.rc, Buffer.from(result.stderr).toString()).toBe(0);
}

test("DESIGNGATE1 named-only check passes, a planted F29 refusal fails, and --look selects only one", async () => {
	const target = designProject();
	const operator = join(target.cwd, "operator.frontend.foundations.json");
	const cfs = join(target.cwd, "cfs.frontend.foundations.json");
	const decisions = JSON.parse(readFileSync(cfs, "utf8"));
	rmSync(operator);
	await runDesignCheck(target);
	decisions.foundations.F29.verifier.argv = ["python3", "-c", "import sys; sys.exit(1)"];
	writeFileSync(cfs, JSON.stringify(decisions));
	const check = (...flags: string[]) => runFixtureAsync([process.execPath, DESIGN_CLI, "frontend", "check", "--json", ...flags], target);
	const red = await check();
	expect(red.rc).toBe(1);
	expect(Buffer.from(red.stdout).toString()).toContain("F29: verifier failed (exit 1");
	decisions.foundations.F29.verifier.argv = ["python3", "-c", "import sys; sys.exit(0)"];
	writeFileSync(operator, JSON.stringify(decisions));
	await runDesignCheck(target, "--look", "operator");
	const ambiguous = await check();
	expect(ambiguous.rc).toBe(1);
	expect(Buffer.from(ambiguous.stdout).toString()).toContain("multiple frontend looks");
	const all = await check("--all");
	expect(all.rc).toBe(1);
	expect(Buffer.from(all.stdout).toString()).toContain("cfs.frontend.foundations.json: F29");
	expect(Buffer.from(all.stdout).toString()).toContain("operator.frontend.foundations.json: all 30");
	rmSync(cfs);
	rmSync(operator);
	const empty = await check();
	expect(empty.rc).toBe(1);
	expect(Buffer.from(empty.stdout).toString()).toContain("no frontend.foundations.json or named look");
	expect(Buffer.from(empty.stdout).toString()).toContain("FRONTEND_LOOK_REQUIRED");
}, fixtureDeadlineS(15) * 1000);

test("DESIGNGATE1: close requires passing receipts for every look at the review export and a real build screenshot", async () => {
	const target = designProject();
	const { cwd, sha } = target;
	let digest = DESIGN_DIGEST;
	let exportSha = sha;
	let look = "cfs";
	const h = await createFlywheelHost(base, { respond: call => {
		const data = row("k-ui", "RubyMeadow", [{ author: "Jev96Verify", text: `VERIFIED [a] [b] export ${exportSha} look ${look} screenshot ${digest}` }]);
		const [bead] = JSON.parse(data.stdout);
		bead.labels = ["ui"];
		return table({ "k-ui": { ...data, stdout: JSON.stringify([bead]) } })(call);
	} });
	const attempt = () => toolCall(h, cwd, `br --actor Jev96Verify close k-ui --reason 'verified by Jev96Verify family: Claude export ${exportSha}'`);

	expect((await attempt())?.reason).toContain("DESIGNGATE1");
	await runDesignCheck(target, "--look", "cfs");
	expect((await attempt())?.reason).toContain("operator.frontend.foundations.json");
	await runDesignCheck(target, "--all");
	expect((await attempt())?.block).not.toBe(true);
	const receipt = join(cwd, "cfs.frontend.receipt.json");
	const originalReceipt = readFileSync(receipt);
	writeFileSync(receipt, readFileSync(join(cwd, "operator.frontend.receipt.json")));
	expect((await attempt())?.reason).toContain("no passing exact-export receipt for cfs");
	writeFileSync(receipt, originalReceipt);

	const publishRecord = () => toolCall(h, cwd, `br --actor Jev96Verify comments add k-ui --message 'VERIFIED [a] [b] export ${exportSha} look ${look} screenshot ${digest}'`);
	expect((await publishRecord())?.block).not.toBe(true);
	look = "unknown";
	expect((await attempt())?.reason).toContain("missing frontend look");
	look = "cfs";
	digest = "sha256:" + "a".repeat(64);
	expect((await attempt())?.reason).toContain("screenshot sha256:<digest>");
	expect((await publishRecord())?.reason).toContain("No verification record was written");
	digest = DESIGN_DIGEST;
	exportSha = "b".repeat(40);
	expect((await attempt())?.reason).toContain("recorded export commit");
	exportSha = sha;
	writeFileSync(join(cwd, "dist", "index.html"), "<h1>The rebuilt page shipped and proved the change</h1>");
	expect((await attempt())?.reason).toContain("stale or unreadable build");
}, fixtureDeadlineS(20) * 1000);

test("DESIGNGATE1: only an observed successful UI edit without fresh receipts withholds finalized claims", async () => {
	const target = designProject();
	const { cwd } = target;
	const h = await createFlywheelHost(base);
	const ctx = h.ctx(cwd);
	const message = { message: { content: [{ type: "text", text: ["the pages", "are pristine"].join(" ") }] } };
	const claim = async () => (await h.emit("assistant_message", message, ctx))[0];
	const write = (path: string, isError: boolean) => h.emit("tool_result", { toolName: "write", input: { path }, isError, content: [] }, ctx);
	expect(await claim()).toBeUndefined();
	await write("index.html", true);
	expect(await claim()).toBeUndefined();
	await write("verifier.mjs", false);
	expect(await claim()).toBeUndefined();
	await write("index.html", false);
	expect(await claim()).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("Frontend readiness withheld") }] });
	await runDesignCheck(target, "--all");
	expect(await claim()).toBeUndefined();
	writeFileSync(join(cwd, "index.html"), "<h1>unverified edit</h1>");
	expect(await claim()).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("source tree is not clean") }] });
	await h.emit("session_switch", {}, ctx);
	expect(await claim()).toBeUndefined();
}, fixtureDeadlineS(40) * 1000);

test("DESIGNGATE1 rework: shell edits taint readiness, read-only shell does not", async () => {
	const target = designProject();
	const h = await createFlywheelHost(base);
	const ctx = h.ctx(target.cwd);
	const claim = async () => (await h.emit("assistant_message", { message: { content: [{ type: "text", text: "The pages are pristine" }] } }, ctx))[0];
	const shell = async (command: string) => {
		await toolCall(h, target.cwd, command);
		const result = await runFixtureAsync(["sh", "-c", command], target);
		await h.emit("tool_result", { toolName: "bash", input: { command }, isError: result.rc !== 0, content: [] }, ctx);
		await h.emit("tool_execution_end", { toolCallId: "c1", toolName: "bash", isError: result.rc !== 0 }, ctx);
		return result.rc;
	};

	expect(await shell("test -f index.html")).toBe(0);
	expect(await claim()).toBeUndefined();
	expect(await shell("printf '<h1>Shell edit</h1>\\n' > index.html; exit 1")).toBe(1);
	expect(await claim()).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("Frontend readiness withheld") }] });
}, fixtureDeadlineS(15) * 1000);

test("DESIGNGATE1 rework: consumers replay a forged receipt instead of trusting a plausible verifier digest", async () => {
	const target = designProject();
	const h = await createFlywheelHost(base, { respond: table({ "k-ui": uiLabelledRow() }) });
	const record = `VERIFIED [a] [b] export ${target.sha} look cfs screenshot ${DESIGN_DIGEST}`;
	const attempt = () => toolCall(h, target.cwd, `br --actor Jev96Verify comments add k-ui --message '${record}'`);
	await runDesignCheck(target, "--all");
	expect((await attempt())?.block).not.toBe(true);
	const receiptPath = join(target.cwd, "cfs.frontend.receipt.json");
	const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
	receipt.results.F29.outputSha256 = "sha256:" + "e".repeat(64);
	writeFileSync(receiptPath, JSON.stringify(receipt));
	const refused = await attempt();
	expect(refused?.block).toBe(true);
	expect(refused?.reason).toContain("F29 output does not match the live verifier run");
}, fixtureDeadlineS(45) * 1000);

async function judgedProject() {
	const target = designProject(true);
	const review = join(target.cwd, "review");
	mkdirSync(review);
	const check = (...flags: string[]) => runFixtureAsync([process.execPath, DESIGN_CLI, "frontend", "check", "--json", ...flags], target);
	const probe = join(review, "probe.json");
	const unapproved = await check("--write-evidence", probe);
	expect(unapproved.rc).toBe(1);
	expect(Buffer.from(unapproved.stdout).toString()).toContain("F0: NEEDS_JUDGE");
	const { buildDigest, criteriaDigest } = JSON.parse(readFileSync(probe, "utf8"));
	const broken = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
	writeFileSync(join(review, "blank.png"), broken);
	const approval = {
		decision: "approve", approver: "DesignOwner", buildDigest, criteriaDigest,
		calibration: {
			sourceCommit: target.sha,
			good: { verdict: "pass", digest: DESIGN_DIGEST },
			broken: { verdict: "fail", digest: "sha256:" + createHash("sha256").update(broken).digest("hex"), image: "review/blank.png" },
		},
	};
	const approve = (change: Partial<typeof approval> = {}) => writeFileSync(join(review, "approval.json"), JSON.stringify({ ...approval, ...change }));
	const runApproved = () => check("--require-approval", "--approval", "review/approval.json");
	const h = await createFlywheelHost(base, { respond: table({ "k-ui": uiLabelledRow() }) });
	const publish = () => toolCall(h, target.cwd, `br --actor Jev96Verify comments add k-ui --message 'VERIFIED [a] [b] export ${target.sha} look cfs screenshot ${DESIGN_DIGEST}'`);
	return { approve, approval, runApproved, publish };
}

test("DESIGNGATE1 rework: same-identity approval refuses despite a passing build and calibration", async () => {
	const { approve, runApproved, publish } = await judgedProject();
	approve();
	const control = await runApproved();
	expect(control.rc, Buffer.from(control.stdout).toString()).toBe(0);
	expect((await publish())?.block).not.toBe(true);
	approve({ approver: "  fIxTuRe " });
	const rejected = await runApproved();
	expect(rejected.rc).toBe(1);
	expect(Buffer.from(rejected.stdout).toString()).toContain("independent approver");
	expect((await publish())?.reason).toContain("independent approver");
	approve({ approver: "RubyMeadow" }); // Independent of Git's fixture identity, not of the bead's actual assignee.
	expect((await runApproved()).rc).toBe(0);
	expect((await publish())?.reason).toContain("independent approver");
}, fixtureDeadlineS(45) * 1000);

test("DESIGNGATE1 rework: a judge that passes the planted broken page cannot approve the good page", async () => {
	const { approve, approval, runApproved, publish } = await judgedProject();
	approve();
	const control = await runApproved();
	expect(control.rc, Buffer.from(control.stdout).toString()).toBe(0);
	expect((await publish())?.block).not.toBe(true);
	approve({ calibration: { ...approval.calibration, broken: { ...approval.calibration.broken, verdict: "pass" } } });
	const rejected = await runApproved();
	expect(rejected.rc).toBe(1);
	expect(Buffer.from(rejected.stdout).toString()).toContain("broken page fails");
	expect((await publish())?.reason).toContain("broken page fails");
}, fixtureDeadlineS(45) * 1000);

function uiLabelledRow(): FlywheelExecResult {
	const data = row("k-ui", "RubyMeadow", []);
	const [bead] = JSON.parse(data.stdout);
	bead.labels = ["ui"];
	return { ...data, stdout: JSON.stringify([bead]) };
}

test("DESIGNGATE1: a label update cannot shed the UI gate before close", async () => {
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-ui": uiLabelledRow() }) });
	const removed = await toolCall(h, project(), "br update k-ui --remove-label ui");
	expect(removed?.block, removed?.reason).toBe(true);
	expect(removed?.reason).toContain("DESIGNGATE1");
	expect(removed?.reason).toContain("ui/frontend label");
	const replaced = await toolCall(h, project(), "br update k-ui --set-labels bug");
	expect(replaced?.block, replaced?.reason).toBe(true);
	expect(replaced?.reason).toContain("DESIGNGATE1");
	for (const args of ["-l ui", "ui"]) {
		const labelRemoved = await toolCall(h, project(), `br label remove k-ui ${args}`);
		expect(labelRemoved?.block, labelRemoved?.reason).toBe(true);
		expect(labelRemoved?.reason).toContain("DESIGNGATE1");
	}
});

test.each(["-l ui", "--label=ui", "--remove-label ui"])("DESIGNGATE1: batch label removal (%s) checks later UI beads", async args => {
	const h = await createFlywheelHost(base, {
		env: { AGENT_NAME: "PeachLeopard" },
		respond: table({ "k-task": row("k-task", "RubyMeadow", []), "k-ui": uiLabelledRow() }),
	});
	const result = await toolCall(h, project(), `br label remove k-task k-ui ${args}`);
	expect(result).toMatchObject({ block: true, reason: expect.stringContaining("DESIGNGATE1: k-ui: removing or replacing") });
});

const done = { author: "RubyMeadow", text: "DONE export a9998f478ee0: [a] rc 0; [b] rc 0" };

// CLOSEVERDICTQUOTE1 (ompkit-wthzu): the verbatim text of skill-library-growth hiu.2 comment #3987 - a PASS
// verdict whose evidence quotes an earlier FAIL chain (#17041 FAIL -> #17101 PASS -> #17138 lesson).
const QUOTED_HISTORY = readFileSync(join(import.meta.dir, "../tests/fixtures/close-guard/hiu2-3987.txt"), "utf8");
const QUOTED_ACCEPTANCE = "- [x] [a] [build] replay the ticked box command -> rc 0";
const QUOTED_EXPORT = "6f27a029181f686ded3f170fa893f0a4ebf213de";
const QUOTED_REASON = `verified by VerifyHiu2 (family: Claude) on export ${QUOTED_EXPORT}: [a] rc 0`;

/** `row` with a bead whose acceptance has only box [a], which is what the pinned comment names. */
function quotedRow(id: string, comments: Comment[]): FlywheelExecResult {
	const stamped = comments.map((comment, index) => ({ created_at: `2026-11-04T0${index + 1}:00:00Z`, ...comment }));
	return {
		stdout: JSON.stringify([{ id, title: "t", status: "in_review", assignee: "RubyMeadow", created_by: "PeachLeopard", acceptance_criteria: QUOTED_ACCEPTANCE, comments: stamped }]),
		stderr: "", code: 0,
	};
}

test("CLOSEVERDICTQUOTE1 quoted history: a PASS verdict whose evidence quotes an earlier FAIL chain is admitted", async () => {
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-20": quotedRow("k-20", [done, { author: "VerifyHiu2", text: QUOTED_HISTORY }]) }) });
	const result = await toolCall(h, project(), `br close k-20 --reason '${QUOTED_REASON}'`);
	expect(result?.block, result?.reason).not.toBe(true);
	expect(result?.additionalContext).toContain(`record by VerifyHiu2 (posted by VerifyHiu2) on export ${QUOTED_EXPORT}`);
});

test("CLOSEVERDICTQUOTE1 planted: a FAIL verdict line still refuses, whatever else the comment quotes", async () => {
	// The same pinned text with its own verdict line flipped, and a bare FAIL head: the line, not the prose, decides.
	const flipped = QUOTED_HISTORY.replace("VERDICT: PASS on all boxes.", "VERDICT: FAIL on box [a].");
	const bare = `FAIL [a] on export ${QUOTED_EXPORT}: the quoted PASS chain does not apply.`;
	for (const text of [flipped, bare]) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-21": quotedRow("k-21", [done, { author: "VerifyHiu2", text }]) }) });
		const result = await toolCall(h, project(), `br close k-21 --reason '${QUOTED_REASON}'`);
		expect(result?.block, text.slice(0, 60)).toBe(true);
		expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
		expect(result?.reason).toContain("reports FAIL");
	}
});

test("CLOSEVERDICTQUOTE1 planted: a bare `#N` bullet is not a history entry, so its FAIL still refuses", async () => {
	// The documented history shape names the earlier comment's author and date. A numbered list, an indented
	// bullet or a forged reference does not, and must not launder a real failure past a PASS head.
	const passHead = `CLOSED k-23 by Jev96Verify (family: Claude)\nexported ${QUOTED_EXPORT} to /scratch/export\n[a] PASS bun test a.test.ts -> rc 0`;
	for (const line of [
		"- #999 [b] FAIL rc 1 on this export",
		"- #1 [b] rc 1 FAIL",
		"- #17041 was FAIL; today [b] FAIL again",
		"   * #3 FAIL",
	]) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-23": quotedRow("k-23", [done, { author: "VerifyHiu2", text: `${passHead}\n${line}` }]) }) });
		const result = await toolCall(h, project(), `br close k-23 --reason '${QUOTED_REASON}'`);
		expect(result?.block, line).toBe(true);
		expect(result?.reason).toContain("reports FAIL");
	}
});

test("CLOSEVERDICTQUOTE1 control: a lowercase prose word is not a stated verdict", async () => {
	// `Environment: macOS 27` and `pending nothing` are prose; counting them as refusals would be a false refusal
	// that presses a verifier to delete ordinary detail from its evidence.
	const prose = `CLOSED k-24 by Jev96Verify (family: Claude)\nexported ${QUOTED_EXPORT} to /scratch/export\n[a] PASS bun test a.test.ts -> rc 0\nEnvironment: macOS 27\npending nothing; pass 2 of review done`;
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-24": quotedRow("k-24", [done, { author: "VerifyHiu2", text: prose }]) }) });
	const result = await toolCall(h, project(), `br close k-24 --reason '${QUOTED_REASON}'`);
	expect(result?.block, result?.reason).not.toBe(true);
});

test("CLOSEVERDICTQUOTE1 planted: quoted history with no verdict line at all is still refused", async () => {
	// Strip the verdict and the comment states nothing: it is not a verification record, so the close is refused
	// as unverified rather than admitted on the strength of the PASS it no longer claims.
	const noVerdict = QUOTED_HISTORY.replace("VERDICT: PASS on all boxes. Closing per gate (director-approved, close gated on independent pass).", "");
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-22": quotedRow("k-22", [done, { author: "VerifyHiu2", text: noVerdict }]) }) });
	const result = await toolCall(h, project(), `br close k-22 --reason '${QUOTED_REASON}'`);
	expect(result?.block).toBe(true);
	expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
	expect(result?.reason).toContain("non-author verification record");
});

test("AGENTCLOSE1 planted: the assignee closing its own bead is still refused, verify record or not", async () => {
	const h = await createFlywheelHost(base, { respond: table({ "k-1": row("k-1", "RubyMeadow", [done, { author: "PeachLeopard", text: RECORD }]) }) });
	const result = await toolCall(h, project(), `br --actor RubyMeadow close k-1 --reason '${REASON}'`);
	expect(result?.block).toBe(true);
	expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
	expect(result?.reason).toContain("k-1 is assigned to RubyMeadow, which is you");
});

test("AGENTCLOSE1: the filer closing a bead assigned to a different seat, on a verify record bound to an export sha, is admitted", async () => {
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-2": row("k-2", "RubyMeadow", [done, { author: "PeachLeopard", text: RECORD }]) }) });
	const result = await toolCall(h, project(), `br close k-2 --reason '${REASON}'`);
	expect(result?.block).not.toBe(true);
	expect(result?.additionalContext).toContain("AGENTCLOSE1");
	expect(result?.additionalContext).toContain("export a9998f478ee0");
	expect(result?.additionalContext).toContain("verifier family: Claude");
	expect(result?.additionalContext).toContain("implementer RubyMeadow");
	expect(result?.additionalContext).toContain("record by Jev96Verify (posted by PeachLeopard)");
});

test("AGENTCLOSE1: an omp-kit verify CLOSED comment is a verify record", async () => {
	const verify = { author: "Jev96Verify", text: "CLOSED k-3 by Jev96Verify (family: Claude)\nLesson: x\nexported a9998f478ee0 to /scratch/export\n[a] PASS bun test a.test.ts -> rc 0 (12 ms)\n[b] PASS bun test b.test.ts -> rc 0 (9 ms)" };
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-3": row("k-3", "RubyMeadow", [done, verify]) }) });
	const result = await toolCall(h, project(), `br close k-3 --reason '${REASON}'`);
	expect(result?.block).not.toBe(true);
	expect(result?.additionalContext).toContain("record by Jev96Verify (posted by Jev96Verify) on export a9998f478ee0");
});

test("AGENTCLOSE1 planted: the filer closing a bead assigned to a different seat with NO verify record is refused", async () => {
	const unbound = { author: "PeachLeopard", text: "PASS [a] [b] by Jev96Verify at HEAD a9998f478ee0" };
	const partial = { author: "PeachLeopard", text: "PASS [a] on export a9998f478ee0" };
	const failed = { author: "PeachLeopard", text: "PASS [a], [b] FAIL on export a9998f478ee0" };
	const byAuthor = { author: "RubyMeadow", text: RECORD };
	for (const comments of [[done], [done, unbound], [done, partial], [done, failed], [done, byAuthor]]) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-4": row("k-4", "RubyMeadow", comments) }) });
		const result = await toolCall(h, project(), `br close k-4 --reason '${REASON}'`);
		expect(result?.block, JSON.stringify(comments)).toBe(true);
		expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
		expect(result?.reason).toContain("PeachLeopard is the bead filer");
		expect(result?.reason).toContain("non-author verification record");
	}
});

test("AGENTCLOSE1 planted: a verify record without a disclosed verifier family in the reason is refused", async () => {
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-5": row("k-5", "RubyMeadow", [done, { author: "PeachLeopard", text: RECORD }]) }) });
	for (const reason of ["verified on export a9998f478ee0: [a] rc 0; [b] rc 0", "verified (family: unknown) on export a9998f478ee0"]) {
		const result = await toolCall(h, project(), `br close k-5 --reason '${reason}'`);
		expect(result?.block, reason).toBe(true);
		expect(result?.reason).toContain("verifier family");
	}
});

// FILERCLOSE1 (ompkit-l5746): a filer closing on its own judgment is the anti-pattern; a self-posted record
// must name a distinct verifier `by <Name>`, and the reason must cite that verifier and the family.
test("AGENTCLOSE1 planted: the filer posting its own record with no distinct `by <Name>` verifier is refused", async () => {
	for (const text of [
		"PASS [a] [b] on export a9998f478ee0",
		"PASS [a] [b] by PeachLeopard on export a9998f478ee0",
		"PASS [a] [b] by RubyMeadow on export a9998f478ee0",
		"PASS [a] [b] verified by the lead on export a9998f478ee0",
	]) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-8": row("k-8", "RubyMeadow", [done, { author: "PeachLeopard", text }]) }) });
		const result = await toolCall(h, project(), "br close k-8 --reason 'verified by PeachLeopard (family: Claude) on export a9998f478ee0'");
		expect(result?.block, text).toBe(true);
		expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
		expect(result?.reason).toContain("must name a distinct verifier as `by <Name>`");
	}
});

test("AGENTCLOSE1 control: a self-posted `by Jev96Verify` record plus a reason naming Jev96Verify and the family is admitted", async () => {
	const text = "PASS [a] [b] by Jev96Verify (Claude family) on export a9998f478ee0: [a] rc 0; [b] rc 0";
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-9": row("k-9", "RubyMeadow", [done, { author: "PeachLeopard", text }]) }) });
	const admitted = await toolCall(h, project(), `br close k-9 --reason '${REASON}'`);
	expect(admitted?.block).not.toBe(true);
	expect(admitted?.additionalContext).toContain("record by Jev96Verify (posted by PeachLeopard) on export a9998f478ee0");
	// planted: the same record, but the reason cites another verifier, is refused.
	const uncited = await toolCall(h, project(), "br close k-9 --reason 'verified by OtherVerify (family: Claude) on export a9998f478ee0'");
	expect(uncited?.block).toBe(true);
	expect(uncited?.reason).toContain("must cite Jev96Verify");
});

test("AGENTCLOSE1 planted: a filer who also wrote a DONE-first comment stays refused", async () => {
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-6": row("k-6", "RubyMeadow", [
		{ author: "PeachLeopard", text: "DONE export a9998f478ee0" }, { author: "Jev96Verify", text: RECORD },
	]) }) });
	const result = await toolCall(h, project(), `br close k-6 --reason '${REASON}'`);
	expect(result?.block).toBe(true);
	expect(result?.reason).toContain("the bead filer and a DONE-first comment author");
});

test("AGENTCLOSE1 planted: the filer closing a bead with no assignee and no claim event is refused (fail closed)", async () => {
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-7": row("k-7", null, [{ author: "Jev96Verify", text: RECORD }]) }) });
	const result = await toolCall(h, project(), `br close k-7 --reason '${REASON}'`);
	expect(result?.block).toBe(true);
	expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
	expect(result?.reason).toContain("no assignee, so its implementer is unknown");
});

// A newer negative verification comment, or a rework transition after the PASS, withdraws the PASS.
const pass = { author: "PeachLeopard", text: RECORD };

const PLANT = `Planted defect (scratch copy only, guard condition changed): selftest -> 'FAIL audit: an Agent Mail '"'"'Project not found'"'"' reservation read is UNKNOWN, never zero unaccounted' and 'selftest fails=5'.`;
const CLOSED_HEAD = "CLOSED k-16 by Jev96Verify (family: Claude)\nexported a9998f478ee0 to /scratch/export";
const BOX_A = "[a] PASS bun test a.test.ts -> rc 0 (12 ms)";
const BOX_B = "[b] PASS bun test b.test.ts -> rc 0 (9 ms)";

test("GUARDPLANTED1: explicit quoted planted FAIL is evidence, never the verifier's verdict", async () => {
	const records = [
		[{ author: "Jev96Verify", text: `${CLOSED_HEAD}\n${BOX_A}; ${PLANT}\n${BOX_B}` }],
		[pass, { author: "Jev96Verify", text: `[a] selftest -> 'selftest fails=0'; ${PLANT} PASS.` }],
		[{ author: "Jev96Verify", text: `${CLOSED_HEAD}\n${BOX_A}\nmutant output: "FAIL expected in planted control"\n${BOX_B}` }],
	];
	for (const comments of records) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-16": row("k-16", "RubyMeadow", [done, ...comments]) }) });
		const result = await toolCall(h, project(), `br close k-16 --reason '${REASON}'`);
		expect(result?.block, result?.reason).not.toBe(true);
		expect(result?.additionalContext).toContain("export a9998f478ee0");
	}
});

test("GUARDPLANTED1: a real failed box and malformed or unlabelled quotations still withdraw PASS", async () => {
	for (const text of [
		`${CLOSED_HEAD}\n${BOX_A}; ${PLANT}\n[b] FAIL bun test b.test.ts -> rc 1`,
		`${CLOSED_HEAD}\n${BOX_A}\nmutant: 'FAIL missing closing quote\n${BOX_B}`,
		`${CLOSED_HEAD}\n${BOX_A}\n[b] observed 'FAIL real result'\n${BOX_B}`,
		`[b] audit; mutant planned follow-up [b] FAIL -> 'FAIL expected specimen'`,
	]) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-16": row("k-16", "RubyMeadow", [done, pass, { author: "Jev96Verify", text }]) }) });
		const result = await toolCall(h, project(), `br close k-16 --reason '${REASON}'`);
		expect(result?.reason).toContain("reports FAIL");
		expect(result?.reason).toContain("withdraws any older PASS");
	}
});

test("GUARDPLANTED1: neither plant descriptions nor quoted output can supply a box, export or distinct reviewer", async () => {
	const records = [
		`${CLOSED_HEAD}\n${BOX_A}\nmutant: 'FAIL expected fixture output [b]'`,
		`PASS [a] [b] by Jev96Verify\nmutant: 'FAIL expected on export a9998f478ee0'`,
		`PASS [a] [b] on export a9998f478ee0\nmutant: 'FAIL fixture output by Jev96Verify'`,
		`${CLOSED_HEAD}\n${BOX_A}\nmutant for [b] -> 'FAIL expected specimen'`,
		`PASS [a] [b] by Jev96Verify\nmutant on export a9998f478ee0 -> 'FAIL expected specimen'`,
		`PASS [a] [b] on export a9998f478ee0\nmutant described by Jev96Verify -> 'FAIL expected specimen'`,
	];
	for (const text of records) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-16": row("k-16", "RubyMeadow", [done, { author: "PeachLeopard", text }]) }) });
		const result = await toolCall(h, project(), `br close k-16 --reason '${REASON}'`);
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
	}
});

test("AGENTCLOSE1 planted: PASS at t1, then `REWORK [b] fails on export <sha>` at t2, is refused", async () => {
	for (const text of ["REWORK [b] fails on export a9998f478ee0", "[b] FAIL on export a9998f478ee0 by Jev96Verify", "PENDING [b] live readback"]) {
		const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-10": row("k-10", "RubyMeadow", [done, pass, { author: "PeachLeopard", text }]) }) });
		const result = await toolCall(h, project(), `br close k-10 --reason '${REASON}'`);
		expect(result?.block, text).toBe(true);
		expect(result?.reason).toContain("SELF_CLOSE_REFUSED");
		expect(result?.reason).toContain("The newest verification comment (by PeachLeopard) reports");
		expect(result?.reason).toContain("withdraws any older PASS");
	}
});

test("AGENTCLOSE1 planted: PASS at t1, then a rework status at t2, is refused", async () => {
	// The bead is in rework now.
	const now = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-11": row("k-11", "RubyMeadow", [done, pass], "rework") }) });
	const current = await toolCall(now, project(), `br close k-11 --reason '${REASON}'`);
	expect(current?.block).toBe(true);
	expect(current?.reason).toContain("in rework, which withdraws any earlier verification record");
	// The bead went to rework after the PASS (t2 = 03:00 > PASS at 02:00) and back to in_review with no new PASS.
	const event = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-12": row("k-12", "RubyMeadow", [done, pass]) }, { "k-12": ["2026-11-04T03:00:00.123456+00:00"] }) });
	const later = await toolCall(event, project(), `br close k-12 --reason '${REASON}'`);
	expect(later?.block).toBe(true);
	expect(later?.reason).toContain("moved to rework at 2026-11-04T03:00:00.123456+00:00, after its verification record");
	// planted: an unreadable record time or event log refuses rather than admits.
	const untimed = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table({ "k-13": row("k-13", "RubyMeadow", [done, { ...pass, created_at: "not a time" }]) }) });
	expect((await toolCall(untimed, project(), `br close k-13 --reason '${REASON}'`))?.reason).toContain("no readable created_at");
	const broken: Responder = call => call.command === "sqlite3" ? { stdout: "", stderr: "locked", code: 5 } : table({ "k-14": row("k-14", "RubyMeadow", [done, pass]) })(call);
	const unreadable = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: broken });
	expect((await toolCall(unreadable, project(), `br close k-14 --reason '${REASON}'`))?.reason).toContain("rework-event lookup failed");
});

test("AGENTCLOSE1 control: REWORK at t1, then PASS at t2, is admitted", async () => {
	const rework = { author: "Jev96Verify", text: "REWORK k-15: [b] fails on export 1234567abcde" };
	const h = await createFlywheelHost(base, { env: { AGENT_NAME: "PeachLeopard" }, respond: table(
		{ "k-15": row("k-15", "RubyMeadow", [rework, done, pass]) },
		{ "k-15": ["2026-11-04T01:00:00Z"] },
	) });
	const result = await toolCall(h, project(), `br close k-15 --reason '${REASON}'`);
	expect(result?.block).not.toBe(true);
	expect(result?.additionalContext).toContain("record by Jev96Verify (posted by PeachLeopard) on export a9998f478ee0");
});
