import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { appendLocalCiRow, localCiPass, readAbsentPrCiDecision, type LocalCiRow } from "./pipeline-pr-ci.ts";

/** Bounded child runner matching bead-pipeline's `sh` (the seat-aware wrapper) without importing it. */
export type LocalCiRun = (
	argv: string[],
	options: { cwd: string; env: Record<string, string>; timeoutS: number },
) => Promise<{ rc: number | null; stdout: string; stderr: string; timedOut?: boolean }>;

export interface LocalCiEvidenceRequest {
	repo: string;
	bead: string;
	attempt: number;
	candidate: string;
	env: Record<string, string>;
	timeoutS: number;
	run: LocalCiRun;
}

export type LocalCiEvidenceResult =
	| { kind: "none" }
	| { kind: "row"; row: LocalCiRow }
	| { kind: "checkout-failed"; why: string };

function localCiCheckoutName(bead: string, attempt: number): string {
	const raw = `w1-${bead}-local-ci-${attempt}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
	if (raw.length <= 32) return raw;
	return `${raw.slice(0, 19)}-${createHash("sha256").update(raw).digest("hex").slice(0, 12)}`;
}

/**
 * LOCALCIWRITE1 (ompkit-vmnrq): run the repo's local-CI command in an exported
 * checkout of the exact candidate and append the result row to the canonical
 * `.omp/local-ci.jsonl`. Nothing runs when the policy names no command or a
 * PASS row for this exact SHA is already recorded.
 */
export async function recordLocalCiEvidence(request: LocalCiEvidenceRequest): Promise<LocalCiEvidenceResult> {
	const { repo, bead, attempt, candidate, env, timeoutS, run } = request;
	if (candidate === "" || localCiPass(repo, candidate)) return { kind: "none" };
	const policy = readAbsentPrCiDecision(repo);
	if (!("decision" in policy) || policy.command === undefined) return { kind: "none" };
	const command = policy.command;
	const ovnfs = env["PIPELINE_OVNFS"]?.trim() || "ovnfs";
	const name = localCiCheckoutName(bead, attempt);
	const created = await run([ovnfs, "new", "--name", name, "--rev", candidate], { cwd: repo, env, timeoutS });
	const checkout = created.stdout.trim().split("\n").pop() ?? "";
	if (created.rc !== 0 || !isAbsolute(checkout)) {
		return { kind: "checkout-failed", why: `LAND_PR_CI_UNAVAILABLE: local-CI checkout for ${candidate.slice(0, 12)} failed (rc ${String(created.rc)}): ${created.stderr.slice(0, 200)}; nothing was opened or published` };
	}
	try {
		const ran = await run(["/bin/sh", "-c", command], { cwd: checkout, env, timeoutS });
		const verdict: LocalCiRow["verdict"] = ran.rc === 0 && ran.timedOut !== true ? "PASS" : "FAIL";
		const output_sha256 = createHash("sha256").update(ran.stdout).update(ran.stderr).digest("hex");
		const row: LocalCiRow = { sha: candidate, verdict, command, rc: ran.rc, output_sha256, at: new Date().toISOString() };
		appendLocalCiRow(repo, row);
		return { kind: "row", row };
	} finally {
		await run([ovnfs, "rm", name], { cwd: repo, env, timeoutS });
	}
}
