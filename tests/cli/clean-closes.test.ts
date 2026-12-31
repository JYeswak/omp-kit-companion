import { afterAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { nativeBr } from "./lib/native-br.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);
const ROOT = resolve(import.meta.dir, "../..");
const STAMP = "2026-12-17T00:00:00Z";
const CLEAN_ACCEPTANCE = "- [x] [a] [build] replay `true` -> rc 0; planted: the parent leaves the x missing. `true` -> rc 0";
const CLEAN_EVIDENCE = "planted parent replay:\n(fail) it runs\n 1 pass\n 1 fail\nRan 2 tests across 1 file.";
// Verbatim shapes of real omp-kit verify closes (ompkit-6hw4f, ompkit-2f67o, ompkit-2hvrj, 2026-12-17): the
// recorded close_reason carries per-box outcomes, not the runner's raw transcript.
const VERIFY_ACCEPTANCE_6HW = "- [x] [a] [build] control: a behind WIP candidate is judged on merge-base..candidate: `bun test tests/cli/portable-paths.test.ts -t PUSHBEHIND1` -> 1 pass 0 fail\n- [x] [c] [build] planted: with the parent pre-push-gate.sh substituted, the PUSHBEHIND1 test fails and the helper returns its nonzero status: `sh scripts/plant-parent.sh scripts/pre-push-gate.sh PORTABLE_PATHS_PREPUSH_SCRIPT -- bun test tests/cli/portable-paths.test.ts -t PUSHBEHIND1` -> rc 1";
const VERIFY_REASON_6HW = "verified by GapGrill-verifier-ompkit-6hw4f (family: unknown (set --family)) on export db7c369b034406745513e5d894f69dba068a30b8 (attempt 2b507c59-b514-4e6b-be80-9a74522a6661, acceptance 33248f24cf3166cac1c430869493ffdc6bf24c7f2b0824dff9a448f0c6b11c85): [a] bun test tests/cli/portable-paths.test.ts -t PUSHBEHIND1 -> summary 1 pass 0 fail: found; [b] bun test tests/cli/portable-paths.test.ts -t PRBRANCHBASE1 -> summary 1 pass 0 fail: found; [c] sh scripts/plant-parent.sh scripts/pre-push-gate.sh PORTABLE_PATHS_PREPUSH_SCRIPT -- bun test tests/cli/portable-paths.test.ts -t PUSHBEHIND1 -> rc 1, expected 1";

// The module is runtime-selected (CLEAN_CLOSES_MODULE, see scripts/plant-parent.sh): a planted box points at the
// parent's copy, so the whole suite is bound to that module and the classic "this change does not exist yet" case
// fails there instead of passing on a partial import.
const mod = (await import(process.env.CLEAN_CLOSES_MODULE ?? "../../src/clean-closes.ts")) as CleanClosesModule;

interface CleanClosesModule {
	classifyClose: (bead: Record<string, unknown>, gates: Record<string, unknown>[], comments: Record<string, unknown>[]) => { clean: boolean; clause: string | null };
	namesEvidence: (reason: string) => boolean;
	declaresPlanted: (text: string) => boolean;
	showsPlantedFailure: (text: string) => boolean;
	verifyBoxOutcomes: (reason: string) => { scope: string; command: string; outcome: string }[];
	parseSince: (value: string) => { ms: number; iso: string } | null;
}

async function fixture(options: { verified?: boolean; commentPlanted?: boolean } = {}) {
	const root = ownedTmp("clean-closes-test").path;
	const project = join(root, "project"), bin = join(root, "bin");
	mkdirSync(project); mkdirSync(bin);
	symlinkSync(nativeBr(), join(bin, "br"));
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: root };
	const db = join(project, ".beads/beads.db");
	mkdirSync(join(project, ".beads"), { recursive: true });
	writeFileSync(join(project, ".beads/policy.yaml"), [
		"workflow:",
		"  strict: true",
		"  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]",
		"  transitions:",
		"    initial: [open]",
		"    open: [in_progress, in_review, blocked, deferred, closed]",
		"    in_progress: [in_review, open, blocked, deferred]",
		"    in_review: [closed, rework, blocked]",
		"    rework: [in_progress, in_review, open]",
		"    blocked: [open, in_progress]",
		"    deferred: [open]",
		"    closed: [open]",
		"  gates:",
		"    \"open -> closed\":",
		"      require_all:",
		"        - min_reviewers: 1",
		"    \"in_review -> closed\":",
		"      require_all:",
		"        - min_reviewers: 1",
		"",
	].join("\n"));
	const br = async (args: string[]) => {
		const result = await run([join(bin, "br"), "--db", db, "--no-auto-import", "--no-auto-flush", ...args], {
			cwd: project, env, deadline_s: fixtureDeadlineS(30), max_output_bytes: 4 << 20,
		});
		expect(result.rc, new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr)).toBe(0);
		return result;
	};
	await br(["init", "--prefix", "cc", "--actor", "FixtureAuthor"]);
	const record = (id: string, acceptance: string) => ({
		id: `cc-${id}`, title: `fixture ${id}`, description: "WHAT: fixture.\nWHY: fixture.",
		acceptance_criteria: acceptance, status: "open", priority: 2, issue_type: "task",
		created_at: STAMP, updated_at: STAMP, created_by: "FixtureAuthor", labels: ["fixture"],
		dependencies: [], comments: [],
	});
	const ids = ["clean", "noverify", "unpinned", "vacuous", "reopened", ...(options.verified ? ["verified"] : []), ...(options.commentPlanted ? ["commentplanted"] : [])];
	const original = [
		record("clean", CLEAN_ACCEPTANCE),
		record("noverify", CLEAN_ACCEPTANCE),
		record("unpinned", "- [x] [a] [build] replay `true` -> rc 0"),
		record("vacuous", CLEAN_ACCEPTANCE),
		record("reopened", CLEAN_ACCEPTANCE),
		...(options.verified ? [record("verified", VERIFY_ACCEPTANCE_6HW)] : []),
		// No planted marker in the acceptance: the planted declaration lives in a comment and the failure
		// transcript in the close reason, so skipping the comments read here would flip this close to unpinned.
		...(options.commentPlanted ? [record("commentplanted", "- [x] [a] [build] replay `true` -> rc 0")] : []),
	];
	writeFileSync(join(project, ".beads/issues.jsonl"), original.map((value) => JSON.stringify(value)).join("\n") + "\n");
	await br(["sync", "--import-only", "--actor", "FixtureAuthor"]);
	for (const id of ids) {
		await br(["update", `cc-${id}`, "--assignee", "FixtureAuthor", "--actor", "FixtureAuthor", "--json"]);
	}
	const close = (id: string, reason: string) => br(["close", `cc-${id}`, "--reason", reason, "--actor", "FixtureAuthor", "--json"]);
	const gate = (id: string) => br(["gate", "report", `cc-${id}`, "--gate", "min_reviewers", "--provider", "reviewer:VerifyX", "--status", "pass", "--to", "closed", "--actor", "VerifyX", "--json"]);
	const comment = (id: string, text: string) => br(["comments", "add", `cc-${id}`, text, "--actor", "VerifyX", "--json"]);
	const reason = "verified on export 0123456789abcdef0123456789abcdef01234567; replay rc 0";
	for (const id of ["clean", "noverify", "unpinned", "vacuous"]) {
		if (id === "noverify") {
			// The only gate pass is recorded by the assignee: it satisfies the tracker's gate, not independence.
			await br(["gate", "report", `cc-${id}`, "--gate", "min_reviewers", "--provider", "reviewer:FixtureAuthor", "--status", "pass", "--to", "closed", "--actor", "FixtureAuthor", "--json"]);
		} else {
			await gate(id);
		}
		await comment(id, id === "vacuous" ? "planted parent replay: `true` -> rc 1 (the filter matched no test)" : CLEAN_EVIDENCE);
		await close(id, reason);
	}
	await gate("reopened");
	await comment("reopened", CLEAN_EVIDENCE);
	await close("reopened", reason);
	await br(["update", "cc-reopened", "--status", "open", "--actor", "FixtureAuthor", "--json"]);
	if (options.verified) {
		// A real omp-kit verify close: gate pass by a foreign verifier and the recorded per-box close_reason.
		await gate("verified");
		await close("verified", VERIFY_REASON_6HW);
	}
	if (options.commentPlanted) {
		await gate("commentplanted");
		await comment("commentplanted", "planted: the parent leaves the x missing");
		await close("commentplanted", "export 0123456789abcdef0123456789abcdef01234567; replay\n(fail) it runs\n 1 pass\n 1 fail");
	}
	const cli = (since: string) => run([process.execPath, join(ROOT, "src/cli.ts"), "beads", "clean-closes", "--project", project, "--since", since, "--json"], {
		cwd: ROOT, env, deadline_s: fixtureDeadlineS(90), max_output_bytes: 8 << 20,
	});
	const human = (since: string) => run([process.execPath, join(ROOT, "src/cli.ts"), "beads", "clean-closes", "--project", project, "--since", since], {
		cwd: ROOT, env, deadline_s: fixtureDeadlineS(90), max_output_bytes: 8 << 20,
	});
	return { root, project, env, db, br, cli, human };
}

test("CLEANCLOSE1 control: four closes - one clean, each other bead named under its clause", async () => {
	const f = await fixture();
	const out = await f.cli("2026-12-17");
	expect(out.rc, new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr)).toBe(0);
	const parsed = JSON.parse(new TextDecoder().decode(out.stdout));
	const data = parsed.data;
	expect(data.overall).toBe("OK");
	expect(data.clean_beads).toEqual(["cc-clean"]);
	expect(data.clean).toBe(1);
	expect(data.buckets["no-verifier"]).toEqual(["cc-noverify"]);
	expect(data.buckets["unpinned"]).toEqual(["cc-unpinned"]);
	expect(data.buckets["vacuous"]).toEqual(["cc-vacuous"]);
	expect(data.buckets["reopened"]).toEqual(["cc-reopened"]);
}, fixtureDeadlineS(120) * 1000);

test("CLEANCLOSE1 vacuous: a planted filter that matched no test is VACUOUS, never clean", async () => {
	const bead = { id: "x", status: "closed", close_reason: "export 0123456789abcdef0123456789abcdef01234567", assignee: "Author", acceptance_criteria: CLEAN_ACCEPTANCE };
	const gates = [{ gate: "min_reviewers", provider: "reviewer:VerifyX", passed: true, recorded_by: "VerifyX" }];
	// The filter matched nothing: non-zero exit without any `(fail)` line, or a zero-test summary.
	expect(mod.classifyClose(bead, gates, [{ text: "bun test -t x -> rc 1 (no tests matched)" }])).toEqual({ clean: false, clause: "vacuous" });
	expect(mod.classifyClose(bead, gates, [{ text: "(fail) it\n 0 pass\n 0 fail" }])).toEqual({ clean: false, clause: "vacuous" });
	expect(mod.classifyClose(bead, gates, [{ text: CLEAN_EVIDENCE }])).toEqual({ clean: true, clause: null });
	// Boundary: a 39-hex near-miss is not an export sha; a real 40-hex one is.
	expect(mod.namesEvidence("export 0123456789abcdef0123456789abcdef0123456")).toBe(false);
	expect(mod.namesEvidence("export 0123456789abcdef0123456789abcdef01234567")).toBe(true);
	expect(mod.declaresPlanted("- [x] [a] [build] control only, no plant declared")).toBe(false);
	expect(mod.showsPlantedFailure("(fail) only one line")).toBe(false);
	expect(mod.parseSince("2026-12-17")).toEqual({ ms: Date.parse("2026-12-17T00:00:00Z"), iso: "2026-12-17T00:00:00.000Z" });
	expect(mod.parseSince("not a date")).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("CLEANCLOSE1 verify close: recorded omp-kit verify outcomes and non-bun failure transcripts count as pinned; zero-match stays vacuous", async () => {
	const f = await fixture({ verified: true, commentPlanted: true });
	const out = await f.cli("2026-12-17");
	expect(out.rc, new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr)).toBe(0);
	const data = JSON.parse(new TextDecoder().decode(out.stdout)).data;
	expect([...data.clean_beads].sort()).toEqual(["cc-clean", "cc-commentplanted", "cc-verified"]);
	expect(data.buckets["vacuous"]).toEqual(["cc-vacuous"]);
	const gates = [{ gate: "min_reviewers", provider: "reviewer:VerifyX", passed: true, recorded_by: "VerifyX" }];
	// Real verify close shapes: 6hw4f (rc 1, expected 1), 2f67o (rc 0, expected 0), 2hvrj (summary 0 fail: found).
	const bead6 = { id: "6hw4f", status: "closed", assignee: "Author", acceptance_criteria: VERIFY_ACCEPTANCE_6HW, close_reason: VERIFY_REASON_6HW };
	expect(mod.classifyClose(bead6, gates, [])).toEqual({ clean: true, clause: null });
	const acc2f = "- [x] [b] [build] planted: a receipt naming a dead pid is refused: `python3 tests/scripts/writewatch_test.py -k identity` -> rc 0";
	const reason2f = "verified by GapGrill (family: unknown (set --family)) on export 0e7ce44e32a5379bb755926d61926be585054745 (attempt 41155b5e-f32f-4450-bb1f-d8a1d2629e4a, acceptance 21d9287127e46fe491ce68a94f1f97463fa78c28ac14967e6232fb74acd06854): [a] python3 tests/scripts/writewatch_test.py -> rc 0, expected 0; [b] python3 tests/scripts/writewatch_test.py -k identity -> rc 0, expected 0";
	expect(mod.classifyClose({ ...bead6, id: "2f67o", acceptance_criteria: acc2f, close_reason: reason2f }, gates, [])).toEqual({ clean: true, clause: null });
	const acc2h = "- [x] [a] [build] control: a published tag newer than the installed kit triggers the update; planted negative: the parent build leaves the installed version unchanged. `bun test tests/cli/autocut.test.ts -t published-uninstalled-install` -> 0 fail";
	const reason2h = "verified by FoggyTower (family: deepseek (cheaper-inference/deepseek-v4.1-flash)) on export a1f03b1a0d5815a485d9c3f9adfc1b617beb5448 (attempt af5eadcd-33ed-45c8-a1bf-99f338fc515b, acceptance 5de120fbf6638d90f721146a210c719a5218f6125a5375f06bd70cd465b00ac3): [a] bun test tests/cli/autocut.test.ts -t published-uninstalled-install -> summary 0 fail: found";
	expect(mod.classifyClose({ ...bead6, id: "2hvrj", acceptance_criteria: acc2h, close_reason: reason2h }, gates, [])).toEqual({ clean: true, clause: null });
	// Older verify closes carry no "(attempt ..., acceptance ...):" marker (ompkit-tool-catalog-second-batch-cxaw6):
	// the first "[a]" box must still be parsed, or a real verified close lands vacuous.
	const accLegacy = "- [x] [a] [build] planted: the shipped catalog parses every new row and still refuses duplicate rows. `bun test tests/cli/tools-catalog.test.ts` -> 0 fail";
	const reasonLegacy = "verified by VerifierToolcat2 (family: unknown (set --family)) on export 184c850b20fd2632edae8de93b6a8391987cfb25: [a] bun test tests/cli/tools-catalog.test.ts -> summary 0 fail: found; [b] bun test tests/cli/tools-gaps.test.ts -t gaps -> summary 0 fail: found";
	expect(mod.verifyBoxOutcomes(reasonLegacy).map(outcome => outcome.scope)).toEqual(["a", "b"]);
	expect(mod.classifyClose({ ...bead6, id: "cxaw6", acceptance_criteria: accLegacy, close_reason: reasonLegacy }, gates, [])).toEqual({ clean: true, clause: null });
	// The same legacy shape with the planted box's expectation unmet stays vacuous.
	const reasonLegacyMiss = reasonLegacy.replace("tools-catalog.test.ts -> summary 0 fail: found", "tools-catalog.test.ts -> summary 1 fail: found");
	expect(mod.classifyClose({ ...bead6, id: "cxaw6b", acceptance_criteria: accLegacy, close_reason: reasonLegacyMiss }, gates, [])).toEqual({ clean: false, clause: "vacuous" });
	// A recorded outcome that does not match the planted box's declared expectation stays vacuous.
	const mismatch = { ...bead6, close_reason: VERIFY_REASON_6HW.replace("rc 1, expected 1", "rc 0, expected 0") };
	expect(mod.classifyClose(mismatch, gates, [])).toEqual({ clean: false, clause: "vacuous" });
	// Non-bun matched-failure transcripts are recognized; a zero-match filter never is.
	expect(mod.showsPlantedFailure("FAILED tests/test_x.py::test_a - AssertionError\n=== 1 failed, 2 passed in 0.02s ===")).toBe(true);
	expect(mod.showsPlantedFailure("FAIL: test_a (t.Case.test_a)\n----------------------------------------------------------------------\nRan 2 tests in 0.010s\n\nFAILED (failures=1)")).toBe(true);
	expect(mod.showsPlantedFailure("ok 1 - a\nnot ok 2 - b\n1..2\n3 pass\n1 fail")).toBe(true);
	expect(mod.showsPlantedFailure("bun test -t nope -> rc 1 (the filter matched no test)")).toBe(false);
	expect(mod.showsPlantedFailure("(fail) it runs\n 0 pass\n 0 fail")).toBe(false);
	// Free prose with a number and "failed" is not a test summary.
	expect(mod.showsPlantedFailure("2 failed attempts earlier, final run passed")).toBe(false);
	expect(mod.showsPlantedFailure("CLOSED after 1 failed retry, then verified")).toBe(false);
}, fixtureDeadlineS(120) * 1000);

const PLANT_ABSENT_EVIDENCE = "Unhandled error between tests\nerror: Cannot find module '/tmp/w/src/clean-closes.plant-absent.ts'\n 0 pass\n 1 fail\n 1 error";
// Compact verifier summary of the same import failure: a nonzero fail count with no `(fail)` line.
const PLANT_ABSENT_COMPACT = "error: Cannot find module '/tmp/w/src/clean-closes.plant-absent.ts'\n 1 fail / 1 error";

test("CLEANCLOSE1 plant-absent: a new-module import failure at the planted parent counts as pinned; zero-match and bare rc1 stay vacuous", () => {
	expect(mod.showsPlantedFailure(PLANT_ABSENT_EVIDENCE)).toBe(true);
	expect(mod.showsPlantedFailure(PLANT_ABSENT_COMPACT)).toBe(true);
	const bead = { id: "x", status: "closed", close_reason: "export 0123456789abcdef0123456789abcdef01234567", assignee: "Author", acceptance_criteria: CLEAN_ACCEPTANCE };
	const gates = [{ gate: "min_reviewers", provider: "reviewer:VerifyX", passed: true, recorded_by: "VerifyX" }];
	expect(mod.classifyClose(bead, gates, [{ text: PLANT_ABSENT_EVIDENCE }])).toEqual({ clean: true, clause: null });
	expect(mod.classifyClose(bead, gates, [{ text: PLANT_ABSENT_COMPACT }])).toEqual({ clean: true, clause: null });
	// A zero-match filter and a bare non-zero exit stay vacuous; a different missing module is not the plant-absent path.
	expect(mod.showsPlantedFailure("error: Cannot find module '/tmp/w/src/clean-closes.plant-absent.ts'\n 0 pass\n 0 fail")).toBe(false);
	expect(mod.showsPlantedFailure("error: Cannot find module '/tmp/w/src/other.ts'\n 0 pass\n 0 fail")).toBe(false);
	expect(mod.showsPlantedFailure("error: Cannot find module '/tmp/w/src/clean-closes.plant-absent.ts'\n 0 pass")).toBe(false);
	expect(mod.showsPlantedFailure("bun test ./x.test.ts -> rc 1")).toBe(false);
}, fixtureDeadlineS(60) * 1000);

test("CLEANCLOSE1 summary: human mode prints the one-line clean X of Y closed since summary", async () => {
	const f = await fixture();
	const out = await f.human("2026-12-17");
	expect(out.rc, new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr)).toBe(0);
	const line = new TextDecoder().decode(out.stdout).trim();
	expect(line).toBe("clean 1 of 5 closed since 2026-12-17T00:00:00.000Z: 1 no-verifier, 1 unpinned, 1 vacuous, 1 reopened");
	const data = JSON.parse(new TextDecoder().decode((await f.cli("2026-12-17")).stdout)).data;
	expect(data.text).toBe(line);
}, fixtureDeadlineS(120) * 1000);

test("CLEANCLOSE1 reads the export: a stale issues.jsonl cannot inflate the count", async () => {
	const f = await fixture();
	// A checked-in JSONL with an extra clean-looking closed bead must not be read as the source.
	const stale = {
		id: "cc-stale", title: "stale jsonl clean bead", description: "", acceptance_criteria: CLEAN_ACCEPTANCE,
		status: "closed", priority: 2, issue_type: "task", created_at: STAMP, updated_at: STAMP,
		created_by: "FixtureAuthor", labels: [], dependencies: [], closed_at: STAMP,
		close_reason: "export 0123456789abcdef0123456789abcdef01234567 rc 0", assignee: "Author", comments: [],
	};
	writeFileSync(join(f.project, ".beads/issues.jsonl"), `${JSON.stringify(stale)}\n`);
	const out = await f.cli("2026-12-17");
	expect(out.rc, new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr)).toBe(0);
	const data = JSON.parse(new TextDecoder().decode(out.stdout)).data;
	expect(data.clean_beads).toEqual(["cc-clean"]);
	expect(data.clean).toBe(1);
}, fixtureDeadlineS(120) * 1000);
