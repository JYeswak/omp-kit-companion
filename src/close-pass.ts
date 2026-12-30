import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { run as runBounded } from "./kitlib/run.ts";
import { runHeavy } from "./heavy.ts";
import { fleetWatchRepos } from "./scratch.ts";
import { landedBeadCommitMap, parseBoxes, unreplayableReason, validateBackgroundVerifierAuthor } from "./verify.ts";
import type { ServiceJobDef } from "./service.ts";
import type { PresentationResult } from "./output.ts";

/** AUTOVERIFY1: serially replay landed in_review beads on local verify under runHeavy admission. */
interface ClosePassSummary {
	closed: number;
	rework: number;
	deferred: number;
	no_landed: number;
	refused_identity: number;
	unreadable_trackers: number;
	failed: number;
	unreplayable: Record<string, number>;
}

function closePassTrackers(home: string): string[] {
	const trackers = fleetWatchRepos(home).map(entry => resolve(entry.repo));
	const cwd = resolve(process.cwd());
	if (existsSync(join(cwd, ".beads", "beads.db"))) trackers.push(cwd);
	return [...new Set(trackers)];
}

function parseInReviewRows(stdout: Uint8Array): { id: string; assignee: string | null; createdBy: string | null; acceptance: string }[] {
	let parsed: unknown;
	try { parsed = JSON.parse(new TextDecoder().decode(stdout)); } catch { return []; }
	const list = Array.isArray(parsed) ? parsed : (typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { issues?: unknown }).issues) ? (parsed as { issues: unknown[] }).issues : []);
	const rows: { id: string; assignee: string | null; createdBy: string | null; acceptance: string }[] = [];
	for (const raw of list) {
		if (typeof raw !== "object" || raw === null) continue;
		const row = raw as Record<string, unknown>;
		if (row.status !== "in_review" || typeof row.id !== "string" || row.id === "") continue;
		rows.push({
			id: row.id,
			assignee: typeof row.assignee === "string" && row.assignee.trim() !== "" ? row.assignee.trim() : null,
			createdBy: typeof row.created_by === "string" && row.created_by.trim() !== "" ? row.created_by.trim()
				: typeof row.createdBy === "string" && row.createdBy.trim() !== "" ? row.createdBy.trim() : null,
			acceptance: typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "",
		});
	}
	return rows;
}

export async function runClosePassService(home: string, jobsDir: string, job: ServiceJobDef, lock: { release: () => void }, runLoad: { load1: number; ncpu: number }, recordReceipt: (home: string, jobName: string, receipt: Record<string, unknown>) => boolean): Promise<PresentationResult> {
	const started = new Date().toISOString();
	const summary: ClosePassSummary = { closed: 0, rework: 0, deferred: 0, no_landed: 0, refused_identity: 0, unreadable_trackers: 0, failed: 0, unreplayable: {} };
	const results: { bead: string; outcome: string; detail?: string }[] = [];
	const error = (code: string, message: string, remediation: string): PresentationResult => {
		return { code: 1, data: { overall: "FINDINGS", job: job.name, summary, results }, errors: [{ code, message, remediation }], verification: "UNVERIFIED" };
	};
	try {
		const trackers = closePassTrackers(home);
		const childEnv: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") childEnv[key] = value;
		const kit = Bun.main.endsWith(".ts") ? [process.execPath, Bun.main] : [process.execPath];
		const actor = "omp-kit";
		const label = "close-pass";
		const parent = "omp-kit";
		for (const tracker of trackers) {
			const listed = await runBounded(["br", "list", "--db", join(tracker, ".beads", "beads.db"), "--status", "in_review", "--json"], { cwd: tracker, deadline_s: 60, env: childEnv, max_output_bytes: 16 * 1024 * 1024 });
			if (listed.rc !== 0) {
				summary.unreadable_trackers += 1;
				results.push({ bead: tracker, outcome: "CLOSE_PASS_TRACKER_UNREADABLE", detail: `br list failed in ${tracker}: ${new TextDecoder().decode(listed.stderr).trim().slice(0, 300)}` });
				continue;
			}
			const rows = parseInReviewRows(listed.stdout);
			if (rows.length === 0) continue;
			const landed = await landedBeadCommitMap(tracker, childEnv);
			for (const row of rows) {
				for (const box of parseBoxes(row.acceptance)) {
					const reason = unreplayableReason(box);
					if (reason !== null) summary.unreplayable[reason] = (summary.unreplayable[reason] ?? 0) + 1;
				}
				const landedSha = landed.get(row.id);
				if (landedSha === undefined) {
					summary.no_landed += 1;
					results.push({ bead: row.id, outcome: "NO_LANDED_BEAD_COMMIT" });
					continue;
				}
				const session = `close-pass-${process.pid}-${row.id}`;
				const authorCheck = validateBackgroundVerifierAuthor({ label, parent, session }, row.assignee, row.createdBy, actor);
				if (!authorCheck.ok) {
					summary.refused_identity += 1;
					results.push({ bead: row.id, outcome: authorCheck.code, detail: authorCheck.detail });
					continue;
				}
				const output = join(jobsDir, `.close-pass-${process.pid}-${row.id}.json`);
				rmSync(output, { force: true });
				const verifyArgv = [...kit, "verify", row.id, "--export", landedSha, "--project", tracker, "--tracker", tracker,
					"--actor", actor, "--verifier-label", label, "--verifier-parent", parent, "--verifier-session", session, "--json"];
				const rc = await runHeavy(["/bin/sh", "-c", 'out=$1; shift; "$@" >"$out" 2>&1', "close-pass-verify", output, ...verifyArgv], { label: job.name, noWait: true });
				let envelope: { data?: { overall?: unknown; code?: unknown }; errors?: unknown } | null = null;
				let rawOutput = "";
				try {
					rawOutput = readFileSync(output, "utf8");
					const jsonAt = rawOutput.indexOf('{"ok":');
					if (jsonAt >= 0) envelope = JSON.parse(rawOutput.slice(jsonAt)) as { data?: { overall?: unknown; code?: unknown }; errors?: unknown };
				} catch { /* unreadable verifier output is failed below */ }
				rmSync(output, { force: true });
				if (rc === 75) {
					summary.deferred += 1;
					results.push({ bead: row.id, outcome: "DEFERRED" });
					continue;
				}
				const overall = typeof envelope?.data?.overall === "string" ? envelope.data.overall : null;
				if (rc === 0 && overall === "CLOSED") {
					summary.closed += 1;
					results.push({ bead: row.id, outcome: "CLOSED" });
				} else if (rc === 1 || overall === "REWORK") {
					summary.rework += 1;
					results.push({ bead: row.id, outcome: overall ?? "REWORK" });
				} else {
					summary.failed += 1;
					const first = Array.isArray(envelope?.errors) && typeof envelope.errors[0] === "object" && envelope.errors[0] !== null
						? (envelope.errors[0] as { code?: unknown; message?: unknown }) : null;
					results.push({ bead: row.id, outcome: overall ?? "VERIFY_FAILED", detail: typeof first?.message === "string" ? first.message : `verify exited ${rc}: ${rawOutput.slice(0, 300)}` });
				}
			}
		}
		const summaryLine = { event: "close-pass.summary", ...summary };
		process.stderr.write(`${JSON.stringify(summaryLine)}\n`);
		const finished = new Date().toISOString();
		const receipt = { ...runLoad, started_at: started, finished_at: finished, exit: summary.failed === 0 ? 0 : 1, omp_version: null, status: summary.failed === 0 ? "COMPLETE" : "FAILED", summary };
		if (!recordReceipt(home, job.name, receipt)) return error("RECEIPT_UNAVAILABLE", "Job receipt could not be written to the private state root", "Repair the state root; the close-pass result was measured but not receipted.");
		return { code: summary.failed === 0 ? 0 : 1, data: { overall: summary.failed === 0 ? "OK" : "FINDINGS", job: job.name, status: summary.failed === 0 ? "COMPLETE" : "FAILED", summary, results, receipt },
			...(summary.failed === 0 ? {} : { errors: [{ code: "CLOSE_PASS_FAILED", message: `${summary.failed} candidate verifier run(s) failed`, remediation: "Read results; the in_review beads remain unclosed." }] }), verification: "UNVERIFIED" };
	} finally {
		lock.release();
	}
}
