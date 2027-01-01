// REVIEWSTATE1 (ompkit-o9i8g6.2) seam test: the full pr-open push flow from
// tests/cli/pr.test.ts runs here against a refusing fixture tracker, so pr.test.ts
// stays at its parent size. Every assertion moved here is kept: the pull request
// is created with bead, reviewer and digest, and the only tracker the verb could
// reach was the seam's fake br (which refuses), so the record is unrecorded and
// the real tracker is untouched.
// Affected-test source dependencies: src/pr.ts, src/pr-review-state.ts
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixture, git, installTrustedLegacyHooks } from "./private-index-land.helpers.ts"; import { initLiveReviewer } from "./live-reviewer-fixture.ts";
import { prOpenCommand } from "../../src/pr.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

// These tests set seat identity and both seams for the process; restore every key afterwards so a
// later file in the same Bun process sees the caller's values (house form: tests/cli/pr.test.ts).
initLiveReviewer(); const SEAM_KEYS = ["AGENT_NAME","OMP_KIT_GH","GH_LOG","GH_SEARCH","GH_HEAD","GH_REFHEAD","GH_SEARCH_RC","GH_VIEW","GH_CHECKS","GH_CREATE_RC","GH_RUNS","GH_CHECKRUNS","PIPELINE_BR","FAKE_BR_DIR","BR_LOG","OMP_KIT_SEAT_NAMES_DIR","TERN_PANE"] as const;
const saved = new Map(SEAM_KEYS.map((key) => [key, process.env[key]]));
afterEach(() => {
	for (const key of SEAM_KEYS) {
		const value = saved.get(key);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

/** A fake `gh` that answers from files named by the environment, so no test reaches GitHub. Every
 * invocation appends its argv to $GH_LOG, one argument per line between BEGIN/END markers. */
function fakeGh(fakeBin: string): { log: string; brLog: string; set: (mode: { search?: string; head?: string; refForm?: string; searchRc?: number; view?: string; checks?: string; createRc?: number; runs?: string; checkRuns?: string }) => void } {
	const log = join(fakeBin, "gh.log");
	const state = join(fakeBin, "gh.state.json");
	const script = join(fakeBin, "gh");
	writeFileSync(script, `#!/bin/sh
{ echo "BEGIN"; for a in "$@"; do echo "$a"; done; echo "END"; } >> "$GH_LOG"
if [ "$1 $2" = "pr create" ]; then printf 'https://github.com/example/repo/pull/116\\n'; exit "\${GH_CREATE_RC:-0}"; fi
if [ "$1 $2" = "pr edit" ]; then exit 0; fi
if [ "$1 $2" = "pr view" ]; then cat "$GH_VIEW"; exit 0; fi
if [ "$1 $2" = "pr checks" ]; then cat "$GH_CHECKS"; exit 0; fi
if [ "$1" = "api" ]; then
  case "$2" in
    *"/actions/runs?"*) cat "$GH_RUNS" ;;
    *"/check-runs"*)
      # per_page=100 also contains "page=1", so the page is matched with its separator.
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
	const brStub = join(fakeBin, "br");
	writeFileSync(brStub, `#!/bin/sh\necho "$@" >> "$BR_LOG"\nexit 1\n`);
	chmodSync(brStub, 0o755);
	return {
		log,
		brLog: join(fakeBin, "br.log"),
		set: (mode) => {
			writeFileSync(join(fakeBin, "runs.json"), mode.runs ?? "{\"workflow_runs\": []}");
			writeFileSync(join(fakeBin, "checkruns.json"), mode.checkRuns ?? "{\"check_runs\": []}");
			process.env.GH_RUNS = join(fakeBin, "runs.json");
			process.env.GH_CHECKRUNS = join(fakeBin, "checkruns.json");
			writeFileSync(join(fakeBin, "search.json"), mode.search ?? "[]");
			writeFileSync(join(fakeBin, "head.json"), mode.head ?? "[]");
			writeFileSync(join(fakeBin, "refhead.json"), mode.refForm ?? "[]");
			writeFileSync(join(fakeBin, "view.json"), mode.view ?? "{}");
			writeFileSync(join(fakeBin, "checks.json"), mode.checks ?? "[]");
			writeFileSync(state, "{}");
			process.env.GH_LOG = log;
			process.env.GH_SEARCH = join(fakeBin, "search.json");
			process.env.GH_HEAD = join(fakeBin, "head.json");
			process.env.GH_REFHEAD = join(fakeBin, "refhead.json");
			process.env.GH_SEARCH_RC = mode.searchRc === undefined ? "" : String(mode.searchRc);
			process.env.GH_VIEW = join(fakeBin, "view.json");
			process.env.GH_CHECKS = join(fakeBin, "checks.json");
			process.env.GH_CREATE_RC = String(mode.createRc ?? 0);
			process.env.OMP_KIT_GH = script;
			process.env.PIPELINE_BR = brStub;
			process.env.FAKE_BR_DIR = fakeBin;
			process.env.BR_LOG = join(fakeBin, "br.log");
		},
	};
}

function bareOf(work: string): string {
	return git(work, ["remote", "get-url", "origin"]).trim();
}

function open(repo: string, extra: Record<string, string> = {}) {
	installTrustedLegacyHooks(repo);
	// The fixture repo carries its own tracker marker, so recordCandidateReview resolves the
	// fixture tracker (the seam's fake br) and never walks up to a real one.
	mkdirSync(join(repo, ".beads"), { recursive: true });
	writeFileSync(join(repo, ".beads", "beads.db"), "");
	const flags = new Map<string, string | true>([["--bead", "ompkit-y6j5k.2"], ["--reviewer", "Review265xy"], ["--repo", repo], ...Object.entries(extra)]);
	return prOpenCommand({ command: undefined as never, flags, json: true, robot: false } as never);
}

test("pr open pushes the exact HEAD to the seat's own wip branch and creates the pull request with bead, reviewer and digest", async () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	process.env.AGENT_NAME = "FoggyValley";
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate [test]"]);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const data = result.data as Record<string, unknown>;
	const branch = "refs/heads/wip/foggyvalley/ompkit-y6j5k.2";
	expect(data.branch).toBe(branch);
	// gh pr create prints the URL; the verb reads the number back from it.
	expect((data.pr as { number: number | null }).number).toBe(116);
	expect(data.sha).toBe(sha);
	expect(typeof data.digest).toBe("string");
	expect((data.digest as string).length).toBe(64);
	// The exact commit is on origin under the permitted branch, not main.
	expect(git(bare, ["rev-parse", branch]).trim()).toBe(sha);
	expect(git(bare, ["rev-parse", "refs/heads/main"]).trim()).not.toBe(sha);
	const log = readFileSync(gh.log, "utf8");
	expect(log).toContain("create");
	// The only tracker the verb could reach was the seam's fake br (which refuses), so the
	// record is unrecorded and the real tracker is untouched.
	const tracker = (data.tracker as Record<string, unknown> | undefined);
	expect(tracker?.outcome).toBe("unrecorded");
	expect(readFileSync(gh.brLog, "utf8")).toContain("show");
	expect(log).toContain(`--head\n${branch}`);
	expect(log).toContain("Bead: ompkit-y6j5k.2");
	expect(log).toContain("Reviewer: Review265xy");
	expect(log).toContain(`Candidate: ${sha}`);
});
