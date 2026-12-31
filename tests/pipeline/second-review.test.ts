/**
 * SECONDREVIEW1 (ompkit-nh3nv.1): the second approval is produced by a spawned
 * second reviewer in its own fresh session, not by the record.
 *
 * Runner:
 *
 *   bun test ./tests/pipeline/second-review.test.ts
 *
 * Box mapping (acceptance `-t` filters match the describe names):
 * [a] "fresh reviewer" - control: the approval is accepted only from a session
 *     that is neither the builder's nor the first reviewer's, naming the exact
 *     candidate sha. Pure layer.
 * [b] "refusals" - planted: a hand-recorded gate row from the builder's actor,
 *     an approval citing another sha, and the first reviewer as approver each
 *     fail with their own code. Pure layer.
 * [c] "session identity" - control: the recorded approval carries the model's
 *     family and the session id, and one session id cannot approve two shas.
 *     Pure layer.
 * [d] "spawn failure" - planted: a failing second spawn defers the bead naming
 *     the attempt, never closing it. Full pipeline on a HIGH-risk fixture.
 * Plus a full-pipeline control: a HIGH-risk land publishes the approved candidate
 * and closes; a receipt-bound clean re-parent carries the second approval to the
 * published patch-id, while an unproven re-parent stays SECOND_REVIEW_STALE.
 */
import { expect, test, describe, beforeAll } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type SecondReviewModule = {
	chain: (init: { mode: "off" | "flag"; flag: boolean; reviewedBy: string | null; checkedBy: string | null; approval?: unknown; prior?: unknown }) => string;
	openChain: (chained: string, args: { mode: "off" | "flag"; flag: boolean; now: string; reviewer: string }) => string;
	acceptSecondReview: (chained: string, args: { reviewedBy: string | null; builder: string; firstReviewer: string; seat: string; session?: string | null; sessionToken?: string | null; builderSession?: string | null; reviewerSession?: string | null; candidateSha?: string; approvedSha?: string | null; model?: string | null; now?: string }) => string;
	secondReviewGateProblem: (rows: unknown, expected: { provider: string; seat: string }) => string | null;
};

let m: SecondReviewModule;
// TEST SEAM: the module specifier is runtime-selected so a planted control can
// point it at the parent commit's high-risk-review.ts (which lacks the strict
// accept and the gate check, so the planted boxes exercise the import boundary).
beforeAll(async () => {
	m = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/high-risk-review.ts")) as unknown as SecondReviewModule;
});

const CANDIDATE = "c".repeat(64);
const OTHER_SHA = "d".repeat(64);
const SEAT = "seat";
const BUILDER = "seat-builder-b";
const FIRST = "seat-reviewer";
const SECOND = "seat-second-reviewer-x";

function openedChain(): string {
	return m.openChain(m.chain({ mode: "off", flag: false, reviewedBy: null, checkedBy: null }), {
		mode: "off", flag: true, now: "2026-12-11T00:00:00Z", reviewer: FIRST,
	});
}

function approvalOf(chained: string): Record<string, unknown> {
	const doc = JSON.parse(chained) as { secondReview: { approval?: Record<string, unknown> } };
	const approval = doc.secondReview.approval;
	if (approval === undefined) throw new Error("expected a recorded approval");
	return approval;
}

function refusalCode(fn: () => unknown): string | null {
	try {
		fn();
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") return error.code;
		const message = error instanceof Error ? error.message : String(error);
		return message.split(":")[0] ?? null;
	}
	return null;
}

describe("fresh reviewer", () => {
	test("control: a fresh session naming the exact candidate sha is accepted and recorded", () => {
		const accepted = m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-1", sessionToken: "sess-second-1",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
		});
		const approval = approvalOf(accepted);
		expect(approval["by"]).toBe(SECOND);
		expect(approval["session"]).toBe("sess-second-1");
		expect(approval["model"]).toBe("prov/model-x");
		expect(approval["sha"]).toBe(CANDIDATE);
	});
	test("control: a 12-char sha prefix of the candidate names it exactly", () => {
		const accepted = m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-2", sessionToken: "sess-second-2",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE.slice(0, 12), model: "prov/model-x",
		});
		expect(approvalOf(accepted)["sha"]).toBe(CANDIDATE);
	});
	test("planted: the builder's own session approving is refused", () => {
		expect(refusalCode(() => m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-builder-1", sessionToken: "sess-builder-1",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
		}))).toBe("SECOND_REVIEW_SAME_SESSION");
	});
	test("planted: the first reviewer's session approving again is refused", () => {
		expect(refusalCode(() => m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-reviewer-1", sessionToken: "sess-reviewer-1",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
		}))).toBe("SECOND_REVIEW_SAME_SESSION");
	});
});

describe("refusals", () => {
	test("planted: a hand-recorded gate row from the builder's actor is forged, never an approval", () => {
		const rows = [{ gate: "min_reviewers", passed: true, to_status: "closed", provider: `reviewer:${BUILDER}`, actor: BUILDER }];
		const problem = m.secondReviewGateProblem(rows, { provider: `reviewer:${SECOND}`, seat: SEAT });
		expect(problem).not.toBeNull();
		expect(problem).toContain("SECOND_REVIEW_GATE_FORGED");
	});
	test("planted: a passed row from the first reviewer does not satisfy the second review", () => {
		const rows = [{ gate: "min_reviewers", passed: true, to_status: "closed", provider: `reviewer:${FIRST}`, actor: SEAT }];
		const problem = m.secondReviewGateProblem(rows, { provider: `reviewer:${SECOND}`, seat: SEAT });
		expect(problem).not.toBeNull();
		expect(problem).toContain("SECOND_REVIEW_GATE_FORGED");
	});
	test("planted: no passed row for closed is forged, never a pass", () => {
		expect(m.secondReviewGateProblem([], { provider: `reviewer:${SECOND}`, seat: SEAT })).toContain("SECOND_REVIEW_GATE_FORGED");
	});
	test("planted: an approval citing another sha fails with its own code", () => {
		expect(refusalCode(() => m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-3", sessionToken: "sess-second-3",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: OTHER_SHA, model: "prov/model-x",
		}))).toBe("SECOND_REVIEW_WRONG_SHA");
	});
	test("planted: the first reviewer approving again fails with a third code", () => {
		expect(refusalCode(() => m.acceptSecondReview(openedChain(), {
			reviewedBy: FIRST, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-4", sessionToken: "sess-second-4",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
		}))).toBe("SECOND_REVIEW_NOT_FRESH");
	});
	test("the three refusal codes are distinct", () => {
		const forged = m.secondReviewGateProblem([], { provider: `reviewer:${SECOND}`, seat: SEAT });
		const codes = new Set([
			forged === null ? null : forged.split(":")[0],
			refusalCode(() => m.acceptSecondReview(openedChain(), {
				reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
				session: "s", sessionToken: "s", builderSession: "b", reviewerSession: "r",
				candidateSha: CANDIDATE, approvedSha: OTHER_SHA, model: "mm",
			})),
			refusalCode(() => m.acceptSecondReview(openedChain(), {
				reviewedBy: FIRST, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
				session: "s", sessionToken: "s", builderSession: "b", reviewerSession: "r",
				candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "mm",
			})),
		]);
		expect(codes.size).toBe(3);
	});
});

describe("session identity", () => {
	test("control: the recorded approval carries the model family and the session id", () => {
		const accepted = m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-5", sessionToken: "sess-second-5",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "lab-x/model-y",
		});
		const approval = approvalOf(accepted);
		expect(approval["model"]).toBe("lab-x/model-y");
		expect(approval["session"]).toBe("sess-second-5");
		expect(approval["sha"]).toBe(CANDIDATE);
	});
	test("planted: one session id cannot approve two different shas", () => {
		const first = m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-6", sessionToken: "sess-second-6",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
		});
		expect(refusalCode(() => m.acceptSecondReview(first, {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-6", sessionToken: "sess-second-6",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: OTHER_SHA, approvedSha: OTHER_SHA, model: "prov/model-x",
		}))).toBe("SECOND_REVIEW_SESSION_REUSED");
	});
	test("planted: a result echoing the wrong session token is refused, naming only the token prefix", () => {
		let message = "";
		try {
			m.acceptSecondReview(openedChain(), {
				reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
				session: "sess-impostor", sessionToken: "sess-second-8-minted",
				builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
				candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
			});
		} catch (error) {
			if (typeof error === "object" && error !== null && "code" in error && error.code === "SECOND_REVIEW_SESSION_MISMATCH" && error instanceof Error) message = error.message;
			else throw error;
		}
		if (message === "") throw new Error("expected a SECOND_REVIEW_SESSION_MISMATCH refusal");
		expect(message).toContain("sess-impostor");
		expect(message).not.toContain("sess-second-8-minted");
		expect(message).toContain("sess-sec");
	});
	test("planted: a result omitting the session is refused, never stamped with the token", () => {
		let message = "";
		try {
			m.acceptSecondReview(openedChain(), {
				reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
				sessionToken: "sess-second-9-minted",
				builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
				candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
			});
		} catch (error) {
			if (typeof error === "object" && error !== null && "code" in error && error.code === "SECOND_REVIEW_SESSION_MISMATCH" && error instanceof Error) message = error.message;
			else throw error;
		}
		if (message === "") throw new Error("expected a SECOND_REVIEW_SESSION_MISMATCH refusal");
		expect(message).toContain("no session");
		expect(message).not.toContain("sess-second-9-minted");
		expect(message).toContain("sess-sec");
	});
	test("control: re-validating the same session and sha is idempotent, never a duplicate", () => {
		const first = m.acceptSecondReview(openedChain(), {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-7", sessionToken: "sess-second-7",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
		});
		const second = m.acceptSecondReview(first, {
			reviewedBy: SECOND, builder: BUILDER, firstReviewer: FIRST, seat: SEAT,
			session: "sess-second-7", sessionToken: "sess-second-7",
			builderSession: "sess-builder-1", reviewerSession: "sess-reviewer-1",
			candidateSha: CANDIDATE, approvedSha: CANDIDATE, model: "prov/model-x",
		});
		const doc = JSON.parse(second) as { secondReview: { prior?: { session: string; sha: string }[] } };
		expect(doc.secondReview.prior?.filter((entry) => entry.session === "sess-second-7")).toHaveLength(1);
	});
});

// --- Full-pipeline tests below: a HIGH-risk fixture the fake roles run green. ---

// TEST SEAM: same runtime-selected module as the harness, so a planted run
// loads the parent commit's bead-pipeline.ts instead of this checkout's.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineExports;

async function git(h: Harness, cwd: string, ...args: string[]): Promise<string> {
	const done = await kitRun(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env: h.env, deadline_s: fixtureDeadlineS(60) });
	if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
	return new TextDecoder().decode(done.stdout).trim();
}

async function withOrigin(h: Harness): Promise<string> {
	const bare = join(h.dir, "origin.git");
	mkdirSync(bare, { recursive: true });
	await git(h, bare, "init", "--bare", "-q", "-b", "main");
	await git(h, h.repo, "remote", "add", "origin", bare);
	await git(h, h.repo, "push", "-q", "origin", `${h.parent}:refs/heads/main`);
	await git(h, h.repo, "fetch", "-q", "origin");
	return bare;
}

/** A HIGH-risk fixture: the committed risk list plus a bead whose diff touches a gate path. */
async function highHarness(bead: string): Promise<Harness> {
	const toml = readFileSync(fileURLToPath(new URL("../../config/high-risk-paths.toml", import.meta.url)), "utf8");
	const h = await makeHarness({ files: { "config/high-risk-paths.toml": toml } });
	h.mkBead(bead, { paths: `scripts/fresh-gate.sh work.txt src/work.txt tests/work.test.txt changelog.d/${bead.split("-").at(-1)}.md` });
	h.env["PIPELINE_SECOND_REVIEWER"] = `TestSeat-second-reviewer-${bead}`;
	return h;
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<{ code: number; data: Record<string, unknown> }> {
	const saved = new Map<string, string | undefined>();
	const ambient = Object.fromEntries(["PIPELINE_OMP", "PIPELINE_KIT", "PIPELINE_BR", "PIPELINE_VB", "PIPELINE_OVNFS", "PIPELINE_GIT", "OMP_KIT_BOARD_CLI"].map((key) => [key, ""]));
	for (const [key, value] of Object.entries({ ...h.env, ...ambient, ...extraEnv })) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const flags: Record<string, string | true> = { "--bead": bead, "--result-dir": h.resultDir, "--board-channel": "testchan", "--repo": h.repo, "--parent": h.parent };
		const out = await mod.pipelineCommand(h.request("run", flags));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function secondReviewerRuns(h: Harness): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes("-second-reviewer-")).length;
}

function gateHistory(h: Harness, bead: string): Record<string, unknown>[] {
	try {
		return JSON.parse(readFileSync(join(h.dir, `tracker-gates-${bead}.json`), "utf8")) as Record<string, unknown>[];
	} catch {
		return [];
	}
}

/**
 * A land shim that publishes exactly the --exact-parent candidate: a
 * successful exact-parent land changes nothing else. HIGH-control
 * assertions require landed === candidate against this shim.
 */
function installCandidateLand(h: Harness): void {
	const real = join(h.bin, "omp-kit");
	const base = join(h.bin, "omp-kit.base");
	renameSync(real, base);
	writeFileSync(
		real,
		`#!/bin/sh
if [ "$1" = "land" ] && [ "$2" = "--exact-parent" ]; then printf '{"data":{"pushed_sha":"%s","candidate_sha":"%s"}}' "$3" "$3"; exit 0; fi
exec "${base}" "$@"
`,
	);
	chmodSync(real, 0o755);
}

/**
 * A land shim that models the real auto-rebase path (LANDREBASE1,
 * src/land.ts): the first call moves origin/main behind the pipeline's back,
 * rebases the reviewed patch onto the new tip inside the call, and succeeds
 * with the rebased commit. With a valid proof the pipeline carries approval;
 * with a tampered digest it must refuse STALE. Later calls use the base shim.
 */
function installMovingLand(h: Harness, bare: string, tamperProof = false): string {
	const real = join(h.bin, "omp-kit");
	renameSync(real, join(h.bin, "omp-kit.base"));
	const count = join(h.dir, "land.count");
	const reviewedLine = tamperProof
		? `  reviewed=${"0".repeat(64)}`
		: `  reviewed=$(git -C "$build" diff --full-index --binary "${h.parent}" "$cand" | shasum -a 256 | cut -d" " -f1)`;
	writeFileSync(
		real,
		`#!/bin/sh
if [ "$1" != "land" ]; then exec "${join(h.bin, "omp-kit.base")}" "$@"; fi
n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${count}"
if [ "$n" = 1 ]; then
  repo="$PWD"
  cand="$3"
  basedir=$(dirname "$(dirname "$repo")")
  build=$(ls -d "$basedir"/ovnfs/*-build-1 2>/dev/null | head -1)
  [ -n "$build" ] || exit 9
  mv="$basedir/moving-clone"; rb="$basedir/rebase-clone"
  git clone -q "${bare}" "$mv" || exit 9
  echo moved > "$mv/moved.txt"
  git -C "$mv" add -A && git -C "$mv" -c user.name=t -c user.email=t@t commit -q -m "main moved" && git -C "$mv" push -q origin HEAD:refs/heads/main || exit 9
  tip2=$(git -C "$mv" rev-parse HEAD) || exit 9
  git clone -q "${bare}" "$rb" || exit 9
  git -C "$rb" fetch -q "$build" HEAD || exit 9
  git -C "$rb" -c user.name=t -c user.email=t@t cherry-pick --no-edit FETCH_HEAD >&2 || exit 9
  t3=$(git -C "$rb" rev-parse HEAD) || exit 9
  git -C "$rb" push -q origin HEAD:refs/heads/main || exit 9
  git -C "$repo" fetch -q origin refs/heads/main || exit 9
  git -C "$repo" update-ref refs/heads/verify-landed "$t3" || exit 9
${reviewedLine}
  published=$(git -C "$rb" diff --full-index --binary "$tip2" "$t3" | shasum -a 256 | cut -d" " -f1)
  patchid=$(git -C "$build" diff --full-index --binary "${h.parent}" "$cand" | git -C "$build" patch-id --verbatim | cut -d" " -f1)
  printf '{"ok":true,"meta":{"schema_version":"1","verification":"PERFORMED"},"data":{"overall":"PUSHED","pushed_sha":"%s","candidate_sha":"%s","exact_parent_rebase":{"attempts":1,"root_candidate":"%s","candidate":"%s","base":"%s","range_diff":"IDENTICAL","commits":1,"reviewed_diff_sha256":"%s","published_diff_sha256":"%s","patch_id":"%s","reviewed_patch_id":"%s","published_patch_id":"%s"},"exact_parent_receipt":{"old_sha":"%s","new_sha":"%s","reviewed_diff_sha256":"%s","published_diff_sha256":"%s","patch_id":"%s","reviewed_patch_id":"%s","published_patch_id":"%s","gate":{"verdict":"PASS"},"retest":{"status":"PASS"},"retest_status":"PASS"}}}' "$t3" "$cand" "$cand" "$t3" "$tip2" "$reviewed" "$published" "$patchid" "$patchid" "$patchid" "$cand" "$t3" "$reviewed" "$published" "$patchid" "$patchid" "$patchid"
  exit 0
fi
exec "${join(h.bin, "omp-kit.base")}" "$@"
`,
	);
	chmodSync(real, 0o755);
	return count;
}

describe("spawn failure", () => {
	test("planted: a failing second spawn defers the bead naming the attempt, never closing it", async () => {
		const bead = "kit-sr-spawnfail";
		const h = await highHarness(bead);
		const out = await runPipeline(h, bead, { OMP_SECOND_FAIL: "1" });
		expect(out.data["state"]).toBe("DEFERRED:second-review:spawn");
		expect(String(out.data["detail"] ?? "")).toContain("attempt 1");
		expect(secondReviewerRuns(h)).toBe(1);
		const ledger = ledgerOf(h, bead);
		expect(ledger.deferredFrom).toBe("LANDING");
		expect(ledger.shas.landed).toBeNull();
		const row = JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string }[];
		expect(row[0]?.status).not.toBe("closed");
	}, fixtureDeadlineS(180) * 1000);
});

describe("second review stale parent", () => {
	test("control: a HIGH-risk land spawns the second reviewer and closes with its gate verdict", async () => {
		const bead = "kit-sr-high";
		const h = await highHarness(bead);
		installCandidateLand(h);
		const out = await runPipeline(h, bead);
		expect(out.data["state"]).toBe("CLOSED");
		expect(secondReviewerRuns(h)).toBe(1);
		const ledger = ledgerOf(h, bead);
		const provider = `reviewer:TestSeat-second-reviewer-${bead}`;
		expect(ledger.secondReviewProvider).toBe(provider);
		const verdicts = gateHistory(h, bead).filter((row) => row["provider"] === provider && row["passed"] === true && row["to_status"] === "closed");
		expect(verdicts.length).toBe(1);
		const approval = approvalOf(ledger.secondReview ?? "");
		expect(approval["sha"]).toBe(ledger.shas.candidate);
		// The land published exactly the approved candidate: no substitution.
		expect(ledger.shas.landed).toBe(ledger.shas.candidate);
	}, fixtureDeadlineS(240) * 1000);
	test("control: land's internal clean re-parent carries the second approval to the published patch-id", async () => {
		const bead = "kit-sr-stale";
		const h = await highHarness(bead);
		const bare = await withOrigin(h);
		const count = installMovingLand(h, bare);
		const out = await runPipeline(h, bead);
		expect(out.data["state"], JSON.stringify(out.data)).toBe("CLOSED");
		// The second reviewer ran and approved before the move; the land ran
		// once and published a receipt-bound re-parent of the approved patch.
		expect(secondReviewerRuns(h)).toBe(1);
		expect(readFileSync(count, "utf8").trim()).toBe("1");
		const ledger = ledgerOf(h, bead);
		const main = await git(h, bare, "rev-parse", "refs/heads/main");
		expect(ledger.shas.landed).toBe(main);
		expect(ledger.shas.landed).not.toBe(ledger.shas.candidate);
		expect(ledger.reparents.length).toBe(0);
		const verdicts = gateHistory(h, bead).filter((row) => row["provider"] === `reviewer:TestSeat-second-reviewer-${bead}` && row["passed"] === true && row["to_status"] === "closed");
		expect(verdicts.length).toBe(1);
		// The bead comment records the old/new sha, verbatim patch-id and re-test result of the carried re-parent.
		const brLog = readFileSync(join(h.dir, "br.log"), "utf8");
		expect(brLog).toContain(`re-parent old=${ledger.shas.candidate} new=${ledger.shas.landed} patch-id=`);
		expect(brLog).toContain("re-test=PASS");
	}, fixtureDeadlineS(240) * 1000);
	test("planted: an unproven high-risk re-parent stays BLOCKED:SECOND_REVIEW_STALE", async () => {
		const bead = "kit-sr-stale-unproven";
		const h = await highHarness(bead);
		const bare = await withOrigin(h);
		installMovingLand(h, bare, true);
		const out = await runPipeline(h, bead);
		expect(out.data["state"], JSON.stringify(out.data)).toBe("BLOCKED:SECOND_REVIEW_STALE");
		expect(secondReviewerRuns(h)).toBe(1);
		const ledger = ledgerOf(h, bead);
		const main = await git(h, bare, "rev-parse", "refs/heads/main");
		expect(ledger.shas.landed).toBe(main);
		expect(ledger.shas.landed).not.toBe(ledger.shas.candidate);
		const row = JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string }[];
		expect(row[0]?.status).not.toBe("closed");
	}, fixtureDeadlineS(240) * 1000);
	});
