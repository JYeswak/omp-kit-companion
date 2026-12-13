// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DISK_RECOVERY_REMEDIATION } from "../../src/disk-admission.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";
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
	// The parent's gate gets the quiet-window budget: the 2400 s default deadline less 600 s for the runs themselves.
	const waitFile = join(scratch, `parent-gate-quiet-${globalThis.fixtureNumber++}.txt`);
	const quiet = exactParentSetup(null, `printf '%s' "\${FRESH_GATE_QUIET_WAIT_S:-unset}" >'${waitFile}'\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	expect(exactParentRun(quiet, quiet.reviewed).status).toBe(0);
	expect(readFileSync(waitFile, "utf8")).toBe("1800");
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
	// DISKREMEDY1 (ompkit-h3pto): the refusal must not read as an invitation to reclaim by hand.
	expect(JSON.stringify(run.body)).toContain(DISK_RECOVERY_REMEDIATION);
	// No checkout was ever asked for, and nothing was published.
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	// The other creator of large bytes carries the same shared text: `scratch new --export` in this same
	// low-free environment refuses before creating a directory and repeats the one remediation verbatim.
	const scratchRefused = command(setup.work, ["new", "--label", "diskremedy", "--export", setup.base], setup.hold,
		{ amDir: setup.fakeBin, subcommand: "scratch", gitEnv: { ...setup.env, OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3),
			OMP_KIT_TEST_DISK_FREE_BYTES: "0", OMP_KIT_TEST_CASE_CWD: setup.work } });
	expect(scratchRefused.status, JSON.stringify(scratchRefused.body)).not.toBe(0);
	expect(responseCode(scratchRefused.body)).toBe("DISK_ADMISSION_REFUSED");
	expect(JSON.stringify(scratchRefused.body)).toContain(DISK_RECOVERY_REMEDIATION);
	expect(readdirSync(join(setup.work, "var", "agent-tmp")).filter(name => name.startsWith("diskremedy"))).toEqual([]);
}, fixtureDeadlineS(300) * 1000);
