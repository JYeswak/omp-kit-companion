#!/usr/bin/env bun
/**
 * box-lint.ts — acceptance replayability for bead admission (REPLAYABLE1 ompkit-fp72.135.3.71).
 *
 * bead_lint.py (the create and update lint) runs this entry instead of keeping a second copy of the
 * box grammar: every judgment here is src/verify.ts's own parseBoxes and replayExpectation, the
 * functions `omp-kit verify` replays and refuses ACCEPTANCE_NOT_REPLAYABLE by.
 * The release ships this file bundled (scripts/package-release.ts), run by the release binary with
 * BUN_BE_BUN=1, so the installed lint and the installed verb carry the same code.
 *
 * stdin:  {"items": [{"id": str, "acceptance": str, "baseline": str | null}]}
 * stdout: {"schema": "box-lint/v1", "items": [{"id", "boxes", "replayable", "refused", "legacy"}]}
 * `baseline` is the acceptance before the write (null for a create). A non-`[v]` box verify cannot replay
 * is `refused` when it is new or changed against the baseline and `legacy` when it is unchanged, so a
 * legacy bead is reported and never refused.
 * Exit 0 with the verdict; exit 2 on unreadable input.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseBoxes, replayExpectation, type Box, type UnreplayableReason } from "../src/verify.ts";

interface Item { id: string; acceptance: string; baseline: string | null }
type AdmissionReason = UnreplayableReason | "unsourced-expectation";
interface Finding { index: number; letter: string | null; phase: string | null; reason: AdmissionReason; line: string; detail: string }

const ROOT = join(import.meta.dir, "..");
const SRC_CITE = /;\s*src\s+(\S+?):(\d+)\b/g;
const PHASES = ["build", "landed", "live", "after"];
/** A box's identity across a write: its tags and body, not its checked state or position. */
const key = (box: Box) => JSON.stringify([box.letter, box.phase, box.body]);

function correctedShape(box: Box): string {
	const words = (box.phase ?? "").split(/[\s,;]+/);
	const phase = PHASES.find(name => words.includes(name)) ?? "build";
	const letter = box.letter ?? (/^[a-z](?=[\s,;]|$)/.exec(box.phase ?? "")?.[0] ?? "a");
	return `- [ ] [${letter}] [${phase}] <what it proves> \`<one bounded command>\` -> rc 0 (or: N pass 0 fail, prints <text>)`;
}

function finding(box: Box, reason: UnreplayableReason): Finding {
	if (reason === "assertion-like-suffix") {
		return { index: box.index, letter: box.letter, phase: box.phase, reason, line: box.line,
			detail: `ASSERTION_LIKE_SUFFIX box ${box.index}: make the output obligation a replayable predicate or move it to a [live] note` };
	}
	const why = reason === "unsupported-phase"
		? "has a tag run that is not one scope letter a-z then one phase (build, landed, live, after)"
		: reason === "no-command"
			? "names no backticked command"
			: reason === "arrow-before-command"
				? "has -> before its first backticked span, so the obligation's arrow reads as the expected outcome; quote the obligation's arrow ('->'), or put Replay `<cmd>` -> <expected>; first"
				: "has a first backticked span not followed by -> <expected> or expect: <expected>, so verify would run that text unjudged; quote an obligation's own backticks with single quotes, or put Replay `<cmd>` -> <expected>; first";
	return { index: box.index, letter: box.letter, phase: box.phase, reason, line: box.line, detail: `box ${box.index} ${JSON.stringify(box.line)} ${why}; corrected shape: ${correctedShape(box)}` };
}

function literalNeedle(expected: string): string | null {
	const text = expected.trim();
	if (/^prints\s+(?:a\s+)?(?:count|number)\b/i.test(text)) return null;
	const matched = /^(?:prints|contains)\s+(.+)$/i.exec(text);
	if (matched === null) return null;
	return matched[1]!.replace(/^["'`]|["'`]$/g, "");
}

function commandEchoes(body: string, needle: string): boolean {
	const span = /`([^`]*)`/.exec(body);
	return span !== null && span[1]!.includes(needle) && /\b(?:echo|printf)\b/.test(span[1]!);
}

function lineHolds(rel: string, lineNo: number, needle: string): string | null {
	if (rel === "" || isAbsolute(rel) || rel.split("/").includes("..")) return `src ${rel}:${lineNo} is not a repo-relative path`;
	let text: string;
	try {
		const bytes = readFileSync(join(ROOT, rel));
		if (bytes.length > 1_048_576) return `src ${rel}:${lineNo} is over 1 MiB`;
		text = bytes.toString("utf8");
	} catch {
		return `src ${rel}:${lineNo} is not a readable file`;
	}
	const line = text.split("\n")[lineNo - 1];
	return line !== undefined && line.includes(needle) ? null : `src ${rel}:${lineNo} does not contain ${JSON.stringify(needle)}`;
}

/** MINDS1-S1 (ompkit-h66sg.1): a new literal prints/contains box cites a source line that holds the text.
 * verify's judge already stops at `;`, so the citation does not change replay. An unchanged box stays legacy.
 * A command that echoes the needle needs no source file. */
function unsourced(box: Box, expected: string): Finding | null {
	const needle = literalNeedle(expected);
	if (needle === null || needle === "" || commandEchoes(box.body, needle)) return null;
	const cites = [...box.body.matchAll(SRC_CITE)];
	const why = cites.length === 0
		? `literal ${JSON.stringify(needle)} needs ; src <path>:<line> whose line contains that text`
		: cites.map(cite => lineHolds(cite[1]!, Number(cite[2]), needle)).find(reason => reason !== null) ?? null;
	if (why === null) return null;
	return {
		index: box.index, letter: box.letter, phase: box.phase, reason: "unsourced-expectation", line: box.line,
		detail: `box ${box.index} ${JSON.stringify(box.line)} unsourced-expectation: ${why}`,
	};
}

export function judgeItem(item: Item) {
	const boxes = parseBoxes(item.acceptance).filter(box => box.letter !== "v");
	const before = new Set(item.baseline === null ? [] : parseBoxes(item.baseline).map(key));
	const refused: Finding[] = [];
	const legacy: Finding[] = [];
	for (const box of boxes) {
		const { reason, expected } = replayExpectation(box);
		const findings = before.has(key(box)) ? legacy : refused;
		if (reason !== null) findings.push(finding(box, reason));
		if (expected !== null) {
			const sourced = unsourced(box, expected);
			if (sourced !== null) findings.push(sourced);
		}
	}
	const replayable = boxes.length > 0 && refused.length === 0 && legacy.length === 0;
	return { id: item.id, boxes: boxes.length, replayable, refused, legacy };
}

if (import.meta.main) {
	let items: Item[];
	try {
		const doc = JSON.parse(await Bun.stdin.text()) as { items?: unknown };
		if (!Array.isArray(doc.items)) throw new Error("items must be an array");
		items = doc.items.map((raw, n) => {
			const row = raw as Partial<Item>;
			if (typeof row.acceptance !== "string" || (row.baseline !== null && row.baseline !== undefined && typeof row.baseline !== "string")) throw new Error(`item ${n}: acceptance must be a string and baseline a string or null`);
			return { id: String(row.id ?? n), acceptance: row.acceptance, baseline: row.baseline ?? null };
		});
	} catch (error) {
		process.stderr.write(`box-lint: BOX_LINT_INPUT_INVALID ${(error as Error).message}\n`);
		process.exit(2);
	}
	process.stdout.write(`${JSON.stringify({ schema: "box-lint/v1", items: items.map(judgeItem) })}\n`);
}
