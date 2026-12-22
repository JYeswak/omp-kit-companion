/**
 * verify-close-permit: CLOSEGUARDRECEIPT1 (ompkit-8c3k6) pre-act permits for the native `br close` guard.
 *
 * scripts/close-guard.sh admits a native `br close` only with a single-use permit written immediately
 * before this run's own close act. The permit names the bead, tracker, exact export and the open verify
 * attempt (or the live-readback verifier); the guard consumes it once and checks the attempt against the
 * verify ledger. A CLOSED result cannot be the proof, since finishAttempt records it after the close; the
 * permit is removed when the act ends.
 */
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { run } from "./kitlib/run.ts";
import type { RunResult } from "./kitlib/run.ts";
import type { AddLessonInput } from "./lessons.ts";
import { observeAuthorClaim, observeWorkingModel } from "./model-ledger.ts";
import { beginVerifyAttempt, finalizeVerifyAttempt, resolveVerifyStateRoot } from "./verify-ledger.ts";
import type { VerifyAttemptRef, VerifyFinalEvidence } from "./verify-ledger.ts";
import type { AcceptanceRollback, BoxReplay, VerifyResult } from "./verify.ts";

export interface ClosePermit { kind: "export" | "live-readback"; export: string; attempt_id: string | null; verifier: string }
const CLOSE_PERMIT_SCHEMA = 1;
const CLOSE_PERMIT_TTL_MS = 10 * 60_000;
const PERMIT_BEAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** `path` with every existing ancestor's symlinks resolved; the missing tail is kept as written. */
function realOrLexical(path: string): string {
	const tail: string[] = [];
	let at = resolve(path);
	for (;;) {
		if (existsSync(at)) {
			try { return join(realpathSync(at), ...tail.reverse()); } catch { return resolve(path); }
		}
		const up = dirname(at);
		if (up === at) return resolve(path);
		tail.push(basename(at));
		at = up;
	}
}

/** The permit's path under the kit state root, or null when the state root or bead id is unusable. */
function closePermitPath(env: Readonly<Record<string, string | undefined>>, bead: string): string | null {
	const root = resolveVerifyStateRoot(env);
	return root === null || !PERMIT_BEAD_ID.test(bead) ? null : join(root, "close-permit", `${bead}.json`);
}

function issueClosePermit(env: Record<string, string>, cwd: string, bead: string, permit: ClosePermit): string | null {
	const path = closePermitPath(env, bead);
	if (path === null) return null;
	const now = Date.now();
	try {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		atomicReplaceBytes(path, Buffer.from(`${JSON.stringify({
			schema: CLOSE_PERMIT_SCHEMA, ...permit, bead, tracker: realOrLexical(resolve(cwd, env.BEADS_DB || join(".beads", "beads.db"))),
			issued_at_ms: now, expires_at_ms: now + CLOSE_PERMIT_TTL_MS,
		}, null, 2)}\n`), { mode: 0o600, durability: "none" });
		return path;
	} catch {
		return null; // the guard then refuses the close: no permit, no admission
	}
}

/** Run one tracker act; a close act carries a single-use permit written just before it and removed after. */
export async function runClosePermit(argv: string[], cwd: string, env: Record<string, string>, permit?: ClosePermit): Promise<RunResult> {
	const permitPath = permit !== undefined && argv[1] === "close" && argv[2] !== undefined ? issueClosePermit(env, cwd, argv[2], permit) : null;
	const r = await run(argv, { cwd, deadline_s: 60, env });
	if (permitPath !== null) rmSync(permitPath, { force: true });
	return r;
}

/** Live-readback close: open a ledger-bound attempt, run the acts with its permit, finalize evidence, return the result. */
export async function finishReadbackClose<T extends { failure: string | null; skippedGate: string | null; acts: string[][]; rollback?: AcceptanceRollback }>(
	args: {
		env: Record<string, string>; trackerCwd: string; childId: string; childCreatedAt: string | null; bead: string; actor: string;
		code: VerifyResult["code"]; failed: boolean; replays: readonly BoxReplay[]; log: string[];
		preparedLesson: AddLessonInput | null; lesson: string | null; acts: string[][]; gate: string;
	},
	runActs: (permit: ClosePermit) => Promise<T>,
	recordCloseLesson: (repo: string, bead: string, lesson: string, sha: string, log: string[], typed: AddLessonInput) => void,
): Promise<VerifyResult> {
	let attempt: VerifyAttemptRef | null = null;
	if (!args.failed) {
		const stateRoot = resolveVerifyStateRoot(args.env);
		const begun = await beginVerifyAttempt(stateRoot, {
			tracker: args.trackerCwd, bead: args.childId, export_requested: "installed", export_commit: null,
			bead_created_at: args.childCreatedAt, author: observeAuthorClaim(stateRoot, args.trackerCwd, args.childId),
			verifier: { actor: args.actor, attribution: observeWorkingModel(args.env) },
		});
		if (begun.status === "UNAVAILABLE") {
			const why = `verify attempt evidence unavailable: ${begun.reason}; no tracker act ran`;
			return { ok: false, code: "ENVIRONMENT", bead: args.bead, export: "installed", replays: [...args.replays], log: args.log.concat(why).join("\n"), acts: args.acts };
		}
		attempt = begun.attempt;
		args.log.push(`verify attempt ${attempt.id} recorded for tracker ${args.trackerCwd}, export installed (live-readback)`);
	}
	const done = await runActs({ kind: "live-readback", export: "installed", attempt_id: attempt?.id ?? null, verifier: args.actor });
	if (attempt !== null) {
		const evidence: VerifyFinalEvidence = {
			result_code: done.failure !== null ? "ACT_FAILED" : args.code,
			outcome: done.failure !== null ? "FAIL" : "PASS",
			reason: done.failure !== null ? done.failure : `live readback closed ${args.childId} on the installed kit`,
			replayed: true, export_commit: "installed",
			boxes: args.replays.flatMap(r => r.outputSha256 === undefined ? [] : [{
				index: r.index, letter: r.letter, rc: r.rc, pass: r.pass, output_sha256: r.outputSha256,
			}]),
		};
		try {
			const finalized = await finalizeVerifyAttempt(attempt, evidence);
			args.log.push(`verify evidence: ${finalized.status} outcome=${evidence.outcome} replayed=true native_result=${args.code}`);
		} catch (error) {
			args.log.push(`verify evidence: FINALIZE_FAILED outcome=UNRECORDED (${error instanceof Error ? error.message : String(error)})`);
		}
	}
	if (done.failure !== null) return { ok: false, code: "ACT_FAILED", bead: args.bead, export: "installed", replays: [...args.replays], log: args.log.concat(done.failure).join("\n"), acts: done.acts, rollback: done.rollback };
	if (done.skippedGate !== null) args.log.push(`gate ${args.gate} not required for transition '${done.skippedGate}'; skipping gate report`);
	if (!args.failed && args.preparedLesson !== null) recordCloseLesson(args.trackerCwd, args.childId, args.lesson!, "installed", args.log, args.preparedLesson);
	return { ok: !args.failed, code: args.code, bead: args.bead, export: "installed", replays: [...args.replays], log: args.log.join("\n"), acts: done.acts };
}
