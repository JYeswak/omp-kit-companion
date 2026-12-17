/**
 * PIPECFS1 (ompkit-9npah): the conveyor land route for repos with a standing
 * no-hosted-PR-CI decision. The gate is `.omp/absent-pr-ci.json` (a
 * decision-ledger id) plus a recorded local-CI PASS for the exact commit in
 * `.omp/local-ci.jsonl`. Ready takes the bootstrap route (native land gets
 * `--allow-absent-pr-ci <decision>`); missing evidence refuses with
 * LAND_PR_CI_UNAVAILABLE before any pull request is opened.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	absentPrCiStatus,
	landArgvFor,
	localCiPass,
	parseAbsentPrCiDecision,
	readAbsentPrCiDecision,
} from "../../src/bead-pipeline.ts";

const CANDIDATE = "a".repeat(40);
const OTHER = "b".repeat(40);
const DECISION = "J-2026-12-14-13";

function fixture(files: Record<string, string>): string {
	const dir = ownedTmp("absent-pr-ci").path;
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(join(dir, path.split("/").slice(0, -1).join("/")), { recursive: true });
		writeFileSync(join(dir, path), body);
	}
	return dir;
}

function policyRepo(): string {
	return fixture({
		".omp/absent-pr-ci.json": JSON.stringify({ decision: DECISION }),
		".omp/local-ci.jsonl": [
			JSON.stringify({ sha: CANDIDATE, verdict: "PASS", at: "2026-12-17T00:00:00Z" }),
			JSON.stringify({ sha: OTHER, verdict: "FAIL", at: "2026-12-17T00:00:00Z" }),
		].join("\n"),
	});
}

test("absent-pr-ci lands through the land station with a recorded local-CI result", () => {
	const repo = policyRepo();
	// The recorded decision authorizes the route; free text never does.
	expect(readAbsentPrCiDecision(repo)).toEqual({ decision: DECISION });
	expect("why" in parseAbsentPrCiDecision(JSON.stringify({ decision: "because CFS has no CI" }))).toBe(true);
	// Evidence binds the exact commit: the candidate passes, any other commit does not.
	expect(localCiPass(repo, CANDIDATE)).toBe(true);
	expect(localCiPass(repo, CANDIDATE.slice(0, 12))).toBe(true);
	expect(localCiPass(repo, OTHER)).toBe(false);
	expect(localCiPass(repo, "c".repeat(40))).toBe(false);
	// The gate is ready, so the land station replays the bootstrap exception.
	const gate = absentPrCiStatus(repo, CANDIDATE);
	expect(gate).toEqual({ kind: "ready", decision: DECISION });
	const argv = landArgvFor("omp-kit", CANDIDATE, gate.kind === "ready" ? gate.decision : null);
	expect(argv).toEqual(["omp-kit", "land", "--exact-parent", CANDIDATE, "--apply", "--yes", "--json", "--allow-absent-pr-ci", DECISION]);
	// Repos without a recorded decision stay on the pull-request route: no flag.
	expect(absentPrCiStatus(fixture({}), CANDIDATE)).toEqual({ kind: "no-policy" });
	expect(landArgvFor("omp-kit", CANDIDATE, null)).toEqual(["omp-kit", "land", "--exact-parent", CANDIDATE, "--apply", "--yes", "--json"]);
});

test("absent-pr-ci-refused ends BLOCKED without a local-CI result", () => {
	// Same policy, but no local-CI PASS for the exact commit.
	const repo = fixture({
		".omp/absent-pr-ci.json": JSON.stringify({ decision: DECISION }),
		".omp/local-ci.jsonl": `${JSON.stringify({ sha: OTHER, verdict: "PASS", at: "2026-12-17T00:00:00Z" })}\n`,
	});
	expect(localCiPass(repo, CANDIDATE)).toBe(false);
	const gate = absentPrCiStatus(repo, CANDIDATE);
	expect(gate.kind).toBe("missing");
	if (gate.kind !== "missing") throw new Error("expected the gate to refuse without evidence");
	// The refusal names the native code the land station surfaces, and promises no side effect.
	expect(gate.why).toContain("LAND_PR_CI_UNAVAILABLE");
	expect(gate.why).toContain(CANDIDATE.slice(0, 12));
	expect(gate.why).toContain("nothing was opened or published");
	// Without the bootstrap flag the native land refuses instead of landing: never landed.
	expect(landArgvFor("omp-kit", CANDIDATE, null)).not.toContain("--allow-absent-pr-ci");
	// A missing ledger file refuses the same way: no evidence, no land.
	const bare = fixture({ ".omp/absent-pr-ci.json": JSON.stringify({ decision: DECISION }) });
	const bareGate = absentPrCiStatus(bare, CANDIDATE);
	expect(bareGate.kind).toBe("missing");
	if (bareGate.kind !== "missing") throw new Error("expected the gate to refuse without a ledger");
	expect(bareGate.why).toContain("LAND_PR_CI_UNAVAILABLE");
});
