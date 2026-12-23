/** LANDREBASE1 (ompkit-t5bco): a moved origin/main rebases the reviewed patch and lands it, or refuses. */
// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliResult, ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import type * as LandModule from "../../src/land.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// The regression replays against the exact parent implementation without switching the checkout.
const { LAND_REBASE_MAX_RETRIES, landCommand, parseRawDiff, patchIdentityDrift } =
	(await import(process.env.LAND_REBASE_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.round(fixtureDeadlineS(60) * 1000));

/** Run landCommand in this process from `cwd` with case-local land locks, restoring the process state afterwards.
 * PRBRANCH1 (J-2026-12-11-34): these fixtures push to an isolated local bare remote that no pull request can
 * carry, so the call declares that scope the way private-index-land.helpers.ts does and restores it afterwards
 * - a process-wide seed would hide the next file in the same Bun process (guide item 70c). The seam is ignored
 * on a GitHub origin. */
async function landIn(cwd: string, flags: [string, string | true][]) {
	const before = process.cwd();
	const scope = process.env.OMP_KIT_PR_CI_SCOPE;
	const stateHome = process.env.XDG_STATE_HOME;
	try {
		process.chdir(cwd);
		process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
		process.env.XDG_STATE_HOME = join(cwd, ".git", "fixture-state");
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await landCommand(request);
	} finally {
		if (scope === undefined) delete process.env.OMP_KIT_PR_CI_SCOPE;
		else process.env.OMP_KIT_PR_CI_SCOPE = scope;
		if (stateHome === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = stateHome;
		process.chdir(before);
	}
}

const LINES = Array.from({ length: 10 }, (_, index) => `line${String(index + 1).padStart(2, "0")}`);

/** The candidate replaces line 03. The peer's advance either collides with it, sits inside its hunk
 * context, or touches nothing it does, which is exactly the three fates a rebase can have. */
type MovedTip = { work: string; bare: string; base: string; candidate: string; tip: string };

async function movedTip(kind: "conflict" | "context" | "rename" | "disjoint" | "stack"): Promise<MovedTip> {
	const work = ownedTmp("land-rebase-work").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	writeFileSync(join(work, "file.txt"), `${LINES.join("\n")}\n`);
	await git(["add", "--", "file.txt"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	if (kind === "stack") {
		writeFileSync(join(work, "prerequisite.txt"), "reviewed prerequisite\n");
		await git(["add", "--", "prerequisite.txt"]);
		await git(["commit", "-q", "-m", "feat: stack prerequisite [test]"]);
	}
	const candidateLines = [...LINES];
	candidateLines[2] = "line03 candidate";
	writeFileSync(join(work, "file.txt"), `${candidateLines.join("\n")}\n`);
	await git(["commit", "-q", "-a", "-m", "feat: candidate [test]"]);
	const candidate = await git(["rev-parse", "HEAD"]);
	const bare = ownedTmp("land-rebase-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await git(["remote", "add", "origin", bare]);
	await git(["switch", "-q", "-c", "advance", base]);
	const peerLines = [...LINES];
	if (kind === "conflict") peerLines[2] = "line03 peer";
	if (kind === "context") peerLines[4] = "line05 peer";
	if (kind === "rename") {
		// The same change, reached through a different path: git follows the rename and the merge is clean,
		// so only the patch header tells the reviewer's bytes from the published ones.
		await git(["mv", "file.txt", "doc.txt"]);
	} else {
		writeFileSync(join(work, "file.txt"), `${peerLines.join("\n")}\n`);
		await git(["add", "--", "file.txt"]);
	}
	if (kind === "disjoint" || kind === "stack") {
		writeFileSync(join(work, "peer.txt"), "peer\n");
		await git(["add", "--", "peer.txt"]);
	}
	await git(["commit", "-q", "-m", "feat: peer advance [test]"]);
	const tip = await git(["rev-parse", "HEAD"]);
	await git(["push", "-q", "origin", "HEAD:refs/heads/main"]);
	await git(["switch", "-q", "main"]);
	return { work, bare, base, candidate, tip };
}

/** The candidate pins a land leaves behind, so a refused re-parent can be held to creating no ref. */
async function candidatePins(work: string): Promise<string[]> {
	const result = await run(["git", "-C", work, "for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"], { deadline_s: fixtureDeadlineS(10) });
	if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).split("\n").filter((line) => line !== "");
}

function ledgerRows(work: string): Record<string, unknown>[] {
	const ledger = join(work, ".git", "omp-kit", "land-tip-events.jsonl");
	if (!existsSync(ledger)) return [];
	return readFileSync(ledger, "utf8").trim().split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Nothing reached origin: the reviewed candidate, and anything a refused rebase made, stay unpublished. */
async function expectOnlyTipOnOrigin(fixture: MovedTip): Promise<void> {
	const head = await run(["git", "-C", fixture.bare, "rev-parse", "refs/heads/main"], { deadline_s: fixtureDeadlineS(10) });
	expect(new TextDecoder().decode(head.stdout).trim()).toBe(fixture.tip);
}

test("LANDSTACK1 refuses the head of a stack before pinning or changing origin", async () => {
	const fixture = await movedTip("stack");
	const result = await landIn(fixture.work, [["--exact-parent", fixture.candidate], ["--apply", true], ["--yes", true]]);
	await expectOnlyTipOnOrigin(fixture);
	expect(await candidatePins(fixture.work)).toEqual([]);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_STACK_REFUSED");
});

test("planted: a rebase that conflicts with the new tip refuses, names the conflict and publishes nothing", async () => {
	const fixture = await movedTip("conflict");
	const result = await landIn(fixture.work, [["--exact-parent", fixture.candidate], ["--apply", true], ["--yes", true]]);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CONFLICT");
	expect(result.errors?.[0]?.message).toContain("file.txt");
	// The discarded attempt is still visible in the ledger, and nothing reached origin.
	const rows = ledgerRows(fixture.work);
	expect(rows.map((row) => row.event)).toEqual(["NOT_TIP"]);
	expect(rows[0]?.candidate).toBe(fixture.candidate);
	await expectOnlyTipOnOrigin(fixture);
	// A refused re-parent creates no ref at all, which is what its refusal text promises.
	expect(await candidatePins(fixture.work)).toEqual([]);
});

test("planted: a rebase that changes a hunk of the reviewed patch refuses instead of landing", async () => {
	const fixture = await movedTip("context");
	const result = await landIn(fixture.work, [["--exact-parent", fixture.candidate], ["--apply", true], ["--yes", true]]);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CHANGED");
	// The range-diff evidence rides in the refusal, so the operator sees the hunks that moved.
	expect(result.errors?.[0]?.message).toContain("range-diff");
	await expectOnlyTipOnOrigin(fixture);
	expect(await candidatePins(fixture.work)).toEqual([]);
});

test("planted: a tip that renames the reviewed file changes its patch header and refuses", async () => {
	const fixture = await movedTip("rename");
	const result = await landIn(fixture.work, [["--exact-parent", fixture.candidate], ["--apply", true], ["--yes", true]]);
	// The merge is clean and the tree is the one git would publish; only range-diff sees that the reviewer
	// approved a patch against file.txt and this one edits doc.txt.
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CHANGED");
	expect(result.errors?.[0]?.message).toContain("range-diff");
	expect(ledgerRows(fixture.work).map((row) => row.event)).toEqual(["NOT_TIP"]);
	await expectOnlyTipOnOrigin(fixture);
	expect(await candidatePins(fixture.work)).toEqual([]);
});

type TwoMove = { work: string; bare: string; candidate: string; tip1: string; tip2: string };

/** The state four reviews missed: tip1 (disjoint, so the first re-parent is clean and pins) then tip2
 * (rewrites the reviewed line, so the second re-parent conflicts). */
async function twoMoveRepo(): Promise<TwoMove> {
	const work = ownedTmp("land-rebase-twomove").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	const lines = Array.from({ length: 10 }, (_, index) => `line${String(index + 1).padStart(2, "0")}`);
	writeFileSync(join(work, "file.txt"), `${lines.join("\n")}\n`);
	await git(["add", "--", "file.txt"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	const candidateLines = [...lines];
	candidateLines[2] = "line03 candidate";
	writeFileSync(join(work, "file.txt"), `${candidateLines.join("\n")}\n`);
	await git(["commit", "-q", "-a", "-m", "feat: candidate [test]"]);
	const candidate = await git(["rev-parse", "HEAD"]);
	const bare = ownedTmp("land-rebase-twomove-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await git(["remote", "add", "origin", bare]);
	await git(["switch", "-q", "-c", "advance", base]);
	writeFileSync(join(work, "first.txt"), "first\n");
	await git(["add", "--", "first.txt"]);
	await git(["commit", "-q", "-m", "feat: first advance [test]"]);
	const tip1 = await git(["rev-parse", "HEAD"]);
	const tip2Lines = [...lines];
	tip2Lines[2] = "line03 tip";
	writeFileSync(join(work, "file.txt"), `${tip2Lines.join("\n")}\n`);
	await git(["commit", "-q", "-a", "-m", "feat: second advance [test]"]);
	const tip2 = await git(["rev-parse", "HEAD"]);
	await git(["push", "-q", "origin", `${tip1}:refs/heads/first`, `${tip2}:refs/heads/second`]);
	await git(["push", "-q", "origin", `${tip1}:refs/heads/main`]);
	await git(["switch", "-q", "main"]);
	return { work, bare, candidate, tip1, tip2 };
}

/** A `git` for the child process that rewrites origin/main per fetch; `lockPins` also leaves a stale
 * `<ref>.lock` behind each candidate pin, which is how a killed land's residue makes a delete fail. */
function installFetchShim(fixture: { work: string; bare: string }, tips: string[], lockPins: boolean): string {
	const state = ownedTmp("land-rebase-twomove-shim").path;
	const tipsFile = join(state, "tips");
	const counter = join(state, "n");
	writeFileSync(tipsFile, `${tips.join("\n")}\n`);
	writeFileSync(counter, "0\n");
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("git is not on PATH");
	writeFileSync(join(state, "git"), [
		"#!/bin/sh",
		`if [ "$1" = "fetch" ] && [ "$2" = "origin" ]; then`,
		`  n=$(cat ${JSON.stringify(counter)} 2>/dev/null || echo 0)`,
		"  n=$((n+1))",
		`  printf '%s\\n' "$n" > ${JSON.stringify(counter)}`,
		`  sha=$(head -n "$n" ${JSON.stringify(tipsFile)} | tail -n 1)`,
		`  if [ -n "$sha" ]; then ${JSON.stringify(realGit)} -C ${JSON.stringify(fixture.bare)} update-ref refs/heads/main "$sha"; fi`,
		"fi",
		...(lockPins ? [
			`if [ "$1" = "update-ref" ] && [ "$2" != "-d" ]; then`,
			'  case "$2" in refs/omp-kit/land-candidates/*)',
			`    ${JSON.stringify(realGit)} "$@" || exit $?`,
			`    : > ${JSON.stringify(join(fixture.work, ".git"))}/"$2".lock`,
			"    exit 0",
			"  ;; esac",
			"fi",
		] : []),
		`exec ${JSON.stringify(realGit)} "$@"`,
		"",
	].join("\n"), { mode: 0o755 });
	return state;
}

/** A chain of tips one commit deeper each time, so every fetch of origin/main sees a newer commit. */
async function chainTips(work: string, base: string, depth: number): Promise<string[]> {
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["switch", "-q", "-c", "chain", base]);
	const tips: string[] = [];
	for (let step = 1; step <= depth; step++) {
		writeFileSync(join(work, `advance-${String(step)}.txt`), `${String(step)}\n`);
		await git(["add", "--", `advance-${String(step)}.txt`]);
		await git(["commit", "-q", "-m", `feat: tip ${String(step)} [test]`]);
		tips.push(await git(["rev-parse", "HEAD"]));
	}
	await git(["switch", "-q", "main"]);
	await git(["push", "-q", "origin", "chain:refs/heads/advance"]);
	return tips;
}

/** Run one land with the shim on PATH and restore PATH afterwards. */
async function landWithShim(shimDir: string, work: string, candidate: string): Promise<CliResult> {
	const before = process.env.PATH ?? "";
	process.env.PATH = `${shimDir}:${before}`;
	try {
		return await landIn(work, [["--exact-parent", candidate], ["--apply", true], ["--yes", true]]);
	} finally {
		process.env.PATH = before;
	}
}

test("planted: a refused second re-parent deletes its own pin and leaves an earlier land's pin alone", async () => {
	const fixture = await twoMoveRepo();
	// A pin an earlier land left for this same candidate: not this call's to delete, and a kept checkout
	// still rests on it.
	const foreign = `refs/omp-kit/land-candidates/${fixture.candidate}`;
	const prePin = await run(["git", "-C", fixture.work, "update-ref", foreign, fixture.candidate], { deadline_s: fixtureDeadlineS(10) });
	expect(prePin.rc).toBe(0);
	const shim = installFetchShim(fixture, [fixture.tip1, fixture.tip1, fixture.tip2, fixture.tip2], false);
	const result = await landWithShim(shim, fixture.work, fixture.candidate);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CONFLICT");
	expect(result.errors?.[0]?.message).toContain("file.txt");
	expect(result.errors?.[0]?.remediation).toContain("no ref, checkout or publication was created");
	// This land's own re-parent pin is gone; the earlier land's pin is untouched and is the only one left.
	expect(await candidatePins(fixture.work)).toEqual([foreign]);
	const head = await run(["git", "-C", fixture.bare, "rev-parse", "refs/heads/main"], { deadline_s: fixtureDeadlineS(10) });
	expect(new TextDecoder().decode(head.stdout).trim()).toBe(fixture.tip2);
	expect(ledgerRows(fixture.work).map((row) => row.event)).toEqual(["NOT_TIP", "NOT_TIP"]);
});

test("planted: a pin the drain cannot delete is named in the refusal, not denied", async () => {
	const fixture = await twoMoveRepo();
	// A stale `<ref>.lock` on the pin this land creates is the residue a killed land leaves; the delete then
	// fails, and the refusal must say which ref survived instead of claiming none was created.
	const shim = installFetchShim(fixture, [fixture.tip1, fixture.tip1, fixture.tip2, fixture.tip2], true);
	const result = await landWithShim(shim, fixture.work, fixture.candidate);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CONFLICT");
	const pins = await candidatePins(fixture.work);
	expect(pins.length).toBe(1);
	const remediation = result.errors?.[0]?.remediation ?? "";
	expect(remediation).toContain("could not remove the candidate pin");
	expect(remediation).toContain(pins[0] as string);
	expect(remediation).toContain("git update-ref -d");
	// The false sentence is replaced rather than kept beside the leak.
	expect(remediation).not.toContain("no ref, checkout or publication was created");
});

test("bounded: a tip that moves on every attempt refuses after two retries, with three NOT_TIP rows", async () => {
	const fixture = await movedTip("disjoint");
	const tips = await chainTips(fixture.work, fixture.base, 5);
	const shim = installFetchShim(fixture, tips, false);
	const result = await landWithShim(shim, fixture.work, fixture.candidate);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_NOT_TIP");
	const rows = ledgerRows(fixture.work);
	expect(LAND_REBASE_MAX_RETRIES).toBe(2);
	// The initial attempt plus one per retry, each on the tip it was handed.
	expect(rows.length).toBe(LAND_REBASE_MAX_RETRIES + 1);
	expect(rows.length).toBe(3);
	expect(rows.map((row) => row.event)).toEqual(["NOT_TIP", "NOT_TIP", "NOT_TIP"]);
	// Each retried candidate was rebased onto the tip it saw, never published.
	expect(new Set(rows.map((row) => String(row.candidate))).size).toBe(3);
});

test("planted: a bounded refusal names every pin it could not delete", async () => {
	const fixture = await movedTip("disjoint");
	const tips = await chainTips(fixture.work, fixture.base, 5);
	// Every pin this land makes is undeletable: the drains run, fail, and must speak.
	const shim = installFetchShim(fixture, tips, true);
	const result = await landWithShim(shim, fixture.work, fixture.candidate);
	expect(result.code).toBe(1);
	const pins = await candidatePins(fixture.work);
	// Two re-parents were pinned before the second attempt refused; both survive their failed deletes.
	expect(pins.length).toBe(2);
	const remediation = result.errors?.[0]?.remediation ?? "";
	expect(remediation).toContain("could not remove the candidate pin");
	for (const pin of pins) expect(remediation).toContain(pin);
	expect(remediation).toContain("git update-ref -d");
});

/** Real `git diff-tree --raw -z` output for one commit, so the identity check is measured on git's own bytes. */
async function rawEntries(work: string, from: string, to: string) {
	const result = await run(["git", "-C", work, "diff-tree", "-r", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-commit-id", from, to], { deadline_s: fixtureDeadlineS(10) });
	if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return parseRawDiff(new TextDecoder().decode(result.stdout));
}

/** A repo where two commits share one base: one changes a binary blob, the other changes it differently,
 * with the same subject and the same path. range-diff renders both as "Binary files differ". */
async function divergentRepo(): Promise<{ work: string; base: string; reviewed: string; published: string }> {
	const work = ownedTmp("land-rebase-identity").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	writeFileSync(join(work, "note.txt"), "line01\nline02\nline03\n");
	writeFileSync(join(work, "blob.bin"), Buffer.from([0, 1, 2, 0xff]));
	await git(["add", "--", "note.txt", "blob.bin"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	await git(["switch", "-q", "-c", "reviewed"]);
	writeFileSync(join(work, "blob.bin"), Buffer.from([0, 1, 3, 0xff]));
	await git(["add", "--", "blob.bin"]);
	await git(["commit", "-q", "-m", "feat: blob [test]"]);
	const reviewed = await git(["rev-parse", "HEAD"]);
	await git(["switch", "-q", "-c", "published", base]);
	writeFileSync(join(work, "blob.bin"), Buffer.from([0, 1, 4, 0xff]));
	await git(["add", "--", "blob.bin"]);
	await git(["commit", "-q", "-m", "feat: blob [test]"]);
	const published = await git(["rev-parse", "HEAD"]);
	return { work, base, reviewed, published };
}

test("guard: a patch that changes a binary blob at the same base is refused by the raw identity check", async () => {
	const fixture = await divergentRepo();
	const reviewed = await rawEntries(fixture.work, fixture.base, fixture.reviewed);
	const published = await rawEntries(fixture.work, fixture.base, fixture.published);
	// Both commits touch blob.bin, both keep the same base blob, and the patch text is identical: only the
	// published blob identity says the bytes are not the reviewed ones.
	expect(reviewed.map((entry) => entry.path)).toEqual(["blob.bin"]);
	const drift = patchIdentityDrift(reviewed, published);
	expect(drift).not.toBeNull();
	expect(drift).toContain("blob.bin");
	expect(drift).toContain("instead of the reviewed");
});

test("guard: the raw identity check accepts a re-parent whose base moved, and refuses a mode change", async () => {
	const work = ownedTmp("land-rebase-identity-ok").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	writeFileSync(join(work, "note.txt"), "line01\nline02\nline03\nline04\n");
	await git(["add", "--", "note.txt"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	// The reviewed commit edits line 02 on that base.
	await git(["switch", "-q", "-c", "reviewed"]);
	writeFileSync(join(work, "note.txt"), "line01\nline02 reviewed\nline03\nline04\n");
	await git(["add", "--", "note.txt"]);
	await git(["commit", "-q", "-m", "feat: reviewed [test]"]);
	const reviewed = await git(["rev-parse", "HEAD"]);
	// The tip inserted a line above, so the same patch lands on a different base blob and different bytes.
	await git(["switch", "-q", "-c", "moved", base]);
	writeFileSync(join(work, "note.txt"), "line00\nline01\nline02\nline03\nline04\n");
	await git(["commit", "-q", "-a", "-m", "feat: tip [test]"]);
	const movedBase = await git(["rev-parse", "HEAD"]);
	writeFileSync(join(work, "note.txt"), "line00\nline01\nline02 reviewed\nline03\nline04\n");
	await git(["commit", "-q", "-a", "-m", "feat: reviewed [test]"]);
	const moved = await git(["rev-parse", "HEAD"]);
	// Same patch, shifted offsets: the base blob moved, which range-diff is entitled to accept.
	expect(patchIdentityDrift(await rawEntries(work, base, reviewed), await rawEntries(work, movedBase, moved))).toBeNull();
	// A mode-only difference at the same base is content the patch text hides: it must refuse.
	await git(["switch", "-q", "-c", "mode", base]);
	writeFileSync(join(work, "note.txt"), "line01\nline02 reviewed\nline03\nline04\n");
	await run(["git", "-C", work, "add", "--", "note.txt"], { deadline_s: fixtureDeadlineS(10) });
	await git(["update-index", "--chmod=+x", "--", "note.txt"]);
	await git(["commit", "-q", "-m", "feat: reviewed [test]"]);
	const modeOnly = await git(["rev-parse", "HEAD"]);
	const modeDrift = patchIdentityDrift(await rawEntries(work, base, reviewed), await rawEntries(work, base, modeOnly));
	expect(modeDrift).toContain("note.txt");
	expect(modeDrift).toContain("mode");
});

/** Probe H's construction: a merge driver that builds a third blob neither side wrote, so the binary path
 * merges cleanly and range-diff renders both sides identically. */
test("planted: a merge driver's third binary blob is refused, never published as the reviewed one", async () => {
	const work = ownedTmp("land-rebase-blend").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	await git(["config", "merge.blend.driver", "{ cat %A; cat %B; } > %A.blend; mv %A.blend %A"]);
	mkdirSync(join(work, ".git", "info"), { recursive: true });
	writeFileSync(join(work, ".git", "info", "attributes"), "*.dat merge=blend\n");
	writeFileSync(join(work, "bin.dat"), Buffer.from([0, 1, 2, 3, 0xff]));
	writeFileSync(join(work, "note.txt"), "line01\nline02\nline03\nline04\n");
	await git(["add", "--", "bin.dat", "note.txt"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	// The reviewed commit changes the binary blob.
	writeFileSync(join(work, "bin.dat"), Buffer.from([0, 1, 2, 4, 0xff]));
	await git(["add", "--", "bin.dat"]);
	await git(["commit", "-q", "-m", "feat: candidate [test]"]);
	const candidate = await git(["rev-parse", "HEAD"]);
	// The peer changes the same binary blob differently, so the driver concatenates the two sides.
	const bare = ownedTmp("land-rebase-blend-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await git(["remote", "add", "origin", bare]);
	await git(["switch", "-q", "-c", "advance", base]);
	writeFileSync(join(work, "bin.dat"), Buffer.from([0, 1, 2, 5, 0xff]));
	await git(["add", "--", "bin.dat"]);
	await git(["commit", "-q", "-m", "feat: peer advance [test]"]);
	const tip = await git(["rev-parse", "HEAD"]);
	await git(["push", "-q", "origin", "HEAD:refs/heads/main"]);
	await git(["switch", "-q", "main"]);
	const result = await landIn(work, [["--exact-parent", candidate], ["--apply", true], ["--yes", true]]);
	// The merge is clean and its blob is nobody's: only the binary path rule can refuse it.
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CHANGED");
	expect(result.errors?.[0]?.message).toContain("bin.dat");
	expect(result.errors?.[0]?.message).toContain("binary");
	expect(await candidatePins(work)).toEqual([]);
	const head = await run(["git", "-C", bare, "rev-parse", "refs/heads/main"], { deadline_s: fixtureDeadlineS(10) });
	expect(new TextDecoder().decode(head.stdout).trim()).toBe(tip);
});

test("planted: a two-parent candidate cannot be re-parented and refuses without creating a ref", async () => {
	const work = ownedTmp("land-rebase-mergecand").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	writeFileSync(join(work, "note.txt"), "line01\nline02\n");
	await git(["add", "--", "note.txt"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	const bare = ownedTmp("land-rebase-mergecand-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await git(["remote", "add", "origin", bare]);
	await git(["push", "-q", "origin", `${base}:refs/heads/main`]);
	// A merge commit is what an exact-parent land can never re-parent: it carries two parents by design.
	await git(["switch", "-q", "-c", "side", base]);
	writeFileSync(join(work, "side.txt"), "side\n");
	await git(["add", "--", "side.txt"]);
	await git(["commit", "-q", "-m", "feat: side [test]"]);
	await git(["switch", "-q", "main"]);
	await git(["merge", "--no-ff", "-q", "-m", "feat: candidate merge [test]", "side"]);
	const candidate = await git(["rev-parse", "HEAD"]);
	await git(["switch", "-q", "-c", "advance", base]);
	writeFileSync(join(work, "advance.txt"), "advance\n");
	await git(["add", "--", "advance.txt"]);
	await git(["commit", "-q", "-m", "feat: tip [test]"]);
	const tip = await git(["rev-parse", "HEAD"]);
	await git(["push", "-q", "origin", "HEAD:refs/heads/main"]);
	await git(["switch", "-q", "main"]);
	const result = await landIn(work, [["--exact-parent", candidate], ["--apply", true], ["--yes", true]]);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_REFUSED");
	expect(result.errors?.[0]?.message).toContain("2 parents");
	expect(await candidatePins(work)).toEqual([]);
	const head = await run(["git", "-C", bare, "rev-parse", "refs/heads/main"], { deadline_s: fixtureDeadlineS(10) });
	expect(new TextDecoder().decode(head.stdout).trim()).toBe(tip);
	expect(ledgerRows(work).map((row) => row.event)).toEqual(["NOT_TIP"]);
});

// LANDEXACTPARENT1: --exact-parent takes the reviewed commit, not its base. Given fresh origin/main itself,
// the old path rebased the tip onto itself and refused with a range-diff line about the tip. It must resolve
// the single commit whose parent is that sha from HEAD and publish it.
test("rework: --exact-parent given fresh origin/main resolves the single child from HEAD", async () => {
	const work = ownedTmp("land-basearg-work").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	writeFileSync(join(work, "file.txt"), `${LINES.join("\n")}\n`);
	await git(["add", "--", "file.txt"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	const bare = ownedTmp("land-basearg-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await git(["remote", "add", "origin", bare]);
	await git(["push", "-q", "origin", "HEAD:refs/heads/main"]);
	// The reviewed commit: sole parent is the fresh origin/main tip.
	const candidateLines = [...LINES];
	candidateLines[2] = "line03 candidate";
	writeFileSync(join(work, "file.txt"), `${candidateLines.join("\n")}\n`);
	await git(["commit", "-q", "-a", "-m", "feat: candidate [test]"]);
	const candidate = await git(["rev-parse", "HEAD"]);
	expect((await git(["rev-parse", `${candidate}^`]))).toBe(base);
	// The operator passes the BASE, not the candidate.
	const result = await landIn(work, [["--exact-parent", base], ["--apply", true], ["--yes", true]]);
	// The defect is a wrong-cause refusal: the old path treats the base as the candidate and sends it through
	// the rebase path, which refuses with LAND_EXACT_PARENT_REBASE_REFUSED (or _CHANGED) - a cause that is not
	// the cause. The fix must never produce either code for this input, whatever the host does next (disk
	// floor, PR CI, approval): a later refusal is fine, the wrong-cause one is the bug. The wrong-cause codes
	// are the invariant, so host disk state never decides whether this test passes.
	expect(["LAND_EXACT_PARENT_REBASE_REFUSED", "LAND_EXACT_PARENT_REBASE_CHANGED"]).not.toContain(result.errors?.[0]?.code);
	if (result.code === 0) {
		// When it published, the child it resolved (not the base) is what reached origin.
		const head = await run(["git", "-C", bare, "rev-parse", "refs/heads/main"], { deadline_s: fixtureDeadlineS(10) });
		expect(new TextDecoder().decode(head.stdout).trim()).toBe(candidate);
	}
});
