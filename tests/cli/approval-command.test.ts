import { describe, expect, jest, mock, onTestFinished, test } from "bun:test";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as approvalBinding from "../../src/approval-binding.ts";
import { recordApproval, reviewApproveCommand } from "../../src/approval-command.ts";
import type { BeadFacts } from "../../src/approval-command.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import { parseBoxes } from "../../src/verify.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { cliPath, repoRoot } from "./private-index-land.helpers.ts";

// AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49): `review approve` is the trust boundary's write half, so every test
// here is about what it refuses. The change identity comes from a real temporary git repository (the same git facts the
// close gate recomputes); only the bead read is injected, because a tracker is not the property under test. Each case
// uses a temp HOME so the approval record lands in an isolated state dir. Git spawns dominate; this bounds the fixture,
// not a product latency contract.

jest.setTimeout(120_000);

const { classifyChangePaths, readApproval } = approvalBinding;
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

	test("the CLI parser admits the `review approve <bead>` positional before the recorded-approval gate", () => {
		const result = runFixture(["bun", cliPath, "review", "approve", BEAD, "--export", "bad", "--json"], {
			cwd: repoRoot, env: { ...process.env, XDG_STATE_HOME: join(ownedTmp("approval-cli-parse").path, "state") }, floor_s: 30,
		});
		const body = JSON.parse(new TextDecoder().decode(result.stdout)) as { errors?: { code: string }[] };
		expect(result.rc, JSON.stringify(body.errors)).toBe(2);
		expect(body.errors?.[0]?.code).toBe("APPROVAL_INPUT_REQUIRED");
	});
});
