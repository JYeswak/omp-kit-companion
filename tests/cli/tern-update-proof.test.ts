import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// TERNUPD1 (ompkit-zum7i.268.1): retained-session snapshot before and
// post-update diff. The specifier is selected at runtime by
// scripts/plant-parent.sh (TERN_PROOF) so the parent tree can be exercised.
type RetainedSession = {
	id: string;
	goal: string | null;
	paused: boolean;
	pause_reason: string | null;
};
type SessionSnapshot = { version: string; sessions: RetainedSession[] };
type TernUpdateFixture = { before: SessionSnapshot; after: SessionSnapshot };
type TernUpdateProofResult = {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	fixture: string;
	reasons: string[];
	diff: {
		before: SessionSnapshot | null;
		after: SessionSnapshot | null;
		retained: string[];
		lost: string[];
		goal_changed: Array<{ id: string; before: string | null; after: string | null }>;
		pause_changed: Array<{
			id: string;
			before: { paused: boolean; pause_reason: string | null };
			after: { paused: boolean; pause_reason: string | null };
		}>;
	};
};
type TernUpdateProofModule = {
	proveRetainedSessions?: (fixturePath: string) => TernUpdateProofResult;
};
const MODULE = process.env.TERN_PROOF ?? "../../src/tern-update-proof.ts";
const mod = (await import(MODULE)) as TernUpdateProofModule;
function prove(fixturePath: string): TernUpdateProofResult {
	if (!mod.proveRetainedSessions) {
		throw new Error(`TERNUPD1: ${MODULE} exposes no proveRetainedSessions`);
	}
	return mod.proveRetainedSessions(fixturePath);
}

function writeFixture(root: string, label: string, fixture: TernUpdateFixture): string {
	const path = join(root, `${label}.json`);
	writeFileSync(path, JSON.stringify(fixture));
	return path;
}

const retainedFixture = (): TernUpdateFixture => ({
	before: {
		version: "1.2.3",
		sessions: [
			{ id: "seat-a", goal: "keep the build green", paused: false, pause_reason: null },
			{ id: "seat-b", goal: null, paused: true, pause_reason: "manual" },
		],
	},
	after: {
		version: "1.2.4",
		sessions: [
			{ id: "seat-a", goal: "keep the build green", paused: false, pause_reason: null },
			{ id: "seat-b", goal: null, paused: true, pause_reason: "manual" },
		],
	},
});

test("DIFF: retained sessions with matching goal and pause are accepted", () => {
	const owned = ownedTmp("tern-update-proof-present");
	const fixture = writeFixture(owned.path, "preserved", retainedFixture());
	const result = prove(fixture);
	expect(result.status).toBe("ACCEPTED");
	expect(result.accepted).toBe(true);
	expect(result.reasons).toEqual([]);
	expect(result.fixture).toBe(fixture);
	expect(result.diff.before?.version).toBe("1.2.3");
	expect(result.diff.after?.version).toBe("1.2.4");
	expect(result.diff.retained).toEqual(["seat-a", "seat-b"]);
	expect(result.diff.lost).toEqual([]);
	expect(result.diff.goal_changed).toEqual([]);
	expect(result.diff.pause_changed).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("DIFF: planted lost session across update is refused", () => {
	const owned = ownedTmp("tern-update-proof-lost");
	const lost = retainedFixture();
	lost.after.sessions = lost.after.sessions.filter(session => session.id !== "seat-a");
	const fixture = writeFixture(owned.path, "lost-session", lost);
	const result = prove(fixture);
	expect(result.status).toBe("REFUSED");
	expect(result.accepted).toBe(false);
	expect(result.reasons).toContain("retained session lost across update: seat-a");
	expect(result.diff.lost).toEqual(["seat-a"]);
	expect(result.diff.retained).toEqual(["seat-b"]);
}, fixtureDeadlineS(60) * 1000);

test("DIFF: changed goal across update is refused", () => {
	const owned = ownedTmp("tern-update-proof-goal");
	const changed = retainedFixture();
	changed.after.sessions[0] = { ...changed.after.sessions[0]!, goal: "different goal" };
	const fixture = writeFixture(owned.path, "changed-goal", changed);
	const result = prove(fixture);
	expect(result.status).toBe("REFUSED");
	expect(result.accepted).toBe(false);
	expect(result.reasons).toContain("retained session goal changed across update: seat-a");
	expect(result.diff.goal_changed).toEqual([
		{ id: "seat-a", before: "keep the build green", after: "different goal" },
	]);
}, fixtureDeadlineS(60) * 1000);

test("DIFF: changed pause across update is refused", () => {
	const owned = ownedTmp("tern-update-proof-pause");
	const changed = retainedFixture();
	changed.after.sessions[1] = { ...changed.after.sessions[1]!, paused: false, pause_reason: null };
	const fixture = writeFixture(owned.path, "changed-pause", changed);
	const result = prove(fixture);
	expect(result.status).toBe("REFUSED");
	expect(result.accepted).toBe(false);
	expect(result.reasons).toContain("retained session pause changed across update: seat-b");
	expect(result.diff.pause_changed).toEqual([
		{
			id: "seat-b",
			before: { paused: true, pause_reason: "manual" },
			after: { paused: false, pause_reason: null },
		},
	]);
}, fixtureDeadlineS(60) * 1000);

test("DIFF: malformed, empty or missing snapshot is refused without false success", () => {
	const owned = ownedTmp("tern-update-proof-bad-fixture");
	const empty = retainedFixture();
	empty.before.sessions = [];
	expect(prove(writeFixture(owned.path, "empty-before", empty)).reasons).toContain(
		"update proof fixture.before has no retained sessions to prove",
	);

	const duplicate = retainedFixture();
	duplicate.after.sessions.push({ ...duplicate.after.sessions[0]! });
	expect(prove(writeFixture(owned.path, "duplicate", duplicate)).reasons).toContain(
		"update proof fixture.after.sessions has duplicate session id: seat-a",
	);

	const missing = prove(join(owned.path, "absent.json"));
	expect(missing.status).toBe("REFUSED");
	expect(missing.accepted).toBe(false);
	expect(missing.reasons.some(reason => reason.startsWith("update proof fixture is missing"))).toBe(true);

	const malformed = join(owned.path, "malformed.json");
	writeFileSync(malformed, "{not json");
	expect(prove(malformed).reasons).toContain("update proof fixture is unreadable or not valid JSON");
}, fixtureDeadlineS(60) * 1000);
