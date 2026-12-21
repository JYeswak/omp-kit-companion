import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as FleetModule from "../../src/fleet-lessons.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { lessonRecordId, LESSONS_RELATIVE_PATH, type LessonEntry } from "../../src/lessons.ts";
import { LEARNING_ROWS_RELATIVE_PATH, prepareLearningRow, type LearningRowCandidate } from "../../src/lessons-learning.ts";

async function fleetModule(): Promise<typeof FleetModule> {
	// The plant supplies the parent module at runtime; a static import would always see the candidate.
	return await import(process.env.LEARNLOOP_FLEET_MODULE ?? fileURLToPath(new URL("../../src/fleet-lessons.ts", import.meta.url)));
}

async function withRepos(fn: (root: string, own: string, other: string) => void | Promise<void>) {
	const tmp = ownedTmp("learnloop-fleet");
	try {
		const root = realpathSync(tmp.path);
		const own = join(root, "own"), other = join(root, "other");
		for (const repo of [own, other]) mkdirSync(join(repo, ".omp"), { recursive: true });
		await fn(root, own, other);
	} finally { tmp.cleanup(); }
}

function writeRows(path: string, rows: unknown[]): void {
	writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
}

function hindsight(what: string, applies_to: "repo" | "fleet"): LearningRowCandidate {
	return { kind: "hindsight", class: "NOT_REPLAYABLE", what, evidence: `lane:${what}`, occurrence: `lane:${what}`, multiplier: 4, applies_to };
}

function legacy(what: string, changes: Partial<LessonEntry> = {}): LessonEntry {
	return { ts: "2026-12-01T00:00:00Z", repo: "fixture", agent: null, pane: null, model: null, kind: "NEGATIVE",
		class: "NOT_REPLAYABLE", what, evidence: "A prior box failed", cost_minutes: null, applies_to: "fleet", proposed_fix: null, bead: null, ...changes };
}

test("LEARNLOOP_FLEET: ranked input crosses repos only for fleet guidance", async () => {
	const mod = await fleetModule();
	await withRepos((root, own, other) => {
		const alias = join(root, "other-alias");
		symlinkSync(other, alias, "dir");
		writeRows(join(other, LEARNING_ROWS_RELATIVE_PATH), [prepareLearningRow(hindsight("fleet guidance", "fleet")), prepareLearningRow(hindsight("other private note", "repo"))]);
		writeRows(join(own, LEARNING_ROWS_RELATIVE_PATH), [prepareLearningRow(hindsight("own local note", "repo"))]);
		const read = mod.readFleetLearningRows?.(own, [alias, own, other, alias]);
		assert.deepEqual(read?.rows.map(row => row.what), ["own local note", "fleet guidance"],
			"ranked fleet input must include fleet guidance but exclude another project's local notes");
		assert.equal(read?.status, "OK");
		assert.deepEqual(read?.projects, [own, other]);
	});
});

test("legacy loss selection applies corrections without changing the v1 report", async () => {
	const mod = await fleetModule();
	await withRepos((_root, own, other) => {
		const obsolete = legacy("old negative");
		const replacement = legacy("corrected gap", { kind: "GAP" });
		const correction = legacy("use corrected evidence", { kind: "CORRECTION", corrects: lessonRecordId(obsolete), superseded_by: lessonRecordId(replacement) });
		const machine = legacy("machine refusal", { kind: "LESSON", class: "SCOPE_GAP", evidence: "verify:fixture-attempt:VACUOUS_WITNESS" });
		const benign = legacy("benign advice", { kind: "LESSON", class: "SCOPE_GAP", evidence: `verify fixture-1 export ${"a".repeat(40)}` });
		const generalGap = legacy("ordinary gap", { kind: "GAP", class: "SCOPE_GAP" });
		const checkin = legacy("checkin", { kind: "CHECKIN", class: null, evidence: null, done: [], blocked: [], next: [], minutes: null, tokens: null });
		writeRows(join(other, LESSONS_RELATIVE_PATH), [obsolete, replacement, correction, machine, benign, generalGap, checkin, legacy("private negative", { applies_to: "repo" })]);
		writeRows(join(own, LESSONS_RELATIVE_PATH), [legacy("own negative", { applies_to: "repo" })]);
		const result = mod.readFleetLearningRows(own, [other]);
		assert.equal(result.status, "OK", JSON.stringify(result.issues));
		assert.deepEqual(result.rows.map(row => [row.kind, row.what, row.multiplier]),
			[["loss", "own negative", 1], ["loss", "corrected gap", 1], ["loss", "machine refusal", 1]]);
		assert.equal(result.rows[2]?.occurrence, "verify:fixture-attempt");
		const report = mod.buildFleetLessonsReport({ generatedAt: new Date("2026-12-02T00:00:00Z"), previousReportAt: null,
			repos: [mod.readFleetRepoSnapshot("other", other)], scoreChanges: [] });
		assert.equal(report.schema, "omp-kit.fleet-lessons/v1");
		assert.equal(report.entries_total, 8);
		assert.equal(report.history_count, 2);
		assert.ok(report.rule_groups.some(group => group.what === benign.what));
		assert.equal(Object.hasOwn(report, "projects"), false);
	});
});

test("configured invalid and unavailable sources are not empty success", async () => {
	const mod = await fleetModule();
	await withRepos((root, own, other) => {
		writeRows(join(own, LEARNING_ROWS_RELATIVE_PATH), [prepareLearningRow(hindsight("own local note", "repo"))]);
		assert.equal(mod.readFleetLearningRows(own, [other]).status, "OK");
		writeRows(join(other, LEARNING_ROWS_RELATIVE_PATH), [{ not: "a learning row" }]);
		const invalid = mod.readFleetLearningRows(own, [other]);
		assert.equal(invalid.status, "INVALID");
		assert.deepEqual(invalid.rows, []);
		assert.equal(invalid.issues[0]?.code, "LESSONS_LEARNING_ROW_INVALID");
		const unavailable = mod.readFleetLearningRows(own, [join(root, "unavailable")]);
		assert.equal(unavailable.status, "UNAVAILABLE");
		assert.deepEqual(unavailable.rows, []);
		assert.equal(unavailable.issues[0]?.code, "LESSONS_LEARNING_SOURCE_UNAVAILABLE");
		writeRows(join(own, LESSONS_RELATIVE_PATH), [{ not: "a legacy row" }]);
		assert.equal(mod.readFleetLearningRows(own, []).issues[0]?.code, "LESSONS_LOG_SCHEMA_INVALID");
	});
});
