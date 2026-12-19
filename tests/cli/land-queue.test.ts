// Affected-test source dependencies: src/land.ts, src/commands.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { cliPath, command, git, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate, type ExactParentSetup } from "./land-exact-parent.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

setDefaultTimeout(Math.max(240_000, Math.round(fixtureDeadlineS(120) * 1000)));

/** A gh stand-in that reads a green pull request for one sha; the same seam pr-ci-gate.test.ts uses. */
function ghStub(fakeBin: string, sha: string, checks: Array<{ name: string; bucket: string }>): string {
	const script = join(fakeBin, "gh");
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = JSON.stringify({ headRefOid: sha, baseRefName: "main", url: "https://example.invalid/pr/7" });
	const rows = JSON.stringify(checks.map((row) => ({ workflow: "ci.yml", state: row.bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", ...row })));
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${view}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr checks" ]; then cat <<'JSON'\n${rows}\nJSON\nexit 0; fi`,
		"exit 1",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	return script;
}

/** The digest the reviewer quotes: sha256 over `git diff <candidate>^ <candidate> --`. */
function diffDigest(work: string, sha: string): string {
	const parent = git(work, ["show", "-s", "--format=%P", sha]).trim();
	return createHash("sha256").update(git(work, ["diff", parent, sha, "--"])).digest("hex");
}

function queueRun(setup: ExactParentSetup, sha: string, digest: string) {
	return command(setup.work, ["--exact-parent", sha, "--queue", "--approved-diff", digest, "--apply", "--yes"], setup.hold, {
		amDir: setup.fakeBin, gitEnv: setup.env,
	});
}

/** A peer advances origin/main on one path; returns the new tip. */
function advanceOrigin(setup: ExactParentSetup, path: string, edit: (file: string) => void): string {
	const peer = join(scratch, `land-queue-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", setup.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	edit(join(peer, path));
	git(peer, ["add", "--", path]);
	git(peer, ["commit", "-m", "peer advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	return remoteHead(setup.work);
}

type QueueData = {
	overall: string;
	pushed_sha: string;
	base: string;
	exact_parent_queue?: {
		approved_diff_sha256: string; reviewed_diff_sha256: string; root_candidate: string; candidate: string; base: string;
		patch_id?: string; inherited_trunk_paths?: string[]; retest?: { status: string; selected: string[]; ran: number; failed: number; rc: number | null; detail: string };
	};
	exact_parent_rebase?: { attempts: number; root_candidate: string; candidate: string; base: string; range_diff: string; commits: number; patch_id?: string };
	exact_parent_receipt?: {
		old_sha: string; new_sha: string; old_parent: string; new_parent: string;
		reviewed_patch_id: string; published_patch_id: string; patch_id: string;
		inherited_trunk_paths: string[];
		retest: { status: string; selected: string[]; ran: number; failed: number; rc: number | null; detail: string } | null;
		gate: { verdict: string; carried_from_sha: string; verified_on_successor: boolean; ran_on_successor?: boolean; reused?: boolean; verification?: string };
		approval_carried: boolean;
	};
};

test("queue-lands-clean: a single-commit candidate whose parent is an ancestor lands through the queue", () => {
	const setup = exactParentSetup();
	const tip = advanceOrigin(setup, "peer.txt", (file) => writeFileSync(file, "peer advance\n"));
	expect(tip).not.toBe(setup.base);
	const digest = diffDigest(setup.work, setup.reviewed);
	const gateLog = join(scratch, `land-queue-gate-${globalThis.fixtureNumber++}.log`);
	writeExactParentGate(setup.work, `printf '%s\\n' "$*" >> ${JSON.stringify(gateLog)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).toBe(0);
		const data = run.body.data as QueueData;
		expect(data.overall).toBe("PUSHED");
		const published = data.pushed_sha;
		// The queue published a successor, parented on the tip that moved under the review.
		expect(published).not.toBe(setup.reviewed);
		expect(git(setup.work, ["show", "-s", "--format=%P", published]).trim()).toBe(tip);
		expect(remoteHead(setup.work)).toBe(published);
		// The published tree is exactly merge-tree(origin/main, candidate): no silent extra change.
		const merged = git(setup.work, ["merge-tree", "--write-tree", `--merge-base=${setup.base}`, tip, setup.reviewed]).split("\n")[0];
		expect(git(setup.work, ["rev-parse", `${published}^{tree}`]).trim()).toBe(merged);
		// The record names both shas and the approved digest, and the gate ran on the published sha.
		expect(data.exact_parent_queue).toMatchObject({
			approved_diff_sha256: digest, reviewed_diff_sha256: digest,
			root_candidate: setup.reviewed, candidate: published, base: tip,
		});
		expect(data.exact_parent_queue?.patch_id).toMatch(/^[0-9a-f]{40,64}$/);
		expect(data.exact_parent_queue?.inherited_trunk_paths).toEqual([]);
		expect(data.exact_parent_queue?.retest).toMatchObject({ status: "UNRUN", ran: 0, failed: 0 });
		expect(data.exact_parent_rebase).toMatchObject({ root_candidate: setup.reviewed, candidate: published, base: tip, range_diff: "IDENTICAL", commits: 1, patch_id: data.exact_parent_queue?.patch_id });
		const receipt = data.exact_parent_receipt;
		expect(receipt).toMatchObject({
			old_sha: setup.reviewed, new_sha: published, new_parent: tip,
			patch_id: data.exact_parent_queue?.patch_id, inherited_trunk_paths: [],
			gate: { verdict: "PASS", carried_from_sha: setup.reviewed, verified_on_successor: false, ran_on_successor: true, reused: false, verification: "full-gate" },
			approval_carried: true,
		});
		expect(receipt?.retest).toMatchObject({ status: "UNRUN", ran: 0, failed: 0 });
		expect(readFileSync(gateLog, "utf8")).toContain(published);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
	// A trunk change to a reviewed path is refused by name; the merged tree was never reviewed.
	inheritedTrunkChangeRefused();
});

/** A trunk change to a reviewed path must be refused rather than merged under the old approval. */
function inheritedTrunkChangeRefused(): void {
	const setup = exactParentSetup();
	// The reviewed commit also appends to a file that exists at its parent.
	git(setup.work, ["switch", "-q", "reviewed"]);
	writeFileSync(join(setup.work, "scripts", "pre-push-gate.sh"), `${readFileSync(join(setup.work, "scripts", "pre-push-gate.sh"), "utf8")}# reviewed note\n`);
	git(setup.work, ["add", "--", "scripts/pre-push-gate.sh"]);
	git(setup.work, ["commit", "--amend", "--no-edit"]);
	setup.reviewed = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	// The trunk prepends to the same file: a clean merge that would publish combined content for a reviewed path.
	const tip = advanceOrigin(setup, "scripts/pre-push-gate.sh", (file) => writeFileSync(file, `# peer note\n${readFileSync(file, "utf8")}`));
	expect(tip).not.toBe(setup.base);
	const digest = diffDigest(setup.work, setup.reviewed);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_QUEUE_INHERITED_TRUNK_CHANGE");
		expect(remoteHead(setup.work)).toBe(tip);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
}

test("ci-scoped exact-parent holds a re-parent whose trunk changed a reviewed path for its own review and CI", () => {
	const setup = exactParentSetup();
	git(setup.work, ["switch", "-q", "reviewed"]);
	const file = join(setup.work, "scripts", "pre-push-gate.sh");
	writeFileSync(file, `${readFileSync(file, "utf8")}# reviewed note\n`);
	git(setup.work, ["add", "--", "scripts/pre-push-gate.sh"]);
	git(setup.work, ["commit", "--amend", "--no-edit"]);
	setup.reviewed = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	const tip = advanceOrigin(setup, "scripts/pre-push-gate.sh", (target) => writeFileSync(target, `# peer note\n${readFileSync(target, "utf8")}`));
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = exactParentRun(setup, setup.reviewed);
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_EXACT_PARENT_REBASED_NEEDS_REVIEW");
		expect(remoteHead(setup.work)).toBe(tip);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("queue-refuses-a-different-patch: an approved digest that is not this diff is refused by name", () => {
	const setup = exactParentSetup();
	const tip = advanceOrigin(setup, "peer.txt", (file) => writeFileSync(file, "peer advance\n"));
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, "0".repeat(64));
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_QUEUE_DIFF_CHANGED");
		expect(remoteHead(setup.work)).toBe(tip);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("exact-parent-preserved: a candidate whose sole parent is the tip still lands unchanged", () => {
	const setup = exactParentSetup();
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = exactParentRun(setup, setup.reviewed);
		expect(run.status, JSON.stringify(run.body)).toBe(0);
		const data = run.body.data as QueueData;
		expect(data.overall).toBe("PUSHED");
		expect(data.pushed_sha).toBe(setup.reviewed);
		expect(data.exact_parent_rebase).toBeUndefined();
		expect(data.exact_parent_queue).toBeUndefined();
		expect(remoteHead(setup.work)).toBe(setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("one-at-a-time: a second queue admission during a gate run is refused by name", () => {
	const setup = exactParentSetup();
	const tip = advanceOrigin(setup, "peer.txt", (file) => writeFileSync(file, "peer advance\n"));
	const digest = diffDigest(setup.work, setup.reviewed);
	const nested = join(scratch, `land-queue-nested-${globalThis.fixtureNumber++}.json`);
	writeExactParentGate(setup.work, [
		`cd ${JSON.stringify(setup.work)} || exit 1`,
		`${JSON.stringify(process.execPath)} ${JSON.stringify(cliPath)} land --exact-parent ${setup.reviewed} --queue --approved-diff ${digest} --apply --yes --json > ${JSON.stringify(nested)} 2>&1 || true`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
	].join("\n"));
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).toBe(0);
		expect(remoteHead(setup.work)).not.toBe(tip);
		const second = JSON.parse(readFileSync(nested, "utf8")) as Record<string, unknown>;
		expect(responseCode(second)).toBe("LAND_QUEUE_BUSY");
		expect(JSON.stringify(second)).toContain(setup.reviewed.slice(0, 12));
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("queue-inherited-trunk-change: a trunk change to a reviewed path is refused by name", () => {
	inheritedTrunkChangeRefused();
});

test("planted: a red selected-test re-test on the re-parented tree refuses without publishing", () => {
	const setup = exactParentSetup();
	// The peer adds the selector the real repo ships. In selector mode it emits itself; run as a Bun test it fails,
	// so the re-test proves that a merged tree whose selected test is red is refused, not carried.
	const selector = `if (process.argv.includes("--root")) { console.log("scripts/affected-tests.ts"); } else { throw new Error("red selected re-test"); }\n`;
	const tip = advanceOrigin(setup, "scripts/affected-tests.ts", (file) => writeFileSync(file, selector));
	const digest = diffDigest(setup.work, setup.reviewed);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_EXACT_PARENT_REBASE_RETEST_FAILED");
		expect(JSON.stringify(run.body)).toContain("red selected re-test");
		expect(remoteHead(setup.work)).toBe(tip);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
