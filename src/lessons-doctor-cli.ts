import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { inspectLessons, type LessonsDoctorReport } from "./lessons.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

/** LESSONSDOCTOR1 (ompkit-js7z4): the interval a close has to be followed by a check-in within, in minutes. */
export const LESSONS_DOCTOR_DEFAULT_INTERVAL_MIN = 120;

function doctorRefusal(code: string, message: string, remediation: string): CliResult {
	return { code: 2, data: { overall: "UNVERIFIED" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

/** Text view: overall, log and activity status, every finding, each agent's last check-in, then the close follow-up share. */
export function renderLessonsDoctor(report: LessonsDoctorReport): string {
	const lines = [
		`lessons doctor: ${report.overall}`,
		`log: ${report.log_path} (${report.log_status}); activity: ${report.activity_status}`,
	];
	for (const finding of report.findings) {
		const where = `${finding.agent ? ` [${finding.agent}]` : ""}${finding.line === undefined ? "" : ` line ${finding.line}`}`;
		lines.push(`  ${finding.status} ${finding.code}${where}: ${finding.message}`);
	}
	for (const agent of report.agents) {
		const overdue = agent.overdue ? `; OVERDUE by ${agent.overdue_minutes ?? "UNKNOWN"} min` : "";
		lines.push(`  ${agent.agent}: last check-in ${agent.last_checkin_at ?? "never"}; last activity ${agent.last_activity_at}${overdue}`);
	}
	const share = report.close_followup;
	lines.push(`close follow-up: ${share.followed_by_checkin ?? "UNKNOWN"}/${share.closed ?? "UNKNOWN"} closed bead(s) followed by a check-in (share ${share.share ?? "UNKNOWN"})`);
	return lines.join("\n");
}

/**
 * LESSONSDOCTOR1 (ompkit-js7z4): wire the existing inspectLessons doctor behind a native verb. The report is
 * passed through unchanged; overall maps to the exit code (OK 0, FAIL 1, UNVERIFIED 2). No mutation.
 */
export function lessonsDoctorCommand(request: ParsedCommand): CliResult {
	const flags = request.flags;
	const project = flags.get("--project");
	const root = resolve(typeof project === "string" && project.trim() !== "" ? project : process.cwd());
	const intervalFlag = flags.get("--interval-min");
	const intervalMin = typeof intervalFlag === "string" && intervalFlag.trim() !== "" ? Number(intervalFlag) : LESSONS_DOCTOR_DEFAULT_INTERVAL_MIN;
	if (!Number.isFinite(intervalMin) || intervalMin <= 0)
		return doctorRefusal("LESSONS_DOCTOR_INTERVAL_INVALID", "--interval-min must be a positive number of minutes", "Pass --interval-min N, for example 120, or omit it.");
	const nowFlag = flags.get("--now");
	let now: Date | undefined;
	if (typeof nowFlag === "string") {
		now = new Date(nowFlag);
		if (!Number.isFinite(now.getTime()))
			return doctorRefusal("LESSONS_DOCTOR_NOW_INVALID", "--now must be an ISO instant", "Pass --now 2026-12-18T00:00:00Z or omit it.");
	}
	const trackerFlag = flags.get("--tracker");
	const trackerRoot = typeof trackerFlag === "string" && trackerFlag.trim() !== "" ? resolve(trackerFlag)
		: (existsSync(join(root, ".beads")) ? root : null);
	const report = inspectLessons(root, { intervalMs: intervalMin * 60_000, ...(now === undefined ? {} : { now }), trackerRoot });
	const code = report.overall === "OK" ? 0 : report.overall === "FAIL" ? 1 : 2;
	return { code, data: { ...report, text: renderLessonsDoctor(report) }, verification: "PERFORMED" };
}
