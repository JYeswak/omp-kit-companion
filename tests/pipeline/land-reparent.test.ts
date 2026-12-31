/**
 * ompkit-x9msas.115: after an unchanged re-parent land runs the fast-only gate on the successor and
 * starts no test tier; a changed patch still refuses. The HEROLIVEAXIS1 history (PR #1124 -> #1132
 * unchanged patch; #1132 -> #1135 changed patch) is the shape these fixtures reproduce: same patch
 * with shifted base context, then a patch whose content changed.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliResult, ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import type * as LandModule from "../../src/land.ts";
import { cleanMergeQueueReparent, verbatimPatchIdFromDiff } from "../../src/land-reparent.ts";
import type * as RetestModule from "../../src/land-reparent.ts";
import { run, type RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { exactParentRun, exactParentSetup, writeExactParentGate } from "../cli/land-exact-parent.helpers.ts";
import { git, remoteHead } from "../cli/private-index-land.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module (same seam as land-rebase.test.ts).
const { landCommand } = (await import(process.env.LAND_REPARENT_MODULE ?? "../../src/land.ts")) as typeof LandModule;
const { retestReparentedCandidate, retestSingleReparent } = (await import(process.env.RCH_CAP_LAND_MODULE ?? process.env.LAND_REPARENT_RETEST_MODULE ?? "../../src/land-reparent.ts")) as typeof RetestModule;

async function gitIn(work: string, args: string[]): Promise<string> {
	const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
	if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

async function landIn(cwd: string, cwdFlags: [string, string | true][]): Promise<CliResult> {
	const before = process.cwd();
	const scope = process.env.OMP_KIT_PR_CI_SCOPE;
	try {
		process.chdir(cwd);
		process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(cwdFlags), json: true, robot: false };
		return await landCommand(request);
	} finally {
		if (scope === undefined) delete process.env.OMP_KIT_PR_CI_SCOPE;
		else process.env.OMP_KIT_PR_CI_SCOPE = scope;
		process.chdir(before);
	}
}

/** A real repo where the reviewed change edits line 03; the peer changes line 05 inside the hunk context. */
async function contextRepo(): Promise<{ work: string; bare: string; base: string; candidate: string; tip: string }> {
	const work = ownedTmp("land-reparent-context").path;
	const lines = Array.from({ length: 10 }, (_, index) => `line${String(index + 1).padStart(2, "0")}`);
	const commit = async (message: string): Promise<string> => {
		await gitIn(work, ["add", "-A"]);
		await gitIn(work, ["commit", "-q", "-m", message]);
		return await gitIn(work, ["rev-parse", "HEAD"]);
	};
	await gitIn(work, ["init", "-q", "-b", "main"]);
	await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
	await gitIn(work, ["config", "user.name", "fixture"]);
	writeFileSync(join(work, "file.txt"), `${lines.join("\n")}\n`);
	const base = await commit("feat: base [test]");
	const bare = ownedTmp("land-reparent-context-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await gitIn(work, ["remote", "add", "origin", bare]);
	await gitIn(work, ["push", "-q", "origin", `${base}:refs/heads/main`]);
	await gitIn(work, ["switch", "-q", "-c", "reviewed", base]);
	const reviewed = [...lines];
	reviewed[2] = "line03 reviewed";
	writeFileSync(join(work, "file.txt"), `${reviewed.join("\n")}\n`);
	const candidate = await commit("feat: reviewed [test]");
	await gitIn(work, ["switch", "-q", "-c", "peer", base]);
	const peer = [...lines];
	peer[4] = "line05 peer";
	writeFileSync(join(work, "file.txt"), `${peer.join("\n")}\n`);
	const tip = await commit("feat: peer context shift [test]");
	await gitIn(work, ["push", "-q", "origin", `${tip}:refs/heads/main`]);
	await gitIn(work, ["switch", "-q", "main"]);
	return { work, bare, base, candidate, tip };
}

test("verbatim patch-id: an unchanged re-parent (HEROLIVEAXIS1 #1124 -> #1132 shape) matches; a changed hunk (#1135) differs", async () => {
	const work = ownedTmp("land-reparent-patchid").path;
	const commit = async (message: string): Promise<string> => {
		await gitIn(work, ["add", "-A"]);
		await gitIn(work, ["commit", "-q", "-m", message]);
		return await gitIn(work, ["rev-parse", "HEAD"]);
	};
	const diffOf = async (from: string, to: string): Promise<Uint8Array> => {
		const result = await run(["git", "-C", work, "diff", "--full-index", "--binary", from, to, "--"], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return result.stdout;
	};
	await gitIn(work, ["init", "-q", "-b", "main"]);
	await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
	await gitIn(work, ["config", "user.name", "fixture"]);
	const lines = Array.from({ length: 10 }, (_, index) => `line${String(index + 1).padStart(2, "0")}`);
	writeFileSync(join(work, "score.mjs"), `${lines.join("\n")}\n`);
	const base = await commit("feat: base [test]");
	await gitIn(work, ["switch", "-q", "-c", "reviewed", base]);
	const reviewed = [...lines];
	reviewed[4] = "export const hero = 1;";
	writeFileSync(join(work, "score.mjs"), `${reviewed.join("\n")}\n`);
	const candidate = await commit("feat: HEROLIVEAXIS1 reviewed [test]");
	const reviewedId = await verbatimPatchIdFromDiff(work, await diffOf(base, candidate));
	expect(reviewedId).toMatch(/^[0-9a-f]{40,64}$/);
	// A new base that moved an unrelated line: the same patch applied there keeps the reviewed verbatim id.
	await gitIn(work, ["switch", "-q", "-c", "moved", base]);
	const moved = [...lines];
	moved[0] = "line01 moved";
	writeFileSync(join(work, "score.mjs"), `${moved.join("\n")}\n`);
	const movedBase = await commit("feat: trunk moved [test]");
	const rebased = [...moved];
	rebased[4] = "export const hero = 1;";
	writeFileSync(join(work, "score.mjs"), `${rebased.join("\n")}\n`);
	const rebasedCommit = await commit("feat: HEROLIVEAXIS1 rebased [test]");
	const rebasedId = await verbatimPatchIdFromDiff(work, await diffOf(movedBase, rebasedCommit));
	expect(rebasedId).toBe(reviewedId);
	// A changed hunk (the #1135 shape adds another changed file and changes the patch) has a new verbatim id.
	await gitIn(work, ["switch", "-q", "-c", "changed", movedBase]);
	const changed = [...moved];
	changed[4] = "export const hero = 2;";
	writeFileSync(join(work, "score.mjs"), `${changed.join("\n")}\n`);
	writeFileSync(join(work, "publish.test.mjs"), "export const fixture = true;\n");
	const changedCommit = await commit("feat: HEROLIVEAXIS1 changed [test]");
	const changedId = await verbatimPatchIdFromDiff(work, await diffOf(movedBase, changedCommit));
	expect(changedId).not.toBe(reviewedId);
});

test("patch identity: a whitespace-only change of the reviewed command is not the same patch", async () => {
	const work = ownedTmp("land-reparent-verbatim").path;
	const commit = async (message: string): Promise<string> => {
		await gitIn(work, ["add", "-A"]);
		await gitIn(work, ["commit", "-q", "-m", message]);
		return await gitIn(work, ["rev-parse", "HEAD"]);
	};
	const diffOf = async (from: string, to: string): Promise<Uint8Array> => {
		const result = await run(["git", "-C", work, "diff", "--full-index", "--binary", from, to, "--"], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return result.stdout;
	};
	await gitIn(work, ["init", "-q", "-b", "main"]);
	await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
	await gitIn(work, ["config", "user.name", "fixture"]);
	writeFileSync(join(work, "cleanup.sh"), "echo base\n");
	const base = await commit("feat: base [test]");
	await gitIn(work, ["switch", "-q", "-c", "attached", base]);
	writeFileSync(join(work, "cleanup.sh"), `rm -rf "$OUT"/tmp/cache\n`);
	const attached = await commit("feat: attached command [test]");
	await gitIn(work, ["switch", "-q", "-c", "split", base]);
	writeFileSync(join(work, "cleanup.sh"), `rm -rf "$OUT" /tmp/cache\n`);
	const split = await commit("feat: split command [test]");
	const attachedId = await verbatimPatchIdFromDiff(work, await diffOf(base, attached));
	const splitId = await verbatimPatchIdFromDiff(work, await diffOf(base, split));
	expect(attachedId).toMatch(/^[0-9a-f]{40,64}$/);
	expect(splitId).toMatch(/^[0-9a-f]{40,64}$/);
	expect(splitId).not.toBe(attachedId);
});

test("conveyor acceptance: a receipt binds the reviewed diff digest, and a tampered receipt refuses", () => {
	const approved = "a".repeat(40);
	const landed = "b".repeat(40);
	const base = "c".repeat(40);
	const approvedDiff = "1".repeat(64);
	const publishedDiff = "2".repeat(64);
	const patchId = "d".repeat(40);
	const envelope = (overrides: Record<string, unknown> = {}, receiptOverrides: Record<string, unknown> = {}): Record<string, unknown> => ({
		ok: true,
		meta: { schema_version: "1", verification: "PERFORMED" },
		data: {
			overall: "PUSHED",
			exact_parent_rebase: {
				attempts: 1, root_candidate: approved, candidate: landed, base, range_diff: "IDENTICAL", commits: 1,
				published_diff_sha256: publishedDiff, patch_id: patchId, reviewed_patch_id: patchId, published_patch_id: patchId,
				...overrides,
			},
			exact_parent_receipt: {
				old_sha: approved, new_sha: landed, reviewed_diff_sha256: approvedDiff, published_diff_sha256: publishedDiff,
				patch_id: patchId, reviewed_patch_id: patchId, published_patch_id: patchId,
				gate: { verdict: "PASS" }, retest: { status: "PASS" }, retest_status: "PASS",
				...receiptOverrides,
			},
		},
	});
	// The receipt's reviewed_diff_sha256 binds the approved digest even with no rebase-level copy.
	expect(cleanMergeQueueReparent(envelope(), approved, landed, approvedDiff)).toEqual({ base });
	expect(cleanMergeQueueReparent(envelope({}, { reviewed_diff_sha256: "9".repeat(64) }), approved, landed, approvedDiff)).toBeNull();
	expect(cleanMergeQueueReparent(envelope({}, { new_sha: "e".repeat(40) }), approved, landed, approvedDiff)).toBeNull();
	expect(cleanMergeQueueReparent(envelope({}, { retest: { status: "FAIL" }, retest_status: "FAIL" }), approved, landed, approvedDiff)).toBeNull();
	// A full gate on the successor never makes a red selected-test re-test acceptable.
	expect(cleanMergeQueueReparent(envelope({}, { gate: { verdict: "PASS", reused: false, ran_on_successor: true }, retest: { status: "FAIL" }, retest_status: "FAIL" }), approved, landed, approvedDiff)).toBeNull();
	// An unrun selected-test selection is the one non-PASS state a proven full-gate receipt may carry.
	expect(cleanMergeQueueReparent(envelope({}, { gate: { verdict: "PASS", reused: false, ran_on_successor: true }, retest: { status: "UNRUN" }, retest_status: "UNRUN" }), approved, landed, approvedDiff)).toEqual({ base });
	expect(cleanMergeQueueReparent(envelope({}, { gate: { verdict: "REFUSED" } }), approved, landed, approvedDiff)).toBeNull();
	// A legacy publication proof without a receipt still binds the digest through exact_parent_rebase.
	const legacy = envelope();
	delete (legacy.data as Record<string, unknown>).exact_parent_receipt;
	expect(cleanMergeQueueReparent({ ...legacy, data: { ...(legacy.data as Record<string, unknown>), exact_parent_rebase: { attempts: 1, root_candidate: approved, candidate: landed, base, range_diff: "IDENTICAL", commits: 1, reviewed_diff_sha256: approvedDiff, published_diff_sha256: approvedDiff } } }, approved, landed, approvedDiff)).toEqual({ base });
});

test("planted pass: an unchanged re-parent runs the fast-only gate on the successor, starts no bun test, and lands", () => {
	const setup = exactParentSetup();
	// The peer tip adds the affected-test selector and a selected test. The
	// re-parent path must ignore both: no selector runs and no test executes.
	git(setup.work, ["switch", "-q", "-c", "peer", setup.base]);
	mkdirSync(join(setup.work, "scripts"), { recursive: true });
	mkdirSync(join(setup.work, "tests"), { recursive: true });
	writeFileSync(join(setup.work, "scripts", "affected-tests.ts"), `if (process.argv.includes("--root")) console.log("tests/reparent-selected.test.ts");\n`);
	writeFileSync(join(setup.work, "tests", "reparent-selected.test.ts"), [
		`import { expect, test } from "bun:test";`,
		`import { readFileSync } from "node:fs";`,
		`test("merged tree keeps the reviewed bytes", () => { expect(readFileSync("reviewed.txt", "utf8")).toBe("reviewed bytes\\n"); });`,
		"",
	].join("\n"));
	git(setup.work, ["add", "--", "scripts/affected-tests.ts", "tests/reparent-selected.test.ts"]);
	git(setup.work, ["commit", "-m", "feat: peer advance on an unrelated path [test]"]);
	const peer = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.bare, ["fetch", "--no-tags", setup.work, "refs/heads/peer"]);
	// The first gate run (on the reviewed commit) advances origin; every run is
	// GREEN, so the fast-only gate on the re-parented successor passes too.
	const advanced = join(setup.copyRoot, "advanced");
	const gateLog = join(setup.copyRoot, "gate.log");
	writeExactParentGate(setup.work, [
		`if [ ! -e ${JSON.stringify(advanced)} ]; then`,
		`  : > ${JSON.stringify(advanced)}`,
		`  git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${peer} ${setup.base} || exit 1`,
		`fi`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
	].join("\n"), gateLog);
	// Log every bun invocation the land flow spawns through a PATH shim: the
	// re-parent path must start no `bun test` (and no selector `bun run`).
	const shimDir = join(setup.copyRoot, "shim");
	const bunLog = join(setup.copyRoot, "bun.log");
	mkdirSync(shimDir, { recursive: true });
	writeFileSync(join(shimDir, "bun"), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(bunLog)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
	const savedPath = process.env.PATH ?? "";
	process.env.PATH = `${shimDir}:${savedPath}`;
	let runResult: { status: number; body: Record<string, unknown> };
	try {
		runResult = exactParentRun(setup, setup.reviewed);
	} finally {
		process.env.PATH = savedPath;
	}
	expect(runResult.status, JSON.stringify(runResult.body)).toBe(0);
	const bunCalls = existsSync(bunLog) ? readFileSync(bunLog, "utf8").trim().split("\n").filter((line) => line !== "") : [];
	expect(bunCalls.length).toBeGreaterThan(0);
	expect(bunCalls.filter((line) => line === "test" || line.startsWith("test ") || line.includes("affected-tests"))).toEqual([]);
	const data = runResult.body.data as {
		overall?: string; pushed_sha?: string;
		exact_parent_receipt?: {
			old_sha?: string; new_sha?: string; patch_id?: string; gate_reused?: boolean; gate_verdict?: string;
			gate?: { ran_on_successor?: boolean };
			retest?: { status?: string; ran?: number; failed?: number };
		};
	};
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).not.toBe(setup.reviewed);
	expect(remoteHead(setup.work)).toBe(data.pushed_sha as string);
	const receipt = data.exact_parent_receipt;
	expect(receipt).toMatchObject({
		old_sha: setup.reviewed, new_sha: data.pushed_sha, gate_verdict: "PASS", gate_reused: false,
		gate: { ran_on_successor: true }, retest: { status: "PASS", ran: 0, failed: 0 },
	});
	expect(receipt?.patch_id).toMatch(/^[0-9a-f]{40,64}$/);
	expect(readFileSync(gateLog, "utf8").trim().split("\n").filter(Boolean)).toHaveLength(2);
	expect(git(setup.work, ["show", `${data.pushed_sha}:reviewed.txt`]).trim()).toBe("reviewed bytes");
});

test("planted refuse: a changed hunk after re-base refuses with the git range-diff output and publishes nothing", async () => {
	const fixture = await contextRepo();
	const result = await landIn(fixture.work, [["--exact-parent", fixture.candidate], ["--apply", true], ["--yes", true]]);
	expect(result.code, JSON.stringify(result)).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CHANGED");
	expect(result.errors?.[0]?.message).toContain("range-diff");
	const refusal = (result.data as { exact_parent_rebase_refusal?: { range_diff?: string } } | undefined)?.exact_parent_rebase_refusal;
	expect(refusal?.range_diff).toContain("file.txt");
	expect(await gitIn(fixture.bare, ["rev-parse", "refs/heads/main"])).toBe(fixture.tip);
	expect((await gitIn(fixture.work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"])).trim()).toBe("");
});

/** A real repo where the reviewed change edits line 03; the peer adds a disjoint path, so the hunk context is untouched. */
async function disjointPeerRepo(): Promise<{ work: string; bare: string; base: string; candidate: string; tip: string }> {
	const work = ownedTmp("land-reparent-disjoint").path;
	const lines = Array.from({ length: 10 }, (_, index) => `line${String(index + 1).padStart(2, "0")}`);
	const commit = async (message: string): Promise<string> => {
		await gitIn(work, ["add", "-A"]);
		await gitIn(work, ["commit", "-q", "-m", message]);
		return await gitIn(work, ["rev-parse", "HEAD"]);
	};
	await gitIn(work, ["init", "-q", "-b", "main"]);
	await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
	await gitIn(work, ["config", "user.name", "fixture"]);
	writeFileSync(join(work, "file.txt"), `${lines.join("\n")}\n`);
	const base = await commit("feat: base [test]");
	const bare = ownedTmp("land-reparent-disjoint-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await gitIn(work, ["remote", "add", "origin", bare]);
	await gitIn(work, ["push", "-q", "origin", `${base}:refs/heads/main`]);
	await gitIn(work, ["switch", "-q", "-c", "reviewed", base]);
	const reviewed = [...lines];
	reviewed[2] = "line03 reviewed";
	writeFileSync(join(work, "file.txt"), `${reviewed.join("\n")}\n`);
	const candidate = await commit("feat: reviewed [test]");
	await gitIn(work, ["switch", "-q", "-c", "peer", base]);
	writeFileSync(join(work, "other.txt"), "peer\n");
	const tip = await commit("feat: peer disjoint path [test]");
	await gitIn(work, ["push", "-q", "origin", `${tip}:refs/heads/main`]);
	await gitIn(work, ["switch", "-q", "main"]);
	return { work, bare, base, candidate, tip };
}

test("re-parent verification: a real rebase onto a disjoint peer carries the reviewed patch and runs nothing", async () => {
	const fixture = await disjointPeerRepo();
	// A real rebase preserves the reviewed message and patch; the retest
	// proves the named successor carries it without running any test.
	await gitIn(fixture.work, ["checkout", "-qb", "tmp-rebase", fixture.candidate]);
	await gitIn(fixture.work, ["rebase", "--onto", fixture.tip, fixture.base]);
	const successor = await gitIn(fixture.work, ["rev-parse", "HEAD"]);
	const rec = await retestReparentedCandidate(fixture.work, fixture.tip, successor, { parent: fixture.base, commit: fixture.candidate });
	expect(rec.status, rec.detail).toBe("PASS");
	expect(rec.ran).toBe(0);
	expect(rec.detail).toContain("fast-only");
});

test("re-parent verification: a changed patch after a real rebase refuses", async () => {
	const fixture = await disjointPeerRepo();
	await gitIn(fixture.work, ["checkout", "-qb", "tmp-rebase-changed", fixture.candidate]);
	await gitIn(fixture.work, ["rebase", "--onto", fixture.tip, fixture.base]);
	// Tamper with the successor so it no longer carries the reviewed patch.
	const content = readFileSync(join(fixture.work, "file.txt"), "utf8").split("\n");
	content[2] = "line03 tampered";
	writeFileSync(join(fixture.work, "file.txt"), content.join("\n"));
	await gitIn(fixture.work, ["add", "--", "file.txt"]);
	await gitIn(fixture.work, ["commit", "-q", "--amend", "--no-edit"]);
	const successor = await gitIn(fixture.work, ["rev-parse", "HEAD"]);
	const rec = await retestReparentedCandidate(fixture.work, fixture.tip, successor, { parent: fixture.base, commit: fixture.candidate });
	expect(rec.status, rec.detail).toBe("FAIL");
	expect(rec.detail).toContain("does not carry the reviewed patch");
});

test("re-parent verification: a peer change inside the hunk context is not the reviewed patch", async () => {
	const fixture = await contextRepo();
	// The peer edits line 05 inside the reviewed hunk's context: the rebase
	// applies, but the successor's patch text differs, so the retest enforces
	// the same range-diff proof as the rebase step and refuses.
	await gitIn(fixture.work, ["checkout", "-qb", "tmp-rebase-context", fixture.candidate]);
	await gitIn(fixture.work, ["rebase", "--onto", fixture.tip, fixture.base]);
	const successor = await gitIn(fixture.work, ["rev-parse", "HEAD"]);
	const rec = await retestReparentedCandidate(fixture.work, fixture.tip, successor, { parent: fixture.base, commit: fixture.candidate });
	expect(rec.status, rec.detail).toBe("FAIL");
	expect(rec.detail).toContain("does not carry the reviewed patch");
});

test("retestSingleReparent: the binding comes from the reviewed commit, not the successor", async () => {
	const fixture = await disjointPeerRepo();
	await gitIn(fixture.work, ["checkout", "-qb", "tmp-single", fixture.candidate]);
	await gitIn(fixture.work, ["rebase", "--onto", fixture.tip, fixture.base]);
	const successor = await gitIn(fixture.work, ["rev-parse", "HEAD"]);
	// The unchanged successor carries the reviewed patch.
	const pass = await retestSingleReparent(fixture.work, fixture.tip, successor, fixture.candidate);
	expect(pass.status, pass.detail).toBe("PASS");
	expect(pass.ran).toBe(0);
	// One additional changed line refuses with the range-diff evidence.
	const content = readFileSync(join(fixture.work, "file.txt"), "utf8").split("\n");
	content[3] = "line04 tampered";
	writeFileSync(join(fixture.work, "file.txt"), content.join("\n"));
	await gitIn(fixture.work, ["add", "--", "file.txt"]);
	await gitIn(fixture.work, ["commit", "-q", "--amend", "--no-edit"]);
	const tampered = await gitIn(fixture.work, ["rev-parse", "HEAD"]);
	const fail = await retestSingleReparent(fixture.work, fixture.tip, tampered, fixture.candidate);
	expect(fail.status, fail.detail).toBe("FAIL");
	expect(fail.detail).toContain("range-diff");
});

test("retestSingleReparent: the verdict follows the reviewed commit, not the successor", async () => {
	const fixture = await contextRepo();
	await gitIn(fixture.work, ["checkout", "-qb", "tmp-single-self", fixture.candidate]);
	await gitIn(fixture.work, ["rebase", "--onto", fixture.tip, fixture.base]);
	const successor = await gitIn(fixture.work, ["rev-parse", "HEAD"]);
	// The peer shifted the hunk context, so the successor does not carry the
	// reviewed patch text: the verdict must refuse. The old three-argument
	// form derived the binding from the successor and compared the successor
	// with itself, passing vacuously here.
	const rec = await retestSingleReparent(fixture.work, fixture.tip, successor, fixture.candidate);
	expect(rec.status, rec.detail).toBe("FAIL");
	expect(rec.detail).toContain("range-diff");
});

type CapacityFixtureCall = { kind: string; env?: string; request?: Record<string, unknown>; argv?: readonly string[] };

async function rchCapacityFixture(outcome: "ADMIT" | "REFUSED") {
	const work = ownedTmp("land-reparent-rch-capacity").path;
	const files = ["tests/remote-a.test.ts", "tests/remote-b.test.ts"];
	const contents = files.map((file, index) => `// remote capacity fixture ${String(index)}\nexport const value = ${String(index)};\n`);
	const commit = async (message: string): Promise<string> => {
		await gitIn(work, ["add", "-A"]);
		await gitIn(work, ["commit", "-q", "-m", message]);
		return await gitIn(work, ["rev-parse", "HEAD"]);
	};
	await gitIn(work, ["init", "-q", "-b", "main"]);
	await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
	await gitIn(work, ["config", "user.name", "fixture"]);
	mkdirSync(join(work, "scripts", "chief"), { recursive: true });
	mkdirSync(join(work, "tests"), { recursive: true });
	mkdirSync(join(work, ".github"), { recursive: true });
	writeFileSync(join(work, "scripts", "affected-tests.ts"), `console.log(${JSON.stringify(files.join("\n"))});\n`);
	for (const [index, file] of files.entries()) writeFileSync(join(work, file), contents[index] ?? "");
	for (const file of ["suite-metrics.py", "full-suite-verdict-store.py", "full-suite-remote.py"]) {
		writeFileSync(join(work, "scripts", file), "raise AssertionError('only the injected coordinator may execute')\n");
	}
	writeFileSync(join(work, "scripts", "chief", "rch-capacity.py"), "# injected capacity helper stub\n");
	writeFileSync(join(work, ".github", "core-test-timings.json"), JSON.stringify({ version: 1, files: { [files[0]!]: 10, [files[1]!]: 10 } }));
	const base = await commit("feat: capacity fixture base [test]");
	writeFileSync(join(work, "reviewed.txt"), "reviewed bytes\n");
	const candidate = await commit("feat: capacity fixture candidate [test]");
	writeFileSync(join(work, "reviewed.txt"), "working copy must not be used\n");
	const checks = "e".repeat(64);
	const workerId = "worker-1";
	const host = "worker-1.test";
	const target = `omp-suite@${host}`;
	const tree = await gitIn(work, ["rev-parse", `${candidate}^{tree}`]);
	const calls: CapacityFixtureCall[] = [];
	const result = (text = "", rc = 0, stderr = ""): RunResult => {
		const encoder = new TextEncoder();
		return {
			rc, stdout: encoder.encode(text), stderr: encoder.encode(stderr), timed_out: false, killed: false,
			truncated: false, total_truncated: false, elapsed_s: 0, captured_bytes: text.length,
			streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null,
		};
	};
	const arg = (argv: readonly string[], name: string): string => {
		const index = argv.indexOf(name);
		return index >= 0 ? argv[index + 1] ?? "" : "";
	};
	const execute = async (argv: readonly string[], options: Parameters<typeof run>[1]): Promise<RunResult> => {
		if (argv.some((word) => word.endsWith("rch-capacity.py"))) {
			const request = JSON.parse(arg(argv, "--request-json")) as Record<string, unknown>;
			calls.push({ kind: "capacity", request });
			const receipt = outcome === "ADMIT"
				? { outcome: "ADMIT", reason: "above_floor_no_reclaim", worker: workerId, targets_validated: true, reservation_required: true }
				: { outcome: "REFUSED", reason: "insufficient_capacity", worker: null, targets_validated: true };
			return result(JSON.stringify(receipt), outcome === "ADMIT" ? 0 : 77);
		}
		if (argv[0] === "python3" && argv[2] === "-m") {
			const moduleName = argv[3];
			const action = argv[4];
			if (moduleName === "full-suite-verdict-store") {
				if (argv.includes("timings")) return result(join(work, "cache"));
				if (argv.includes("local-required")) return result("");
			}
			if (moduleName === "suite-metrics") return result(checks);
			if (moduleName === "full-suite-remote") {
				if (action === "workers") return result(JSON.stringify([{ id: workerId, host, user: "root" }]));
				if (action === "plan") {
					calls.push({ kind: "plan", env: options.env?.FULL_SUITE_REMOTE_WORKERS });
					const out = arg(argv, "--out");
					const local = readFileSync(arg(argv, "--local-required"), "utf8").split("\n").filter(Boolean);
					const selected = readFileSync(arg(argv, "--files"), "utf8").split("\n").filter(Boolean);
					const remote = selected.filter((file) => !local.includes(file));
					const plan = {
						repo: arg(argv, "--repo"), commit: arg(argv, "--commit"), tree: arg(argv, "--tree"), role: "main",
						checks: arg(argv, "--checks"), local_required: local,
						shards: [{ worker: target, jobs: 1, files: remote }], admitted_workers: { [target]: 1 }, tool_pins: {},
					};
					writeFileSync(join(out, "plan.json"), JSON.stringify(plan));
					return result("planned");
				}
				if (action === "run") {
					calls.push({ kind: "run", env: options.env?.FULL_SUITE_REMOTE_WORKERS });
					const out = arg(argv, "--out");
					const plan = JSON.parse(readFileSync(join(out, "plan.json"), "utf8")) as {
						tree: string; shards: { worker: string; files: string[] }[];
					};
					const shards = plan.shards.map((shard) => ({ ...shard, runtime: "fixture-linux/runtime", verdict: "PASS" }));
					const rows = plan.shards.flatMap((shard) => shard.files.map((path) => ({
						path, runner: path.endsWith(".sh") ? "sh" : "bun", worker: shard.worker, origin: "remote",
						complete: true, rc: 0, test_count: 1, test_failures: 0, timed_out: false, killed: false,
						closure: { kind: "whole-source-tree", tree: plan.tree },
					})));
					writeFileSync(join(out, "shards.json"), JSON.stringify(shards));
					writeFileSync(join(out, "rows.json"), JSON.stringify(rows));
					return result("ran");
				}
			}
		}
		calls.push({ kind: "unexpected", argv });
		return result("", 1, "unexpected local execution");
	};
	return { work, base, candidate, files, contents, calls, execute };
}

test("RCHCAPLAND refused capacity leaves land unqualified before dispatch", async () => {
	const fixture = await rchCapacityFixture("REFUSED");
	const before = process.env.FULL_SUITE_REMOTE_WORKERS;
	delete process.env.FULL_SUITE_REMOTE_WORKERS;
	try {
		const result = await retestReparentedCandidate(fixture.work, fixture.base, fixture.candidate, fixture.execute);
		expect(result.status, result.detail).toBe("UNRUN");
		expect(result.selected).toEqual(fixture.files);
		expect(result.ran).toBe(0);
		expect(result.detail).toContain("capacity");
		expect(fixture.calls.map((call) => call.kind)).toEqual(["capacity"]);
		expect(readFileSync(join(fixture.work, "reviewed.txt"), "utf8")).toBe("working copy must not be used\n");
	} finally {
		if (before === undefined) delete process.env.FULL_SUITE_REMOTE_WORKERS;
		else process.env.FULL_SUITE_REMOTE_WORKERS = before;
	}
});

test("RCHCAPLAND exact selected route qualifies the named worker before dispatch", async () => {
	const fixture = await rchCapacityFixture("ADMIT");
	const before = process.env.FULL_SUITE_REMOTE_WORKERS;
	delete process.env.FULL_SUITE_REMOTE_WORKERS;
	try {
		const result = await retestReparentedCandidate(fixture.work, fixture.base, fixture.candidate, fixture.execute);
		expect(result.status, result.detail).toBe("PASS");
		expect(result.ran).toBe(2);
		expect(fixture.calls.map((call) => call.kind)).toEqual(["capacity", "plan", "run"]);
		const expectedBytes = fixture.contents.reduce((total, content) => total + Buffer.byteLength(content), 0);
		expect(fixture.calls[0]?.request).toMatchObject({
			targets: { "worker-1": "omp-suite@worker-1.test" },
			required_slots: 1,
			transfer_bytes: expectedBytes,
			command: ["bun", "test", "--timeout=120000", "--path-ignore-patterns", "var/agent-tmp/**", ...fixture.files],
		});
		expect(fixture.calls[1]?.env).toBe("omp-suite@worker-1.test");
		expect(fixture.calls[2]?.env).toBe("omp-suite@worker-1.test");
	} finally {
		if (before === undefined) delete process.env.FULL_SUITE_REMOTE_WORKERS;
		else process.env.FULL_SUITE_REMOTE_WORKERS = before;
	}
});
