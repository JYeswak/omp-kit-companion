/**
 * ompkit-z6yym: a re-parent carries the approval and the earned gate verdict when the verbatim patch-id
 * is unchanged and the selected tests on the successor's merged tree are green; a changed hunk or a
 * red re-test still refuses. The HEROLIVEAXIS1 history (PR #1124 -> #1132 unchanged verbatim patch-id;
 * #1132 -> #1135 changed patch) is the shape these fixtures reproduce: same patch with shifted base
 * context, then a patch whose content changed.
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
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate } from "../cli/land-exact-parent.helpers.ts";
import { git, remoteHead, responseCode } from "../cli/private-index-land.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module (same seam as land-rebase.test.ts).
const { landCommand } = (await import(process.env.LAND_REPARENT_MODULE ?? "../../src/land.ts")) as typeof LandModule;
const { retestReparentedCandidate } = (await import(process.env.LAND_REPARENT_RETEST_MODULE ?? "../../src/land-reparent.ts")) as typeof RetestModule;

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

test("planted pass: a verbatim patch-id re-parent carries the green gate verdict, runs the selected green test, and lands", () => {
	const setup = exactParentSetup();
	// The peer tip adds the affected-test selector and a selected test that proves the merged tree kept the reviewed bytes.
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
	// The first gate run (on the reviewed commit) advances origin and is GREEN; a second run would be RED.
	const advanced = join(setup.copyRoot, "advanced");
	const gateLog = join(setup.copyRoot, "gate.log");
	writeExactParentGate(setup.work, [
		`if [ ! -e ${JSON.stringify(advanced)} ]; then`,
		`  : > ${JSON.stringify(advanced)}`,
		`  git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${peer} ${setup.base} || exit 1`,
		`  printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
		"  exit 0",
		"fi",
		`printf 'FRESH-GATE: RED commit=%s file=scripts/fresh-gate.sh\\n' "$2"`,
		"exit 1",
	].join("\n"), gateLog);
	const runResult = exactParentRun(setup, setup.reviewed);
	expect(runResult.status, JSON.stringify(runResult.body)).toBe(0);
	const data = runResult.body.data as {
		overall?: string; pushed_sha?: string;
		exact_parent_receipt?: {
			old_sha?: string; new_sha?: string; patch_id?: string; gate_reused?: boolean; gate_verdict?: string;
			retest?: { status?: string; ran?: number; failed?: number };
		};
	};
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).not.toBe(setup.reviewed);
	expect(remoteHead(setup.work)).toBe(data.pushed_sha as string);
	const receipt = data.exact_parent_receipt;
	expect(receipt).toMatchObject({
		old_sha: setup.reviewed, new_sha: data.pushed_sha, gate_verdict: "PASS", gate_reused: true,
		retest: { status: "PASS", ran: 1, failed: 0 },
	});
	expect(receipt?.patch_id).toMatch(/^[0-9a-f]{40,64}$/);
	expect(readFileSync(gateLog, "utf8").trim().split("\n").filter(Boolean)).toHaveLength(1);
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

function expectRedRetestRefusesPublication(remote = false): void {
	const setup = exactParentSetup();
	git(setup.work, ["switch", "-q", "-c", "peer", setup.base]);
	mkdirSync(join(setup.work, "scripts"), { recursive: true });
	mkdirSync(join(setup.work, "tests"), { recursive: true });
	writeFileSync(join(setup.work, "scripts", "affected-tests.ts"), `if (process.argv.includes("--root")) console.log("tests/reparent-red.test.ts");\n`);
	writeFileSync(join(setup.work, "tests", "reparent-red.test.ts"), [
		`import { test } from "bun:test";`,
		`test("planted red selected re-test", () => { throw new Error("red selected re-test"); });`,
		"",
	].join("\n"));
	if (remote) {
		mkdirSync(join(setup.work, ".github"), { recursive: true });
		writeFileSync(join(setup.work, ".github", "core-test-timings.json"), JSON.stringify({
			version: 1, files: { "tests/reparent-red.test.ts": 610_000 },
		}));
		writeFileSync(join(setup.work, "scripts", "suite-metrics.py"), 'print("e" * 64)\n');
		writeFileSync(join(setup.work, "scripts", "full-suite-verdict-store.py"),
			'import sys\nfrom pathlib import Path\nif sys.argv[1] == "timings": print(Path(sys.argv[-1]) / "timings")\n');
		// Coordinator stand-in at the process boundary. Land still exports, selects, matches exact
		// rows, adjudicates the completed red result, and refuses to advance its real fixture remote.
		writeFileSync(join(setup.work, "scripts", "full-suite-remote.py"), [
			"import json, sys",
			"from pathlib import Path",
			"def arg(flag): return sys.argv[sys.argv.index(flag) + 1]",
			'out = Path(arg("--out"))',
			'if sys.argv[1] == "plan":',
			'    files = Path(arg("--files")).read_text().splitlines()',
			'    shard = dict(worker="fixture-linux", files=files, runtime="fixture-linux/runtime", verdict="FAIL")',
			'    plan = {name: arg("--" + name) for name in ("repo", "commit", "tree", "role", "checks")}',
			'    (out / "plan.json").write_text(json.dumps(dict(plan, local_required=[], shards=[shard])))',
			'else:',
			'    plan = json.loads((out / "plan.json").read_text())',
			'    shard, = plan["shards"]',
			'    path, = shard["files"]',
			'    row = dict(path=path, runner="bun", worker=shard["worker"], origin="remote", complete=True,',
			'               rc=1, test_count=1, test_failures=1, timed_out=False, killed=False,',
			'               closure=dict(kind="whole-source-tree", tree=plan["tree"]))',
			'    (out / "shards.json").write_text(json.dumps([shard]))',
			'    (out / "rows.json").write_text(json.dumps([row]))',
			"",
		].join("\n"));
	}
	git(setup.work, ["add", "--", "."]);
	git(setup.work, ["commit", "-m", "feat: peer advance with a red selected test [test]"]);
	const peer = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.bare, ["fetch", "--no-tags", setup.work, "refs/heads/peer"]);
	const advanced = join(setup.copyRoot, "advanced");
	const gateLog = join(setup.copyRoot, "gate.log");
	writeExactParentGate(setup.work, [
		`if [ ! -e ${JSON.stringify(advanced)} ]; then`,
		`  : > ${JSON.stringify(advanced)}`,
		`  git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${peer} ${setup.base} || exit 1`,
		`  printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
		"  exit 0",
		"fi",
		`printf 'FRESH-GATE: RED commit=%s file=scripts/fresh-gate.sh\\n' "$2"`,
		"exit 1",
	].join("\n"), gateLog);
	const runResult = exactParentRun(setup, setup.reviewed);
	expect(runResult.status, JSON.stringify(runResult.body)).not.toBe(0);
	expect(responseCode(runResult.body as Record<string, unknown>)).toBe("LAND_EXACT_PARENT_REBASE_RETEST_FAILED");
	expect(JSON.stringify(runResult.body)).toContain(remote ? "red remote re-test: tests/reparent-red.test.ts (rc 1)" : "red selected re-test");
	expect(remoteHead(setup.work)).toBe(peer);
	expectUnpublished(setup, setup.reviewed);
}

test("planted refuse: a red selected-test re-test on a stable-patch-id re-parent refuses without publishing", () => expectRedRetestRefusesPublication());

const manifestBytes = "name\tsha256\tclass\tpack\n";
const corpusPath = "tests/cli/corpus.test.ts";
const manifestProducer = "scripts/build-manifest.sh";

async function selectedCorpusManifest(prepared: boolean, fault?: "failure" | "empty" | "truncated") {
	const scratch = ownedTmp("land-reparent-manifest");
	const work = scratch.path;
	const commit = async (message: string): Promise<string> => {
		await gitIn(work, ["add", "-A"]);
		await gitIn(work, ["commit", "-q", "-m", message]);
		return gitIn(work, ["rev-parse", "HEAD"]);
	};
	try {
		await gitIn(work, ["init", "-q", "-b", "main"]);
		await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
		await gitIn(work, ["config", "user.name", "fixture"]);
		mkdirSync(join(work, "scripts"));
		mkdirSync(join(work, "tests", "cli"), { recursive: true });
		writeFileSync(join(work, "scripts", "affected-tests.ts"), `console.log(${JSON.stringify(corpusPath)});\n`);
		writeFileSync(join(work, manifestProducer), [
			'test "$#" -eq 1 && test "$1" = --stdout && test ! -e .git && test ! -e MANIFEST.tsv || exit 7',
			fault === "failure" ? "echo producer-failed >&2; exit 9" : fault === "empty" ? "exit 0"
				: `printf '%s\\n' '${manifestBytes.trimEnd()}'`,
		].join("\n") + "\n");
		writeFileSync(join(work, corpusPath), `
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
test("selected corpus receives the exact generated manifest", () => {
	const manifest = existsSync("MANIFEST.tsv") ? readFileSync("MANIFEST.tsv", "utf8") : null;
	expect(manifest).toBe(${JSON.stringify(manifestBytes)});
});
`);
		if (prepared) writeFileSync(join(work, "MANIFEST.tsv"), manifestBytes);
		const base = await commit("feat: manifest fixture base [test]");
		writeFileSync(join(work, "reviewed.txt"), "selected patch\n");
		const candidate = await commit("feat: manifest fixture candidate [test]");
		writeFileSync(join(work, "MANIFEST.tsv"), "dirty worktree bytes\n");
		writeFileSync(join(work, manifestProducer), "exit 8\n");
		let manifest: string | null = null;
		let productionRuns = 0;
		const execute: typeof run = async (argv, options) => {
			if (argv[0] === "sh" && argv.includes(manifestProducer)) {
				productionRuns++;
				if (fault === "truncated") return run(argv, { ...options, max_output_bytes: 1 });
			}
			if (argv.at(-1) === `./${corpusPath}` && options.cwd) {
				const file = join(options.cwd, "MANIFEST.tsv");
				manifest = existsSync(file) ? readFileSync(file, "utf8") : null;
			}
			return run(argv, options);
		};
		const result = await retestReparentedCandidate(work, base, candidate, execute);
		expect(readFileSync(join(work, "MANIFEST.tsv"), "utf8")).toBe("dirty worktree bytes\n");
		expect(readFileSync(join(work, manifestProducer), "utf8")).toBe("exit 8\n");
		return { result, manifest, productionRuns };
	} finally {
		scratch.cleanup();
	}
}

test("REPARENTMANIFEST1 control: generated manifest makes a selected corpus re-test green", async () => {
	expect(await selectedCorpusManifest(true)).toMatchObject({
		result: { status: "PASS", selected: [corpusPath], ran: 1, rc: 0 }, manifest: manifestBytes, productionRuns: 0,
	});
});

test("REPARENTMANIFEST1 planted: selected corpus passes after bare-archive preparation", async () => {
	expect(await selectedCorpusManifest(false)).toMatchObject({
		result: { status: "PASS", selected: [corpusPath], ran: 1, rc: 0 }, manifest: manifestBytes, productionRuns: 1,
	});
});

test("REPARENTMANIFEST1 producer defects leave the selected re-test unrun", async () => {
	for (const fault of ["failure", "empty", "truncated"] as const) {
		const actual = await selectedCorpusManifest(false, fault);
		expect(actual, fault).toMatchObject({
			result: { status: "UNRUN", selected: [corpusPath], ran: 0, failed: 0 }, manifest: null, productionRuns: 1,
		});
		expect(actual.result.detail).toContain(manifestProducer);
		expect(actual.result.detail).toContain({ failure: "producer-failed", empty: "empty", truncated: "truncated" }[fault]);
	}
});

type SelectedFixtureMode = "green" | "prior-tree" | "partial" | "skipped" | "cancelled";

type SelectedFixture = { work: string; base: string; candidate: string; priorTree: string; tree: string };

async function selectedFixture(files: Record<string, number>): Promise<SelectedFixture> {
	const work = ownedTmp("land-selected-remote-fixture").path;
	const commit = async (message: string): Promise<string> => {
		await gitIn(work, ["add", "-A"]);
		await gitIn(work, ["commit", "-q", "-m", message]);
		return await gitIn(work, ["rev-parse", "HEAD"]);
	};
	await gitIn(work, ["init", "-q", "-b", "main"]);
	await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
	await gitIn(work, ["config", "user.name", "fixture"]);
	for (const dir of ["scripts", "tests", ".github"]) mkdirSync(join(work, dir));
	const selector = join(work, "scripts", "affected-tests.ts");
	const selected = Object.keys(files);
	writeFileSync(selector, `console.log(${JSON.stringify(selected.join("\n"))});\n`);
	for (const file of selected) {
		writeFileSync(join(work, file), file.endsWith(".sh")
			? "test \"$(cat reviewed.txt)\" = 'reviewed bytes'\n"
			: 'import { expect, test } from "bun:test";\nimport { readFileSync } from "node:fs";\ntest("successor bytes", () => expect(readFileSync("reviewed.txt", "utf8")).toBe("reviewed bytes\\n"));\n');
	}
	writeFileSync(join(work, ".github", "core-test-timings.json"), JSON.stringify({ version: 1, files }));
	for (const file of ["suite-metrics.py", "full-suite-verdict-store.py", "full-suite-remote.py"]) {
		writeFileSync(join(work, "scripts", file), "raise AssertionError('only the injected coordinator may execute')\n");
	}
	const base = await commit("feat: successor base [test]");
	const priorTree = await gitIn(work, ["rev-parse", `${base}^{tree}`]);
	writeFileSync(selector, 'throw new Error("candidate must not replace the base selector");\n');
	writeFileSync(join(work, "reviewed.txt"), "reviewed bytes\n");
	const candidate = await commit("feat: re-parented candidate [test]");
	const tree = await gitIn(work, ["rev-parse", `${candidate}^{tree}`]);
	writeFileSync(join(work, "reviewed.txt"), "working copy must not be used\n");
	return { work, base, candidate, priorTree, tree };
}

function selectedRunner(fixture: SelectedFixture, mode: SelectedFixtureMode, local: string[] = []) {
	const calls: string[] = [];
	const planned: string[] = [];
	const checks = "e".repeat(64);
	const worker = "fixture-linux";
	const runtime = "bun-1.4.5/linux-x64/env-fixture";
	const encoder = new TextEncoder();
	const result = (text = "", rc = 0, cancelled = false): RunResult => ({
		rc, stdout: encoder.encode(text), stderr: new Uint8Array(), timed_out: cancelled, killed: cancelled,
		truncated: false, total_truncated: false, elapsed_s: 0, captured_bytes: text.length,
		streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null,
	});
	const execute: typeof run = async (argv, options) => {
		const arg = (flag: string) => String(argv[argv.indexOf(flag) + 1]);
		if (argv.includes("full-suite-verdict-store")) {
			if (argv.includes("timings")) return result(join(fixture.work, "timings"));
			if (argv.includes("local-required")) return result(local.join("\n"));
		}
		if (argv.includes("suite-metrics") && argv.includes("identity")) return result(checks);
		if (argv.includes("full-suite-remote")) {
			const dir = arg("--out");
			if (argv.includes("plan")) {
				calls.push("plan");
				expect(arg("--commit")).toBe(fixture.candidate);
				expect(arg("--tree")).toBe(fixture.tree);
				expect(arg("--checks")).toBe(checks);
				expect(argv.includes("--selection")).toBe(true);
				const localFiles = readFileSync(arg("--local-required"), "utf8").trim().split("\n").filter(Boolean);
				expect(localFiles).toEqual(local);
				const fileList: string = readFileSync(arg("--files"), "utf8");
				planned.push(...fileList.trim().split("\n").filter((file) => !local.includes(file)));
				writeFileSync(join(dir, "plan.json"), JSON.stringify({
					repo: fixture.work, commit: fixture.candidate, tree: fixture.tree, role: "main", checks,
					local_required: local, shards: [{ worker, files: planned }], tool_pins: { bun: "1.4.5" },
				}));
				return result();
			}
			calls.push("run");
			if (mode === "cancelled") return result("", 1, true);
			const files = mode === "partial" ? planned.slice(1) : planned;
			writeFileSync(join(dir, "shards.json"), JSON.stringify([{ worker, runtime, files, verdict: "PASS" }]));
			writeFileSync(join(dir, "rows.json"), JSON.stringify(files.map((path) => ({
				path, runner: path.endsWith(".sh") ? "sh" : "bun", worker, origin: "remote",
				closure: { kind: "whole-source-tree", tree: mode === "prior-tree" ? fixture.priorTree : fixture.tree },
				complete: true, rc: 0, test_count: mode === "skipped" ? 0 : 1, test_failures: 0,
				timed_out: false, killed: false,
			}))));
			return result();
		}
		if (argv[0] === "bun" && argv[1] === "test") calls.push(String(argv.at(-1)));
		return run(argv, options);
	};
	return { execute, calls, planned };
}

test("LANDRETESTREMOTE1 small and large selections run remote first and preserve publication rules", async () => {
	// RETESTREMOTE1: a selection that would fit the local budget still runs on the workers, never on the Studio.
	const fast = await selectedFixture({ "tests/small.test.ts": 500 });
	const small = selectedRunner(fast, "green");
	expect(await retestReparentedCandidate(fast.work, fast.base, fast.candidate, small.execute))
		.toMatchObject({ status: "PASS", selected: ["tests/small.test.ts"], ran: 1 });
	expect(small.calls).toEqual(["plan", "run"]);
	expect(small.planned).toEqual(["tests/small.test.ts"]);
	// An UNRUN remote result falls back to the Studio only when the selection fits its budget.
	const fallback = selectedRunner(fast, "cancelled");
	expect(await retestReparentedCandidate(fast.work, fast.base, fast.candidate, fallback.execute))
		.toMatchObject({ status: "PASS", selected: ["tests/small.test.ts"], ran: 1 });
	expect(fallback.calls).toEqual(["plan", "run", "./tests/small.test.ts"]);

	const paths = ["tests/a-long.test.ts", "tests/b-script.test.sh", "tests/z-mac.test.ts"];
	// A single measured long file is enough to offload, not a test-count threshold.
	const large = await selectedFixture({ [paths[1]!]: 500, [paths[2]!]: 500, [paths[0]!]: 610_000 });
	const remote = selectedRunner(large, "green", paths.slice(2));
	expect(await retestReparentedCandidate(large.work, large.base, large.candidate, remote.execute))
		.toMatchObject({ status: "PASS", selected: paths, ran: 3 });
	expect(remote.planned).toEqual(paths.slice(0, 2));
	expect(remote.calls.filter((call) => call.startsWith("./"))).toEqual(["./tests/z-mac.test.ts"]);

	expectRedRetestRefusesPublication(true);
});

test("LANDRETESTREMOTE1 planted exhausted or foreign result leaves land unqualified", async () => {
	const files = { "tests/a.test.ts": 350_000, "tests/b.test.ts": 320_000 };
	const fixture = await selectedFixture(files);
	for (const mode of ["prior-tree", "partial", "skipped", "cancelled"] as const) {
		const remote = selectedRunner(fixture, mode);
		const result = await retestReparentedCandidate(fixture.work, fixture.base, fixture.candidate, remote.execute);
		expect(result, `oversized selection with ${mode} cannot qualify the successor`)
			.toMatchObject({ status: "UNRUN", selected: Object.keys(files), ran: 0, failed: 0 });
		expect(remote.calls).toEqual(["plan", "run"]);
	}
});
