import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	checkTrackerMutations,
	readBeadState,
	type FlywheelExec,
	type FlywheelExecResult,
	type TrackerMutationDeps,
} from "./kit-flywheel-guard";
import { readOnlyBrArgs } from "../src/kitlib/br-read.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../tests/cli/fixture-process.ts";

/**
 * BRREAD1 (ompkit-xe0m7): every read-only tracker lookup carries
 * --no-auto-import --no-auto-flush. The SLOW-IMPORT-STUB below mimics the
 * tracker's automatic-import stall: without both switches the answer takes
 * seconds, with them it answers at once. Product bound (not a fixture
 * deadline): the SELFREPLAYGATE1 read ceiling is FLYWHEEL_EXEC_TIMEOUT_MS
 * (3000 ms); a switched read must land inside READ_P99_MS (1000 ms), leaving
 * 3x headroom to the ceiling.
 */
const READ_P99_MS = 1000;

const base = ownedTmp("kit-flywheel-guard-brread").path;

afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

const STUB = `#!/bin/sh
# SLOW-IMPORT-STUB (ompkit-xe0m7): without BOTH read switches the tracker runs
# its automatic import first (BRREAD_SLOW_S, default 3.7 s); with them it
# answers at once (BRREAD_FAST_S, default 0.05 s). Only \`show\` is answered,
# from the canned row in $BRREAD_ROW_FILE. Absolute tool paths: runFixture
# replaces the environment, so no PATH is assumed.
has_import=0
has_flush=0
for a in "$@"; do
	case "$a" in
		--no-auto-import) has_import=1 ;;
		--no-auto-flush) has_flush=1 ;;
	esac
done
if [ "$has_import" = 1 ] && [ "$has_flush" = 1 ]; then
	/bin/sleep "\${BRREAD_FAST_S:-0.05}"
else
	/bin/sleep "\${BRREAD_SLOW_S:-3.7}"
fi
if [ "$1" = "show" ]; then
	/bin/cat "$BRREAD_ROW_FILE"
	exit 0
fi
printf '{"error":{"message":"unsupported fixture command"}}'
exit 3
`;

function stubBr(dir: string): string {
	const path = join(dir, "br-stub");
	writeFileSync(path, STUB, { mode: 0o755 });
	try { chmodSync(path, 0o755); } catch { /* non-fatal on odd filesystems */ }
	return path;
}

function beadRow(id: string, assignee: string, acceptance: string): string {
	return JSON.stringify([{
		id, title: "t", status: "in_progress", assignee, created_by: assignee,
		acceptance_criteria: acceptance, comments: [],
	}]);
}

const REQUIRED_BOXES = "- [ ] [a] build `echo hi` -> rc 0";

type Seen = { command: string; args: string[] };

/** An exec that answers `br` from the stub and everything else canned, recording argv. */
function recordingExec(stub: string, cwd: string, rowFile: string, seen: Seen[]): FlywheelExec {
	return async (command: string, args: string[]): Promise<FlywheelExecResult> => {
		seen.push({ command, args: [...args] });
		if (command === "omp-kit") {
			return { code: 0, stdout: JSON.stringify({ ok: true, data: { overall: "FINDINGS", unreleased: 0, dirs: [] } }), stderr: "" };
		}
		if (command !== "br") return { code: 1, stdout: "", stderr: "no server" };
		const r = await runFixtureAsync([stub, ...args], {
			cwd, env: { BRREAD_ROW_FILE: rowFile },
		});
		const text = (v: unknown): string => typeof v === "string" ? v : new TextDecoder().decode(v as Uint8Array);
		return { code: r.rc, stdout: text(r.stdout), stderr: text(r.stderr) };
	};
}

function depsFor(exec: FlywheelExec, home: string, sessionCwd: string): TrackerMutationDeps {
	return { exec, env: { HOME: home }, home, sessionCwd };
}

describe("readOnlyBrArgs", () => {
	test("appends both switches once and keeps the caller's argv", () => {
		expect(readOnlyBrArgs(["show", "b-1", "--json"])).toEqual(
			["show", "b-1", "--json", "--no-auto-import", "--no-auto-flush"]);
		expect(readOnlyBrArgs(["show", "b-1", "--json", "--no-auto-import", "--no-auto-flush"])).toEqual(
			["show", "b-1", "--json", "--no-auto-import", "--no-auto-flush"]);
		expect(readOnlyBrArgs([])).toEqual(["--no-auto-import", "--no-auto-flush"]);
	});
});

describe("BRREAD1 slow-import stub", () => {
	test("readBeadState answers inside the fast budget and passes both switches",
		async () => {
			const dir = join(base, "fast");
			mkdirSync(dir, { recursive: true });
			const stub = stubBr(dir);
			const rowFile = join(dir, "row.json");
			writeFileSync(rowFile, beadRow("bead-1", "Alice", REQUIRED_BOXES));
			const seen: Seen[] = [];
			const exec = recordingExec(stub, dir, rowFile, seen);
			const start = Date.now();
			const found = await readBeadState(exec, { bin: "br", cwd: dir, operation: "review" }, "bead-1");
			const elapsedMs = Date.now() - start;
			expect(found.ok).toBe(true);
			expect(elapsedMs).toBeLessThan(READ_P99_MS);
			const show = seen.find(call => call.command === "br");
			expect(show).toBeDefined();
			const fastArgs = show === undefined ? [] : show.args;
			expect(fastArgs).toContain("--no-auto-import");
			expect(fastArgs).toContain("--no-auto-flush");
		}, fixtureDeadlineS(30) * 1000);

	test("the stub is honest: without the switches the same read misses the fast budget",
		async () => {
			const dir = join(base, "slow");
			mkdirSync(dir, { recursive: true });
			const stub = stubBr(dir);
			const rowFile = join(dir, "row.json");
			writeFileSync(rowFile, beadRow("bead-1", "Alice", REQUIRED_BOXES));
			const start = Date.now();
			const r = await runFixtureAsync([stub, "show", "bead-1", "--json"], {
				cwd: dir, env: { BRREAD_ROW_FILE: rowFile },
			});
			const elapsedMs = Date.now() - start;
			expect(r.rc).toBe(0);
			expect(elapsedMs).toBeGreaterThan(READ_P99_MS);
		}, fixtureDeadlineS(30) * 1000);

	test("SELFREPLAYGATE1 refuses in_review with no receipt, inside the fast budget",
		async () => {
			const dir = join(base, "refuse");
			mkdirSync(dir, { recursive: true });
			const stub = stubBr(dir);
			const rowFile = join(dir, "row.json");
			writeFileSync(rowFile, beadRow("bead-1", "Alice", REQUIRED_BOXES));
			const home = join(dir, "home");
			mkdirSync(home, { recursive: true });
			const seen: Seen[] = [];
			const deps = depsFor(recordingExec(stub, dir, rowFile, seen), home, dir);
			const start = Date.now();
			const result = await checkTrackerMutations(
				{ toolName: "bash", input: { command: "br update bead-1 --status in_review --actor Alice" } },
				deps);
			const elapsedMs = Date.now() - start;
			expect(result?.block).toBe(true);
			expect(result?.reason ?? "").toContain("SELFREPLAYGATE1");
			expect(elapsedMs).toBeLessThan(READ_P99_MS);
			const show = seen.find(call => call.command === "br");
			expect(show).toBeDefined();
			const refusedArgs = show === undefined ? [] : show.args;
			expect(refusedArgs).toContain("--no-auto-import");
			expect(refusedArgs).toContain("--no-auto-flush");
		}, fixtureDeadlineS(30) * 1000);

	test("SELFREPLAYGATE1 admits in_review with no required boxes, inside the fast budget",
		async () => {
			const dir = join(base, "admit");
			mkdirSync(dir, { recursive: true });
			const stub = stubBr(dir);
			const rowFile = join(dir, "row.json");
			writeFileSync(rowFile, beadRow("bead-1", "Alice", ""));
			const home = join(dir, "home");
			mkdirSync(home, { recursive: true });
			const seen: Seen[] = [];
			const deps = depsFor(recordingExec(stub, dir, rowFile, seen), home, dir);
			const start = Date.now();
			const result = await checkTrackerMutations(
				{ toolName: "bash", input: { command: "br update bead-1 --status in_review --actor Alice" } },
				deps);
			const elapsedMs = Date.now() - start;
			expect(result).toBeUndefined();
			expect(elapsedMs).toBeLessThan(READ_P99_MS);
		}, fixtureDeadlineS(30) * 1000);
});
