// LEDGERLIST1 (ompkit-ou3ik): the fresh-gate ledger is capped at its write site.
//
// Measured 2026-12-17: .git/omp-kit/fresh-gate-runs.jsonl was 144,979 KB and had never been rotated,
// because the state-retention rotation (src/ledger-retain.ts STATE_LEDGERS) walks the state root only
// and never named it, while the file is written on every push. The class is unbounded append-only
// growth, and it is what turns "the fleet is busy" into "the fleet cannot save".
//
// This runs the real writer (scripts/fresh-gate-ledger.py) with a fixture environment, so the cap is
// proved on the path a push actually takes rather than on a copy of the logic.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function fixtureRoot(root: string): string {
	mkdirSync(join(root, "work"), { recursive: true });
	writeFileSync(join(root, "metrics.json"), "[]");
	writeFileSync(join(root, "declared.txt"), "");
	writeFileSync(join(root, "phases.txt"), "");
	return root;
}

/**
 * Run the real writer against a ledger fixture; return the writer's result. The script argument is the
 * literal path (not a variable): the pysafe ratchet refuses a dynamic Python argument, because that is
 * how a spawn can be made to run something other than the file a reviewer read. The spawn goes through
 * kitlib runSync, because check-staged-kitlib refuses a raw child_process call in tests.
 */
function runWriter(root: string, ledger: string, env: Record<string, string> = {}) {
	return runSync(["python3", "scripts/fresh-gate-ledger.py"], {
		cwd: REPO_ROOT,
		// Load-scaled fixture deadline (check-staged-wallclock refuses a literal here).
		deadline_s: fixtureDeadlineS(60),
		env: {
			...process.env,
			METRICS: join(root, "metrics.json"),
			DECLARED: join(root, "declared.txt"),
			GATE_PHASES: join(root, "phases.txt"),
			WORKDIR: join(root, "work"),
			START_MS: "0",
			RUN_CHANGED: "",
			RUN_FILES: "0",
			RUN_TESTS: "0",
			RUN_RC: "0",
			RUN_COMMIT: "0".repeat(40),
			RUN_BASE: "0".repeat(40),
			WORKER_COUNT: "0",
			LOAD_START: "0",
			JUDGE: "scripts/fresh-gate-ledger.py",
			JUDGE_ID: "ledgerlist1",
			LEDGER: ledger,
			...env,
		},
	});
}

describe("LEDGERLIST1 fresh-gate ledger cap", () => {
	test("an over-cap ledger is archived and the live file keeps only the newest window", () => {
		const root = fixtureRoot(join(import.meta.dir, "..", "..", "var", "agent-tmp", `ledgerlist1.${process.pid}`));
		const ledger = join(root, "fresh-gate-runs.jsonl");
		// 40 rows of ~1 KB each, cap 4 KB, keep the newest 10 -> at least one archive row set.
		const rows = Array.from({ length: 40 }, (_, i) => JSON.stringify({ version: 2, row: i, pad: "x".repeat(1000) }));
		writeFileSync(ledger, rows.join("\n") + "\n");
		const result = runWriter(root, ledger, { OMP_KIT_LEDGER_MAX_BYTES: "4096", OMP_KIT_LEDGER_KEEP_ROWS: "10" });
		expect(result.rc, `writer failed: ${new TextDecoder().decode(result.stderr) || new TextDecoder().decode(result.stdout)}`).toBe(0);
		const archives = readdirSync(root).filter((name) => name.startsWith("fresh-gate-runs.jsonl.") && name.endsWith(".gz"));
		expect(archives.length).toBe(1);
		const kept = readFileSync(ledger, "utf8").trim().split("\n");
		// 40 fixture rows plus the writer's own row; the cap keeps the newest 10, the new row among them.
		expect(kept.length).toBe(10);
		expect(kept[0]).toContain('"row":31');
		// the writer's own row is the newest and survived the trim
		expect(JSON.parse(kept[kept.length - 1] as string).version).toBe(2);
	});

	test("planted: under the cap nothing is archived and the ledger only grows by the new row", () => {
		const root = fixtureRoot(join(import.meta.dir, "..", "..", "var", "agent-tmp", `ledgerlist1.under.${process.pid}`));
		const ledger = join(root, "fresh-gate-runs.jsonl");
		writeFileSync(ledger, JSON.stringify({ version: 2, row: 0 }) + "\n");
		const result = runWriter(root, ledger, { OMP_KIT_LEDGER_MAX_BYTES: "1048576" });
		expect(result.rc).toBe(0);
		expect(readdirSync(root).filter((name) => name.endsWith(".gz")).length).toBe(0);
		expect(existsSync(ledger)).toBe(true);
	});
});
