import { expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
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
type RollbackCommand = {
	ternBinary: string;
	args: string[];
	statePath: string;
	expectedVersion: string;
	env?: Record<string, string>;
	cwd?: string;
	timeoutS?: number;
};
type VisibleRollbackState = {
	version: string;
	transition: "accepted" | "rejected";
	reason: string | null;
};
type TernRollbackResult = {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	command: { binary: string; args: string[]; exitCode: number | null };
	state: VisibleRollbackState | null;
	reasons: string[];
};
type TernUpdateProofModule = {
	proveRetainedSessions?: (fixturePath: string) => TernUpdateProofResult;
	proveRollback?: (command: RollbackCommand) => TernRollbackResult;
};
const MODULE = process.env.TERN_PROOF ?? "../../src/tern-update-proof.ts";
const mod = (await import(MODULE)) as TernUpdateProofModule;
function prove(fixturePath: string): TernUpdateProofResult {
	if (!mod.proveRetainedSessions) {
		throw new Error(`TERNUPD1: ${MODULE} exposes no proveRetainedSessions`);
	}
	return mod.proveRetainedSessions(fixturePath);
}
function rollback(command: RollbackCommand): TernRollbackResult {
	if (!mod.proveRollback) {
		throw new Error(`TERNUPD2: ${MODULE} exposes no proveRollback`);
	}
	return mod.proveRollback(command);
}

function fakeTern(root: string): string {
	const binary = join(root, "fake-tern.sh");
	writeFileSync(
		binary,
		[
			"#!/bin/sh",
			'if [ -n "${ROLLBACK_ARGS_LOG:-}" ]; then printf "%s\\n" "$@" > "$ROLLBACK_ARGS_LOG"; fi',
			'if [ -n "${ROLLBACK_STATE_JSON:-}" ]; then printf "%s" "$ROLLBACK_STATE_JSON" > "$ROLLBACK_STATE_PATH"; fi',
			'exit "${ROLLBACK_RC:-0}"',
			"",
		].join("\n"),
	);
	chmodSync(binary, 0o755);
	return binary;
}

function rollbackStatePath(root: string): string {
	return join(root, "visible-state.json");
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

test("ROLLBACK: accepted transition with matching visible state is accepted", () => {
	const owned = ownedTmp("tern-rollback-success");
	const binary = fakeTern(owned.path);
	const statePath = rollbackStatePath(owned.path);
	const argsLog = join(owned.path, "args.log");
	const state = { version: "1.2.3", transition: "accepted", reason: null };
	const result = rollback({
		ternBinary: binary,
		args: ["rollback", "--to", "1.2.3"],
		statePath,
		expectedVersion: "1.2.3",
		timeoutS: fixtureDeadlineS(60),
		env: {
			ROLLBACK_ARGS_LOG: argsLog,
			ROLLBACK_STATE_PATH: statePath,
			ROLLBACK_STATE_JSON: JSON.stringify(state),
		},
	});
	expect(result.status).toBe("ACCEPTED");
	expect(result.accepted).toBe(true);
	expect(result.reasons).toEqual([]);
	expect(result.state).toEqual(state);
	expect(result.command.exitCode).toBe(0);
	expect(result.command.args).toEqual(["rollback", "--to", "1.2.3"]);
	expect(readFileSync(argsLog, "utf8").trim().split("\n")).toEqual(["rollback", "--to", "1.2.3"]);
}, fixtureDeadlineS(60) * 1000);

test("ROLLBACK: rejected transition never reads as success", () => {
	const owned = ownedTmp("tern-rollback-rejected");
	const binary = fakeTern(owned.path);
	const statePath = rollbackStatePath(owned.path);
	const result = rollback({
		ternBinary: binary,
		args: ["rollback", "--to", "1.2.3"],
		statePath,
		expectedVersion: "1.2.3",
		timeoutS: fixtureDeadlineS(60),
		env: {
			ROLLBACK_STATE_PATH: statePath,
			ROLLBACK_STATE_JSON: JSON.stringify({
				version: "1.2.4",
				transition: "rejected",
				reason: "version lock held",
			}),
		},
	});
	expect(result.status).toBe("REFUSED");
	expect(result.accepted).toBe(false);
	expect(result.command.exitCode).toBe(0);
	expect(result.state?.transition).toBe("rejected");
	expect(result.reasons).toContain("rollback transition rejected: version lock held");
}, fixtureDeadlineS(60) * 1000);

test("ROLLBACK: mismatched version or non-zero exit is refused", () => {
	const owned = ownedTmp("tern-rollback-mismatch");
	const binary = fakeTern(owned.path);
	const statePath = rollbackStatePath(owned.path);
	const mismatch = rollback({
		ternBinary: binary,
		args: ["rollback", "--to", "1.2.3"],
		statePath,
		expectedVersion: "1.2.3",
		timeoutS: fixtureDeadlineS(60),
		env: {
			ROLLBACK_STATE_PATH: statePath,
			ROLLBACK_STATE_JSON: JSON.stringify({
				version: "1.2.4",
				transition: "accepted",
				reason: null,
			}),
		},
	});
	expect(mismatch.status).toBe("REFUSED");
	expect(mismatch.accepted).toBe(false);
	expect(mismatch.reasons).toContain(
		"rollback visible state version mismatch: expected 1.2.3, got 1.2.4",
	);

	const nonzero = rollback({
		ternBinary: binary,
		args: ["rollback", "--to", "1.2.3"],
		statePath,
		expectedVersion: "1.2.3",
		timeoutS: fixtureDeadlineS(60),
		env: {
			ROLLBACK_RC: "7",
			ROLLBACK_STATE_PATH: statePath,
			ROLLBACK_STATE_JSON: JSON.stringify({
				version: "1.2.3",
				transition: "accepted",
				reason: null,
			}),
		},
	});
	expect(nonzero.status).toBe("REFUSED");
	expect(nonzero.accepted).toBe(false);
	expect(nonzero.command.exitCode).toBe(7);
	expect(nonzero.reasons).toContain("rollback command exited with status 7");
}, fixtureDeadlineS(60) * 1000);

test("ROLLBACK: missing or malformed visible state is refused", () => {
	const owned = ownedTmp("tern-rollback-bad-state");
	const binary = fakeTern(owned.path);
	const statePath = rollbackStatePath(owned.path);
	const base = {
		ternBinary: binary,
		args: ["rollback", "--to", "1.2.3"],
		statePath,
		expectedVersion: "1.2.3",
		timeoutS: fixtureDeadlineS(60),
	};
	const missing = rollback({ ...base, env: { ROLLBACK_STATE_PATH: statePath } });
	expect(missing.status).toBe("REFUSED");
	expect(missing.accepted).toBe(false);
	expect(missing.reasons).toContain(`rollback visible state is missing: ${statePath}`);

	const malformed = rollback({
		...base,
		env: { ROLLBACK_STATE_PATH: statePath, ROLLBACK_STATE_JSON: "{not json" },
	});
	expect(malformed.status).toBe("REFUSED");
	expect(malformed.accepted).toBe(false);
	expect(malformed.reasons).toContain(
		`rollback visible state is unreadable or not valid JSON: ${statePath}`,
	);

	const badShape = rollback({
		...base,
		env: {
			ROLLBACK_STATE_PATH: statePath,
			ROLLBACK_STATE_JSON: JSON.stringify({ version: "1.2.3", transition: "pending" }),
		},
	});
	expect(badShape.status).toBe("REFUSED");
	expect(badShape.accepted).toBe(false);
	expect(badShape.reasons).toContain(
		`rollback visible state transition must be accepted or rejected: ${statePath}`,
	);
}, fixtureDeadlineS(60) * 1000);
