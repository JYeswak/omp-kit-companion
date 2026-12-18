// Affected-test source dependencies: src/land.ts
/** LANDPUBENV1 (ompkit-h2nju): the publication gate child carries the caller's seat, and a gate that refuses at
 * a member is reported as `refused by <member>: <code>`, never as "affected tests did not pass". */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, scratch } from "./private-index-land.helpers.ts";
import { exactParentSetup } from "./land-exact-parent.helpers.ts";
import type { ExactParentSetup } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

const SEAT = "FoggyTower";
const MEMBER = "check-staged-board-reservations.sh";
const CODE = "AGENT_NAME_REQUIRED";

/** What the real member prints when it refuses: its REFUSED row, its JSON code, the roster summary, the step row,
 * and the generic test summary that used to be the only cause land reported. */
const MEMBER_REFUSAL = [
	`staged-members: ${MEMBER} REFUSED`,
	`{"ok":false,"errors":[{"code":"${CODE}","message":"AGENT_NAME names the holder"}]}`,
	`staged-members: REFUSED: ${MEMBER}`,
	"RED staged producer_rc=1",
	"FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused",
].join("\n");

/** The member refusal as shell output: one printf per line, because a single printf would print the escapes
 * literally and the member rows are what the refusal parser reads. */
function refusalLines(): string[] {
	return MEMBER_REFUSAL.split("\n").map((line) => `printf '%s\\n' ${JSON.stringify(line)} >&2`);
}

/** The parent's own gate: records the seat it saw, and (when the case needs it) refuses at the member unless the
 * caller's AGENT_NAME reached this child. */
function gateBody(requireSeat: boolean): string {
	const lines = [`printf 'gate-seat=%s\\n' "\${AGENT_NAME:-}" >> "\${GATE_SEAT_LOG:-/dev/null}"`];
	if (requireSeat) lines.push('if [ -z "${AGENT_NAME:-}" ]; then', ...refusalLines(), "exit 1", "fi");
	lines.push(`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	return lines.join("\n");
}

/** Run one exact-parent land with an explicit seat: commandEnvironment sets AGENT_NAME from `claimed`, so a seat
 * cannot be smuggled in through gitEnv. */
function runAs(setup: ExactParentSetup, seat: string) {
	// The setup's hold belongs to the fixture's default seat; a land as another seat must own its reservation.
	const hold = [{ agent: seat, path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
	return command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], hold, { amDir: setup.fakeBin, gitEnv: setup.env, claimed: seat });
}

test("a land whose gate child needs AGENT_NAME succeeds when the caller set it", () => {
	const setup = exactParentSetup(null, gateBody(true));
	const log = join(scratch, `gate-seat-${globalThis.fixtureNumber++}.log`);
	setup.env.GATE_SEAT_LOG = log;
	const run = runAs(setup, SEAT);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect((run.body.data as { overall?: string }).overall).toBe("PUSHED");
	// The member saw the seat: the gate child was not an unnamed caller.
	expect(readFileSync(log, "utf8").trim()).toBe(`gate-seat=${SEAT}`);
});

test("a gate that refuses at a member names the member and its code, never as failing tests", async () => {
	const setup = exactParentSetup(null, [...refusalLines(), "exit 1"].join("\n"));
	const run = runAs(setup, SEAT);
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect((run.body.data as { overall?: string }).overall).toBe("REFUSED");
	const text = JSON.stringify(run.body);
	expect(text).toContain(`refused by ${MEMBER}: ${CODE}`);
	// The tests never refused; a seat sent to re-run them would debug the wrong cause.
	expect(text).not.toContain("affected tests did not pass");
	// The parser itself: LAND_MODULE lets the planted-parent run judge the parent's module instead of this one.
	const land = await import(process.env.LAND_MODULE ?? "../../src/land.ts");
	const parse = (land as { gateRefusalMember?: (lines: readonly string[]) => { member: string; code: string | null } | null }).gateRefusalMember;
	expect(typeof parse).toBe("function");
	expect(parse?.(MEMBER_REFUSAL.split("\n"))).toEqual({ member: MEMBER, code: CODE });
	// A member whose output names no code still names the member; output with no member invents none.
	expect(parse?.([`staged-members: ${MEMBER} REFUSED`, "staged-members: REFUSED: " + MEMBER])).toEqual({ member: MEMBER, code: null });
	expect(parse?.(["FRESH-GATE: RED: affected tests did not pass (exit 1)"])).toBeNull();
});
