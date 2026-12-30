/**
 * LOCALCIWRITE1 (ompkit-vmnrq): the conveyor land station produces the local-CI
 * evidence the absent-PR-CI route reads. `.omp/absent-pr-ci.json` names the
 * repo's local-CI command; before the gate is read the driver runs that command
 * in an exported tree of the exact candidate and appends
 * `{sha, verdict, command, rc, output_sha256, at}` to `.omp/local-ci.jsonl`.
 * A passing command lands; a failing command records FAIL and the run blocks
 * with LAND_PR_CI_UNAVAILABLE, publishing nothing.
 *
 * The pipeline module is runtime-selected (PIPELINE_MODULE, see
 * tests/pipeline/harness.ts): the planted box points it at the parent commit's
 * bead-pipeline.ts, which records nothing and fails these tests.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { makeHarness, type Harness } from "../pipeline/harness.ts";

setDefaultTimeout(fixtureDeadlineS(120) * 1000);

const BEAD = "kit-local-ci";
const DECISION = "J-2026-12-14-13";
// The candidate tree holds src/work.txt ("pipeline build"), which the parent checkout does not.
const PASSING = "grep -q 'pipeline build' src/work.txt";
const FAILING = "grep -q 'not-in-the-candidate' src/work.txt";

function git(h: Harness, cwd: string, ...args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	return new TextDecoder().decode(result.stdout).trim();
}

interface Row {
	sha?: string;
	verdict?: string;
	command?: string;
	rc?: number | null;
	output_sha256?: string;
	at?: string;
}

async function fixture(command: string) {
	const h = await makeHarness();
	const remote = join(h.dir, "origin.git");
	git(h, h.repo, "init", "--bare", "-b", "main", remote);
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	h.env.KIT_TEST_LAND_EXACT = "1";
	// The policy lives on the canonical checkout, never in the candidate.
	mkdirSync(join(h.repo, ".omp"), { recursive: true });
	writeFileSync(join(h.repo, ".omp/absent-pr-ci.json"), JSON.stringify({ decision: DECISION, command }));
	h.mkBead(BEAD);
	return {
		h,
		main: (): string => git(h, remote, "rev-parse", "refs/heads/main"),
		ledger: (): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${BEAD}.json`), "utf8")) as PipelineLedger,
		run: () => h.run("run", { "--bead": BEAD, "--repo": h.repo, "--result-dir": h.resultDir }, { OMP_KIT_PR_CI_SCOPE: "" }),
		rows: (): Row[] => readFileSync(join(h.repo, ".omp/local-ci.jsonl"), "utf8")
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line) as Row),
	};
}

test("records-pass: absent-pr-ci policy command lands through the land station and appends one PASS row", async () => {
	const f = await fixture(PASSING);
	const out = await f.run();
	expect(out.code, JSON.stringify(out)).toBe(0);
	expect(out.data["state"], JSON.stringify(out.data)).toBe("CLOSED");
	const ledger = f.ledger();
	const candidate = ledger.shas.candidate ?? "";
	expect(candidate).not.toBe("");
	expect(ledger.shas.landed).toBe(candidate);
	expect(f.main()).toBe(candidate);
	const rows = f.rows();
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({ sha: candidate, verdict: "PASS", command: PASSING, rc: 0 });
	expect(rows[0]?.output_sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(Number.isNaN(Date.parse(rows[0]?.at ?? ""))).toBe(false);
});

test("records-fail: a failing local-CI command records FAIL and lands nothing", async () => {
	const f = await fixture(FAILING);
	const out = await f.run();
	expect(String(out.data["state"]), JSON.stringify(out.data)).toContain("BLOCKED");
	expect(JSON.stringify(out.data)).toContain("LAND_PR_CI_UNAVAILABLE");
	const ledger = f.ledger();
	const candidate = ledger.shas.candidate ?? "";
	expect(candidate).not.toBe("");
	expect(ledger.shas.landed).toBeNull();
	expect(f.main()).toBe(f.h.parent);
	const rows = f.rows();
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({ sha: candidate, verdict: "FAIL", command: FAILING });
	expect(rows[0]?.rc).not.toBe(0);
	expect(rows[0]?.output_sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(Number.isNaN(Date.parse(rows[0]?.at ?? ""))).toBe(false);
});
