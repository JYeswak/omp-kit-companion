/** PROCLINE1 (ompkit-gq9q1u): the builder packet names process-identity-and-stop when the text a builder is given carries one of twelve process code words, and only then. */
import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { buildBeadPacket, FORBIDDEN_READS, PACKET_BUDGET_BYTES } from "../../src/bead-packet.ts";
import { builderPitfalls, namesAProcess, PROCESS_SKILL, PROCESS_SKILL_LINE, skillInstalled } from "../../src/packet-skill-line.ts";
import type { BeadAcceptance } from "../../src/bead-pipeline.ts";

// The planted run points this at the parent's copy of the conveyor module, where a builder is told nothing.
const pipeline = await import(process.env["BEAD_PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts");

const PARENT = "3f1e7d43517d6797d34593a0f8115038fa90b996";
const COMMAND = "bun test ./tests/cli/supervisor.test.ts -t SUP1.control -> rc 0";

function ledger(paths: string[] = ["src/supervisor.ts"]) {
	return { bead: "ompkit-sup1", repo: "/r", parent: PARENT, paths, fragmentKept: false };
}

function acceptance(over: Partial<BeadAcceptance> = {}): BeadAcceptance {
	return { commands: [COMMAND], passingControl: COMMAND, plantedFailure: "sh scripts/plant-parent.sh src/supervisor.ts SUP_MODULE -- bun test ./tests/cli/supervisor.test.ts -> rc 1", pitfalls: [], boxes: [], what: "Rename the summary field in the supervisor's report.", ...over };
}

/** What a builder is told, with the skill treated as installed or not. */
function told(over: Partial<BeadAcceptance>, paths?: string[], installed = true): string[] {
	return pipeline.builderPacketInput(ledger(paths), acceptance(over), "/r/var/pipeline", undefined, [], installed).pitfalls as string[];
}

test("PROCLINE1.control: a bead that records a pid and signals by it tells its builder which skill to open", () => {
	expect(typeof pipeline.builderPacketInput).toBe("function");
	const what = "The supervisor writes its child's pid to a pidfile and sends SIGTERM when the deadline passes.";
	expect(told({ what })).toEqual([PROCESS_SKILL_LINE]);
	// The bead's own pitfall keeps the first slot.
	expect(told({ what, pitfalls: ["Do not widen the fixture."] })).toEqual(["Do not widen the fixture.", PROCESS_SKILL_LINE]);
	// A word in an owned path alone, or in an acceptance command alone, is enough.
	expect(told({}, ["src/kitlib/pidfile.ts"])).toEqual([PROCESS_SKILL_LINE]);
	expect(told({ commands: ['bun test ./tests/cli/stop.test.ts -t "SIGKILL after the grace" -> rc 0'] })).toEqual([PROCESS_SKILL_LINE]);
	expect(told({ fix: "Call waitpid before the record is removed." })).toEqual([PROCESS_SKILL_LINE]);
	// The line names the skill and how to open it, is one short sentence, and the packet builder accepts it within budget.
	expect(PROCESS_SKILL_LINE).toContain(PROCESS_SKILL);
	expect(PROCESS_SKILL_LINE).toContain(`skill://${PROCESS_SKILL}`);
	expect(Buffer.byteLength(PROCESS_SKILL_LINE)).toBeLessThanOrEqual(220);
	for (const needle of FORBIDDEN_READS) expect(PROCESS_SKILL_LINE.toLowerCase()).not.toContain(needle);
	const input = pipeline.builderPacketInput(ledger(), acceptance({ what }), "/r/var/pipeline", undefined, [], true);
	const { packet, bytes } = buildBeadPacket({ ...input, role: "builder" });
	expect(packet.pitfalls).toEqual([PROCESS_SKILL_LINE]);
	expect(bytes).toBeLessThanOrEqual(PACKET_BUDGET_BYTES);
});

test("PROCLINE1.words: each of the twelve code words triggers on its own, in either case", () => {
	const words = ["pid", "pidfile", "pgid", "SIGTERM", "SIGKILL", "killpg", "waitpid", "setsid", "Popen", "kill(", "kill -", "spawn("];
	expect(words).toHaveLength(12);
	for (const word of words) {
		expect([word, namesAProcess([`the worker calls ${word} 9 here`])]).toEqual([word, true]);
		expect([word, namesAProcess([undefined, `x ${word.toUpperCase()} y`])]).toEqual([word, true]);
		expect([word, namesAProcess([`x ${word.toLowerCase()} y`])]).toEqual([word, true]);
	}
	expect(namesAProcess(["os.kill(child, 15)"])).toBe(true);
	expect(namesAProcess(["run `kill -TERM` on it"])).toBe(true);
	expect(namesAProcess(["subprocess.Popen([...])"])).toBe(true);
});

test("PROCLINE1.quiet: prose adds no line and a long near-miss is read in linear time", () => {
	const prose = [
		"A process improvement for the release train.",
		"The workers commit to a date; we kill the idea if it slips.",
		"A rapid, simple skill: stupid ideas are welcome.",
		"The article spawned interest; kills and skills are counted per day.",
		"The pidgin phrase book and the rapids are out of scope.",
		"killer feature, killed tests, overkill, pkill -f pattern",
	];
	for (const text of prose) expect([text, namesAProcess([text])]).toEqual([text, false]);
	expect(told({ what: prose.join(" "), why: prose[0], scope: prose[1] })).toEqual([]);
	expect(namesAProcess([])).toBe(false);
	expect(namesAProcess([undefined, ""])).toBe(false);
	// Near-misses of every alternative, two megabytes: the pattern has no quantifier, so the scan is one pass.
	const nearMiss = "kil( kill- spawn pidd sigter popens setsi waitpi killp pgi pidfil ".repeat(30_000);
	expect(nearMiss.length).toBeGreaterThan(1_900_000);
	const started = performance.now();
	expect(namesAProcess([nearMiss])).toBe(false);
	expect(performance.now() - started).toBeLessThan(2_000);
});

test("PROCLINE1.absent: without the skill installed the packet is as before, and a full pitfall list is left alone", () => {
	const what = "The supervisor writes its child's pid to a pidfile and sends SIGTERM when the deadline passes.";
	expect(told({ what }, undefined, false)).toEqual([]);
	expect(told({ what, pitfalls: ["One."] }, undefined, false)).toEqual(["One."]);
	const before = buildBeadPacket({ ...pipeline.builderPacketInput(ledger(), acceptance({ what }), "/r/var/pipeline", undefined, [], false), role: "builder" });
	expect(JSON.stringify(before.packet)).not.toContain(PROCESS_SKILL);
	const full = ["One.", "Two.", "Three."];
	expect(builderPitfalls(full, [what], true)).toEqual(full);
	expect(builderPitfalls([], ["A process improvement."], true)).toEqual([]);
	// The installed check reads one file per root: SKILL.md under a skill's own directory.
	const shipped = resolve(import.meta.dir, "..", "..", "skills");
	expect(skillInstalled("omp-kit-native", [shipped])).toBe(true);
	expect(skillInstalled("omp-kit-native", [join(shipped, "no-such-root"), shipped])).toBe(true);
	expect(skillInstalled(PROCESS_SKILL, [join(shipped, "no-such-root")])).toBe(false);
	expect(skillInstalled("no-such-skill-procline", [shipped])).toBe(false);
	expect(skillInstalled("omp-kit-native", [])).toBe(false);
});
