/**
 * HONESTWORD1 (ompkit-huwrf): a fast-only land must say what it actually did.
 * Test tiers are deliberately moved to GitHub Actions (J-2026-12-21-27), so a
 * fast-only gate run is not a tested GREEN. Land prints the honest sentence
 * with the exact candidate sha and never surfaces a bare FRESH-GATE: GREEN.
 */
import process from "node:process";
import { run as kitlibRun, type RunOptions, type RunResult } from "./kitlib/run.ts";

export const FAST_CHECKS_PREFIX = "fast checks passed; tests run on GitHub in the background for ";

/** The exact honest sentence naming the candidate sha that fast-only land prints. */
export function fastChecksSentence(candidateSha: string): string {
	return `${FAST_CHECKS_PREFIX}${candidateSha}`;
}

/**
 * True when the gate output is a fast-checks-only admission rather than a full
 * test receipt: bounded admission (`ADMISSION PASS`), the legacy publisher's
 * `admission-only` GREEN, or a `COMPLETION fast-only` / `SKIP focused` run.
 */
export function isFastOnlyGateOutput(lines: readonly string[]): boolean {
	return lines.some((line) => {
		const clean = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
		return /^FRESH-GATE: ADMISSION PASS commit=\S+ base=\S+$/.test(clean)
			|| /^FRESH-GATE: GREEN commit=\S+\b.*\badmission-only\b/.test(clean)
			|| /^FRESH-GATE: COMPLETION fast-only\b/.test(clean)
			|| /^SKIP focused: fast-only\b/.test(clean);
	});
}

/** Run the land fresh gate and, only on a successful fast-only run, print the honest sentence naming the sha. */
export async function runLandFreshGate(argv: readonly string[], options: RunOptions, candidateSha: string): Promise<RunResult> {
	const run = await kitlibRun(argv, options);
	if (run.rc !== 0 || run.timed_out || run.killed) return run;
	const decoder = new TextDecoder();
	const lines = `${decoder.decode(run.stdout)}\n${decoder.decode(run.stderr)}`.split("\n");
	if (isFastOnlyGateOutput(lines)) process.stderr.write(`${fastChecksSentence(candidateSha)}\n`);
	return run;
}
