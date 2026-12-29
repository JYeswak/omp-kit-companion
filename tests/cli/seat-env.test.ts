import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { renderSeatLaunchCommand } from "../../src/fleet-respawn.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = resolve(import.meta.dir, "..", "..");
const SPAWN_ENV = join(ROOT, "scripts", "agent-spawn-env.sh");
const SEAT = "RoseSquirrel-w1";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function definedEnv(source: Record<string, string | undefined>): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) if (value !== undefined) env[key] = value;
	return env;
}

function spawnSeatEnv(args: string[], extra: Record<string, string | undefined> = {}) {
	const env = definedEnv({ ...process.env, FLEET_MAIL_BACKEND: "am", ...extra });
	const result = runSync(["sh", SPAWN_ENV, ...args], { deadline_s: fixtureDeadlineS(10), env });
	return { rc: result.rc, stdout: text(result.stdout), stderr: text(result.stderr) };
}

function renderedSeatEnv(agent: string, extra: Record<string, string | undefined> = {}) {
	const env = definedEnv({ PATH: process.env.PATH, HOME: process.env.HOME, ...extra });
	const result = runSync(
		["sh", "-c", 'out=$(sh "$1" --seat-env --agent "$2") || exit "$?"; eval "$out" || exit "$?"; printf "%s\\n" "$AGENT_NAME" "$BD_ACTOR" "$BEADS_ACTOR"', "seat-env", SPAWN_ENV, agent],
		{ deadline_s: fixtureDeadlineS(10), env },
	);
	return {
		rc: result.rc,
		values: text(result.stdout).trimEnd().split("\n"),
		stderr: text(result.stderr),
	};
}

test("SEATACTOR1: a rendered seat launch environment carries BD_ACTOR and BEADS_ACTOR equal to the seat AGENT_NAME", () => {
	const rendered = renderedSeatEnv(SEAT, { AGENT_NAME: undefined, BD_ACTOR: undefined, BEADS_ACTOR: undefined });
	expect(rendered.rc, rendered.stderr).toBe(0);
	expect(rendered.values).toEqual([SEAT, SEAT, SEAT]);
	// An inherited OS-user author is replaced by the seat's own name on eval.
	const replaced = renderedSeatEnv(SEAT, { BD_ACTOR: "josh", BEADS_ACTOR: "josh" });
	expect(replaced.rc, replaced.stderr).toBe(0);
	expect(replaced.values).toEqual([SEAT, SEAT, SEAT]);
});

test("SEATACTOR1 planted: a launch env without AGENT_NAME is refused rather than defaulting the author to the OS user", () => {
	const missing = spawnSeatEnv(["--seat-env"], { AGENT_NAME: undefined, BD_ACTOR: undefined, BEADS_ACTOR: undefined });
	expect(missing.rc).toBe(4);
	expect(missing.stdout).toBe("");
	expect(missing.stderr).toContain("a pane identity is required");
	expect(missing.stderr).not.toContain(process.env.USER ?? "");
	const blank = spawnSeatEnv(["--seat-env", "--agent", ""]);
	expect(blank.rc).toBe(4);
	expect(blank.stdout).toBe("");
});

test("SEATACTOR1: a respawn launch command exports the seat author env and refuses a missing or malformed seat name", () => {
	expect(renderSeatLaunchCommand(SEAT, ["/opt/omp", "--profile", "dev", "--resume", "/s/a.jsonl"])).toBe(
		`export AGENT_NAME='${SEAT}' BD_ACTOR='${SEAT}' BEADS_ACTOR='${SEAT}'; '/opt/omp' '--profile' 'dev' '--resume' '/s/a.jsonl'`,
	);
	for (const agent of [null, "", "   ", "Bad\nName"]) {
		expect(renderSeatLaunchCommand(agent, ["/opt/omp"])).toBeNull();
	}
});
