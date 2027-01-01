/** REPLAYABLE1 (ompkit-fp72.135.3.71): bead admission refuses acceptance `omp-kit verify` cannot replay.
 *
 * Every lint verdict here comes from the real seat entries (scripts/br-create-lint.py and
 * scripts/br-update-lint.py, through bead_lint.py and scripts/box-lint.ts) against a fake `br`
 * serving fixture rows; every verify verdict comes from src/verify.ts verifyBead on a fixture repo.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseBoxes, verifyBead } from "../../src/verify.ts";
import { changeIdentity, writeApproval, type ChangeIdentity } from "../../src/approval-binding.ts";
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";

afterAll(cleanupAllOwnedTmp);
const harness = process.env.GRADE_WAVE_SCRATCH || undefined;
const base = ownedTmp("bead-replayable", harness === undefined ? {} : { root: harness }).path;
const scripts = join(import.meta.dir, "..", "..", "scripts");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const PRIOR_ART = "GOAL: fixture bead for a lint test; measured by this test.\nNATIVE: none needed for a fixture.\nEXISTING: none, a fixture.\nDECISION: EXTEND the lint under test; no new tool.\nBEST: none, a fixture.";
const DESCRIPTION = `WHAT: (a) a widget. WHY: needed.\n${PRIOR_ART}`;
let serial = 0;
// Reuse one executable inode: cold launches of many new scripts can consume
// the real reader's deadline before the fixture runs. Each alias still reads
// its own immutable rows; no tracker result or grammar verdict is shared.
const trackerScript = join(base, "fixture-br");
writeFileSync(trackerScript, '#!/bin/sh\ncase " $* " in *" show "*|*" list "*) cat "${0%/*}/rows.json"; exit 0;; esac\nexit 2\n', { mode: 0o755 });

/** A fake `br` whose `show` and `list` print the rows in bead.json; anything else exits 2. */
function fakeBr(rows: unknown[]): { dir: string; br: string } {
	const dir = join(base, `t${++serial}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "rows.json"), JSON.stringify(rows));
	const br = join(dir, "br");
	symlinkSync(trackerScript, br);
	return { dir, br };
}

async function lint(script: "br-create-lint.py" | "br-update-lint.py", argv: string[], rows: unknown[], extraEnv: Record<string, string> = {}): Promise<{ rc: number | null; err: string }> {
	const { dir, br } = fakeBr(rows);
	const prefix = script === "br-create-lint.py" ? "BR_CREATE" : "BR_UPDATE";
	const r = await run(["python3", join(scripts, script), ...argv], { cwd: dir, deadline_s: 60, env: { ...process.env, [`${prefix}_REAL`]: br, [`${prefix}_PROJECT`]: dir, ...extraEnv } as Record<string, string> });
	return { rc: r.rc, err: decode(r.stderr) };
}

const create = (acceptance: string) => lint("br-create-lint.py", ["create", "Replayable fixture", "-t", "task", "-l", "gate", "--description", DESCRIPTION, "--acceptance", acceptance], []);
const LEGACY_BOX = "- [ ] [a] [build] the old parser handles tags; planted negative: an untagged line is refused";
const stored = { id: "rp-1", title: "Legacy fixture", status: "in_progress", priority: 2, issue_type: "task", labels: ["gate"], description: DESCRIPTION, acceptance_criteria: LEGACY_BOX, created_at: "2026-10-20T00:00:00Z", dependencies: [] };
const update = (...flags: string[]) => lint("br-update-lint.py", ["update", "rp-1", ...flags], [stored]);

test("REPLAYABLE1 planted negative: a create whose non-[v] box names no backticked command is refused, naming the box and the corrected shape", async () => {
	const box = "- [ ] [a] [build] the widget builds; planted negative: bad input is refused";
	const res = await create(box);
	expect(res.rc).toBe(4);
	expect(res.err).toContain("LINT_REFUSED r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE box 1");
	expect(res.err).toContain(JSON.stringify(box));
	expect(res.err).toContain("names no backticked command; corrected shape: - [ ] [a] [build] <what it proves> `<one bounded command>` -> rc 0");
});

test("TESTPATH1 planted: a bare relative bun test path is refused naming the file; a ./ path is admitted", async () => {
	const bare = await create("- [ ] [a] [build] control: the suite passes `bun test tests/cli/x.test.ts -t X` -> rc 0\n- [ ] [b] [build] planted: the suite fails `false` -> rc 1");
	expect(bare.rc).toBe(4);
	expect(bare.err).toContain("runs bun test on a bare relative path (tests/cli/x.test.ts)");
	expect(bare.err).toContain("./tests/cli/x.test.ts");
	const ok = await create("- [ ] [a] [build] control: the suite passes `bun test ./tests/cli/x.test.ts -t X` -> rc 0\n- [ ] [b] [build] planted: the suite fails `false` -> rc 1");
	expect(ok.rc, ok.err).toBe(0);
	expect(ok.err).not.toContain("LINT_REFUSED");
});

test("REPLAYABLE1 planted negative: a multi-letter tag [a,b] is refused as a tag run verify cannot replay", async () => {
	const res = await create("- [ ] [a,b] [build] the widget builds `true` -> rc 0; planted negative: bad input is refused");
	expect(res.rc).toBe(4);
	expect(res.err).toContain("box 1 \"- [ ] [a,b] [build]");
	expect(res.err).toContain("has a tag run that is not one scope letter a-z then one phase");
});

function expectAdmitted(result: { rc: number; err: string }) {
	expect(result.rc).toBe(0);
	expect(result.err).toContain("bead-lint: not-admissible: no control box:");
	expect(result.err).not.toContain("LINT_REFUSED");
}
test("REPLAYABLE1 control: the same create with a backticked command and an arrow expected outcome is admitted", async () => {
	const res = await create("- [ ] [a] [build] the widget builds; planted negative: bad input is refused `true` -> rc 0\n- [ ] [v] [live] verification note, never replayed");
	expectAdmitted(res);
});

const QUOTED_OBLIGATIONS = [
	"- [ ] [a] [build] the seat moves it with `br update <id> --status in_review` once `true` -> rc 0",
	"- [ ] [a] [build] a fresh `scratch new` dir is used; replay `true` -> rc 0",
	"- [ ] [a] [build] `brew list --versions` shows the pin; `true` -> rc 0",
	"- [ ] [a] [build] the worker must `ask` before acting `true` -> rc 0",
	"- [ ] [a] [build] an arrow with no expected outcome `true` ->; planted negative refused",
];

test("REPLAYABLE1 planted: a box whose first backticked span is quoted obligation text (not followed by -> or expect:) is refused with the fix; the correct shape is admitted", async () => {
	for (const box of QUOTED_OBLIGATIONS) {
		const res = await create(box);
		expect({ box, rc: res.rc }).toEqual({ box, rc: 4 });
		expect(res.err).toContain(`box 1 ${JSON.stringify(box)} has a first backticked span not followed by -> <expected> or expect: <expected>, so verify would run that text unjudged; quote an obligation's own backticks with single quotes, or put Replay \`<cmd>\` -> <expected>; first`);
	}
	expectAdmitted(await create("- [ ] [a] [build] Replay `true` -> rc 0; the seat moves it with 'br update rp-1 --status in_review'; planted negative refused"));
	expectAdmitted(await create("- [ ] [a] [build] the widget builds `true` expect: rc 0; planted negative refused"));
});

const ARROW_BEFORE = [
	"- [ ] [a] [build] status open -> in_review is recorded `true` -> rc 0",
	"- [ ] [a] [landed] the open->closed move lands `sh scripts/ok.sh` -> prints ok; planted negative refused",
];

test("REPLAYABLE1 planted: a box with -> in its obligation text before the first backticked span is refused with the fix; the quoted-arrow and Replay-first shapes are admitted", async () => {
	for (const box of ARROW_BEFORE) {
		const res = await create(box);
		expect({ box, rc: res.rc }).toEqual({ box, rc: 4 });
		expect(res.err).toContain(`box 1 ${JSON.stringify(box)} has -> before its first backticked span, so the obligation's arrow reads as the expected outcome; quote the obligation's arrow ('->'), or put Replay \`<cmd>\` -> <expected>; first`);
	}
	expectAdmitted(await create("- [ ] [a] [build] status open '->' in_review is recorded `true` -> rc 0; planted negative refused"));
	expectAdmitted(await create("- [ ] [a] [build] Replay `true` -> rc 0; status open -> in_review is recorded; planted negative refused"));
});

test("REPLAYABLE1 legacy: an update that leaves a non-replayable box unchanged is admitted and reports it; a new commandless box is refused", async () => {
	expect(await update("--title", "Legacy fixture, renamed")).toEqual({ rc: 0, err: "" });
	const kept = await update("--acceptance-criteria", `${LEGACY_BOX.replace("- [ ]", "- [x]")}\n- [ ] [a] [landed] the new path runs \`true\` -> rc 0`);
	expect(kept.rc).toBe(0);
	expect(kept.err).toContain("ACCEPTANCE_NOT_REPLAYABLE_LEGACY rp-1: unchanged boxes omp-kit verify cannot replay (reported, not refused): box 1");
	const added = await update("--add-acceptance", "[a] [landed] the new path runs; planted negative: bad input refused");
	expect(added.rc).toBe(4);
	expect(added.err).toContain("r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE box 2");
	// The untouched box 1 rides the legacy notice, never the refusal line.
	expect(added.err.split("\n").find(line => line.includes("LINT_REFUSED"))).not.toContain("box 1 ");
	expect(added.err).toContain("ACCEPTANCE_NOT_REPLAYABLE_LEGACY rp-1: unchanged boxes omp-kit verify cannot replay (reported, not refused): box 1");
	const changed = await update("--acceptance-criteria", LEGACY_BOX.replace("old parser", "new parser"));
	expect(changed.rc).toBe(4);
	expect(changed.err).toContain("r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE box 1");
});

/** The claim gate as each caller runs it: br-shim.sh (gate only) and the kit-flywheel-guard extension (full update lint). */
const CALLERS: [string, Record<string, string>][] = [["shim", { BR_UPDATE_REPLAYABLE_ONLY: "1" }], ["extension", {}]];
const REWRITTEN = "- [ ] [a] [build] the old parser handles tags; planted negative: an untagged line is refused `true` -> rc 0";

for (const [caller, env] of CALLERS) {
	for (const move of [["--claim"], ["--status", "in_review"]]) {
		test(`REPLAYABLE1.claim planted (${caller}, ${move.join(" ")}): a legacy bead with a commandless box is refused REFUSED_NOT_REPLAYABLE naming the box and the fix; rewritten, it is admitted`, async () => {
			const refused = await lint("br-update-lint.py", ["update", "rp-1", ...move], [stored], env);
			expect(refused.rc).toBe(4);
			expect(refused.err).toContain("LINT_REFUSED REFUSED_NOT_REPLAYABLE");
			expect(refused.err).toContain(`REFUSED_NOT_REPLAYABLE box 1 ${JSON.stringify(LEGACY_BOX)} names no backticked command; corrected shape: - [ ] [a] [build] <what it proves> \`<one bounded command>\` -> rc 0`);
			const admitted = await lint("br-update-lint.py", ["update", "rp-1", ...move], [{ ...stored, acceptance_criteria: REWRITTEN }], env);
			expect(admitted.rc).toBe(0);
			expect(admitted.err).not.toContain("REFUSED_NOT_REPLAYABLE");
		});
	}
}

test("REPLAYABLE1.claim planted: a bead with no box in the verify grammar is refused at claim; a claim that rewrites the boxes in the same command is judged on the new text", async () => {
	const untagged = { ...stored, acceptance_criteria: "- [ ] AC1: the parser handles tags" };
	const refused = await lint("br-update-lint.py", ["update", "rp-1", "--claim"], [untagged], { BR_UPDATE_REPLAYABLE_ONLY: "1" });
	expect(refused.rc).toBe(4);
	expect(refused.err).toContain("REFUSED_NOT_REPLAYABLE no acceptance box verify can replay");
	const rewritten = await lint("br-update-lint.py", ["update", "rp-1", "--claim", "--acceptance-criteria", REWRITTEN], [untagged]);
	expect(rewritten.err).not.toContain("REFUSED_NOT_REPLAYABLE");
	// Workflow moves other than a claim or review entry stay ungated.
	expect(await lint("br-update-lint.py", ["update", "rp-1", "--status", "blocked"], [untagged], { BR_UPDATE_REPLAYABLE_ONLY: "1" })).toEqual({ rc: 0, err: "" });
});

const SUFFIX_BOX = "- [ ] [a] [build] planted negative: an ignored output obligation is refused `true` -> rc 0; status=PUBLISHED";

test.each(["in_progress", "closed"])("#57579 strict create refuses an assertion-like suffix (status %s)", async status => {
	const result = await lint("br-create-lint.py", ["create", "Strict create fixture", "-t", "task", "-l", "gate", "--description", DESCRIPTION, "--acceptance", SUFFIX_BOX, "--status", status], []);
	expect(result.rc, result.err).toBe(4);
	expect(result.err).toContain("LINT_REFUSED r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE");
});

test.each(["default", "open"])("#57466 strict draft create refuses an assertion-like suffix (status %s)", async status => {
	const flags = status === "default" ? [] : ["--status", status];
	const result = await lint("br-create-lint.py", ["create", "Open create fixture", "-t", "task", "-l", "gate", "--description", DESCRIPTION, "--acceptance", SUFFIX_BOX, ...flags], []);
	expect(result.rc, result.err).toBe(4);
	expect(result.err).toContain("LINT_REFUSED r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE ASSERTION_LIKE_SUFFIX box 1");
});

test("#57579 clean in_progress create is accepted", async () => {
	const result = await lint("br-create-lint.py", ["create", "Strict create control", "-t", "task", "-l", "gate", "--description", DESCRIPTION, "--acceptance", REWRITTEN, "--status", "in_progress"], []);
	expectAdmitted(result);
});

test("#57579 active content edits cannot demote an assertion-like suffix", async () => {
	const result = await update("--acceptance", SUFFIX_BOX);
	expect(result.rc, result.err).toBe(4);
	expect(result.err).toContain("LINT_REFUSED r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE");
});

test("#57551 an open draft suffix does not exempt an unsourced primary assertion", async () => {
	const box = SUFFIX_BOX.replace("rc 0", 'prints "token not emitted by true"');
	const result = await lint("br-update-lint.py", ["update", "rp-1", "--acceptance", box], [{ ...stored, status: "open" }]);
	expect(result.rc, result.err).toBe(4);
	expect(result.err).toContain("unsourced-expectation");
});

test("#57551 a content edit combined with a workflow flag stays strict even on an open bead", async () => {
	const result = await lint("br-update-lint.py", ["update", "rp-1", "--acceptance", SUFFIX_BOX, "--priority", "1"], [{ ...stored, status: "open" }]);
	expect(result.rc, result.err).toBe(4);
	expect(result.err).toContain("LINT_REFUSED r-verify-replayable:ACCEPTANCE_NOT_REPLAYABLE");
});

/** The fixture repo verify exports: one commit, so every replayable box has something to run. */
async function exportRepo(): Promise<{ dir: string; sha: string }> {
	const dir = join(base, "export-repo");
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "ok.sh"), "#!/bin/sh\necho ok\n");
	const git = async (...args: string[]) => {
		const r = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", ...args], { cwd: dir, deadline_s: 60 });
		if (r.rc !== 0) throw new Error(`git ${args.join(" ")}: ${decode(r.stderr)}`);
		return decode(r.stdout).trim();
	};
	await git("init", "-q");
	await git("add", "-A");
	await git("commit", "-q", "-m", "fixture [test]");
	const origin = join(base, "export-origin.git");
	const originInit = await run(["git", "init", "--bare", "-q", origin], { cwd: base, deadline_s: 60 });
	if (originInit.rc !== 0) throw new Error(`origin init -> ${originInit.rc}: ${decode(originInit.stderr)}`);
	await git("remote", "add", "origin", origin);
	await git("push", "-q", "origin", "HEAD:main");
	return { dir, sha: await git("rev-parse", "HEAD") };
}

const verifyCache = new Map<string, Promise<boolean>>();
const identityCache = new Map<string, Promise<ChangeIdentity | null>>();
/** Does `omp-kit verify` refuse this acceptance ACCEPTANCE_NOT_REPLAYABLE? (dry run against a fake tracker). */
function verifyRefuses(acceptance: string, repo: { dir: string; sha: string }): Promise<boolean> {
	const key = `${repo.sha}\0${acceptance}`;
	const cached = verifyCache.get(key);
	if (cached !== undefined) return cached;
	const pending = verifyRefusesOnce(acceptance, repo);
	verifyCache.set(key, pending);
	return pending;
}

async function verifyRefusesOnce(acceptance: string, repo: { dir: string; sha: string }): Promise<boolean> {
	const { dir, br } = fakeBr([{ id: "kit-1", status: "in_review", assignee: "Author", updated_at: "2026-10-26T00:00:00Z", labels: [], acceptance_criteria: acceptance }]);
	const beads = join(dir, ".beads");
	mkdirSync(beads);
	const database = join(beads, "beads.db");
	writeFileSync(database, "");
	// AUTHORVERIFY1 (ompkit-az30ri): every close now rests on the reviewer's recorded approval, so the fixture
	// records one for this bead's acceptance and the export, in a fixture-owned state dir.
	const fixtureEnv = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}`, BR_REAL: br, BEADS_DB: database, BEADS_DIR: beads, XDG_STATE_HOME: join(dir, "kit-state") } as Record<string, string>;
	const identityKey = `${repo.dir}\0${repo.sha}`;
	let pendingIdentity = identityCache.get(identityKey);
	if (pendingIdentity === undefined) {
		pendingIdentity = Promise.resolve(changeIdentity(repo.dir, repo.sha, fixtureEnv));
		identityCache.set(identityKey, pendingIdentity);
	}
	const identity = await pendingIdentity;
	if (identity === null) throw new Error("fixture identity unreadable");
	writeApproval(fixtureEnv, {
		schema: 1, bead: "kit-1", export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256,
		acceptance_sha256: acceptanceDigest(parseBoxes(acceptance)), approved_classes: [...identity.classes],
		reviewer: "Reviewer", time: "2026-10-26T00:00:00.000Z",
	});
	// Native preflight prefers BR_REAL; verify's later show uses PATH. Bind both
	// readers to this same fixture without discarding runtime identity or trust.
	const res = await verifyBead({
		bead: "kit-1", exportSha: repo.sha, repo: repo.dir, actor: "Peer", dryRun: true, lesson: "replayability fixture",
		env: fixtureEnv,
	});
	if (!["ACCEPTANCE_NOT_REPLAYABLE", "DRY_RUN", "PENDING"].includes(res.code)) {
		throw new Error(`fixture verify returned ${res.code} for ${JSON.stringify(acceptance)}:\n${res.log}`);
	}
	return res.code === "ACCEPTANCE_NOT_REPLAYABLE";
}

const lintCache = new Map<string, Promise<boolean>>();
/** Does the create lint refuse it r-verify-replayable? (other checks do not count). */
const lintRefuses = (acceptance: string): Promise<boolean> => {
	const cached = lintCache.get(acceptance);
	if (cached !== undefined) return cached;
	const pending = create(acceptance).then(res => res.err.includes("r-verify-replayable"));
	lintCache.set(acceptance, pending);
	return pending;
};

const ALL_LIVE = "- [ ] [a] [live] on the installed kit `sh scripts/ok.sh` -> rc 0; planted negative refused";
const PARITY: string[] = [
	"- [ ] [a] [build] widget builds `sh scripts/ok.sh` -> prints ok; planted negative refused",
	"- [ ] [a] [build] widget builds and the UI looks right; planted negative refused",
	"- [ ] [a,b] [build] widget builds `sh scripts/ok.sh` -> rc 0; planted negative refused",
	"- [ ] [a] [b] [build] widget builds `sh scripts/ok.sh` -> rc 0; planted negative refused",
	"- [ ] [a] [after 7d] widget holds `sh scripts/ok.sh` -> rc 0; planted negative refused",
	"- [ ] [a] `sh scripts/ok.sh` -> rc 0 letter only, no phase; planted negative refused",
	"- [ ] [build] phase only `sh scripts/ok.sh` -> rc 0; planted negative refused",
	ALL_LIVE,
	"- [x] [a] [build] ticked but names no command; planted negative refused",
	"- [ ] [v] [live] verification note\n- [ ] [a] [landed] widget lands `sh scripts/ok.sh` -> rc 0; planted negative refused",
	"- [ ] [a] [build] exit-only `sh scripts/ok.sh`; planted negative refused",
	...QUOTED_OBLIGATIONS,
	"- [ ] [a] [build] Replay `sh scripts/ok.sh` -> prints ok; obligation 'br update <id> --status in_review'",
	...ARROW_BEFORE,
	"- [ ] [a] [build] status open '->' in_review `sh scripts/ok.sh` -> prints ok",
	"- [ ] [a] [build] Replay `sh scripts/ok.sh` -> prints ok; status open -> in_review",
];

/** Fixtures on which a judge disagrees with what verify does. */
async function divergences(judge: (acceptance: string) => Promise<boolean> | boolean, repo: { dir: string; sha: string }): Promise<string[]> {
	const rows = await Promise.all(PARITY.map(async acceptance => {
		const [judged, verified] = await Promise.all([judge(acceptance), verifyRefuses(acceptance, repo)]);
		return { acceptance, judged, verified };
	}));
	return rows.filter(row => row.judged !== row.verified).map(row => row.acceptance);
}

test("REPLAYABLE1 parity: on every fixture box the create lint refuses exactly what omp-kit verify refuses ACCEPTANCE_NOT_REPLAYABLE", async () => {
	const repo = await exportRepo();
	const diverged = await divergences(lintRefuses, repo);
	// Two allowed splits: MINDS1-S1's literal prints box (create lint refuses, verify replays) and
	// ALLLIVE1's all-[live] bead (verify refuses as a whole-bead needs-spec rule, create lint admits its box grammar).
	expect(diverged.length).toBeGreaterThan(0);
	for (const acceptance of diverged) {
		if (acceptance === ALL_LIVE) {
			expect(await verifyRefuses(acceptance, repo)).toBe(true);
			expect(await lintRefuses(acceptance)).toBe(false);
			continue;
		}
		expect(acceptance).toMatch(/->\s*prints\s+/i);
		expect(await verifyRefuses(acceptance, repo)).toBe(false);
		expect(await lintRefuses(acceptance)).toBe(true);
	}
	const verdicts = await Promise.all(PARITY.map(async acceptance => [await verifyRefuses(acceptance, repo), await lintRefuses(acceptance)]));
	expect(verdicts.filter(([v]) => v).length).toBeGreaterThanOrEqual(5);
	expect(verdicts.filter(([verify]) => !verify).length).toBeGreaterThanOrEqual(5);
	// Planted second copy of the grammar (letter AND phase required, as the pre-REPLAYABLE1 docs read it):
	// verify replays the letter-only and phase-only boxes this judge refuses, and the parity check names them.
	const secondCopy = (acceptance: string) => !acceptance.split("\n").every(line => line.startsWith("- [ ] [v]") || /^- \[[ xX]\] \[[a-z]\] \[(?:build|landed|live|after)\] [^`]*`[^`]+`/.test(line));
	// It also admits every box whose first span is not the judged command (exit-only and quoted obligations)
	// and every box with an obligation arrow before its command.
	expect(await divergences(secondCopy, repo)).toEqual([PARITY[5]!, PARITY[6]!, ALL_LIVE, PARITY[10]!, ...QUOTED_OBLIGATIONS, ...ARROW_BEFORE]);
}, 120_000);
