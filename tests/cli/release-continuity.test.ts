import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// RELNOTES3 (ompkit-zum7i.275.3): budget-pause and daemon-restore continuity
// after update. The specifier is selected at runtime by scripts/plant-parent.sh
// (RELCLAIMS) so the parent module can be exercised.
type ContinuityPauseState = "paused" | "active";
type GoalBudgetSnapshot = { status: ContinuityPauseState; pause_reason: string | null };
type DaemonSnapshot = { status: ContinuityPauseState };
type ContinuityFixture = {
	update: { before: GoalBudgetSnapshot; after: GoalBudgetSnapshot };
	daemon_restore: { before: DaemonSnapshot; after: DaemonSnapshot };
};
type ContinuityProbeResult = {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	fixture: string;
	reasons: string[];
	continuity: {
		update: { before: GoalBudgetSnapshot | null; after: GoalBudgetSnapshot | null };
		daemon_restore: { before: DaemonSnapshot | null; after: DaemonSnapshot | null };
	};
};
type ReleaseClaimsModule = {
	probeContinuity?: (fixturePath: string) => ContinuityProbeResult;
};
const MODULE = process.env.RELCLAIMS ?? "../../src/release-claims.ts";
const mod = (await import(MODULE)) as ReleaseClaimsModule;
function probe(fixturePath: string): ContinuityProbeResult {
	if (!mod.probeContinuity) throw new Error(`RELNOTES3: ${MODULE} exposes no probeContinuity (the parent module)`);
	return mod.probeContinuity(fixturePath);
}

function writeFixture(root: string, label: string, fixture: ContinuityFixture): string {
	const path = join(root, `${label}.json`);
	writeFileSync(path, JSON.stringify(fixture));
	return path;
}

const pausedFixture = (): ContinuityFixture => ({
	update: {
		before: { status: "paused", pause_reason: "budget" },
		after: { status: "paused", pause_reason: "budget" },
	},
	daemon_restore: {
		before: { status: "paused" },
		after: { status: "paused" },
	},
});

test("CONTINUITY: goal budget-pause and daemon paused state survive update and restore", () => {
	const owned = ownedTmp("release-continuity-present");
	const fixture = writeFixture(owned.path, "preserved-paused", pausedFixture());
	const result = probe(fixture);
	expect(result.status).toBe("ACCEPTED");
	expect(result.accepted).toBe(true);
	expect(result.reasons).toEqual([]);
	expect(result.fixture).toBe(fixture);
	expect(result.continuity.update.before).toEqual({ status: "paused", pause_reason: "budget" });
	expect(result.continuity.update.after).toEqual({ status: "paused", pause_reason: "budget" });
	expect(result.continuity.daemon_restore).toEqual({ before: { status: "paused" }, after: { status: "paused" } });
}, fixtureDeadlineS(60) * 1000);

test("CONTINUITY: daemon restore preserves active state too", () => {
	const owned = ownedTmp("release-continuity-active");
	const fixture = writeFixture(owned.path, "preserved-active", {
		update: pausedFixture().update,
		daemon_restore: { before: { status: "active" }, after: { status: "active" } },
	});
	const result = probe(fixture);
	expect(result.status).toBe("ACCEPTED");
	expect(result.accepted).toBe(true);
	expect(result.reasons).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("CONTINUITY: planted lost pause after update is refused", () => {
	const owned = ownedTmp("release-continuity-lost");
	const lostAfterUpdate = pausedFixture();
	lostAfterUpdate.update.after = { status: "active", pause_reason: null };
	const fixture = writeFixture(owned.path, "lost-pause-update", lostAfterUpdate);
	const result = probe(fixture);
	expect(result.status).toBe("REFUSED");
	expect(result.accepted).toBe(false);
	expect(result.reasons).toContain("goal budget-pause was lost after update");
}, fixtureDeadlineS(60) * 1000);

test("CONTINUITY: planted lost pause during daemon restore is refused", () => {
	const owned = ownedTmp("release-continuity-restore-lost");
	const lostOnRestore = pausedFixture();
	lostOnRestore.daemon_restore.after = { status: "active" };
	const fixture = writeFixture(owned.path, "lost-pause-restore", lostOnRestore);
	const result = probe(fixture);
	expect(result.status).toBe("REFUSED");
	expect(result.accepted).toBe(false);
	expect(result.reasons).toContain("daemon restore lost paused state");
}, fixtureDeadlineS(60) * 1000);

test("CONTINUITY: fixture that does not start from a budget pause or is malformed is refused", () => {
	const owned = ownedTmp("release-continuity-bad-fixture");
	const unbudgeted = pausedFixture();
	unbudgeted.update.before = { status: "paused", pause_reason: "manual" };
	unbudgeted.update.after = { status: "paused", pause_reason: "manual" };
	expect(probe(writeFixture(owned.path, "not-budget", unbudgeted)).reasons).toContain(
		"continuity fixture.update.before is not a budget pause",
	);

	const missing = probe(join(owned.path, "absent.json"));
	expect(missing.status).toBe("REFUSED");
	expect(missing.reasons.some(reason => reason.startsWith("continuity fixture is missing"))).toBe(true);

	const malformed = join(owned.path, "malformed.json");
	writeFileSync(malformed, "{not json");
	expect(probe(malformed).reasons).toContain("continuity fixture is unreadable or not valid JSON");
}, fixtureDeadlineS(60) * 1000);
