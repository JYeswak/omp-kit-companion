import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { changeIdentity, writeApproval } from "../../src/approval-binding.ts";
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import { beginVerifyAttempt } from "../../src/verify-ledger.ts";
import { approveFixture, brun, createBead, fakeBr, inReview, installFixtureIdentity, restoreFixtureIdentity, row, tracker, trackerEnv } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

jest.setTimeout(fixtureDeadlineS(120) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);
const wireBase = ownedTmp("verify-vacuous-wire").path;

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** Two-commit fixture repo: commit 1 is the pre-change parent, commit 2 names the bead. */
async function twoCommitRepo(name: string, second: Record<string, string>, plantHarness = false, first: Record<string, string> = {}, bead = "kit-1"): Promise<{ dir: string; bound: string }> {
	const dir = join(wireBase, name);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "check.sh"), "#!/bin/sh\nif [ -f flag ]; then echo ' 1 pass'; exit 0; else echo ' 1 fail'; exit 1; fi\n");
	for (const [file, contents] of Object.entries(first)) {
		mkdirSync(join(dir, file, ".."), { recursive: true });
		writeFileSync(join(dir, file), contents);
	}
	if (plantHarness) {
		for (const file of ["plant-parent.sh", "kitlib-proc.sh"]) {
			writeFileSync(join(dir, "scripts", file), readFileSync(new URL(`../../scripts/${file}`, import.meta.url)));
		}
	}
	const env = { ...(process.env as Record<string, string>), GIT_CEILING_DIRECTORIES: wireBase, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
	const git = async (args: string[]): Promise<string> => {
		const r = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", "-c", "init.defaultBranch=main", ...args], { cwd: dir, deadline_s: fixtureDeadlineS(60), env });
		if (r.rc !== 0) throw new Error(`git ${args.join(" ")} rc ${r.rc}: ${decode(r.stderr).slice(0, 200)}`);
		return decode(r.stdout).trim();
	};
	await git(["init", "-q"]);
	await git(["add", "-A"]);
	await git(["commit", "-qm", "base [test]"]);
	// Commit 2 is the landed change: it always carries a marker so the commit is non-empty.
	writeFileSync(join(dir, "marker.txt"), `probe ${name}\n`);
	for (const [file, contents] of Object.entries(second)) {
		mkdirSync(join(dir, file, ".."), { recursive: true });
		writeFileSync(join(dir, file), contents);
	}
	await git(["add", "-A"]);
	await git(["commit", "-qm", `probe [test]\n\nBead: ${bead}`]);
	const bound = await git(["rev-parse", "HEAD"]);
	const origin = join(wireBase, `${name}.origin.git`);
	await git(["init", "--bare", "-q", origin]);
	await git(["remote", "add", "origin", origin]);
	await git(["push", "-q", "origin", "HEAD:main"]);
	return { dir, bound };
}

// VACUOUSBOX1 (ompkit-3eprr). VERIFY_MODULE lets the planted-parent box load the parent's src/verify.ts.
const { judge, judgeReplay } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts");

const fixture = (name: string) => readFileSync(new URL(`../fixtures/vacuous/${name}`, import.meta.url), "utf8");
const done = { rc: 0, timed_out: false, killed: false, truncated: false, total_truncated: false };
const bunAllSkipped = fixture("bun-all-skipped.txt");
const vitestAllSkipped = fixture("vitest-all-skipped.txt");

test("a box whose runner ran no test is refused as VACUOUS_PASS by judge and judgeReplay", () => {
	for (const [out, line] of [[bunAllSkipped, "0 pass"], [vitestAllSkipped, "Tests  1517 skipped (1517)"]] as const) {
		const direct = judge("rc 0", 0, out);
		expect(direct.pass).toBe(false);
		expect(direct.detail).toBe(`VACUOUS_PASS: ${line}`);
		const replayed = judgeReplay("rc 0", done, out);
		expect(replayed.pass).toBe(false);
		expect(replayed.detail.startsWith("VACUOUS_PASS")).toBe(true);
	}
});
test("a run that executed tests still passes", () => {
	const bunOne = "bun test v1.4.5\n\n 1 pass\n 0 fail\nRan 1 test across 1 file. [9.00ms]\n";
	const bunTen = "bun test v1.4.5\n\n 10 pass\n 0 fail\nRan 10 tests across 1 file. [9.00ms]\n";
	const vitestThree = " RUN  v5.1.2 /x\n\n Test Files  1 passed (1)\n      Tests  3 passed (3)\n";
	const vitestMixed = "      Tests  3 passed | 2 skipped (5)\n";
	for (const out of [bunOne, bunTen, vitestThree, vitestMixed]) {
		expect(judge("rc 0", 0, out).pass).toBe(true);
		expect(judgeReplay("rc 0", done, out).pass).toBe(true);
	}
});
test("a failing run is not vacuous: a planted-failure box expecting its failure still passes", () => {
	const bunFailed = "bun test v1.4.5\n\n 0 pass\n 1 fail\n 1 error\nRan 1 test across 1 file.\n";
	expect(judge("rc 1", 1, bunFailed).pass).toBe(true);
	expect(judge("1 fail", 1, bunFailed).pass).toBe(true);
	const vitestFailed = "      Tests  1 failed | 4 skipped (5)\n";
	expect(judge("rc 1", 1, vitestFailed).pass).toBe(true);
});
test("a box whose expectation is not met keeps its own detail, not a vacuous one", () => {
	const verdict = judge("rc 1", 0, bunAllSkipped);
	expect(verdict.pass).toBe(false);
	expect(verdict.detail).toBe("rc 0, expected 1");
});

// VACUOUSBOX2 (ompkit-2yhml). VERIFY_MODULE indirection means this same file fails
// against the parent's src/verify.ts (no witness gate there) and passes with the fix.
const witnessModule = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts");
// MIXEDWITNESS1 (ompkit-doud3r): VERIFY_WITNESS_MODULE lets the planted-parent box load the parent's src/verify-witness.ts.
const witnessPathModule = await import(process.env.VERIFY_WITNESS_MODULE ?? new URL("../../src/verify-witness.ts", import.meta.url).href);
const { parseBoxes, boxRole, isPlantedWitness, isControlBox, witnessRunsAgainstParent, judgeWitness, parentShowsTestFailure, verifyBead: witnessVerifyBead } = witnessModule;

async function expiredPageReplay(name: string, command: string) {
	const t = await tracker(wireBase, name);
	const acceptance = `- [ ] [a] [build] planted: prove the export \`${command}\` -> rc 0`;
	const bead = await createBead(t, name, ["--acceptance", acceptance, "--assignee", "Author"]);
	const env = { ...trackerEnv(t), XDG_STATE_HOME: join(t.dir, "state") };
	for (const args of [
		["update", bead, "--status", "in_progress", "--actor", "Author"],
		["update", bead, "--status", "in_review", "--transition-comment", "fixture ready", "--actor", "Author"],
	]) {
		const updated = await brun(args, t.dir, env);
		expect(updated.rc, updated.out).toBe(0);
	}
	const { dir, bound } = await twoCommitRepo(`${name}-export`, { flag: "marker\n" }, false, {}, bead);
	const identity = changeIdentity(dir, bound, env);
	if (identity === null) throw new Error("fixture export has no change identity");
	const digest = acceptanceDigest(parseBoxes(acceptance));
	expect(writeApproval(env, {
		schema: 1, bead, export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256,
		acceptance_sha256: digest, approved_classes: [...identity.classes], reviewer: "Reviewer", time: new Date().toISOString(),
	})).not.toBeNull();

	const stateRoot = join(env.XDG_STATE_HOME, "omp-kit");
	const expired = "2000-01-01";
	const attribution = { status: "UNKNOWN", reason: "NO_CAUSAL_MODEL" } as const;
	const seeded = await beginVerifyAttempt(stateRoot, {
		tracker: t.db, bead, export_requested: bound, export_commit: bound, bead_created_at: null,
		author: { status: "UNKNOWN", reason: "NO_CLAIM_EVIDENCE", operation_id: null, actor: null,
			incarnation: null, captured_at: null, intent_sha256: null, attribution },
		verifier: { actor: "Peer", attribution },
	}, Date.parse(expired));
	expect(seeded).toMatchObject({ status: "RECORDED" });
	const evidenceDir = join(stateRoot, "verify-evidence");
	const page = `${expired}.jsonl`;
	const original = join(stateRoot, "original-page");
	renameSync(join(evidenceDir, page), original);
	writeFileSync(join(evidenceDir, page), readFileSync(original), { mode: 0o600 });
	const result = await witnessVerifyBead({ bead, exportSha: bound, repo: dir, trackerRepo: t.dir, actor: "Peer", env });
	return { bead, t, env, result, digest, acceptance, evidenceDir, page, original };
}
test("VERIFYLEDGERCLOSESAFE1 closes a proved export with degraded evidence", async () => {
	const command = "sh scripts/check.sh";
	const f = await expiredPageReplay("close-degraded", command);
	const stored = await row(f.t, f.bead);
	const detail = `${f.result.code}; ${f.result.verificationEvidence?.reason}; replays=${f.result.replays.length}; tracker=${stored.status}`;
	expect(f.result.code, `not ok VERIFYLEDGERCLOSESAFE1: ${detail}`).toBe("CLOSED");
	expect(f.result.replays).toMatchObject([{ command, pass: true, rc: 0 }]);
	expect(f.result.log).toContain("parent replay DISCRIMINATING");
	expect(f.result.verificationEvidence).toEqual({ status: "NOT_RECORDED", reason: "PAGE_REPLACED" });
	expect(stored).toMatchObject({ status: "closed", acceptance_criteria: f.acceptance.replace("- [ ]", "- [x]") });
	expect(stored.close_reason).toContain(`acceptance ${f.digest}`);
	expect(stored.close_reason).toContain(`${command} -> rc 0`);
	expect(stored.close_reason).not.toContain("attempt ");
	const comments = await brun(["comments", "list", f.bead, "--json"], f.t.dir, f.env);
	expect(comments.rc, comments.out).toBe(0);
	expect(comments.out).toContain("NOT_RECORDED (PAGE_REPLACED)");
	expect(readdirSync(f.evidenceDir)).toEqual([f.page]);
	expect(readFileSync(join(f.evidenceDir, f.page))).toEqual(readFileSync(f.original));
});
test("verify ledger degraded evidence does not let a vacuous witness close", async () => {
	const f = await expiredPageReplay("witness-degraded", "true");
	expect(f.result.code, f.result.log).toBe("VACUOUS_WITNESS");
	expect(f.result.verificationEvidence).toEqual({ status: "NOT_RECORDED", reason: "PAGE_REPLACED" });
	expect(f.result.acts).toEqual([]);
	expect(await row(f.t, f.bead)).toMatchObject({ status: "in_review", acceptance_criteria: f.acceptance });
});
test("only a [build] box starting with planted: is a witness; controls are never witnesses", () => {
	expect(typeof boxRole).toBe("function");
	expect(typeof parseBoxes).toBe("function");
	if (typeof boxRole !== "function" || typeof parseBoxes !== "function") return;
	const boxes = parseBoxes(
		[
			"- [ ] [a] [build] control: neighbour still closes `bun test x` -> rc 0",
			"- [ ] [b] [build] planted: witness discriminates `bun test y` -> rc 1",
			"- [ ] [c] [build] neighbouring check still passes `bun test z` -> rc 0",
			"- [ ] [d] [landed] planted: rollout probe `true` -> rc 0",
		].join("\n"),
	);
	expect(boxes.length).toBe(4);
	expect(boxRole(boxes[0]!.body)).toBe("control");
	expect(boxRole(boxes[1]!.body)).toBe("witness");
	expect(boxRole(boxes[2]!.body)).toBe("other");
	expect(boxRole("  Planted: leading spaces still a witness")).toBe("witness");
	expect(isPlantedWitness(boxes[1]!)).toBe(true);
	expect(isPlantedWitness(boxes[0]!)).toBe(false);
	expect(isPlantedWitness(boxes[2]!)).toBe(false);
	expect(isPlantedWitness(boxes[3]!)).toBe(false);
	expect(isControlBox(boxes[0]!)).toBe(true);
	expect(isControlBox(boxes[1]!)).toBe(false);
});
test("a witness through plant-parent.sh is judged from its bound receipt, a plain command needs a parent replay", async () => {
	const { dir, bound } = await twoCommitRepo("harness-runner", { flag: "marker\n" }, true);
	const command = `sh scripts/plant-parent.sh flag X -- sh -c 'if test -e "$X"; then exit 0; fi; echo "1 fail"; exit 1'`;
	const acceptance = `- [ ] [b] [build] planted: the flag is absent at the parent \`${command}\` -> rc 1`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.log).toContain("DISCRIMINATING from its bound receipt");
	expect(res.log).not.toContain("witness parent exported");
	expect(res.code).toBe("CLOSED");
});
test("harness subject is replayed at parent", async () => {
	const { dir, bound } = await twoCommitRepo("harness-subject", { flag: "marker\n" }, true);
	const command = `sh -c 'PLANT_PARENT=0000000 sh scripts/plant-parent.sh flag X -- true 2>/dev/null; test "$?" -eq 3 && sh scripts/check.sh'`;
	const acceptance = `- [ ] [a] [build] planted: handle harness refusal and check the flag \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.log).toContain("parent replay DISCRIMINATING");
	expect(res.log).toContain("DISCRIMINATING: fails at the parent, passes at the landed commit");
	expect(res.code).toBe("CLOSED");
});
test("VERIFYWITNESSSCRATCH1 parent reaches the named assertion", async () => {
	const failure = "not ok - landed-only marker is missing";
	const mixedInput = "tests/witness-input.txt";
	const { dir, bound } = await twoCommitRepo(
		"witness-scratch",
		{ [mixedInput]: "candidate test input\n" },
		false,
		{
			"scripts/kitlib-tmp.sh": readFileSync(new URL("../../scripts/kitlib-tmp.sh", import.meta.url), "utf8"),
			"scripts/check-witness.sh": [
				'. scripts/kitlib-tmp.sh || exit 2',
				'kitlib_tmp probe witness-scratch || exit 2',
				'[ "${probe%/*}" = "$KITLIB_TMP_ROOT" ] && [ -f "$probe/.owner" ] || exit 2',
				'[ "$(command -v br)" = "$TMPDIR/bin/br" ] || exit 2',
				'br update >/dev/null 2>&1',
				'[ "$?" -eq 77 ] || exit 2',
				'# A candidate-only test input makes the bare parent defer to the mixed tree.',
				'[ "$#" -eq 0 ] || [ -f "$1" ] || exit 2',
				'[ -f marker.txt ] && exit 0',
				`printf '%s\\n' '${failure}'`,
				'exit 1',
				"",
			].join("\n"),
		},
	);
	const command = "sh scripts/check-witness.sh";
	const acceptance = [
		`- [ ] [a] [build] planted: check the landed marker \`${command}\` -> rc 0`,
		`- [ ] [b] [build] planted: check the landed marker using the candidate test input \`${command} ${mixedInput}\` -> rc 0`,
	].join("\n");
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });

	const parentResult = res.log.split("\n").find(line => line.startsWith("[a] parent replay "));
	const failureHash = createHash("sha256").update(`${failure}\n`).digest("hex");
	expect(parentResult, res.log).toContain("[a] parent replay DISCRIMINATING");
	expect(parentResult).toContain(`; rc 1; output_sha256 ${failureHash}`);
	const mixedResult = res.log.split("\n").find(line => line.startsWith("[b] mixed-tree replay "));
	expect(mixedResult, res.log).toContain("[b] mixed-tree replay DISCRIMINATING");
	expect(mixedResult).toEndWith(`; tests ${mixedInput}; rc 1`);
	expect(res.code).toBe("CLOSED");
	expect(br.state().status).toBe("closed");
	const parentDir = res.log.split("witness parent exported to ")[1]?.split(" (detached at ", 1)[0];
	if (!parentDir) throw new Error(`missing witness parent path:\n${res.log}`);
	expect(existsSync(dirname(parentDir))).toBe(false);
});
test("plant-parent requires the runner in command position with its operands", () => {
	const runner = "scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- bun test t";
	for (const command of [runner, `sh ${runner}`, `bash ${runner}`, `A=1 B="two words" sh ./${runner}`, `PLANT_PARENT=HEAD~1 bash ${runner}`]) {
		expect(witnessRunsAgainstParent(command), command).toBe(true);
	}
	for (const command of [
		"bun test tests/cli/verify-vacuous.test.ts",
		"VERIFY_MODULE=foo.plant-parent.ts bun test t",
		"VERIFY_MODULE=foo.plant-absent.ts bun test t",
		"WARN_PLANT_PARENT=1 bun test t",
		"echo $PLANT_PARENT",
		`sh -c '${runner}'`,
		`printf '%s' ${runner}`,
		`PLANT_PARENT=0000000 sh scripts/plant-parent.sh f X -- true; test "$?" -eq 3`,
		"sh scripts/plant-parent.sh f X true",
		"sh scripts/plant-parent.sh f X --",
		"sh scripts/plant-parent.sh f 3INVALID -- true",
	]) {
		expect(witnessRunsAgainstParent(command), command).toBe(false);
	}
});
test("an identical pass at parent and landed commit is VACUOUS; a parent assertion failure discriminates", () => {
	expect(typeof judgeWitness).toBe("function");
	if (typeof judgeWitness !== "function") return;
	const bunFailed = "bun test v1.4.5\n\n 0 pass\n 1 fail\nRan 1 test across 1 file.\n";
	// Positive control: a witness that truly fails at the parent discriminates and the close proceeds.
	expect(judgeWitness("witness", true, { pass: false, rc: 1, out: bunFailed })).toBe("DISCRIMINATING");
	// A witness that passes identically at both proves nothing and is refused.
	expect(judgeWitness("witness", true, { pass: true, rc: 0, out: " 10 pass\n 0 fail\n" })).toBe("VACUOUS");
	// Controls and non-witnesses are never refused by this gate, however identical.
	expect(judgeWitness("control", true, { pass: true, rc: 0, out: "ok" })).toBe("SKIP");
	expect(judgeWitness("other", true, { pass: true, rc: 0, out: "ok" })).toBe("SKIP");
	// A witness the export did not pass belongs to the normal fail path, not this gate.
	expect(judgeWitness("witness", false, { pass: false, rc: 1, out: bunFailed })).toBe("SKIP");
});
test("false parents are never discrimination: ignored MODULE output is VACUOUS, setup errors are UNJUDGED", () => {
	expect(typeof judgeWitness).toBe("function");
	if (typeof judgeWitness !== "function") return;
	// A *_MODULE the test ignores: the suite passes at the parent too, so the pair is identical.
	expect(judgeWitness("witness", true, { pass: true, rc: 0, out: " 5 pass\n 0 fail\n" })).toBe("VACUOUS");
	// Unreadable parent history or config is UNJUDGED, never a pass.
	expect(judgeWitness("witness", true, { pass: false, rc: 3, out: "PLANT_HISTORY_UNREADABLE: parent ref does not resolve" })).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, null)).toBe("UNJUDGED");
	// An unrelated setup error at the parent (usage, missing binary, empty signal) proves no assertion ran.
	expect(judgeWitness("witness", true, { pass: false, rc: 2, out: "usage: plant-parent.sh FILE ENVVAR -- CMD" })).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: false, rc: 127, out: "bun: command not found" })).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: false, rc: 1, out: "" })).toBe("UNJUDGED");
	// VERIFYWITNESS1: Bun counts a module-load error as `1 fail` even when no assertion ran.
	const missingImport = "# Unhandled error between tests\nerror: Cannot find module './absent.ts'\n\n 0 pass\n 1 fail\n 1 error";
	expect(judgeWitness("witness", true, { pass: false, rc: 1, out: missingImport })).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: null, rc: null, out: "" })).toBe("UNJUDGED");
});
test("parentShowsTestFailure needs a real assertion signal, not a bare nonzero", () => {
	expect(typeof parentShowsTestFailure).toBe("function");
	if (typeof parentShowsTestFailure !== "function") return;
	expect(parentShowsTestFailure(" 0 pass\n 1 fail\n")).toBe(true);
	expect(parentShowsTestFailure("      Tests  1 failed (5)\n")).toBe(true);
	expect(parentShowsTestFailure("error: expect(received).toBe(expected) // Object.is equality\n")).toBe(true);
	expect(parentShowsTestFailure("not ok 1 - the named test\n")).toBe(true);
	expect(parentShowsTestFailure("AssertionError: expected true to be false")).toBe(true);
	expect(parentShowsTestFailure(" 10 pass\n 0 fail\n")).toBe(false);
	expect(parentShowsTestFailure(" 1 pass\n 0 fail\n 1 expect() calls\n")).toBe(false);
	expect(parentShowsTestFailure("bun: command not found")).toBe(false);
	expect(parentShowsTestFailure("")).toBe(false);
});

test("node test never loaded: module-load failure is UNJUDGED, AssertionError stays DISCRIMINATING", () => {
	for (const [load, assertion, command] of [
		["node-load-error.txt", "node-assertion-error.txt", "node --test tests/a.test.mjs"],
		["node-tap-load-error.txt", "node-tap-assertion-error.txt", "node --test --test-reporter=tap tests/cli/verify-vacuous.test.ts"],
	] as const) {
		const loadOut = fixture(load);
		const assertOut = fixture(assertion);
		expect(parentShowsTestFailure(loadOut)).toBe(false);
		expect(parentShowsTestFailure(assertOut)).toBe(true);
		expect(judgeWitness("witness", true, { pass: false, rc: 1, out: loadOut }, command)).toBe("UNJUDGED");
		expect(judgeWitness("witness", true, { pass: false, rc: 1, out: assertOut }, command)).toBe("DISCRIMINATING");
	}
});

test.each([
	["Bun test row", "(fail) the flag exists [0.42ms]"],
	["Bun summary", " 1 fail"],
	["pytest test row", "FAILED tests/test_flag.py::test_flag - ValueError: missing flag"],
	["pytest summary", "===== 1 failed in 0.04s ====="],
	["unittest summary", "FAILED (failures=1)"],
	["node:test/TAP test row", "    not ok 1 - the flag exists"],
	["Jest summary", "Tests:       1 failed, 3 passed, 4 total"],
	["Cargo summary", "test result: FAILED."],
	["Go test row", "    --- FAIL: TestFlag (0.00s)"],
])("VERIFYCLOSE1 planted runner evidence: %s discriminates", (_runner, out) => {
	expect(judgeWitness("witness", true, { pass: false, rc: 1, out })).toBe("DISCRIMINATING");
});

test("VERIFYCLOSE1 planted: opaque parent failure is refused WITNESS_UNJUDGED with no tracker act", async () => {
	const { dir, bound } = await twoCommitRepo("opaque-parent-wire", { flag: "marker\n" });
	const acceptance = "- [ ] [a] [build] planted: the flag exists `test -f flag` -> rc 0";
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("WITNESS_UNJUDGED");
	expect(res.acts).toEqual([]);
	expect(res.replays[0]).toMatchObject({ pass: true, rc: 0 });
	expect(res.log).toContain('parent replay UNJUDGED "test -f flag" -> rc 1, expected 0; rc 1;');
	expect(res.log).toContain("WITNESS_UNJUDGED");
	expect(br.acts()).toEqual([]);
	expect(br.state().status).toBe("in_review");
});

test("VERIFYCLOSE1 planted: an unavailable parent cannot close even with approval", async () => {
	const { dir, bound } = await twoCommitRepo("shallow-parent-wire", { flag: "marker\n" });
	writeFileSync(join(dir, ".git", "shallow"), `${bound}\n`);
	const acceptance = "- [ ] [a] [build] planted: the flag exists `test -f flag` -> rc 0";
	const br = fakeBr(inReview(acceptance));
	const input = { bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" };

	const unapproved = await witnessVerifyBead({ ...input, env: { ...br.env, XDG_STATE_HOME: ownedTmp("verify-unapproved").path } });
	expect(unapproved.code).toBe("WITNESS_UNJUDGED");
	expect(unapproved.acts).toEqual([]);

	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead(input);
	expect(res.code).toBe("WITNESS_UNJUDGED");
	expect(res.log).toContain("the pre-change parent could not be resolved");
	expect(res.log).toContain("WITNESS_UNJUDGED");
	expect(br.acts()).toEqual([]);
	expect(br.state().status).toBe("in_review");
});

test("VERIFYCLOSE1 missing planted: an approved bead with no witness still closes without a warning", async () => {
	const { dir, bound } = await twoCommitRepo("no-plant-wire", { flag: "marker\n" });
	const acceptance = "- [ ] [a] [build] control: the flag exists `test -f flag` -> rc 0";
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("CLOSED");
	expect(res.log).not.toContain("WITNESS_UNJUDGED");
});

test("VACUOUSBOX2 wiring: a planted witness passing identically at the parent is refused VACUOUS_WITNESS with nothing moved", async () => {
	// `true` passes at every tree, so the witness proves nothing about the change.
	expect(typeof witnessVerifyBead).toBe("function");
	if (typeof witnessVerifyBead !== "function") return;
	const { dir, bound } = await twoCommitRepo("vacuous-wire", {});
	const br = fakeBr(inReview("- [ ] [a] [build] planted: always green `true` -> rc 0"));
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("VACUOUS_WITNESS");
	expect(res.ok).toBe(false);
	expect(res.acts).toEqual([]);
	expect(res.log).toContain("VACUOUS_WITNESS");
	expect(res.log).toContain("no tracker act ran");
});

test("VACUOUSBOX2 wiring: a witness that fails at the parent with an assertion still closes", async () => {
	// check.sh prints `1 fail` and exits 1 without flag (the parent), `1 pass` with it (the landed commit).
	expect(typeof witnessVerifyBead).toBe("function");
	if (typeof witnessVerifyBead !== "function") return;
	const { dir, bound } = await twoCommitRepo("discriminating-wire", { flag: "marker\n" });
	const br = fakeBr(inReview("- [ ] [b] [build] planted: the flag exists `sh scripts/check.sh` -> rc 0"));
	approveFixture("kit-1", "- [ ] [b] [build] planted: the flag exists `sh scripts/check.sh` -> rc 0", dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("CLOSED");
	expect(res.log).toContain("DISCRIMINATING");
});

test("grep-l witness: parent listing 8 matching files discriminates; empty, non-grep and usage errors stay UNJUDGED", () => {
	expect(typeof judgeWitness).toBe("function");
	if (typeof judgeWitness !== "function") return;
	const command = "rg -l 'WITNESS_PATTERN' src";
	const listing = Array.from({ length: 8 }, (_, i) => `src/file-${i + 1}.ts`).join("\n") + "\n";
	expect(judge("rc 1", 1, "").pass).toBe(true);
	const parent = judgeReplay("rc 1", { ...done, rc: 0 }, listing, command);
	expect(parent.pass).toBe(false);
	expect(judgeWitness("witness", true, { pass: parent.pass, rc: 0, out: listing }, command)).toBe("DISCRIMINATING");
	expect(judgeWitness("witness", true, { pass: false, rc: 0, out: listing }, "grep -rl 'WITNESS_PATTERN' src")).toBe("DISCRIMINATING");
	expect(judgeWitness("witness", true, { pass: parent.pass, rc: 0, out: listing }, "cat files.txt")).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: parent.pass, rc: 0, out: listing }, "rg -n 'WITNESS_PATTERN' src")).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: parent.pass, rc: 2, out: listing }, command)).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: parent.pass, rc: 127, out: listing }, command)).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: parent.pass, rc: 0, out: "usage: rg [OPTIONS]\n" }, command)).toBe("UNJUDGED");
});

test("grep-l witness: empty parent output stays UNJUDGED", () => {
	expect(typeof judgeWitness).toBe("function");
	if (typeof judgeWitness !== "function") return;
	const command = "rg -l 'WITNESS_PATTERN' src";
	expect(judgeWitness("witness", true, { pass: false, rc: 0, out: "" }, command)).toBe("UNJUDGED");
	expect(judgeWitness("witness", true, { pass: false, rc: 0, out: "\n  \n" }, command)).toBe("UNJUDGED");
});

test("mixed-tree witness: added test failing on parent source discriminates and closes", async () => {
	expect(typeof witnessVerifyBead).toBe("function");
	if (typeof witnessVerifyBead !== "function") return;
	const addedTest = [
		'import { expect, test } from "bun:test";',
		'import { enabled } from "../src/feature.js";',
		'test("feature enabled", () => expect(enabled).toBe(true));',
		"",
	].join("\n");
	const { dir, bound } = await twoCommitRepo(
		"mixed-tree-witness",
		{ "src/feature.js": "export const enabled = true;\n", "tests/witness.test.ts": addedTest },
		false,
		{ "src/feature.js": "export const enabled = false;\n" },
	);
	const command = "bun test ./tests/witness.test.ts";
	const acceptance = `- [ ] [a] [build] planted: new feature test fails on parent source \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("CLOSED");
	expect(res.log).toContain("mixed-tree");
	expect(res.log).toContain("DISCRIMINATING");
	expect(res.acts.some((act) => act[0] === "br" && act[1] === "update" && act.includes("--check-acceptance"))).toBe(true);
});

test("mixed-tree planted: added test passing on parent source is VACUOUS without tracker act", async () => {
	expect(typeof witnessVerifyBead).toBe("function");
	if (typeof witnessVerifyBead !== "function") return;
	const addedTest = [
		'import { expect, test } from "bun:test";',
		'import { enabled } from "../src/feature.js";',
		'test("feature enabled", () => expect(enabled).toBe(true));',
		"",
	].join("\n");
	const { dir, bound } = await twoCommitRepo(
		"mixed-tree-planted",
		{ "tests/witness.test.ts": addedTest },
		false,
		{ "src/feature.js": "export const enabled = true;\n" },
	);
	const command = "bun test ./tests/witness.test.ts";
	const acceptance = `- [ ] [a] [build] planted: new feature test also passes on parent source \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("VACUOUS_WITNESS");
	expect(res.acts).toEqual([]);
	expect(res.log).toContain("mixed-tree replay VACUOUS");
	expect(res.log).not.toContain("WITNESS_UNJUDGED");
});

const appClockTest = (expected: boolean) => `import { expect, test } from "bun:test";\nimport { reviewed } from "../src/clock-review.js";\ntest("clock review", () => expect(reviewed).toBe(${expected}));\n`;

async function verifyMixed(name: string, second: Record<string, string>, first: Record<string, string>, command: string) {
	const { dir, bound } = await twoCommitRepo(name, second, false, first);
	const acceptance = `- [ ] [a] [build] planted: mixed tree witness \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	return witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
}

test("mixed-tree-paths unit: repo test layout, box targets and fallback select only run changed tests", () => {
	const { mixedTreeTestPaths, isTestLayoutPath, witnessTestPaths, parentShowsOnlyLoadFailure } = witnessPathModule;
	expect(typeof mixedTreeTestPaths).toBe("function");
	for (const p of ["apps/cfs-time-clock-worker/test/clock-review.test.ts", "apps/cfs-time-clock-worker/test/helpers.ts", "scripts/sandbox/tests/case.sh", "tests/cli/verify-vacuous.test.ts"]) expect(isTestLayoutPath(p)).toBe(true);
	for (const p of ["src/feature.ts", "../escape.test.ts", "/abs/test.ts"]) expect(isTestLayoutPath(p)).toBe(false);
	const changed = [
		{ status: "M", path: "apps/cfs-time-clock-worker/test/clock-review.test.ts" }, { status: "A", path: "scripts/sandbox/tests/case.sh" },
		{ status: "M", path: "apps/cfs-time-clock-worker/checks/clock-review.ts" }, { status: "M", path: "tests/witness.test.ts" },
		{ status: "A", path: "packages/cfs-capture-bundle/test/clock-review.test.ts" }, { status: "M", path: "packages/cfs-capture-bundle/test/nested/deep.test.ts" },
		{ status: "D", path: "tests/deleted.test.ts" }, { status: "M", path: "../outside.test.ts" },
		{ status: "M", path: "/absolute/test.ts" }, { status: "M", path: "src/product.ts" },
	];
	expect(mixedTreeTestPaths(changed, ["bun test ./apps/cfs-time-clock-worker/checks/clock-review.ts"])).toEqual(["apps/cfs-time-clock-worker/checks/clock-review.ts"]);
	expect(mixedTreeTestPaths(changed, ["bun test ./tests/witness.test.ts"])).toEqual(["tests/witness.test.ts"]);
	expect(mixedTreeTestPaths(changed, ["bun test ./packages/cfs-capture-bundle/test"])).toEqual(["packages/cfs-capture-bundle/test/clock-review.test.ts", "packages/cfs-capture-bundle/test/nested/deep.test.ts"]);
	const fallback = ["apps/cfs-time-clock-worker/test/clock-review.test.ts", "scripts/sandbox/tests/case.sh", "tests/witness.test.ts", "packages/cfs-capture-bundle/test/clock-review.test.ts", "packages/cfs-capture-bundle/test/nested/deep.test.ts"];
	for (const command of ["bun test", "bun test -t foo"]) expect(mixedTreeTestPaths(changed, [command])).toEqual(fallback);
	for (const command of ["sh scripts/plant-parent.sh src/feature.ts FEATURE_MODULE -- bun test ./tests/x.test.ts", "sh scripts/plant-parent.sh src/feature.ts FEATURE_MODULE -- bun test"]) expect(mixedTreeTestPaths([{ status: "M", path: "src/feature.ts" }], [command])).toEqual([]);
	for (const output of ["tests/a.test.ts\0apps/cfs-time-clock-worker/test/clock-review.test.ts\0../bad.test.ts\0/abs.test.ts\0src/c.ts\0", "tests/a.test.ts\0apps/cfs-time-clock-worker/test/clock-review.test.ts"]) {
		expect(witnessTestPaths(output)).toEqual(["tests/a.test.ts", "apps/cfs-time-clock-worker/test/clock-review.test.ts"]);
		expect(witnessModule.witnessTestPaths(output)).toEqual(["tests/a.test.ts", "apps/cfs-time-clock-worker/test/clock-review.test.ts"]);
	}
	for (const out of ["error: Could not find file 'tests/missing.test.ts'", "error: code 'MODULE_NOT_FOUND'", "error: Cannot find module './missing.js'\n 0 pass\n 1 fail\n 1 error", 'Test filter "./apps/x/test/a.test.ts" had no matches in --cwd']) expect(parentShowsOnlyLoadFailure(out)).toBe(true);
	expect(parentShowsOnlyLoadFailure("error: expect(received).toBe(expected)\n(fail) t")).toBe(false);
	for (const out of ["error: Could not find file 'tests/missing.test.ts'", "error: MODULE_NOT_FOUND", "# Unhandled error between tests\nerror: Cannot find module './missing.js'\n\n 0 pass\n 1 fail\n 1 error"]) expect(witnessModule.parentShowsTestFailure(out)).toBe(false);
	expect(witnessModule.parentShowsTestFailure("error: expect(received).toBe(expected)\n(fail) t")).toBe(true);
});

test("mixed-tree-paths CFS shape: changed apps test failing by assertion at parent discriminates and closes", async () => {
	const res = await verifyMixed(
		"mixed-tree-paths-cfs",
		{ "apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = true;\n", "apps/cfs-time-clock-worker/test/clock-review.test.ts": appClockTest(true) },
		{ "apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = false;\n" },
		"bun test ./apps/cfs-time-clock-worker/test/clock-review.test.ts",
	);
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.log).toContain("mixed-tree replay DISCRIMINATING");
	expect(res.log).toContain("tests apps/cfs-time-clock-worker/test/clock-review.test.ts");
	expect(res.acts.some((act) => act[0] === "br" && act[1] === "update" && act.includes("--check-acceptance"))).toBe(true);
});

test("mixed-tree-paths packages/cfs-capture-bundle/test named by box discriminates and closes", async () => {
	const res = await verifyMixed(
		"mixed-tree-paths-packages",
		{ "packages/cfs-capture-bundle/src/clock-review.js": "export const reviewed = true;\n", "packages/cfs-capture-bundle/test/clock-review.test.ts": appClockTest(true) },
		{ "packages/cfs-capture-bundle/src/clock-review.js": "export const reviewed = false;\n" },
		"bun test ./packages/cfs-capture-bundle/test/clock-review.test.ts",
	);
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.log).toContain("mixed-tree replay DISCRIMINATING");
	expect(res.log).toContain("tests packages/cfs-capture-bundle/test/clock-review.test.ts");
});

test("mixed-tree-paths directory target overlays nested changed test and closes", async () => {
	const res = await verifyMixed(
		"mixed-tree-paths-dir",
		{
			"packages/cfs-capture-bundle/src/clock-review.js": "export const reviewed = true;\n",
			"packages/cfs-capture-bundle/test/nested/clock-review.test.ts": appClockTest(true).replace("../src/clock-review.js", "../../src/clock-review.js"),
		},
		{ "packages/cfs-capture-bundle/src/clock-review.js": "export const reviewed = false;\n" },
		"bun test ./packages/cfs-capture-bundle/test",
	);
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.log).toContain("mixed-tree replay DISCRIMINATING");
	expect(res.log).toContain("tests packages/cfs-capture-bundle/test/nested/clock-review.test.ts");
});

test("mixed-tree-paths box-named changed test outside test layout is overlaid and closes", async () => {
	const res = await verifyMixed(
		"mixed-tree-paths-named",
		{ "apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = true;\n", "apps/cfs-time-clock-worker/checks/clock-review.ts": appClockTest(true) },
		{ "apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = false;\n" },
		"bun test ./apps/cfs-time-clock-worker/checks/clock-review.ts",
	);
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.log).toContain("mixed-tree replay DISCRIMINATING");
	expect(res.log).toContain("tests apps/cfs-time-clock-worker/checks/clock-review.ts");
});

test("mixed-tree-paths excluded unrun changed test is not overlaid and stays UNJUDGED", async () => {
	const imported = `import { test, expect } from "bun:test";\nimport { flag } from "../src/new-flag.js";\ntest("flag", () => expect(flag).toBe(true));\n`;
	const res = await verifyMixed(
		"mixed-tree-paths-unrun",
		{
			"packages/cfs-capture-bundle/src/new-flag.js": "export const flag = true;\n",
			"apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = true;\n",
			"apps/cfs-time-clock-worker/test/unrun.test.ts": appClockTest(true),
		},
		{
			"packages/cfs-capture-bundle/test/run.test.ts": imported,
			"apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = false;\n",
		},
		"bun test ./packages/cfs-capture-bundle/test/run.test.ts",
	);
	expect(res.code, res.log).toBe("WITNESS_UNJUDGED");
	expect(res.log).toContain("no usable changed tests for the mixed tree");
	expect(res.log).not.toContain("tests apps/cfs-time-clock-worker/test/unrun.test.ts");
	expect(res.acts).toEqual([]);
});

test("mixed-tree-paths parent missing module stays UNJUDGED without tracker act", async () => {
	const missingImport = `import { expect, test } from "bun:test";\nimport { reviewed } from "../src/new-review.js";\ntest("new review", () => expect(reviewed).toBe(true));\n`;
	const res = await verifyMixed(
		"mixed-tree-paths-missing",
		{ "apps/cfs-time-clock-worker/src/new-review.js": "export const reviewed = true;\n", "apps/cfs-time-clock-worker/test/clock-review.test.ts": missingImport },
		{},
		"bun test ./apps/cfs-time-clock-worker/test/clock-review.test.ts",
	);
	expect(res.code, res.log).toBe("WITNESS_UNJUDGED");
	expect(res.log).toContain("mixed-tree replay UNJUDGED");
	expect(res.log).toContain("WITNESS_UNJUDGED");
	expect(res.log).toContain("no tracker act ran");
	expect(res.acts).toEqual([]);
});

test("mixed-tree-paths passing at parent source stays VACUOUS without tracker act", async () => {
	const res = await verifyMixed(
		"mixed-tree-paths-vacuous",
		{ "apps/cfs-time-clock-worker/test/clock-review.test.ts": appClockTest(true) },
		{ "apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = true;\n" },
		"bun test ./apps/cfs-time-clock-worker/test/clock-review.test.ts",
	);
	expect(res.code, res.log).toBe("VACUOUS_WITNESS");
	expect(res.log).toContain("mixed-tree replay VACUOUS");
	expect(res.log).not.toContain("WITNESS_UNJUDGED");
	expect(res.acts).toEqual([]);
});

test("mixed-tree non-assertion: missing module parent stays UNJUDGED; assertion discriminates", async () => {
	const missing = `import { expect, test } from "bun:test";\nimport { reviewed } from "../src/new-review.js";\ntest("new review", () => expect(reviewed).toBe(true));\n`;
	const a = await verifyMixed("mna-missing", { "apps/cfs-time-clock-worker/src/new-review.js": "export const reviewed = true;\n", "apps/cfs-time-clock-worker/test/clock-review.test.ts": missing }, {}, "bun test ./apps/cfs-time-clock-worker/test/clock-review.test.ts");
	expect(a.code, a.log).toBe("WITNESS_UNJUDGED"); expect(a.acts).toEqual([]);
	const b = await verifyMixed("mna-assert", { "apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = true;\n", "apps/cfs-time-clock-worker/test/clock-review.test.ts": appClockTest(true) }, { "apps/cfs-time-clock-worker/src/clock-review.js": "export const reviewed = false;\n" }, "bun test ./apps/cfs-time-clock-worker/test/clock-review.test.ts");
	expect(b.code, b.log).toBe("CLOSED"); expect(b.log).toContain("mixed-tree replay DISCRIMINATING");
});
test("mixed-tree no-tests: empty changed-tests list stays UNJUDGED; changed test discriminates", async () => {
	const a = await verifyMixed("mnt-empty", { "src/feature.js": "export const enabled = true;\n" }, { "src/feature.js": "export const enabled = false;\n" }, "grep -q true src/feature.js");
	expect(a.code, a.log).toBe("WITNESS_UNJUDGED"); expect(a.log).toContain("no usable changed tests for the mixed tree"); expect(a.acts).toEqual([]);
	const added = `import { expect, test } from "bun:test";\nimport { enabled } from "../src/feature.js";\ntest("feature enabled", () => expect(enabled).toBe(true));\n`;
	const b = await verifyMixed("mnt-overlay", { "src/feature.js": "export const enabled = true;\n", "tests/witness.test.ts": added }, { "src/feature.js": "export const enabled = false;\n" }, "bun test ./tests/witness.test.ts");
	expect(b.code, b.log).toBe("CLOSED"); expect(b.log).toContain("mixed-tree replay DISCRIMINATING");
});

test("grep-l witness: parent rc 1 with no matches stays VACUOUS", () => {
	expect(typeof judgeWitness).toBe("function");
	if (typeof judgeWitness !== "function") return;
	const command = "rg -l 'WITNESS_PATTERN' src";
	const parent = judgeReplay("rc 1", { ...done, rc: 1 }, "", command);
	expect(parent.pass).toBe(true);
	expect(judgeWitness("witness", true, { pass: parent.pass, rc: 1, out: "" }, command)).toBe("VACUOUS");
});

/** Chain fixture: chain[i] names files committed at shas[i]; the last commit carries the bead. */
async function chainRepo(name: string, chain: Array<Record<string, string>>, { bead = "kit-1", finalMarker = true } = {}): Promise<{ dir: string; shas: string[]; bound: string }> {
	const dir = join(wireBase, name);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "check.sh"), "#!/bin/sh\nif [ -f flag ]; then echo ' 1 pass'; exit 0; else echo ' 1 fail'; exit 1; fi\n");
	const env = { ...(process.env as Record<string, string>), GIT_CEILING_DIRECTORIES: wireBase, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
	const git = async (args: string[]): Promise<string> => {
		const r = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", "-c", "init.defaultBranch=main", ...args], { cwd: dir, deadline_s: fixtureDeadlineS(60), env });
		if (r.rc !== 0) throw new Error(`git ${args.join(" ")} rc ${r.rc}: ${decode(r.stderr).slice(0, 200)}`);
		return decode(r.stdout).trim();
	};
	await git(["init", "-q"]);
	const shas: string[] = [];
	for (const [i, files] of chain.entries()) {
		if (finalMarker || i < chain.length - 1) writeFileSync(join(dir, "marker.txt"), `probe ${name} ${i}\n`);
		for (const [file, contents] of Object.entries(files)) {
			mkdirSync(join(dir, file, ".."), { recursive: true });
			writeFileSync(join(dir, file), contents);
		}
		await git(["add", "-A"]);
		await git(["commit", "-qm", `probe ${i} [test]${i === chain.length - 1 ? `\n\nBead: ${bead}` : ""}`]);
		shas.push(await git(["rev-parse", "HEAD"]));
	}
	const origin = join(wireBase, `${name}.origin.git`);
	await git(["init", "--bare", "-q", origin]);
	await git(["remote", "add", "origin", origin]);
	await git(["push", "-q", "origin", "HEAD:main"]);
	return { dir, shas, bound: shas[shas.length - 1]! };
}

const featureTest = (expected: boolean) => [
	'import { expect, test } from "bun:test";',
	'import { enabled } from "../src/feature.js";',
	`test("feature enabled", () => expect(enabled).toBe(${expected}));`,
	"",
].join("\n");

test("VERIFYWITNESS1 test-only planted failure closes", async () => {
	const { dir, bound } = await chainRepo("vw1-a-close", [
		{ "src/feature.js": "export const enabled = false;\n", "tests/witness.test.ts": featureTest(true) },
		{ "tests/witness.test.ts": featureTest(false) },
	], { finalMarker: false });
	const command = "bun test ./tests/witness.test.ts";
	const acceptance = `- [ ] [a] [build] planted: feature behavior at the landed commit \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("CLOSED");
	expect(res.log).toContain("test-only mixed-tree skip");
	expect(res.log).not.toContain("mixed-tree replay");
	expect(res.log).toContain("DISCRIMINATING");
	expect(res.acts.some((act) => act[0] === "br" && act[1] === "update" && act.includes("--check-acceptance"))).toBe(true);
});

test("VERIFYWITNESS1 test-only planted pass refuses", async () => {
	const { dir, bound } = await chainRepo("vw1-a-pass", [
		{ "src/feature.js": "export const enabled = true;\n" },
		{ "tests/witness.test.ts": featureTest(true) },
	], { finalMarker: false });
	const command = "bun test ./tests/witness.test.ts";
	const acceptance = `- [ ] [a] [build] planted: added test passes on parent source \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("VACUOUS_WITNESS");
	expect(res.acts).toEqual([]);
	expect(res.log).toContain("test-only mixed-tree skip");
	expect(res.log).not.toContain("mixed-tree replay");
});

test("VERIFYWITNESS1 reviewed baseline judges test-only fix", async () => {
	const { dir, shas, bound } = await chainRepo("vw1-b-close", [
		{ "src/feature.js": "export const enabled = false;\n" },
		{ "src/feature.js": "export const enabled = true;\n" },
		{ "tests/witness.test.ts": featureTest(true) },
	], { finalMarker: false });
	const baseline = shas[0]!;
	const command = `PLANT_BASELINE=${baseline} bun test ./tests/witness.test.ts`;
	const acceptance = `- [ ] [a] [build] planted: feature behavior at the landed commit \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("CLOSED");
	expect(res.log).toContain(`reviewed baseline ${baseline}`);
	expect(res.log).toContain("DISCRIMINATING");
	expect(res.acts.some((act) => act[0] === "br" && act[1] === "update" && act.includes("--check-acceptance"))).toBe(true);

	const passing = await chainRepo("vw1-b-refuse", [
		{ "src/feature.js": "export const enabled = true;\n" },
		{ "src/feature.js": "export const enabled = true;\n" },
		{ "tests/witness.test.ts": featureTest(true) },
	], { finalMarker: false });
	const baseline2 = passing.shas[0]!;
	const command2 = `PLANT_BASELINE=${baseline2} bun test ./tests/witness.test.ts`;
	const acceptance2 = `- [ ] [a] [build] planted: feature behavior at the landed commit \`${command2}\` -> rc 0`;
	const br2 = fakeBr(inReview(acceptance2));
	approveFixture("kit-1", acceptance2, passing.dir, passing.bound);
	const refused = await witnessVerifyBead({ bead: "kit-1", exportSha: passing.bound, repo: passing.dir, actor: "Peer", env: br2.env, family: "same (bun)" });
	expect(refused.code).toBe("VACUOUS_WITNESS");
	expect(refused.acts).toEqual([]);
	expect(refused.log).toContain("baseline VACUOUS");
});

test("VERIFYWITNESS1 unjudged witness refuses close", async () => {
	const { dir, bound } = await chainRepo("vw1-c", [
		{},
		{ flag: "marker\n" },
	]);
	const acceptance = "- [ ] [a] [build] planted: the flag exists `test -f flag` -> rc 0";
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("WITNESS_UNJUDGED");
	expect(res.acts).toEqual([]);
	expect(res.log).toContain("WITNESS_UNJUDGED");
});

test("VERIFYWITNESS1 ordinary product change closes", async () => {
	const { dir, bound } = await chainRepo("vw1-d", [
		{ "src/feature.js": "export const enabled = false;\n" },
		{ "src/feature.js": "export const enabled = true;\n", "tests/witness.test.ts": featureTest(true) },
	]);
	const command = "bun test ./tests/witness.test.ts";
	const acceptance = `- [ ] [a] [build] planted: new feature test fails on parent source \`${command}\` -> rc 0`;
	const br = fakeBr(inReview(acceptance));
	approveFixture("kit-1", acceptance, dir, bound);
	const res = await witnessVerifyBead({ bead: "kit-1", exportSha: bound, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code).toBe("CLOSED");
	expect(res.log).toContain("mixed-tree replay DISCRIMINATING");
	expect(res.acts.some((act) => act[0] === "br" && act[1] === "update" && act.includes("--check-acceptance"))).toBe(true);
});
