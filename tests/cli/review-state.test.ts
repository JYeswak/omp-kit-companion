// REVIEWSTATE1 (ompkit-o9i8g6.2): `omp-kit pr open` moves its bead to in_review.
// Positive: a fixture pr open lands a fixture bead in_review with the pull request recorded.
// Planted: a pr open whose bead stays open fails (the move is the assertion, not the verb's rc).
// Affected-test source dependencies: src/pr.ts
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixture, git, installTrustedLegacyHooks } from "./private-index-land.helpers.ts"; import { initLiveReviewer } from "./live-reviewer-fixture.ts";
// PLANTWIRE1 (ompkit-pr-reopen-edvhm): a static import cannot see PR_MODULE, so the planted-negative
// box passed against the fixed module and proved nothing. The dynamic form below is the same shape
// tests/cli/slice-verify-docker.test.ts:16 already uses, so the plant exercises the parent module.
const { prOpenCommand } = await import(process.env.PR_MODULE ?? "../../src/pr.ts");

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

// These tests set seat identity and both seams for the process; restore every key afterwards so a
// later file in the same Bun process sees the caller's values (house form: tests/cli/pr.test.ts).
initLiveReviewer("Review1ab"); const SEAM_KEYS = ["AGENT_NAME", "OMP_KIT_GH", "GH_LOG", "GH_SEARCH", "GH_HEAD", "GH_REFHEAD", "GH_SEARCH_RC", "GH_VIEW", "GH_CHECKS", "GH_CREATE_RC", "GH_RUNS", "GH_CHECKRUNS", "PIPELINE_BR", "FAKE_BR_DIR", "BR_SPAWN_LOG", "OMP_KIT_SEAT_NAMES_DIR", "TERN_PANE"] as const;
const saved: Record<string, string | undefined> = {};
for (const key of SEAM_KEYS) saved[key] = process.env[key];
afterEach(() => {
	for (const key of SEAM_KEYS) {
		const value = saved[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

/** A fake `gh` that answers from files named by the environment, so no test reaches GitHub. */
function fakeGh(fakeBin: string): { set: () => void } {
	const script = join(fakeBin, "gh");
	writeFileSync(script, `#!/bin/sh
{ echo "BEGIN"; for a in "$@"; do echo "$a"; done; echo "END"; } >> "$GH_LOG"
if [ "$1 $2" = "pr create" ]; then printf 'https://github.com/example/repo/pull/116\\n'; exit 0; fi
if [ "$1 $2" = "pr edit" ]; then exit 0; fi
if [ "$1 $2" = "pr view" ]; then cat "$GH_VIEW"; exit 0; fi
if [ "$1 $2" = "pr checks" ]; then cat "$GH_CHECKS"; exit 0; fi
if [ "$1" = "api" ]; then
  case "$2" in
    *"/actions/runs?"*) cat "$GH_RUNS" ;;
    *"/check-runs"*)
      case "$2" in
        *"&page=1"*|*"?page=1"*|*"/check-runs") cat "$GH_CHECKRUNS" ;;
        *) printf '{"total_count":0,"check_runs":[]}' ;;
      esac ;;
    *) exit 1 ;;
  esac
  exit 0
fi
case "$*" in
  *"--state all --search"*) cat "$GH_SEARCH" ;;
  *"--head refs/"*) cat "$GH_REFHEAD" ;;
  *"--head"*) cat "$GH_HEAD" ;;
  *"--state open --search"*)
    if [ -n "$GH_SEARCH_RC" ]; then echo "search exploded" >&2; exit "$GH_SEARCH_RC"; fi
    cat "$GH_SEARCH" ;;
  *) exit 0 ;;
esac
`);
	chmodSync(script, 0o755);
	return {
		set: () => {
			writeFileSync(join(fakeBin, "runs.json"), "{\"workflow_runs\": []}");
			writeFileSync(join(fakeBin, "checkruns.json"), "{\"check_runs\": []}");
			process.env.GH_RUNS = join(fakeBin, "runs.json");
			process.env.GH_CHECKRUNS = join(fakeBin, "checkruns.json");
			writeFileSync(join(fakeBin, "search.json"), "[]");
			writeFileSync(join(fakeBin, "head.json"), "[]");
			writeFileSync(join(fakeBin, "refhead.json"), "[]");
			writeFileSync(join(fakeBin, "view.json"), "{}");
			writeFileSync(join(fakeBin, "checks.json"), "[]");
			process.env.GH_LOG = join(fakeBin, "gh.log");
			process.env.GH_SEARCH = join(fakeBin, "search.json");
			process.env.GH_HEAD = join(fakeBin, "head.json");
			process.env.GH_REFHEAD = join(fakeBin, "refhead.json");
			process.env.GH_SEARCH_RC = "";
			process.env.GH_VIEW = join(fakeBin, "view.json");
			process.env.GH_CHECKS = join(fakeBin, "checks.json");
			process.env.OMP_KIT_GH = script;
		},
	};
}

/** A fake `br` with an edge-based machine: open -> in_review is refused direct (walk via
 * in_progress instead), every other edge lands. State lives in $FAKE_BR_DIR. */
function fakeBr(fakeBin: string, work: string): { dir: string } {
	const dir = join(fakeBin, "fake-br");
	mkdirSync(dir, { recursive: true });
	mkdirSync(join(work, ".beads"), { recursive: true });
	writeFileSync(join(work, ".beads", "beads.db"), "");
	const script = join(fakeBin, "br");
	writeFileSync(script, `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.FAKE_BR_DIR as string;
const read = (name: string, fallback: string): string => existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : fallback;
const [verb, ...rest] = Bun.argv.slice(2);
if (verb === "show") {
	const comments = JSON.parse(read("comments.json", "[]"));
	console.log(JSON.stringify([{ id: rest[0], title: "fixture", status: read("status", "open").trim(), assignee: null, updated_at: "2026-01-01T00:00:00Z", comments }]));
} else if (verb === "comments") {
	const comments = JSON.parse(read("comments.json", "[]"));
	comments.push({ author: "Test", text: rest[2] ?? "", created_at: "2026-01-01T00:00:00Z" });
	writeFileSync(join(dir, "comments.json"), JSON.stringify(comments));
	appendFileSync(join(dir, "calls.log"), "comments add\\n");
} else if (verb === "update") {
	const next = rest[rest.indexOf("--status") + 1] ?? "";
	const current = read("status", "open").trim();
	appendFileSync(join(dir, "calls.log"), "update " + next + "\\n");
	if (next === "in_review" && current === "open") { console.error("direct open -> in_review refused"); process.exit(1); }
	writeFileSync(join(dir, "status"), next);
} else { console.error("unknown verb"); process.exit(2); }
`);
	chmodSync(script, 0o755);
	process.env.PIPELINE_BR = script;
	process.env.FAKE_BR_DIR = dir;
	return { dir };
}

function commitCandidate(work: string): string {
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate [test]"]);
	return git(work, ["rev-parse", "HEAD"]).trim();
}

test("pr open moves a fixture bead from open to in_review with the pull request recorded", async () => {
	const { work, fakeBin } = fixture();
	installTrustedLegacyHooks(work);
	fakeGh(fakeBin).set();
	const { dir } = fakeBr(fakeBin, work);
	writeFileSync(join(dir, "status"), "open");
	writeFileSync(join(dir, "comments.json"), "[]");
	process.env.AGENT_NAME = "FoggyValley";
	const sha = commitCandidate(work);
	const result = await prOpenCommand({ command: undefined as never, flags: new Map<string, string | true>([["--bead", "reviewstate-1"], ["--reviewer", "Review1ab"], ["--repo", work]]), json: true, robot: false } as never);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const tracker = (result.data as Record<string, unknown>).tracker as Record<string, unknown> | undefined;
	expect(tracker, JSON.stringify(result.data)).toBeDefined();
	expect(tracker?.outcome).toBe("moved");
	expect(tracker?.from).toBe("open");
	expect(tracker?.via).toEqual(["in_progress"]);
	expect(readFileSync(join(dir, "status"), "utf8")).toBe("in_review");
	const comments = JSON.parse(readFileSync(join(dir, "comments.json"), "utf8")) as { text: string }[];
	expect(comments.some((comment) => comment.text.includes("CANDIDATE_PR #116")
		&& comment.text.split(/\s+/).includes("https://github.com/example/repo/pull/116")
		&& comment.text.includes(sha.slice(0, 12)))).toBe(true);
	// The seam's fake br log is the only tracker writer: the verb never reached past it.
	expect(readFileSync(join(dir, "calls.log"), "utf8")).toContain("update in_review");
});

test("planted: a pr open whose bead stays open fails the test", async () => {
	const { work, fakeBin } = fixture();
	installTrustedLegacyHooks(work);
	fakeGh(fakeBin).set();
	const { dir } = fakeBr(fakeBin, work);
	writeFileSync(join(dir, "status"), "in_progress");
	writeFileSync(join(dir, "comments.json"), "[]");
	process.env.AGENT_NAME = "FoggyValley";
	commitCandidate(work);
	const result = await prOpenCommand({ command: undefined as never, flags: new Map<string, string | true>([["--bead", "reviewstate-1"], ["--reviewer", "Review1ab"], ["--repo", work]]), json: true, robot: false } as never);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(readFileSync(join(dir, "status"), "utf8"), "bead stayed open").toBe("in_review");
});

test("without a fixture tracker nothing is recorded or spawned", async () => {
	const { work, fakeBin } = fixture();
	installTrustedLegacyHooks(work);
	fakeGh(fakeBin).set();
	const detector = join(fakeBin, "detector");
	writeFileSync(detector, `#!/bin/sh\necho SPAWNED >> "$BR_SPAWN_LOG"\nexit 1\n`);
	chmodSync(detector, 0o755);
	process.env.PIPELINE_BR = detector;
	process.env.FAKE_BR_DIR = fakeBin;
	const spawnLog = join(fakeBin, "spawn.log");
	process.env.BR_SPAWN_LOG = spawnLog;
	process.env.AGENT_NAME = "FoggyValley";
	commitCandidate(work);
	const result = await prOpenCommand({ command: undefined as never, flags: new Map<string, string | true>([["--bead", "reviewstate-1"], ["--reviewer", "Review1ab"], ["--repo", work]]), json: true, robot: false } as never);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const tracker = (result.data as Record<string, unknown>).tracker as Record<string, unknown> | undefined;
	expect(tracker?.outcome).toBe("unrecorded");
	expect(String(tracker?.detail ?? "")).toContain("no tracker");
	expect(existsSync(spawnLog)).toBe(false);
});

test("a pull request with an unknown number records nothing and leaves the bead alone", async () => {
	// PLANTWIRE1 (house form: tests/cli/pr.test.ts): a static import of the new symbol would keep
	// the whole file from loading on a parent without it. The dynamic form resolves null there
	// and fails this test on the counted assertion below instead.
	const mod = (await import("../../src/pr-review-state.ts").catch(() => null)) as Partial<typeof import("../../src/pr-review-state.ts")> | null;
	const recordCandidateReview = mod?.recordCandidateReview;
	expect(typeof recordCandidateReview).toBe("function");
	if (typeof recordCandidateReview !== "function") throw new Error("recordCandidateReview missing");
	const record = await recordCandidateReview("/nonexistent-tracker", "reviewstate-1", "FoggyValley", null, null, "abc123def456");
	expect(record).toMatchObject({ outcome: "unrecorded", candidate: { number: null, url: null } });
	if (record.outcome !== "unrecorded") throw new Error(`expected unrecorded, got ${record.outcome}`);
	expect(record.detail).toContain("number unknown");
});
