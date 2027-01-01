// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, git, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

// LANDGATE2: the candidate is judged by the PARENT's committed gate, exported, never by the canonical working tree's copy
// (a stale checkout with peers' uncommitted hunks lacked the staged members and let two commits reach main RED).
test("LANDGATE2 exact-parent: a RED parent gate refuses although the working-tree copy is permissive, and nothing is created or published", () => {
	const setup = exactParentSetup(null, `printf 'FRESH-GATE: RED: planted parent gate\\n'\nexit 1`);
	// The working tree now holds a permissive copy: before LANDGATE2 this alone decided the verdict.
	writeExactParentGate(setup.work, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(responseCode(run.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(run.body)).toContain("planted parent gate");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(readdirSync(join(setup.work, "var", "agent-tmp")).filter(name => name.startsWith("land-parent-gate."))).toEqual([]);
});

test("LANDGATE2 exact-parent: a GREEN parent gate publishes over a RED working-tree copy, runs from an owned export and sees the repository through FRESH_GATE_REPO", () => {
	const log = join(scratch, `parent-gate-${globalThis.fixtureNumber++}.log`);
	const setup = exactParentSetup(null, `printf 'repo=%s cwd=%s\\n' "$FRESH_GATE_REPO" "$(pwd)" >> ${JSON.stringify(log)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	writeExactParentGate(setup.work, `printf 'FRESH-GATE: RED: the working-tree copy must not run\\n'\nexit 1`);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	const [seen] = readFileSync(log, "utf8").trim().split("\n");
	const match = /^repo=(.+) cwd=(.+)$/.exec(seen ?? "");
	expect(match, seen).not.toBeNull();
	expect(realpathSync(match![1]!)).toBe(realpathSync(setup.work));
	// The gate ran from an export under the repository's owned scratch (physical path, as `pwd` prints it), not from the working tree.
	expect(match![2]!.startsWith(`${realpathSync(join(setup.work, "var", "agent-tmp"))}/land-parent-gate.`), match![2]).toBe(true);
	expect(readdirSync(join(setup.work, "var", "agent-tmp")).filter(name => name.startsWith("land-parent-gate."))).toEqual([]);
});

test("LANDGATE2 exact-parent: only the parent's GREEN for exactly the candidate publishes; another sha, GREEN with a non-zero exit and UNQUALIFIED are refusals, a hung gate times out", () => {
	// LOADGATE1 (ompkit-pux2z): an UNQUALIFIED gate gets its own retryable code; the others stay
	// LAND_PUBLICATION_REFUSED. What every row must keep proving is that nothing is published.
	const refusals: [string, string, string][] = [
		["a GREEN line for another commit", "LAND_PUBLICATION_REFUSED", `printf 'FRESH-GATE: GREEN commit=%s\\n' "${"0".repeat(40)}"`],
		["GREEN text with a non-zero exit", "LAND_PUBLICATION_REFUSED", `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\nexit 1`],
		["UNQUALIFIED", "LAND_FRESH_GATE_UNQUALIFIED", `printf 'FRESH-GATE: UNQUALIFIED: still outside the qualification envelope\\n' >&2\nexit 76`],
	];
	for (const [label, code, body] of refusals) {
		const setup = exactParentSetup(null, body);
		const run = exactParentRun(setup, setup.reviewed);
		expect(responseCode(run.body), label).toBe(code);
		expect(remoteHead(setup.work), label).toBe(setup.base);
		expectUnpublished(setup, setup.reviewed);
	}
	const slow = exactParentSetup(null, `sleep 60\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const hung = command(slow.work, ["--exact-parent", slow.reviewed, "--apply", "--yes"], slow.hold, { amDir: slow.fakeBin, gitEnv: { ...slow.env, OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "2" } });
	expect(responseCode(hung.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(hung.body)).toContain("timed out after 2 s");
	expect(remoteHead(slow.work)).toBe(slow.base);
	// The parent's gate gets the quiet-window budget capped at 300 s inside the 2400 s default deadline less 600 s.
	const waitFile = join(scratch, `parent-gate-quiet-${globalThis.fixtureNumber++}.txt`);
	const quiet = exactParentSetup(null, `printf '%s' "\${FRESH_GATE_QUIET_WAIT_S:-unset}" >'${waitFile}'\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	expect(exactParentRun(quiet, quiet.reviewed).status).toBe(0);
	expect(readFileSync(waitFile, "utf8")).toBe("300");
});

// DISKADMIT1 (ompkit-774u.9.8): the private ovnfs checkout is admitted through the one disk rule before
// `ovnfs new` runs, so a low-volume land refuses with nothing created or published.
test("DISKADMIT1 exact-parent land refuses at forced low free before any ovnfs checkout exists", () => {
	const setup = exactParentSetup(null, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const run = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold,
		{ amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3),
			OMP_KIT_TEST_DISK_FREE_BYTES: "0", OMP_KIT_TEST_CASE_CWD: setup.work } });
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(responseCode(run.body)).toBe("DISK_ADMISSION_REFUSED");
	// No checkout was ever asked for, and nothing was published.
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
}, fixtureDeadlineS(300) * 1000);

// LANDADMIT-EARLY1 (ompkit-landadmit-early-wi705): below the floor, the parent export, candidate pin and
// checkout are all refused before any of them is written; above it the control still exports, pins and lands.
test("LANDADMIT-EARLY1 exact-parent below the floor creates no parent export, candidate ref or checkout and still refuses on disk", () => {
	const gateLog = join(scratch, `landadmit-early-low-gate-${globalThis.fixtureNumber++}.log`);
	const setup = exactParentSetup(null, `printf 'export=%s\\n' "$(pwd)" >> ${JSON.stringify(gateLog)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const exportRoot = join(setup.work, "var", "agent-tmp");
	const run = exactParentRun(setup, setup.reviewed, { OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3), OMP_KIT_TEST_DISK_FREE_BYTES: "0" });
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(responseCode(run.body)).toBe("DISK_ADMISSION_REFUSED");
	expect(existsSync(gateLog) ? readFileSync(gateLog, "utf8") : "").toBe("");
	expect(existsSync(exportRoot) ? readdirSync(exportRoot).filter(name => name.startsWith("land-parent-gate.")) : []).toEqual([]);
	expect(git(setup.work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"]).trim()).toBe("");
	expect(readdirSync(setup.copyRoot)).toEqual([]);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
}, fixtureDeadlineS(300) * 1000);

test("LANDADMIT-EARLY1 exact-parent above the floor still exports, pins and lands the candidate", () => {
	const log = join(scratch, `landadmit-early-gate-${globalThis.fixtureNumber++}.log`);
	const refLog = join(scratch, `landadmit-early-refs-${globalThis.fixtureNumber++}.log`);
	const setup = exactParentSetup(null, `printf 'export=%s\\n' "$(pwd)" >> ${JSON.stringify(log)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const run = exactParentRun(setup, setup.reviewed, { OVNFS_REF_LOG: refLog });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	// The parent gate ran from a materialized export under owned scratch.
	expect(readFileSync(log, "utf8").trim().startsWith(`export=${realpathSync(join(setup.work, "var", "agent-tmp"))}/land-parent-gate.`)).toBe(true);
	// The candidate ref existed when the admitted checkout was requested, and remains pinned as today.
	expect(readFileSync(refLog, "utf8").trim()).toBe(`refs/omp-kit/land-candidates/${setup.reviewed}`);
	expect(git(setup.work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"]).trim()).toBe(`refs/omp-kit/land-candidates/${setup.reviewed}`);
}, fixtureDeadlineS(300) * 1000);
