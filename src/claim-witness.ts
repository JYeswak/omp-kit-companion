/**
 * CLAIMWITNESS1 (ompkit-jxgpxy): run each planted [build] witness against the current parent
 * tree at claim time with the verify close judge (judgeWitness, judgeReplay,
 * parentShowsTestFailure, parentShowsOnlyLoadFailure, bunModuleLoadFailure). A parent run that
 * fails by assertion passes; a module-load-only failure, an identical pass at the parent, or a
 * run with no recognized assertion output is refused by name before the claim.
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Finding } from "./kitlib/findings.ts";
import { run } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { bunModuleLoadFailure, parentShowsOnlyLoadFailure } from "./verify-witness.ts";
import { commandOf, expectedOf, isPlantedWitness, judgeReplay, judgeWitness, mapRepoPaths, parseBoxes, replayExpectation, witnessRunsAgainstParent } from "./verify.ts";

const CLAIM_WITNESS_DEADLINE_S = 30;
const NOTICE_REMEDY = "Your test must fail by an assertion at the parent. If it imports a file that only your change creates, it can't be judged and the close will stop.";
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const ANSI = /\x1b\[[0-9;]*m/g;
const HARD_LOAD = /\b(?:ERR_)?MODULE_NOT_FOUND\b|\bCould not find file\b|\bCannot find (?:module|package)\b|\bSyntaxError\b|#[ \t]*Unhandled error between tests\b/i;

interface WitnessBox { letter: string | null; index: number; command: string; expected: string }

function boxName(box: { letter: string | null; index: number }): string {
	return `box [${box.letter ?? "?"}] (#${box.index})`;
}

/** A positive failure summary printed by a runner or by the box's own shell fallback. */
function positiveFailSummary(out: string): boolean {
	return /(?:^|\r?\n)[ \t]*[1-9]\d*[ \t]+fail(?:ures?)?[ \t]*(?=\r?\n|$)/i.test(out);
}

/**
 * A missing new test prints Bun's "had no matches" line and the box's fallback prints `1 fail`.
 * parentShowsOnlyLoadFailure treats "had no matches" as a load failure, so parentShowsTestFailure
 * returns false; recognize that explicit fail summary as assertion output only when no hard
 * module-load or build error accompanies it.
 */
function fallbackFailRecognized(out: string): boolean {
	const stripped = out.replace(ANSI, "");
	if (HARD_LOAD.test(stripped)) return false;
	if (/test at [^\r\n]*:1:1\b/.test(stripped) && /'test failed'/.test(stripped)) return false;
	return /\bhad no matches\b/.test(stripped) && positiveFailSummary(stripped);
}

function firstLine(out: string): string {
	return out.replace(ANSI, "").split(/\r?\n/).map(line => line.trim()).find(line => line !== "") ?? "no output";
}

function finding(code: string, detail: string, remedy: string, blocking = true): Finding {
	return { gate: "claim-witness", code, detail, remedy, fix: null, blocking };
}

export async function claimWitnessFindings(repo: string, acceptance: string, env: Record<string, string> = {}): Promise<Finding[]> {
	const boxes: WitnessBox[] = [];
	const malformed: Finding[] = [];
	for (const box of parseBoxes(acceptance)) {
		if (!isPlantedWitness(box)) continue;
		const command = commandOf(box.body);
		const expected = expectedOf(box.body);
		const reason = replayExpectation(box).reason ?? (command === null ? "command missing" : expected === null ? "expected outcome missing" : null);
		if (reason !== null || command === null || expected === null) {
			malformed.push(finding("WITNESS_MALFORMED", `${boxName(box)} planted witness is malformed: ${reason ?? "command or expected outcome missing"}`, "make the planted [build] witness a replayable box with a command and expected outcome"));
			continue;
		}
		// A bound plant-parent.sh box already runs its command against the parent copy at replay.
		// At claim there is no candidate tree to judge, so it stays with the verify close receipt.
		if (witnessRunsAgainstParent(command)) continue;
		boxes.push({ letter: box.letter, index: box.index, command, expected });
	}
	if (boxes.length === 0) return malformed;

	const refuse = (code: string, box: WitnessBox, why: string, blocking = true): Finding => finding(code,
		`${boxName(box)} planted witness \`${box.command}\` ${why}`,
		code === "VACUOUS_WITNESS"
			? "make the planted [build] witness fail at the parent tree; a witness that passes there proves nothing"
			: code === "WITNESS_LOAD_FAILURE" || code === "WITNESS_UNJUDGED"
				? NOTICE_REMEDY
				: "make the planted witness emit a recognized assertion failure at the parent (a test fail count, AssertionError, or failed TAP/runner row)",
		blocking);

	const head = await run(["git", "-C", repo, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { deadline_s: 30, env, max_output_bytes: 65536 });
	const parentSha = head.rc === 0 ? text(head.stdout).trim() : "";
	if (!/^[a-fA-F0-9]{40,64}$/.test(parentSha)) {
		return [...malformed, ...boxes.map(box => refuse("WITNESS_UNRUNNABLE", box,
			`cannot resolve the current parent tree HEAD in ${repo}: ${text(head.stderr).trim() || `git exit ${head.rc ?? "null"}`}`, true))];
	}

	const scratch = ownedTmp("claim-witness");
	try {
		const tree = join(scratch.path, "tree");
		mkdirSync(tree, { recursive: true });
		const indexEnv = { ...process.env, GIT_INDEX_FILE: join(scratch.path, "index") } as Record<string, string>;
		for (const args of [["read-tree", parentSha], ["checkout-index", "--all", `--prefix=${tree}/`]]) {
			const exported = await run(["git", ...args], { cwd: repo, env: indexEnv, deadline_s: 60, max_output_bytes: 1024 * 1024 });
			if (exported.rc !== 0 || exported.killed || exported.truncated || exported.total_truncated) {
				return [...malformed, ...boxes.map(box => refuse("WITNESS_UNRUNNABLE", box,
					`could not export the parent tree ${parentSha.slice(0, 12)}: ${text(exported.stderr).trim() || `git exit ${exported.rc ?? "null"}`}`, true))];
			}
		}
		const childEnv: Record<string, string> = { ...process.env, ...env, GIT_CEILING_DIRECTORIES: scratch.path };
		for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_PREFIX", "NODE_OPTIONS", "NODE_PATH"] as const) delete childEnv[key];
		const findings: Finding[] = [];
		for (const box of boxes) {
			const mapped = mapRepoPaths(box.command, repo, tree, homedir());
			if (mapped.unmapped.length > 0) {
				findings.push(refuse("WITNESS_UNRUNNABLE", box, `names a path that cannot be mapped into the parent export: ${mapped.unmapped.join(", ")}`, true));
				continue;
			}
			const result = await run(["sh", "-c", 'eval "$1"', "sh-witness", mapped.command], { cwd: tree, deadline_s: CLAIM_WITNESS_DEADLINE_S, env: childEnv, max_output_bytes: 4 * 1024 * 1024 });
			const out = text(result.stdout) + text(result.stderr);
			const incomplete = result.rc === null || result.rc < 0 || result.timed_out || result.killed || result.truncated || result.total_truncated;
			if (incomplete) {
				const why = result.timed_out ? `timed out after ${CLAIM_WITNESS_DEADLINE_S}s` : result.killed ? "was killed" : result.truncated || result.total_truncated ? "exceeded the output limit" : `did not complete (rc ${result.rc ?? "null"})`;
				findings.push(result.timed_out
					? refuse("WITNESS_TIMEOUT", box, `on the parent tree ${parentSha.slice(0, 12)} ${why}; no recognized assertion output`, true)
					: refuse("WITNESS_UNRUNNABLE", box, `on the parent tree ${parentSha.slice(0, 12)} ${why}; no recognized assertion output`, true));
				continue;
			}
			const judged = judgeReplay(box.expected, result, out, box.command, tree);
			const verdict = judgeWitness("witness", true, { pass: judged.pass, rc: result.rc, out }, box.command);
			if (verdict === "VACUOUS") {
				findings.push(refuse("VACUOUS_WITNESS", box,
					`passes identically at the parent tree ${parentSha.slice(0, 12)} (expected ${JSON.stringify(box.expected)} already holds); the witness proves nothing`));
				continue;
			}
			if (verdict === "DISCRIMINATING") continue;
			if (fallbackFailRecognized(out)) continue;
			const loadFailure = bunModuleLoadFailure(out) || (parentShowsOnlyLoadFailure(out) && !fallbackFailRecognized(out));
			if (loadFailure) {
				findings.push(refuse("WITNESS_LOAD_FAILURE", box,
					`fails at module load on the parent tree ${parentSha.slice(0, 12)}: ${firstLine(out)}; no assertion ran`, false));
				continue;
			}
			findings.push(refuse("WITNESS_UNJUDGED", box,
				`emits no recognized assertion output on the parent tree ${parentSha.slice(0, 12)}: rc ${result.rc}, ${firstLine(out)}`, false));
		}
		return [...malformed, ...findings];
	} finally {
		scratch.cleanup();
	}
}
