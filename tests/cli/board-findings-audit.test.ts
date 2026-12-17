// ORPHANFINDINGS1 (ompkit-ustxb): the Board findings audit is report-only, so its contract is the
// classification: a finding that names a bead is not an orphan, one that does not is, and a green
// "32 pass 0 fail" line is not a finding at all.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { runFixture } from "./fixture-process.ts";

const ROOT = join(import.meta.dir, "..", "..");

function audit(fixture: string): { rc: number; report: Record<string, unknown>; stderr: string } {
	const run = runFixture(["python3", "-B", join(ROOT, "scripts", "board-findings-audit.py"),
		"--channels-fixture", join(ROOT, fixture), "--json"], { cwd: ROOT, floor_s: 60 });
	const stderr = new TextDecoder().decode(run.stderr);
	if (run.rc !== 0) return { rc: run.rc, report: {}, stderr };
	return { rc: run.rc, report: JSON.parse(new TextDecoder().decode(run.stdout)), stderr };
}

describe("board findings audit", () => {
	test("counts only finding-like messages that cite no bead", () => {
		const { rc, report, stderr } = audit("tests/fixtures/board-findings.txt");
		expect(rc, stderr).toBe(0);
		const channel = (report.channels as Array<Record<string, unknown>>)[0]!;
		expect(channel.messages).toBe(3);
		expect(channel.finding_like).toBe(2);
		expect(channel.cited).toBe(1);
		expect(channel.orphans).toBe(1);
		expect((channel.orphan_rows as Array<{ id: string }>).map(row => row.id)).toEqual(["#100002"]);
		expect(report.total_orphans).toBe(1);
	});

	test("a cited finding is never reported as an orphan", () => {
		const { rc, report } = audit("tests/fixtures/board-findings.txt");
		expect(rc).toBe(0);
		const ids = JSON.stringify(report);
		expect(ids).not.toContain("#100001");
	});
});
