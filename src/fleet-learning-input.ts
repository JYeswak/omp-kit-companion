import { lstatSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { isLessonFailureClass, lessonDocumentAnchors, readLessonsLog, resolveLessonCurrency, type LessonCurrency, type LessonEntry } from "./lessons.ts";
import { LearningRowError, prepareLearningRow, readLearningRows, type LearningRow } from "./lessons-learning.ts";

export interface FleetRepoSnapshot {
	name: string;
	status: "OK" | "MISSING" | "INVALID" | "UNAVAILABLE";
	entries: readonly LessonEntry[];
	invalid_lines?: { line: number; reason: string; code?: string }[];
	currency?: LessonCurrency;
}

export function readFleetRepoSnapshot(name: string, repoRoot: string): FleetRepoSnapshot & { currency: LessonCurrency } {
	const log = readLessonsLog(repoRoot);
	return {
		invalid_lines: log.invalid_lines,
		name, status: log.status, entries: log.entries,
		currency: resolveLessonCurrency(log.entries, lessonDocumentAnchors(repoRoot, log.entries)),
	};
}

interface FleetLearningIssue {
	project: string;
	source: "root" | "learning" | "legacy";
	status: "INVALID" | "UNAVAILABLE";
	code: string;
	reason: string;
	line?: number;
}

interface FleetLearningInput {
	/** The same canonical source scope can be passed to the native learning derivation adapters. */
	projects: string[];
	rows: LearningRow[];
	status: "OK" | FleetLearningIssue["status"];
	issues: FleetLearningIssue[];
}

// Require an explicit adverse verifier result; a plain verify citation (including a close) is not a loss.
const VERIFY_FAILURE = /^(verify:[A-Za-z0-9][A-Za-z0-9._-]{0,127}):(FAIL|REWORK|UNJUDGED|VACUOUS_WITNESS|APPROVAL_MISSING)$/;

function projectLegacyLoss({ id, entry }: LessonCurrency["active"][number]): LearningRow | null {
	if (entry.kind === "CHECKIN" || entry.kind === "CORRECTION" || entry.class === null || !entry.evidence) return null;
	const attempt = VERIFY_FAILURE.exec(entry.evidence)?.[1];
	if (!attempt && (entry.kind === "LESSON" || !isLessonFailureClass(entry.class))) return null;
	const evidence = attempt ?? `legacy:${id}`;
	return prepareLearningRow({ kind: "loss", class: entry.class, what: entry.what.replace(/\s+/gu, " ").trim(),
		evidence, occurrence: evidence, applies_to: entry.applies_to });
}

/** Read only configured roots; only the target can contribute repo-scoped rows. Partial input is never rankable. */
export function readFleetLearningRows(project: string, configuredProjects: readonly string[]): FleetLearningInput {
	const seen = new Set<string>();
	const issues: FleetLearningIssue[] = [];
	const rows: LearningRow[] = [];
	for (const [index, input] of [project, ...configuredProjects].entries()) {
		let root: string;
		try {
			if (!input.trim()) throw new Error("empty root");
			root = realpathSync(resolve(input));
			if (!lstatSync(root).isDirectory()) throw new Error("not a directory");
		} catch {
			issues.push({ project: input, source: "root", status: "UNAVAILABLE", code: "LESSONS_LEARNING_SOURCE_UNAVAILABLE",
				reason: "configured project is not an accessible directory" });
			continue;
		}
		if (seen.has(root)) continue;
		seen.add(root);
		const includeLocal = index === 0;
		const learning = readLearningRows(root);
		if (learning.issue) {
			issues.push({ project: root, source: "learning", status: learning.status, ...learning.issue });
			continue;
		}
		const snapshot = readFleetRepoSnapshot(root, root);
		if (snapshot.status === "INVALID" || snapshot.status === "UNAVAILABLE") {
			for (const line of snapshot.invalid_lines ?? []) issues.push({ project: root, source: "legacy",
				status: line.code === "LESSONS_LOG_UNREADABLE" ? "UNAVAILABLE" : snapshot.status,
				line: line.line, code: line.code ?? "LESSONS_LOG_SCHEMA_INVALID", reason: line.reason });
			continue;
		}
		for (const row of learning.rows) if (includeLocal || row.applies_to === "fleet") rows.push(row);
		for (const row of snapshot.currency.active) {
			if (!includeLocal && row.entry.applies_to !== "fleet") continue;
			try {
				const loss = projectLegacyLoss(row);
				if (loss) rows.push(loss);
			} catch (error) {
				if (!(error instanceof LearningRowError)) throw error;
				issues.push({ project: root, source: "legacy", status: "INVALID", code: error.code,
					reason: `cannot project ${row.id}: ${error.message}` });
			}
		}
	}
	const status = issues.some(issue => issue.status === "UNAVAILABLE") ? "UNAVAILABLE" : issues.length ? "INVALID" : "OK";
	return { status, projects: [...seen], rows: status === "OK" ? rows : [], issues };
}
