import { describe, expect, jest, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import type { ApprovalRecord, ChangeClass, ChangeIdentity } from "../../src/approval-binding.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { parseBoxes } from "../../src/verify.ts";
import { closeAfterLand } from "../../src/land-close.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49): the reviewer's approval binds the acceptance digest and the change
// identity, so verify can admit an author-run close; a box edited after approval, a record by the assignee, a different
// diff and an uncovered test/gate/authority change each refuse the close. Every test is fixture-only: a temp git repo,
// a temp HOME for the per-seat state dir, and no tracker or network. Git spawns dominate: bounds the fixture, not a product latency contract.
jest.setTimeout(120_000);
// PLANTHELPER1: the whole binding module is reached through the plant-parent seam, so the planted box runs these
// assertions against the parent, where the module does not exist (AUTHORVERIFY_APPROVAL_MODULE points nowhere).
const approval = (await import(process.env.AUTHORVERIFY_APPROVAL_MODULE ?? "../../src/approval-binding.ts")) as typeof import("../../src/approval-binding.ts");
const { approvalFindings, approvalPath, changeIdentity, classifyChangePaths, readApproval, writeApproval } = approval;

const git = (repo: string, args: string[]): string => {
	const result = runSync(["git", "-C", repo, ...args], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20 });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} -> ${result.rc}: ${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout);
};

function fixture(): { repo: string; env: Record<string, string>; srcOnly: string; touchesTests: string; touchesGate: string } {
	const root = ownedTmp("author-verify").path;
	const repo = join(root, "repo");
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(join(repo, "tests"), { recursive: true });
	mkdirSync(join(repo, "scripts"), { recursive: true });
	git(repo, ["init", "-q", "-b", "main"]);
	git(repo, ["config", "user.email", "fixture@example.test"]);
	git(repo, ["config", "user.name", "Fixture"]);
	writeFileSync(join(repo, "src", "one.ts"), "export const one = 1;\n");
	git(repo, ["add", "-A"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "base"]);
	writeFileSync(join(repo, "src", "two.ts"), "export const two = 2;\n");
	git(repo, ["add", "-A"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "Bead: ompkit-fixture1"]);
	const srcOnly = git(repo, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(repo, "tests", "two.test.ts"), "// fixture\n");
	git(repo, ["add", "-A"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "tests change"]);
	const touchesTests = git(repo, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(repo, "scripts", "check-gate.sh"), "#!/bin/sh\nexit 0\n");
	git(repo, ["add", "-A"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "gate change"]);
	const touchesGate = git(repo, ["rev-parse", "HEAD"]).trim();
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	return { repo, env: { HOME: home }, srcOnly, touchesTests, touchesGate };
}

const BOXES = "- [ ] [a] [build] the parser keeps a value: `bun test tests/a.test.ts` -> rc 0\n- [ ] [b] [build] planted: the parser rejects a bad value: `bun test tests/b.test.ts` -> rc 1\n";

function recordFor(bead: string, identity: ChangeIdentity, digest: string, reviewer = "Reviewer", classes: readonly ChangeClass[] = identity.classes): ApprovalRecord {
	return {
		schema: 1, bead, export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256,
		acceptance_sha256: digest, approved_classes: [...classes], reviewer, time: "2026-12-18T22:00:00.000Z",
	};
}

describe("AUTHORVERIFY1 acceptance binding", () => {
	test("AUTHORVERIFY1 [a] a box edited after approval refuses ACCEPTANCE_CHANGED_SINCE_APPROVAL", async () => {
		const f = fixture();
		const identity = changeIdentity(f.repo, f.srcOnly, { ...process.env, ...f.env } as Record<string, string>);
		if (identity === null) throw new Error("fixture identity unreadable");
		const boxes = parseBoxes(BOXES);
		const digest = acceptanceDigest(boxes);
		writeApproval(f.env, recordFor("ompkit-fixture1", identity, digest));
		expect(approvalFindings({ bead: "ompkit-fixture1", assignee: "Author", actor: "Author", boxes, record: readApproval(f.env, "ompkit-fixture1"), identity })).toEqual([]);
		// TEALPUMA proof 1: ticking a checkbox (evidence of the same box) never changes the digest; only an edit does.
		const ticked = parseBoxes(BOXES.replace("- [ ] [a]", "- [x] [a]"));
		expect(acceptanceDigest(ticked)).toBe(digest);
		expect(approvalFindings({ bead: "ompkit-fixture1", assignee: "Author", actor: "Author", boxes: ticked, record: readApproval(f.env, "ompkit-fixture1"), identity })).toEqual([]);
		const edited = parseBoxes(`${BOXES}- [ ] [c] [build] new work: \`bun test tests/c.test.ts\` -> rc 0\n`);
		const codes = approvalFindings({ bead: "ompkit-fixture1", assignee: "Author", actor: "Author", boxes: edited, record: readApproval(f.env, "ompkit-fixture1"), identity }).map(finding => finding.code);
		expect(codes).toEqual(["ACCEPTANCE_CHANGED_SINCE_APPROVAL"]);
	});

	test("AUTHORVERIFY1 [b] an author-minted record and a record for another diff are refused", async () => {
		const f = fixture();
		const identity = changeIdentity(f.repo, f.srcOnly, { ...process.env, ...f.env } as Record<string, string>);
		if (identity === null) throw new Error("fixture identity unreadable");
		const boxes = parseBoxes(BOXES);
		const digest = acceptanceDigest(boxes);
		// An "approval" naming the assignee as its reviewer, as an author minting one would.
		writeApproval(f.env, recordFor("ompkit-fixture1", identity, digest, "Author"));
		const byAuthor = approvalFindings({ bead: "ompkit-fixture1", assignee: "Author", actor: "Author", boxes, record: readApproval(f.env, "ompkit-fixture1"), identity }).map(finding => finding.code);
		expect(byAuthor).toContain("APPROVAL_BY_AUTHOR");
		// A record for a different change is not transferable.
		writeApproval(f.env, recordFor("ompkit-fixture1", identity, digest));
		const otherIdentity = changeIdentity(f.repo, f.touchesGate, { ...process.env, ...f.env } as Record<string, string>);
		if (otherIdentity === null) throw new Error("fixture identity unreadable");
		const other = approvalFindings({ bead: "ompkit-fixture1", assignee: "Author", actor: "Author", boxes, record: readApproval(f.env, "ompkit-fixture1"), identity: otherIdentity }).map(finding => finding.code);
		expect(other).toContain("APPROVAL_BINDS_OTHER_DIFF");
		// A truncated record is no record at all.
		writeFileSync(approvalPath(f.env, "ompkit-fixture1")!, "{not json");
		expect(readApproval(f.env, "ompkit-fixture1")).toBeNull();
	});

	test("AUTHORVERIFY1 [d] test and gate changes need the explicit classes on the record", async () => {
		const f = fixture();
		const testsIdentity = changeIdentity(f.repo, f.touchesTests, { ...process.env, ...f.env } as Record<string, string>);
		if (testsIdentity === null) throw new Error("fixture identity unreadable");
		expect(testsIdentity.classes).toEqual(["test"]);
		const gateIdentity = changeIdentity(f.repo, f.touchesGate, { ...process.env, ...f.env } as Record<string, string>);
		if (gateIdentity === null) throw new Error("fixture identity unreadable");
		expect(gateIdentity.classes).toEqual(expect.arrayContaining(["gate"]));
		expect(classifyChangePaths(["src/x.ts"])).toEqual([]);
		// TEALPUMA proof 4: each class is detected from its own paths, so no class can slip in under another approval.
		expect(classifyChangePaths(["tests/cli/x.test.ts"])).toEqual(["test"]);
		expect(classifyChangePaths(["scripts/golden-fixture.json"])).toEqual(["oracle"]);
		expect(classifyChangePaths(["scripts/check-stage.sh"])).toEqual(["gate"]);
		// The close-gate code itself is gate class (gate-challenger finding 3): a test-only approval cannot admit it.
		expect(classifyChangePaths(["src/verify.ts", "src/preflight.ts", "src/cli.ts", "src/commands.ts", "src/land.ts", "src/land-close.ts"])).toEqual(["gate"]);
		expect(classifyChangePaths(["extensions/kit-flywheel-guard.ts", "rules/x.md", ".omp/contract.toml"])).toEqual(["authority"]);
		const boxes = parseBoxes(BOXES);
		const digest = acceptanceDigest(boxes);
		writeApproval(f.env, recordFor("ompkit-fixture1", testsIdentity, digest, "Reviewer", []));
		const uncovered = approvalFindings({ bead: "ompkit-fixture1", assignee: "Author", actor: "Reviewer2", boxes, record: readApproval(f.env, "ompkit-fixture1"), identity: testsIdentity }).map(finding => finding.code);
		expect(uncovered).toEqual(["GATE_APPROVAL_REQUIRED"]);
		writeApproval(f.env, recordFor("ompkit-fixture1", testsIdentity, digest, "Reviewer", ["test"]));
		expect(approvalFindings({ bead: "ompkit-fixture1", assignee: "Author", actor: "Reviewer2", boxes, record: readApproval(f.env, "ompkit-fixture1"), identity: testsIdentity })).toEqual([]);
	});

	test("AUTHORVERIFY1 [c] land closes the bead its published commit names, and reports a refused close", async () => {
		const f = fixture();
		const env = { ...process.env, ...f.env };
		const calls: { bead?: string; exportSha?: string; actor?: string }[] = [];
		const closed = await closeAfterLand({ repo: f.repo, publishedSha: f.srcOnly, actor: "Land", env, verifyFn: (async (input: { bead: string; exportSha: string; actor: string }) => {
			calls.push(input);
			return { ok: true, code: "CLOSED", bead: input.bead, export: input.exportSha, replays: [], log: "closed", acts: [] };
		}) as never });
		expect(closed).toMatchObject({ attempted: true, closed: true, bead: "ompkit-fixture1" });
		expect(calls[0]).toMatchObject({ bead: "ompkit-fixture1", exportSha: f.srcOnly, actor: "Land" });
		const refused = await closeAfterLand({ repo: f.repo, publishedSha: f.srcOnly, actor: "Land", env, verifyFn: (async (input: { bead: string; exportSha: string }) => ({ ok: false, code: "REWORK", bead: input.bead, export: input.exportSha, replays: [], log: "REWORK: [a] failed", acts: [] })) as never });
		expect(refused).toMatchObject({ attempted: true, closed: false, code: "REWORK" });
		expect(refused.detail).toContain("REWORK");
	});

	test("AUTHORVERIFY1 [e] a bead with no approval fails closed for its author and names the reviewer's command", async () => {
		const f = fixture();
		const identity = changeIdentity(f.repo, f.srcOnly, { ...process.env, ...f.env } as Record<string, string>);
		if (identity === null) throw new Error("fixture identity unreadable");
		const findings = approvalFindings({ bead: "ompkit-legacy1", assignee: "Author", actor: "Author", boxes: parseBoxes(BOXES), record: null, identity });
		expect(findings.map(finding => finding.code)).toEqual(["APPROVAL_MISSING"]);
		expect(findings[0]!.remedy).toContain("omp-kit review approve ompkit-legacy1");
		// Strict at this trust level: another typed seat name is no authority either, so no close is admitted without one.
		expect(approvalFindings({ bead: "ompkit-legacy1", assignee: "Author", actor: "Verifier", boxes: parseBoxes(BOXES), record: null, identity }).map(finding => finding.code)).toEqual(["APPROVAL_MISSING"]);
	});
});
