import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const checker = fileURLToPath(new URL("../../checkers/check-claim-discipline.sh", import.meta.url));
const header = "label\treadme_pattern\tcapability_key\texpected_substr\tproof_path\tenforce\tnotes\n";
const largeProofBytes = 1_190_000;
const tailMarker = "TAIL-LITERAL-MATCH-MARKER";
// The ticket's measured local witness cap for the 1.19 MB registry scan is 14 s.
const workloadBudgetMs = 14_000;
const workloadRows = 40;

type CheckerRun = {
	status: number | null;
	stdout: string;
	stderr: string;
	elapsedMs: number;
};

function runChecker(root: string, claims: string, readme = "readme.md"): CheckerRun {
	const result = runSync(["/bin/sh", checker, claims, readme, root], {
		cwd: root,
		deadline_s: fixtureDeadlineS(120),
	});
	return {
		status: result.rc,
		stdout: Buffer.from(result.stdout).toString(),
		stderr: Buffer.from(result.stderr).toString(),
		elapsedMs: result.elapsed_s * 1000,
	};
}

function withFixture(fn: (root: string) => void): void {
	const owned = ownedTmp("claim-checker-stream");
	try {
		writeFileSync(join(owned.path, "readme.md"), "ready\n");
		fn(owned.path);
	} finally {
		owned.cleanup();
	}
}

// Large evidence shaped as records with the literal match only on the final record.
// Parent slurps and concatenates the whole file for every claim row, so the tail
// scan exceeds the workload budget there while record-wise matching stays linear.
function largeProof(): string {
	const record = `evidence-row-${"x".repeat(60)}`;
	const parts: string[] = [];
	let bytes = 0;
	let n = 0;
	while (bytes < largeProofBytes - 200) {
		const line = `${String(n++).padStart(6, "0")} ${record}\n`;
		parts.push(line);
		bytes += line.length;
	}
	parts.push(`${String(n++).padStart(6, "0")} ${tailMarker}\n`);
	return parts.join("");
}

function claimRows(rows: string[]): string {
	return header + rows.map((row) => `${row}\n`).join("");
}

test("public checker resolves short literal tail match and reports PASS", () => {
	withFixture((root) => {
		writeFileSync(join(root, "proof.txt"), "first record\nshort tail literal\nlast record\n");
		writeFileSync(
			join(root, "claims.tsv"),
			claimRows(["short-tail\tready\tcap\tshort tail literal\tproof.txt\tyes\t"]),
		);
		const run = runChecker(root, "claims.tsv");
		expect(run.stderr).toBe("");
		expect(run.status).toBe(0);
		expect(run.stdout).toContain(`PASS  short-tail -> ${root}/proof.txt`);
		expect(run.stdout).toContain("check-claim-discipline: 1 passed, 0 failed, 0 skipped (1 enforced)");
	});
});

test(
	"public checker resolves large 1.19MB tail matches within the native workload budget",
	() => {
		withFixture((root) => {
			const proof = largeProof();
			expect(proof.length).toBeGreaterThan(1_180_000);
			writeFileSync(join(root, "proof-1.19mb.txt"), proof);
			const rows: string[] = [];
			for (let i = 1; i <= workloadRows; i++) {
				rows.push(`row-${String(i).padStart(2, "0")}\tready\tcap\t${tailMarker}\tproof-1.19mb.txt\tyes\t`);
			}
			writeFileSync(join(root, "claims.tsv"), claimRows(rows));
			const run = runChecker(root, "claims.tsv");
			expect(run.stderr).toBe("");
			expect(run.status).toBe(0);
			for (let i = 1; i <= workloadRows; i++) {
				expect(run.stdout).toContain(`PASS  row-${String(i).padStart(2, "0")} -> ${root}/proof-1.19mb.txt`);
			}
			expect(run.stdout).toContain(
				`check-claim-discipline: ${workloadRows} passed, 0 failed, 0 skipped (${workloadRows} enforced)`,
			);
			expect(run.elapsedMs).toBeLessThanOrEqual(workloadBudgetMs); // wallclock: p99=1.5s headroom=9.3x (40-row 1.19 MB tail scan measured on this host; parent checker 37.1s)
		});
	},
	fixtureDeadlineS(180) * 1000,
);

test("public checker refuses a missing literal in large evidence and names the row", () => {
	withFixture((root) => {
		writeFileSync(join(root, "proof-1.19mb.txt"), largeProof());
		writeFileSync(
			join(root, "claims.tsv"),
			claimRows(["large-absent\tready\tcap\tABSENT-LITERAL\tproof-1.19mb.txt\tyes\t"]),
		);
		const run = runChecker(root, "claims.tsv");
		expect(run.status).toBe(1);
		expect(run.stdout).toContain(
			`FAIL  large-absent: proof ${root}/proof-1.19mb.txt lacks expected text: ABSENT-LITERAL`,
		);
		expect(run.stdout).toContain("check-claim-discipline: 0 passed, 1 failed, 0 skipped (1 enforced)");
	});
});

test("public checker refuses missing and empty proof artifacts with their own messages", () => {
	withFixture((root) => {
		writeFileSync(join(root, "empty.txt"), "");
		writeFileSync(
			join(root, "claims.tsv"),
			claimRows([
				"missing-proof\tready\tcap\tneedle\tno-such-proof.txt\tyes\t",
				"empty-proof\tready\tcap\tneedle\tempty.txt\tyes\t",
			]),
		);
		const run = runChecker(root, "claims.tsv");
		expect(run.status).toBe(1);
		expect(run.stdout).toContain(
			`FAIL  missing-proof: proof artifact missing or empty: ${root}/no-such-proof.txt`,
		);
		expect(run.stdout).toContain(`FAIL  empty-proof: proof artifact missing or empty: ${root}/empty.txt`);
		expect(run.stdout).toContain("check-claim-discipline: 0 passed, 2 failed, 0 skipped (2 enforced)");
	});
});
