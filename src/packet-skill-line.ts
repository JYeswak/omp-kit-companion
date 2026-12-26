/**
 * packet-skill-line: the builder packet names the skill a bead needs, by program (PROCLINE1).
 *
 * Measured 2026-12-26 (90 runs, rule and blind key fixed before the replay): programs that kill a
 * bystander when their record names process 1 were written in 12 of 30 runs when the ticket was
 * the task alone and in 0 of 30 when one line of the ticket named the skill. Unasked, 4 of 30
 * agents opened the skill; named, 30 of 30. So the name reaches the builder by program, not by a
 * seat's memory.
 *
 * The trigger is a closed list of twelve code words in the text the builder is given (the bead's
 * what, why, fix and scope, its acceptance commands, its owned paths). The line is added only
 * when the skill is installed: a packet never names a skill its reader cannot open. Installed
 * means found under the kit's skill roots (`OMP_KIT_SKILLS_DIRS` when set, else the OMP-native
 * roots), the same roots `skill mine` reads.
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultSkillsDirs } from "./skill-mine.ts";

export const PROCESS_SKILL = "process-identity-and-stop";

/** pid, pidfile, pgid, SIGTERM, SIGKILL, killpg, waitpid, setsid, Popen as whole words; `kill(`, `kill -` and `spawn(` as written in code. A static alternation of literals: no quantifier, so no backtracking. */
const PROCESS_WORDS = /\b(?:pid|pidfile|pgid|sigterm|sigkill|killpg|waitpid|setsid|popen)\b|\bkill\(|\bkill -|\bspawn\(/i;

/** The sentence the experiment measured, with its reason made general: the program knows that a word occurred, not what the bead does with it. */
export const PROCESS_SKILL_LINE = `Skill to load before you write code: ${PROCESS_SKILL} (read skill://${PROCESS_SKILL}), because this bead's text or paths name a process id or a signal.`;

/** True when any of the given texts carries one of the twelve code words. */
export function namesAProcess(texts: readonly (string | undefined)[]): boolean {
	return texts.some((text) => text !== undefined && PROCESS_WORDS.test(text));
}

/** A skill counts as installed when its SKILL.md is a file under one of the skill roots. */
export function skillInstalled(name: string, roots: readonly string[] = defaultSkillsDirs(homedir())): boolean {
	return roots.some((root) => {
		try { return statSync(join(root, name, "SKILL.md")).isFile(); } catch { return false; }
	});
}

/**
 * The builder's pitfalls: the bead's own (at most one, from its description) plus the skill line
 * when the builder's text names a process and the skill can be opened. A packet carries at most
 * three pitfalls; a full list is returned as it is.
 */
export function builderPitfalls(pitfalls: readonly string[], texts: readonly (string | undefined)[], installed: boolean = skillInstalled(PROCESS_SKILL)): string[] {
	if (pitfalls.length >= 3 || !installed || !namesAProcess(texts)) return [...pitfalls];
	return [...pitfalls, PROCESS_SKILL_LINE];
}
