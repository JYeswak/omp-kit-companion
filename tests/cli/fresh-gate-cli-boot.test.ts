// Coverage: scripts/fresh-gate.sh (gate_cli_boot, BOOTPAR1).
// BOOTPAR1: the registered verbs' `--help` boots are independent processes, so the stage runs them in
// bounded batches instead of one at a time. These fixtures prove the three properties the rewrite must
// preserve: the success line keeps its shape and meaning, the concurrency is real and bounded by the
// gate's worker width, and a failing boot is reported as the first failing verb in registration order
// (never whichever process happened to finish first).
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { gate, gateFunctions, scratchRoot } from "./fresh-gate.helpers.ts";

const VERBS = 12;

type BootFixture = { dir: string; work: string; archive: string; log: string; env: Record<string, string> };

// bootFixture builds a fake archive whose src/cli.ts registers VERBS verbs, and a fake compiled CLI
// that records start/end nanoseconds and its exit code per boot. verb7 fails with rc 5 after holding
// the boot; verb10 fails with rc 9 immediately, so a first-completed report would name verb10.
function bootFixture({ failing = false }: { failing?: boolean } = {}): BootFixture {
	const dir = ownedTmp("fresh-gate-cli-boot", { root: scratchRoot }).path;
	const work = join(dir, "work");
	const archive = join(dir, "archive");
	mkdirSync(work);
	mkdirSync(join(archive, "src"), { recursive: true });
	const names = Array.from({ length: VERBS }, (_, index) => `verb${index + 1}`);
	writeFileSync(join(archive, "src/cli.ts"), names.map(name => `registerCommandHandler("${name}", handler);`).join("\n") + "\n");
	const log = join(dir, "boots.log");
	writeFileSync(join(work, "omp-kit-cli"), `#!/bin/sh
if [ "$1" = "--version" ]; then printf 'fake 0.1\\n'; exit 0; fi
start=$(python3 -c 'import time; print(time.time_ns())')
case "$1" in
	${failing ? 'verb7) sleep 0.2; rc=5 ;;' : ''}
	${failing ? 'verb10) sleep 0.01; rc=9 ;;' : ''}
	*) sleep 0.2; rc=0 ;;
esac
end=$(python3 -c 'import time; print(time.time_ns())')
printf '%s %s %s %s\\n' "$1" "$start" "$end" "$rc" >> "$BOOT_LOG"
[ "$rc" -eq 0 ] || { printf '%s exploded\\n' "$1" >&2; }
exit "$rc"
`);
	chmodSync(join(work, "omp-kit-cli"), 0o755);
	const env = {
		...process.env,
		WORK: work,
		ARCHIVE_DIR: archive,
		BOOT_LOG: log,
		FRESH_GATE_TEST_WORKERS: "4",
	};
	return { dir, work, archive, log, env };
}

// stage runs the real gate_cli_boot against the fixture and returns its rc and combined output.
function stage(fx: BootFixture) {
	const probe = join(fx.dir, "probe.sh");
	writeFileSync(probe, `set -eu\n${gateFunctions(readFileSync(gate, "utf8"), ["test_workers", "gate_cli_boot"])}gate_cli_boot\n`);
	const result = runSync(["sh", probe], { env: fx.env, deadline_s: fixtureDeadlineS(30) });
	return { gateRc: result.rc, output: Buffer.from(result.stdout).toString() + Buffer.from(result.stderr).toString() };
}

// maxOverlap returns the largest number of boots running at once, from their recorded intervals.
function maxOverlap(log: string): number {
	const lines = readFileSync(log, "utf8").trim().split("\n");
	const edges: Array<[number, number]> = [];
	for (const line of lines) {
		const [, start, end] = line.split(" ");
		edges.push([Number(start), 1], [Number(end), -1]);
	}
	edges.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
	let live = 0;
	let high = 0;
	for (const [, delta] of edges) {
		live += delta;
		if (live > high) high = live;
	}
	return high;
}

test("BOOTPAR1: every verb boots, the success line keeps its shape, and the width bounds concurrency", () => {
	const fx = bootFixture({ failing: false });
	const { gateRc, output } = stage(fx);
	expect(output).toContain(`cli-boot: version=fake 0.1 verbs=${VERBS} elapsed=`);
	expect(gateRc).toBe(0);
	const rows = readFileSync(fx.log, "utf8").trim().split("\n");
	expect(rows).toHaveLength(VERBS);
	expect(rows.every(row => row.endsWith(" 0"))).toBe(true);
	// Parallel batches really overlap, and never exceed the declared width (FRESH_GATE_TEST_WORKERS=4).
	expect(maxOverlap(fx.log)).toBeGreaterThan(1);
	expect(maxOverlap(fx.log)).toBeLessThanOrEqual(4);
});

test("BOOTPAR1: a failing boot is reported as the first failing verb in registration order", () => {
	const fx = bootFixture({ failing: true });
	const { gateRc, output } = stage(fx);
	// verb7 (rc 5) registers before verb10 (rc 9); verb10 finishes first but must not be reported.
	expect(output).toContain("cli-boot: registered verb verb7 --help failed (rc=5): verb7 exploded");
	expect(output).not.toContain("verb10");
	expect(output).not.toContain(`cli-boot: version=fake 0.1 verbs=${VERBS}`);
	expect(gateRc).toBe(5);
});
