import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findCommand } from "../../src/commands.ts";
import type * as DoctorCli from "../../src/lessons-doctor-cli.ts";
import { inspectLessons, type LessonsDoctorFinding } from "../../src/lessons.ts";
import { ownedTmp, ownedTmpRoot } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";

// Runtime-selected so plant-parent.sh can exercise the actual parent adapter.
const doctor: typeof DoctorCli = await import(process.env.LEARNLOOP_DOCTOR_MODULE ?? "../../src/lessons-doctor-cli.ts");
const now = "2026-12-20T00:00:00Z";
const sidecar = ".omp/lessons.learnloop.local.jsonl";

function withProject(check: (root: string, legacy: string) => void) {
	const tmp = ownedTmp("learnloop-doctor", { root: realpathSync(ownedTmpRoot()) });
	try {
		const root = tmp.path;
		const init = runFixture(["git", "init", "-q", "--initial-branch=main"], {
			cwd: root, env: { ...process.env, GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_NOSYSTEM: "1" },
		});
		if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
		mkdirSync(join(root, ".omp"));
		const legacy = join(root, ".omp", "lessons.jsonl");
		writeFileSync(legacy, JSON.stringify({
			ts: now, repo: "fixture", agent: "OliveCedar", pane: null, model: "fixture", kind: "LESSON",
			class: "SCOPE_GAP", what: "Keep legacy history.", evidence: "fixture evidence",
			cost_minutes: null, applies_to: "repo", proposed_fix: null, bead: null,
		}) + "\n");
		check(root, legacy);
	} finally {
		tmp.cleanup();
	}
}

function diagnose(root: string) {
	const parent = findCommand("lessons");
	const command = parent?.subcommands && findCommand("doctor", parent.subcommands);
	if (!command) throw new Error("lessons doctor is not registered");
	return doctor.lessonsDoctorCommand({ command, parent, flags: new Map([["--project", root], ["--now", now]]), json: true, robot: false });
}

test("LEARNLOOP_DOCTOR: malformed learning rows are diagnosed without changing bytes", () => withProject((root, legacy) => {
	const path = join(root, sidecar), malformed = "{private fixture text}\n", previous = readFileSync(legacy);
	writeFileSync(path, malformed);
	const result = diagnose(root);
	const finding = (result.data.findings as LessonsDoctorFinding[]).find(row => row.code === "LESSONS_LEARNING_ROW_INVALID");
	expect(finding, "lessons doctor must identify the malformed extension row").toEqual(expect.objectContaining({ status: "FAIL", line: 1 }));
	expect(result.code).toBe(1);
	expect(result.data.overall).toBe("FAIL");
	const message = finding?.message ?? "";
	expect(message).toContain(sidecar);
	expect(message).toContain("Restore valid learning rows");
	expect(String(result.data.text)).toContain(message);
	expect(JSON.stringify(result)).not.toContain("private fixture text");
	expect(readFileSync(path, "utf8")).toBe(malformed);
	expect(readFileSync(legacy)).toEqual(previous);
}));

test("legacy-only lessons doctor preserves the baseline and does not create an optional store", () => withProject((root) => {
	const baseline = inspectLessons(root, { intervalMs: 120 * 60_000, now: new Date(now), trackerRoot: null });
	const { text, ...report } = diagnose(root).data;
	expect(report).toEqual(baseline);
	expect(baseline.log_status).toBe("OK");
	expect(String(text)).toContain("close follow-up:");
	expect(existsSync(join(root, sidecar))).toBe(false);
}));

test("lessons doctor distinguishes an unsafe learning source from a missing optional store", () => withProject((root) => {
	mkdirSync(join(root, sidecar));
	const result = diagnose(root);
	const finding = (result.data.findings as LessonsDoctorFinding[]).find(row => row.code === "LESSONS_LEARNING_SOURCE_UNAVAILABLE");
	expect(finding).toEqual(expect.objectContaining({ status: "UNVERIFIED" }));
	expect(result.code).toBe(2);
	expect(result.data.overall).toBe("UNVERIFIED");
	const message = finding?.message ?? "";
	expect(message).toContain(sidecar);
	expect(message).toContain("Restore safe read access");
	expect(String(result.data.text)).toContain(message);
}));
