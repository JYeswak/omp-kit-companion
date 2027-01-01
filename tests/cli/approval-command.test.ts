import { describe, expect, jest, mock, onTestFinished, test } from "bun:test";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as approvalBinding from "../../src/approval-binding.ts";
import { recordApproval, reviewApproveCommand } from "../../src/approval-command.ts";
import type { ApprovalRecord } from "../../src/approval-binding.ts";
import type { BeadFacts } from "../../src/approval-command.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { acceptanceDigest, doneBinding } from "../../src/self-replay-receipt.ts";
import { beginVerifyAttempt, finalizeVerifyAttempt, resolveVerifyStateRoot, type VerifyReplayBoxEvidence } from "../../src/verify-ledger.ts";
import { parseBoxes } from "../../src/verify.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { cliPath, repoRoot } from "./private-index-land.helpers.ts";

// AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49): `review approve` is the trust boundary's write half, so every test
// here is about what it refuses. The change identity comes from a real temporary git repository (the same git facts the
// close gate recomputes); only the bead read is injected, because a tracker is not the property under test. Each case
// uses a temp HOME so the approval record lands in an isolated state dir. Git spawns dominate; this bounds the fixture,
// not a product latency contract.

jest.setTimeout(120_000);

const { approvalFindings, approvalPath, changeIdentity, classifyChangePaths, closeGate, nonAuthorReplayRoute, readApproval, readApprovalForExport, writeApproval } = approvalBinding;
const BEAD = "ompkit-fixture1";
const BOXES = "- [ ] [a] [build] the parser keeps a value: `bun test tests/a.test.ts` -> rc 0\n- [ ] [b] [build] planted: the parser rejects a bad value: `bun test tests/b.test.ts` -> rc 1\n";

const git = (repo: string, args: string[]): string => {
	const result = runSync(["git", "-C", repo, ...args], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20 });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} -> ${result.rc}: ${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout);
};

/** A tracker fixture: the bead the reviewer is approving, read by the injected reader instead of `br`. */
const beadOf = (assignee: string | null): (() => Promise<BeadFacts>) => async () => ({ assignee, acceptance: BOXES });

function fixture(sourceAlongsideTests?: string): { repo: string; env: Record<string, string>; srcOnly: string; touchesTests: string } {
	const root = ownedTmp("approval-command-test").path;
	const repo = join(root, "repo");
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(join(repo, "tests"), { recursive: true });
	git(repo, ["init", "-q", "-b", "main"]);
	git(repo, ["config", "user.email", "fixture@example.test"]);
	git(repo, ["config", "user.name", "Fixture"]);
	writeFileSync(join(repo, "src", "one.ts"), "export const one = 1;\n");
	writeFileSync(join(repo, "tests", "a.test.ts"), 'import { test } from "bun:test";\ntest("a", () => {});\n');
	writeFileSync(join(repo, "tests", "b.test.ts"), 'import { test } from "bun:test";\ntest("b", () => {});\n');
	git(repo, ["add", "-A"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "base"]);
	writeFileSync(join(repo, "src", "two.ts"), "export const two = 2;\n");
	git(repo, ["add", "-A"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "Bead: ompkit-fixture1 two"]);
	const srcOnly = git(repo, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(repo, "tests", "two.test.ts"), "// fixture\n");
	if (sourceAlongsideTests !== undefined) {
		writeFileSync(join(repo, "src", sourceAlongsideTests), "export const enabled = true;\n");
	}
	git(repo, ["add", "-A"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "tests change"]);
	const touchesTests = git(repo, ["rev-parse", "HEAD"]).trim();
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	return { repo, env: { HOME: home }, srcOnly, touchesTests };
}

test("admission_source_classification keeps gate approval scoped to the admission modules", () => {
	for (const path of ["src/heavy.ts", "src/kitlib/load.ts", "src/service-run.ts", "src/bead-pipeline.ts"]) {
		expect(classifyChangePaths([path]), path).toEqual(["gate"]);
	}
	for (const path of ["src/kitlib/run.ts", "src/heavy-report.ts", "src/heavy.ts.map", "src/nested/service-run.ts"]) {
		expect(classifyChangePaths([path]), path).toEqual([]);
	}
});

test("test_only_approval_refused_for_gate_source while explicit test,gate approval records", async () => {
	const plantedPath = process.env.APPROVAL_BINDING_MODULE;
	if (plantedPath !== undefined) {
		// plant-parent.sh selects the classifier at runtime; keep the current Git identity and error handling.
		const planted: Pick<typeof approvalBinding, "classifyChangePaths"> = await import(plantedPath);
		const current = { ...approvalBinding };
		mock.module("../../src/approval-binding.ts", () => ({
			...current,
			changeIdentity: (...args: Parameters<typeof current.changeIdentity>) => {
				const identity = current.changeIdentity(...args);
				if (identity !== null) identity.classes = planted.classifyChangePaths(identity.paths);
				return identity;
			},
		}));
		onTestFinished(() => mock.module("../../src/approval-binding.ts", () => current));
	}

	const f = fixture("heavy.ts");
	const flags = new Map<string, string | true>([
		["--export", f.touchesTests], ["--project", f.repo], ["--actor", "Reviewer"], ["--approve-classes", "test"],
	]);
	const request = { argument: BEAD, json: true, flags };
	const deps = { env: f.env, readBead: beadOf("Author Seat") };

	const refused = await reviewApproveCommand(request, deps);
	expect(refused.code).toBe(2);
	expect(refused.errors?.[0]?.code).toBe("GATE_APPROVAL_REQUIRED");
	expect(refused.errors?.[0]?.remediation).toContain("--approve-classes test,gate");
	expect(readApproval(f.env, BEAD)).toBeNull();

	flags.set("--approve-classes", "test,gate");
	const approved = await reviewApproveCommand(request, deps);
	expect(approved.code).toBe(0);
	expect(readApproval(f.env, BEAD)).toMatchObject({
		export: f.touchesTests,
		approved_classes: ["test", "gate"],
	});
});

describe("MAINMOVES approval carry", () => {
	// A 12-line file whose hunk sits below the first three lines, so a main commit that
	// adds lines above it moves the hunk offset but leaves hunk text and context identical.
	function carryFixture(): { repo: string; env: Record<string, string>; base: string; reviewed: string; rebased: string; oneChar: string; gateReviewed: string; gateRebased: string } {
		const root = ownedTmp("approval-carry").path;
		const repo = join(root, "repo");
		mkdirSync(join(repo, "src"), { recursive: true });
		mkdirSync(join(repo, "tests"), { recursive: true });
		git(repo, ["init", "-q", "-b", "main"]);
		git(repo, ["config", "user.email", "fixture@example.test"]);
		git(repo, ["config", "user.name", "Fixture"]);
		writeFileSync(join(repo, "src", "app.ts"), Array.from({ length: 12 }, (_, i) => `export const line${i} = ${i};`).join("\n") + "\n");
		writeFileSync(join(repo, "tests", "a.test.ts"), 'import { test } from "bun:test";\ntest("a", () => {});\n');
		writeFileSync(join(repo, "tests", "b.test.ts"), 'import { test } from "bun:test";\ntest("b", () => {});\n');
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "base [test]"]);
		const base = git(repo, ["rev-parse", "HEAD"]).trim();
		// The reviewed change: a one-line edit low in the file, plus a matching test.
		writeFileSync(join(repo, "src", "app.ts"), Array.from({ length: 12 }, (_, i) => `export const line${i} = ${i === 9 ? "nine" : i};`).join("\n") + "\n");
		writeFileSync(join(repo, "tests", "app.test.ts"), "// reviewed test\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "Bead: ompkit-fixture1 change line9 [test]"]);
		const reviewed = git(repo, ["rev-parse", "HEAD"]).trim();
		// Main moves: three lines land above the hunk in the same file.
		git(repo, ["checkout", "-q", "-b", "main2", base]);
		writeFileSync(join(repo, "src", "app.ts"), "export const above1 = 1;\nexport const above2 = 2;\nexport const above3 = 3;\n" + Array.from({ length: 12 }, (_, i) => `export const line${i} = ${i};`).join("\n") + "\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "main adds lines above [test]"]);
		// The same reviewed edit, re-applied on the moved main: offsets shift, hunk and context do not.
		mkdirSync(join(repo, "tests"), { recursive: true });
		writeFileSync(join(repo, "src", "app.ts"), "export const above1 = 1;\nexport const above2 = 2;\nexport const above3 = 3;\n" + Array.from({ length: 12 }, (_, i) => `export const line${i} = ${i === 9 ? "nine" : i};`).join("\n") + "\n");
		writeFileSync(join(repo, "tests", "app.test.ts"), "// reviewed test\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "Bead: ompkit-fixture1 change line9 [test]"]);
		const rebased = git(repo, ["rev-parse", "HEAD"]).trim();
		// One character changed in the patch itself: the hunk no longer matches.
		writeFileSync(join(repo, "src", "app.ts"), "export const above1 = 1;\nexport const above2 = 2;\nexport const above3 = 3;\n" + Array.from({ length: 12 }, (_, i) => `export const line${i} = ${i === 9 ? "NINE" : i};`).join("\n") + "\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "one character [test]"]);
		const oneChar = git(repo, ["rev-parse", "HEAD"]).trim();
		// A gate-class reviewed change: an edit low in an existing gate file, so the hunk
		// carries context lines and a moved main changes the raw diff but not the patch-id.
		git(repo, ["checkout", "-q", "-b", "gate", base]);
		writeFileSync(join(repo, "src", "approval-binding.ts"), Array.from({ length: 12 }, (_, i) => `export const gate${i} = ${i};`).join("\n") + "\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "gate fixture base [test]"]);
		writeFileSync(join(repo, "src", "approval-binding.ts"), Array.from({ length: 12 }, (_, i) => `export const gate${i} = ${i === 9 ? "nine" : i};`).join("\n") + "\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "Bead: ompkit-fixture1 gate change [test]"]);
		const gateReviewed = git(repo, ["rev-parse", "HEAD"]).trim();
		git(repo, ["checkout", "-q", "-b", "gate2", "main2"]);
		writeFileSync(join(repo, "src", "approval-binding.ts"), "export const above1 = 1;\nexport const above2 = 2;\nexport const above3 = 3;\n" + Array.from({ length: 12 }, (_, i) => `export const gate${i} = ${i};`).join("\n") + "\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "main adds lines above gate [test]"]);
		writeFileSync(join(repo, "src", "approval-binding.ts"), "export const above1 = 1;\nexport const above2 = 2;\nexport const above3 = 3;\n" + Array.from({ length: 12 }, (_, i) => `export const gate${i} = ${i === 9 ? "nine" : i};`).join("\n") + "\n");
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-q", "-m", "Bead: ompkit-fixture1 gate change [test]"]);
		const gateRebased = git(repo, ["rev-parse", "HEAD"]).trim();
		const home = join(root, "home");
		mkdirSync(home, { recursive: true });
		return { repo, env: { HOME: home }, base, reviewed, rebased, oneChar, gateReviewed, gateRebased };
	}

	const identityOf = (repo: string, sha: string, env: Record<string, string>) => {
		const identity = changeIdentity(repo, sha, { ...process.env, ...env } as Record<string, string>);
		if (identity === null) throw new Error(`identity unreadable for ${sha}`);
		return identity;
	};
	const codes = (repo: string, env: Record<string, string>, sha: string, classes: readonly string[] = ["test"]) => {
		const identity = identityOf(repo, sha, env);
		const record = readApproval(env, BEAD);
		if (record === null) throw new Error("no approval record recorded");
		return approvalFindings({ bead: BEAD, assignee: "Author Seat", actor: "Reviewer", boxes: parseBoxes(BOXES), record, identity }).map(f => f.code);
	};

	test("MAINMOVES approval control: an offset-shifted rebase of an ordinary product-plus-test patch carries", async () => {
		const f = carryFixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.reviewed, project: f.repo, actor: "Reviewer", approveClasses: ["test"] },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		const record = readApproval(f.env, BEAD);
		expect(record?.patch_id).toMatch(/^[0-9a-f]{40,64}$/);
		const reviewedIdentity = identityOf(f.repo, f.reviewed, f.env);
		const rebasedIdentity = identityOf(f.repo, f.rebased, f.env);
		// The raw diff differs (index and hunk offset) and the trees differ; the patch-id does not.
		expect(rebasedIdentity.tree).not.toBe(reviewedIdentity.tree);
		expect(rebasedIdentity.patch_sha256).not.toBe(reviewedIdentity.patch_sha256);
		expect(rebasedIdentity.patch_id).toBe(reviewedIdentity.patch_id);
		expect(codes(f.repo, f.env, f.rebased)).toEqual([]);
	});

	test("MAINMOVES approval changed-hunk: a one-character change to the patch refuses", async () => {
		const f = carryFixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.reviewed, project: f.repo, actor: "Reviewer", approveClasses: ["test"] },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		expect(codes(f.repo, f.env, f.oneChar)).toContain("APPROVAL_BINDS_OTHER_DIFF");
	});

	test("MAINMOVES approval protected: a gate-class change carries only over an offset shift, not a changed hunk", async () => {
		const f = carryFixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.gateReviewed, project: f.repo, actor: "Reviewer", approveClasses: ["gate"] },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		const gateIdentity = identityOf(f.repo, f.gateReviewed, f.env);
		const gateRebased = identityOf(f.repo, f.gateRebased, f.env);
		expect(gateIdentity.classes).toContain("gate");
		expect(gateRebased.patch_id).toBe(gateIdentity.patch_id);
		expect(codes(f.repo, f.env, f.gateRebased, ["gate"])).toEqual([]);
		// A changed test in the same patch does not carry: the patch-id of a test-changing
		// successor differs from the approved one, so the gate refuses it.
		const testIdentity = identityOf(f.repo, f.reviewed, f.env);
		expect(testIdentity.patch_id).not.toBe(gateIdentity.patch_id);
	});

	test("MAINMOVES approval changed-base: an old schema-1 record without patch_id falls back to the reviewed commit", async () => {
		const f = carryFixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.reviewed, project: f.repo, actor: "Reviewer", approveClasses: ["test"] },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		const record = readApproval(f.env, BEAD);
		if (record === null) throw new Error("no approval record");
		// Strip patch_id as a pre-APPROVALCARRY-PATCHID writer would have left it.
		writeApproval(f.env, { ...record, patch_id: undefined });
		const legacy = readApproval(f.env, BEAD);
		expect(legacy?.patch_id).toBeUndefined();
		expect(legacy?.bead).toBe(BEAD);
		const rebasedIdentity = identityOf(f.repo, f.rebased, f.env);
		const reviewedIdentity = identityOf(f.repo, f.reviewed, f.env);
		expect(approvalFindings({ bead: BEAD, assignee: "Author Seat", actor: "Reviewer", boxes: parseBoxes(BOXES), record: legacy, identity: rebasedIdentity, recordPatchId: reviewedIdentity.patch_id })).toEqual([]);
		// Without the recomputed patch-id (reviewed commit unreadable) the tree/raw checks refuse.
		expect(approvalFindings({ bead: BEAD, assignee: "Author Seat", actor: "Reviewer", boxes: parseBoxes(BOXES), record: legacy, identity: rebasedIdentity }).map(f => f.code)).toContain("APPROVAL_BINDS_OTHER_DIFF");
	});

	test("MAINMOVES approval protected: the approval root honors XDG_STATE_HOME over HOME", async () => {
		const f = carryFixture();
		const xdg = join(ownedTmp("approval-xdg").path, "state");
		const xdgEnv = { HOME: f.env.HOME, XDG_STATE_HOME: xdg };
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.reviewed, project: f.repo, actor: "Reviewer", approveClasses: ["test"] },
			{ env: xdgEnv, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		expect(readApproval(xdgEnv, BEAD)?.patch_id).toMatch(/^[0-9a-f]{40,64}$/);
		// The record landed under the XDG root only; HOME's state root stays empty for this bead.
		expect(readApproval(f.env, BEAD)).toBeNull();
	});

	test("MAINMOVES approval witness: the module under test carries a trivial rebase of the gate module", async () => {
		const f = carryFixture();
		const plantedPath = process.env.MAINMOVES_APPROVAL_MODULE;
		if (plantedPath !== undefined) {
			// Planted negative: plant-parent.sh hands the parent's copy of src/approval-binding.ts
			// here (runtime-selected, so a static import cannot work). The parent module has no
			// patch-id carry, so the offset-shifted gate rebase must refuse, not admit.
			const planted = await import(plantedPath) as typeof approvalBinding;
			const reviewedIdentity = planted.changeIdentity(f.repo, f.gateReviewed, { ...process.env, ...f.env } as Record<string, string>);
			if (reviewedIdentity === null) throw new Error("gate identity unreadable");
			const record: ApprovalRecord = {
				schema: 1, bead: BEAD, export: reviewedIdentity.commit, tree: reviewedIdentity.tree,
				patch_sha256: reviewedIdentity.patch_sha256, acceptance_sha256: acceptanceDigest(parseBoxes(BOXES)),
				approved_classes: ["gate"], reviewer: "Reviewer", time: "2026-12-21T00:00:00.000Z",
			};
			writeApproval(f.env, record);
			const rebasedIdentity = planted.changeIdentity(f.repo, f.gateRebased, { ...process.env, ...f.env } as Record<string, string>);
			if (rebasedIdentity === null) throw new Error("rebased gate identity unreadable");
			const codesFound = planted.approvalFindings({ bead: BEAD, assignee: "Author Seat", actor: "Reviewer", boxes: parseBoxes(BOXES), record: readApproval(f.env, BEAD)!, identity: rebasedIdentity }).map(finding => finding.code);
			// The witness is the same assertion as the positive path: carry. The parent
			// module has no patch-id carry, so this expects an empty list and fails there.
			expect(codesFound).toEqual([]);
			return;
		}
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.gateReviewed, project: f.repo, actor: "Reviewer", approveClasses: ["gate"] },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		expect(codes(f.repo, f.env, f.gateRebased, ["gate"])).toEqual([]);
	});

});

describe("AUTHORVERIFY1 review approve", () => {
	test("AUTHORVERIFY1 an author's own seat is refused as the reviewer", async () => {
		const f = fixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.srcOnly, project: f.repo, actor: " author seat ", approveClasses: null },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("APPROVAL_BY_AUTHOR");
		expect(outcome.error.remediation).toContain(`omp-kit review approve ${BEAD} --export ${f.srcOnly}`);
		expect(readApproval(f.env, BEAD)).toBeNull();
	});

	test("AUTHORVERIFY1 a tests/ change is refused without --approve-classes test", async () => {
		const f = fixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.touchesTests, project: f.repo, actor: "Reviewer", approveClasses: null },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("GATE_APPROVAL_REQUIRED");
		expect(outcome.error.message).toContain("test");
		expect(outcome.error.message).toContain("--approve-classes names [no classes]");
		expect(readApproval(f.env, BEAD)).toBeNull();
	});

	test("BOXEXISTS1 planted: missing test file and empty filter refused at review approve", async () => {
		const f = fixture();
		const bad = "- [ ] [a] [build] planted: missing test file and empty filter are refused: `bun test tests/cli/ghost.test.ts -t ''` -> rc 0\n";
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.touchesTests, project: f.repo, actor: "Reviewer", approveClasses: ["test"] },
			{ env: f.env, readBead: async () => ({ assignee: "Author Seat", acceptance: bad }) },
		);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("BOX_EXISTENCE_REFUSED");
		expect(outcome.error.message).toContain(BEAD);
		expect(outcome.error.message).toContain("box [a]");
		expect(outcome.error.message).toContain("tests/cli/ghost.test.ts");
		expect(outcome.error.message).toContain("tests/two.test.ts");
		expect(outcome.error.message).toContain("empty -t filter");
		expect(readApproval(f.env, BEAD)).toBeNull();
	});

	test("AUTHORVERIFY1 the same tests/ change is approved once --approve-classes test names it", async () => {
		const f = fixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.touchesTests, project: f.repo, actor: "Reviewer", approveClasses: ["test"] },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		const record = readApproval(f.env, BEAD);
		expect(record).not.toBeNull();
		expect(record?.approved_classes).toEqual(["test"]);
		expect(record?.export).toBe(f.touchesTests);
		expect(record?.reviewer).toBe("Reviewer");
		expect(record?.acceptance_sha256).toBe(acceptanceDigest(parseBoxes(BOXES)));
	});

	test("AUTHORVERIFY1 a src-only change needs no classes and records none", async () => {
		const f = fixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.srcOnly, project: f.repo, actor: "Reviewer", approveClasses: null },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(true);
		const record = readApproval(f.env, BEAD);
		expect(record?.approved_classes).toEqual([]);
		expect(record?.patch_sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(record?.acceptance_sha256).toBe(acceptanceDigest(parseBoxes(BOXES)));
	});

	test("AUTHORVERIFY1 a class the commit does not touch is refused rather than recorded", async () => {
		const f = fixture();
		const outcome = await recordApproval(
			{ bead: BEAD, export: f.srcOnly, project: f.repo, actor: "Reviewer", approveClasses: ["test"] },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.error.code).toBe("GATE_APPROVAL_REQUIRED");
		expect(outcome.error.message).toContain("never over-claims");
		expect(readApproval(f.env, BEAD)).toBeNull();
	});

	test("AUTHORVERIFY1 an unreadable export binds no diff and an unreadable bead refuses", async () => {
		const f = fixture();
		const unreadable = await recordApproval(
			{ bead: BEAD, export: "0".repeat(40), project: f.repo, actor: "Reviewer", approveClasses: null },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);
		expect(unreadable.ok).toBe(false);
		if (!unreadable.ok) expect(unreadable.error.code).toBe("APPROVAL_BINDS_OTHER_DIFF");
		const missing = await recordApproval(
			{ bead: BEAD, export: f.srcOnly, project: f.repo, actor: "Reviewer", approveClasses: null },
			{ env: f.env, readBead: async () => null },
		);
		expect(missing.ok).toBe(false);
		if (!missing.ok) expect(missing.error.code).toBe("APPROVAL_BEAD_UNREADABLE");
	});

	test("APPROVEBIG1 refuses a readable commit whose parent tree is missing", async () => {
		const f = fixture();
		const parentTree = git(f.repo, ["rev-parse", `${f.srcOnly}^^{tree}`]).trim();
		unlinkSync(join(f.repo, ".git", "objects", parentTree.slice(0, 2), parentTree.slice(2)));
		const flags = new Map<string, string | true>([["--export", f.srcOnly], ["--project", f.repo], ["--actor", "Reviewer"]]);
		const result = await reviewApproveCommand({ argument: BEAD, json: true, flags }, { env: f.env, readBead: beadOf("Author Seat") });
		expect(result.code).toBe(2);
		expect(result.errors?.[0]).toMatchObject({ code: "APPROVAL_BINDS_OTHER_DIFF" });
		expect(result.errors?.[0]?.message).toContain("Cannot list changed paths");
		expect(result.errors?.[0]?.message).toContain(parentTree);
		expect(result.errors?.[0]?.remediation).toContain("Git");
		expect(readApproval(f.env, BEAD)).toBeNull();
	}, fixtureDeadlineS(30) * 1_000);

	test("AUTHORVERIFY1 text mode prints the --approved-diff value and JSON mode stays data-only", async () => {
		const f = fixture();
		const flags = new Map<string, string | true>([["--export", f.srcOnly], ["--project", f.repo], ["--actor", "Reviewer"]]);
		const text = await reviewApproveCommand({ argument: BEAD, json: false, flags }, { env: f.env, readBead: beadOf("Author Seat") });
		expect(text.code).toBe(0);
		expect(String(text.data.text)).toContain(`--approved-diff ${String(text.data.patch_sha256)}`);
		const json = await reviewApproveCommand({ argument: BEAD, json: true, flags }, { env: f.env, readBead: beadOf("Author Seat") });
		expect(json.code).toBe(0);
		expect(json.data.text).toBeUndefined();
		expect(json.data.approved_classes).toEqual([]);
	});

describe("APPROVALPERCOMMIT1 one file per approved export", () => {
	const trackerOf = (repo: string): string => join(repo, ".beads", "beads.db");

	const evidenceFor = (acceptance: string): VerifyReplayBoxEvidence[] => parseBoxes(acceptance)
		.filter(box => box.letter !== "v" && box.phase !== "live" && box.phase !== "after")
		.map(box => ({ index: box.index, letter: box.letter, rc: 0, pass: true, output_sha256: "a".repeat(64) }));

	async function boundPassReplay(env: Record<string, string>, repo: string, bead: string, sha: string): Promise<void> {
		const stateRoot = resolveVerifyStateRoot(env);
		if (stateRoot === null) throw new Error("boundPassReplay: no usable state root");
		const tracker = trackerOf(repo);
		const model = { status: "UNKNOWN" as const, reason: "fixture" };
		const begun = await beginVerifyAttempt(stateRoot, {
			tracker, bead, export_requested: sha, export_commit: sha, bead_created_at: null,
			author: { status: "UNKNOWN" as const, reason: "fixture", operation_id: null, actor: null, incarnation: null, captured_at: null, intent_sha256: null, attribution: model },
			verifier: { actor: "Verifier", attribution: model },
		});
		if (begun.status !== "RECORDED") throw new Error(`boundPassReplay begin: ${begun.reason}`);
		const done = await finalizeVerifyAttempt(begun.attempt, {
			result_code: "CLOSED", outcome: "PASS", reason: "fixture", replayed: true,
			export_commit: sha, acceptance_sha256: acceptanceDigest(parseBoxes(BOXES)), boxes: evidenceFor(BOXES),
		});
		if (done.status !== "FINALIZED" && done.status !== "ALREADY_FINALIZED") throw new Error(`boundPassReplay finalize: ${"reason" in done ? done.reason : done.status}`);
	}

	const approve = (f: { repo: string; env: Record<string, string> }, sha: string, approveClasses: string[] | null) =>
		recordApproval(
			{ bead: BEAD, export: sha, project: f.repo, actor: "Reviewer", approveClasses },
			{ env: f.env, readBead: beadOf("Author Seat") },
		);

	test("two approvals on one bead stay valid side by side", async () => {
		const f = fixture();
		expect((await approve(f, f.srcOnly, null)).ok).toBe(true);
		expect((await approve(f, f.touchesTests, ["test"])).ok).toBe(true);
		expect(readApprovalForExport(f.env, BEAD, f.srcOnly)?.export).toBe(f.srcOnly);
		expect(readApprovalForExport(f.env, BEAD, f.touchesTests)?.export).toBe(f.touchesTests);
		expect(readApproval(f.env, BEAD)?.export).toBe(f.touchesTests);
		expect(closeGate({ bead: BEAD, assignee: "Author Seat", boxes: parseBoxes(BOXES), repo: f.repo, export: f.srcOnly, env: f.env })).toBeNull();
		expect(closeGate({ bead: BEAD, assignee: "Author Seat", boxes: parseBoxes(BOXES), repo: f.repo, export: f.touchesTests, env: f.env })).toBeNull();
	});

	test("an approval for one export never counts for another", async () => {
		const f = fixture();
		expect((await approve(f, f.srcOnly, null)).ok).toBe(true);
		const identity = changeIdentity(f.repo, f.touchesTests, f.env);
		if (identity === null) throw new Error("no identity for the unapproved export");
		const routed = readApproval(f.env, BEAD, f.touchesTests);
		const findings = approvalFindings({ bead: BEAD, assignee: "Author Seat", actor: null, boxes: parseBoxes(BOXES), record: routed, identity });
		expect(findings.map(finding => finding.code)).toContain("APPROVAL_BINDS_OTHER_DIFF");
		unlinkSync(approvalPath(f.env, BEAD)!);
		expect(readApproval(f.env, BEAD, f.touchesTests)).toBeNull();
		const route = nonAuthorReplayRoute({
			env: f.env, repo: f.repo, tracker: trackerOf(f.repo), bead: BEAD, assignee: "Author Seat",
			boxes: parseBoxes(BOXES), done: doneBinding(`DONE ${trackerOf(f.repo)}@${f.touchesTests}`), trackerFlag: "", why: "fixture refusal",
		});
		expect(route.ok).toBe(false);
	});

	test("acceptance edits still refuse", async () => {
		const f = fixture();
		expect((await approve(f, f.srcOnly, null)).ok).toBe(true);
		const edited = parseBoxes(`${BOXES}- [ ] [c] [build] the parser keeps another value: \`bun test tests/c.test.ts\` -> rc 0\n`);
		const identity = changeIdentity(f.repo, f.srcOnly, f.env);
		if (identity === null) throw new Error("no identity for the approved export");
		const findings = approvalFindings({ bead: BEAD, assignee: "Author Seat", actor: null, boxes: edited, record: readApproval(f.env, BEAD, f.srcOnly), identity });
		expect(findings.map(finding => finding.code)).toContain("ACCEPTANCE_CHANGED_SINCE_APPROVAL");
		expect(readApproval(f.env, BEAD)?.export).toBe(f.srcOnly);
	});

	test("DONE names the older approved export", async () => {
		const f = fixture();
		expect((await approve(f, f.srcOnly, null)).ok).toBe(true);
		expect((await approve(f, f.touchesTests, ["test"])).ok).toBe(true);
		await boundPassReplay(f.env, f.repo, BEAD, f.srcOnly);
		const route = nonAuthorReplayRoute({
			env: f.env, repo: f.repo, tracker: trackerOf(f.repo), bead: BEAD, assignee: "Author Seat",
			boxes: parseBoxes(BOXES), done: doneBinding(`DONE ${trackerOf(f.repo)}@${f.srcOnly}`), trackerFlag: "", why: "fixture refusal",
		});
		expect(route.ok).toBe(true);
	});

	test("DONE names an export with no approval", async () => {
		const f = fixture();
		writeFileSync(join(f.repo, "src", "three.ts"), "export const three = 3;\n");
		git(f.repo, ["add", "-A"]);
		git(f.repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "third"]);
		const third = git(f.repo, ["rev-parse", "HEAD"]).trim();
		expect((await approve(f, f.srcOnly, null)).ok).toBe(true);
		await boundPassReplay(f.env, f.repo, BEAD, f.srcOnly);
		const route = nonAuthorReplayRoute({
			env: f.env, repo: f.repo, tracker: trackerOf(f.repo), bead: BEAD, assignee: "Author Seat",
			boxes: parseBoxes(BOXES), done: doneBinding(`DONE ${trackerOf(f.repo)}@${third}`), trackerFlag: "", why: "fixture refusal",
		});
		expect(route.ok).toBe(false);
	});
});

	test("the CLI parser admits the `review approve <bead>` positional before the recorded-approval gate", () => {
		const result = runFixture(["bun", cliPath, "review", "approve", BEAD, "--export", "bad", "--json"], {
			cwd: repoRoot, env: { ...process.env, XDG_STATE_HOME: join(ownedTmp("approval-cli-parse").path, "state") }, floor_s: 30,
		});
		const body = JSON.parse(new TextDecoder().decode(result.stdout)) as { errors?: { code: string }[] };
		expect(result.rc, JSON.stringify(body.errors)).toBe(2);
		expect(body.errors?.[0]?.code).toBe("APPROVAL_INPUT_REQUIRED");
	});
});
