#!/usr/bin/env bun
/**
 * box-lint.ts — acceptance replayability and conveyor admission (REPLAYABLE1, BOXLINTADMIT1 ompkit-91owl).
 *
 * bead_lint.py runs this entry. Box judgments are src/verify.ts parseBoxes and replayExpectation.
 * Bead admission is src/bead-pipeline.ts parseAcceptanceBoxes, parseLiveBoxes and admissibility,
 * the functions the conveyor ends a bead BLOCKED:needs-spec by.
 * The release ships this file bundled, so the installed lint and the verb carry the same code.
 *
 * stdin:  {"items": [{"id": str, "acceptance": str, "baseline": str | null, "description"?: str, "repo"?: str, "rev"?: str}]}
 * stdout: {"schema": "box-lint/v1", "items": [{"id", "boxes", "replayable", "refused", "legacy", "advisory", "missingFiles"}]}
 * A non-[v] box verify cannot replay is refused when new and legacy when unchanged.
 * A command that starts a CPU busy loop is host-load, same new/legacy rule. replayable stays verify's judgment.
 * An acceptance the conveyor would not admit is advisory unless --admission or judgeItem(..., { admission: true }),
 * which moves that verdict into refused (new) or legacy (unchanged). Advisory never changes rc.
 * BOXFILE1: a file token in acceptance or description whose file AND parent directory are absent from the
 * submitted git tree is refused BEAD_BOX_FILE_MISSING, one finding per token, never legacy.
 * Exit 0 with the verdict; exit 2 on unreadable input.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { bareBunTestPaths, commandOf, parseBoxes, replayExpectation, type Box, type UnreplayableReason } from "../src/verify.ts";
import { admissibility, parseAcceptanceBoxes, parseLiveBoxes } from "../src/bead-pipeline.ts";
import { acceptanceNamedPaths, deriveAcceptancePaths, parseDeclaredPaths } from "../src/admit-derive.ts";
import { shellTokenSpans } from "../src/fleet-guard/scratch.ts";
import { runSync } from "../src/kitlib/run.ts";

interface Item { id: string; acceptance: string; baseline: string | null; description?: string; labels?: unknown; repo?: string; rev?: string }
type AdmissionReason = UnreplayableReason | "unsourced-expectation" | "host-load" | "not-admissible" | "box-file-missing" | "plant-outside-paths";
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

/** Rebuild one box line and keep it only when verify's own grammar can replay it. */
function acceptedBox(letter: string, phase: string, body: string): string | null {
	const line = `- [ ] [${letter}] [${phase}] ${body}`;
	const candidate = parseBoxes(line)[0];
	if (candidate === undefined || candidate.letter !== letter || candidate.phase !== phase) return null;
	return replayExpectation(candidate).reason === null ? line : null;
}

/**
 * BEADLINTONE1 (ompkit-ey4i2.1): a corrected box derived from the author's OWN box when the fix is
 * mechanical (quote the obligation's arrows/spans, pick the box's real command and expected clause,
 * use a known phase), or null when no mechanical correction exists and the template shape is shown.
 */
function correctedBox(box: Box, reason: AdmissionReason): string | null {
	const words = (box.phase ?? "").split(/[\s,;]+/);
	const phase = PHASES.find(name => words.includes(name)) ?? "build";
	const letter = box.letter ?? (/^[a-z](?=[\s,;]|$)/.exec(box.phase ?? "")?.[0] ?? "a");
	const body = box.body;
	if (reason === "unsupported-phase") return acceptedBox(letter, phase, body);
	if (reason === "no-command") return null;
	if (reason === "assertion-like-suffix") {
		// The suffix stays an obligation in the author's words, after a delimiter verify reads as prose.
		const rewritten = body.replace(/;\s*([^;]+)$/, "; (obligation) $1");
		return rewritten === body ? null : acceptedBox(letter, phase, rewritten);
	}
	if (reason === "arrow-before-command" || reason === "command-not-followed-by-expected") {
		const spans = [...body.matchAll(/`([^`]*)`/g)] as RegExpExecArray[];
		for (let index = spans.length - 1; index >= 0; index -= 1) {
			const span = spans[index]!;
			const rest = body.slice(span.index! + span[0].length);
			const prefix = body.slice(0, span.index!).trim();
			// Put the real command and its expected clause first and keep the obligation's own backticks and
			// arrows as trailing prose: the corrected box then holds no single quotes, so a single-quoted
			// shell literal carries it unchanged.
			const replay = `Replay \`${span[1]}\`${rest}`.trimEnd();
			const fixed = acceptedBox(letter, phase, prefix === "" ? replay : `${replay}; ${prefix}`);
			if (fixed !== null) return fixed;
		}
	}
	return null;
}


function finding(box: Box, reason: UnreplayableReason): Finding {
	if (reason === "assertion-like-suffix") {
		const corrected = correctedBox(box, reason);
		return { index: box.index, letter: box.letter, phase: box.phase, reason, line: box.line,
			detail: `ASSERTION_LIKE_SUFFIX box ${box.index}: make the output obligation a replayable predicate or move it to a [live] note`
				+ (corrected === null ? "" : `; corrected shape: ${corrected}`) };
	}
	const barePaths = reason === "bare-test-path" ? bareBunTestPaths(commandOf(box.body) ?? "") : [];
	const why = reason === "unsupported-phase"
		? "has a tag run that is not one scope letter a-z then one phase (build, landed, live, after)"
		: reason === "no-command"
			? "names no backticked command"
			: reason === "arrow-before-command"
				? "has -> before its first backticked span, so the obligation's arrow reads as the expected outcome; quote the obligation's arrow ('->'), or put Replay `<cmd>` -> <expected>; first"
				: reason === "bare-test-path"
					? `runs bun test on a bare relative path (${barePaths.join(", ") || "unknown"}), which Bun treats as a substring filter and can replay a stale copy; write ${(barePaths.length > 0 ? barePaths.map(path => `./${path}`) : ["./<path>"]).join(", ")} or an absolute path`
					: "has a first backticked span not followed by -> <expected> or expect: <expected>, so verify would run that text unjudged; quote an obligation's own backticks with single quotes, or put Replay `<cmd>` -> <expected>; first";
	return { index: box.index, letter: box.letter, phase: box.phase, reason, line: box.line, detail: `box ${box.index} ${JSON.stringify(box.line)} ${why}; corrected shape: ${correctedBox(box, reason) ?? correctedShape(box)}` };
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
	const fixed = cites.map(cite => {
		const rel = cite[1]!;
		if (rel === "" || isAbsolute(rel) || rel.split("/").includes("..")) return null;
		let text: string;
		try {
			const bytes = readFileSync(join(ROOT, rel));
			if (bytes.length > 1_048_576) return null;
			text = bytes.toString("utf8");
		} catch {
			return null;
		}
		const lines = text.split("\n");
		const at = lines.findIndex(line => line.includes(needle));
		if (at < 0) return null;
		const rewritten = box.body.replace(cite[0], `; src ${rel}:${at + 1}`);
		const letter = box.letter ?? "a";
		const phase = PHASES.find(name => name === box.phase) ?? "build";
		return acceptedBox(letter, phase, rewritten);
	}).find((candidate): candidate is string => candidate !== null) ?? null;
	return {
		index: box.index, letter: box.letter, phase: box.phase, reason: "unsourced-expectation", line: box.line,
		detail: `box ${box.index} ${JSON.stringify(box.line)} unsourced-expectation: ${why}`
			+ (fixed === null ? "" : `; corrected shape: ${fixed}`),
	};
}

const BACKGROUND = /(?<![>&|])&(?![&>])/;

function busyLoop(cmd: string): string | null {
	if (/\b1\s+while\s+1\b/.test(cmd)) return "`1 while 1`";
	if (/\bwhile\s+(?::|true)\s*;\s*do\s+(?::|true)\s*;\s*done\s*(?<![>&|])&(?![&>])/.test(cmd)) return "`while :; do :; done &`";
	if (/\byes\s*>\s*\/dev\/null\s*(?:2>&1\s*)?(?<![>&|])&(?![&>])/.test(cmd)) return "`yes > /dev/null &`";
	if (/\bperl\s+-\w*e\b/.test(cmd) && /\bwhile\s*\(?\s*1\b/.test(cmd) && BACKGROUND.test(cmd)) return "`perl -e` with `while 1` and `&`";
	return null;
}

/** PLANTVACUOUS1 (ompkit-0zuq4): the FILE a plant-parent box plants and whether the box pins PLANT_PARENT. */
function plantParentPlant(command: string): { file: string; pinned: boolean } | null {
	const words = shellTokenSpans(command);
	const base = (word: string): string => word.slice(word.lastIndexOf("/") + 1);
	let i = 0;
	let pinned = false;
	const assignment = (word: string): void => { if (word.startsWith("PLANT_PARENT=")) pinned = true; };
	while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i]!.text)) { assignment(words[i]!.text); i += 1; }
	if (words[i] !== undefined && !words[i]!.quoted && words[i]!.text === "env") {
		i += 1;
		while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i]!.text)) { assignment(words[i]!.text); i += 1; }
	}
	const exe = words[i]?.text ?? "";
	if (!(base(exe) === "sh" || base(exe) === "bash")) return null;
	const script = words[i + 1]?.text ?? "";
	if (!/^(?:\.\/)?scripts\/plant-parent\.sh$/.test(script)) return null;
	const file = words[i + 2]?.text.replace(/^\.\//, "") ?? "";
	return file === "" || file.startsWith("-") ? null : { file, pinned };
}

function declaredCovers(declared: readonly string[], file: string): boolean {
	return declared.some(path => {
		const normalized = path.replace(/^\.\//, "").replace(/\/+$/, "");
		return normalized !== "" && (file === normalized || file.startsWith(`${normalized}/`));
	});
}

/** PLANTVACUOUS1 (ompkit-0zuq4): a planted plant-parent box whose FILE the candidate cannot change plants an identical copy. */
function plantOutsidePaths(box: Box, declared: readonly string[]): Finding | null {
	if (!/^\s*planted\s*:/i.test(box.body)) return null;
	const command = commandOf(box.body);
	const plant = command === null ? null : plantParentPlant(command);
	if (plant === null || plant.pinned || declared.length === 0 || declaredCovers(declared, plant.file)) return null;
	return {
		index: box.index, letter: box.letter, phase: box.phase, reason: "plant-outside-paths", line: box.line,
		detail: `PLANT_OUTSIDE_PATHS box ${box.index} ${JSON.stringify(box.line)}: scripts/plant-parent.sh plants ${plant.file}, which is outside the bead's declared paths (${declared.join(", ")}), so the candidate never changes it and the planted copy is byte-identical; add ${plant.file} to the bead's paths: line or pin PLANT_PARENT=<the commit the change replaced> in the box`,
	};
}

function hostLoad(box: Box): Finding | null {
	const cmd = commandOf(box.body);
	const pattern = cmd === null ? null : busyLoop(cmd);
	if (pattern === null) return null;
	return {
		index: box.index, letter: box.letter, phase: box.phase, reason: "host-load", line: box.line,
		detail: `box ${box.index} ${JSON.stringify(box.line)} host-load: the command starts a CPU busy loop (${pattern}) that saturates the shared host; simulate the load with a preload or a stub instead`,
	};
}

function notAdmissible(acceptance: string, covered: boolean): Finding | null {
	const parsed = parseAcceptanceBoxes(acceptance);
	if (covered && parsed.unreplayable.length > 0) return null;
	const liveParsed = parseLiveBoxes(acceptance);
	const verdict = admissibility({
		acceptance: { commands: parsed.boxes.map(box => box.cmd), passingControl: "", plantedFailure: "", pitfalls: [], boxes: parsed.boxes },
		paths: [], live: parsed.live, unreplayable: parsed.unreplayable, assignee: null, status: null,
		liveBoxes: liveParsed.boxes, liveUnrunnable: liveParsed.unrunnable,
	});
	if (verdict.ok) return null;
	// BEADLINTONE1: admissibility() already appends its one corrected control-box shape.
	return { index: 0, letter: null, phase: null, reason: "not-admissible", line: "",
		detail: `not-admissible: ${verdict.reason}` };
}

interface TreeIndex { files: Set<string>; dirs: Set<string> }
const treeCache = new Map<string, TreeIndex | null>();

/** One `git ls-tree -r` snapshot of the submitted tree, cached per repo/rev; null when git cannot resolve it. */
function treeAt(repo: string, rev: string): TreeIndex | null {
	const cacheKey = `${resolve(repo)}\0${rev}`;
	if (treeCache.has(cacheKey)) return treeCache.get(cacheKey) ?? null;
	let index: TreeIndex | null = null;
	try {
		const result = runSync(["git", "-C", repo, "ls-tree", "-r", "--full-tree", "--name-only", "-z", rev], { deadline_s: 30, max_output_bytes: 64 << 20 });
		if (result.rc === 0 && !result.killed && !result.truncated) {
			const files = new Set<string>();
			const dirs = new Set<string>();
			for (const path of new TextDecoder().decode(result.stdout).split("\0")) {
				if (path === "") continue;
				files.add(path);
				for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) dirs.add(path.slice(0, at));
			}
			index = { files, dirs };
		}
	} catch {
		index = null;
	}
	treeCache.set(cacheKey, index);
	return index;
}

/** Named tokens and their tree derivation; missing means file absent AND parent directory absent (BOXFILE1). */
function missingFilesAt(item: Item, repo: string | undefined, rev: string): { rev: string; paths: string[] } | { error: string } | null {
	if (repo === undefined || repo === "") return null;
	const tree = treeAt(repo, rev);
	if (tree === null) return { error: `tree ${rev} is unreadable in ${repo}` };
	const named: string[] = [];
	for (const text of [item.acceptance, item.description ?? ""]) {
		if (text === "") continue;
		for (const path of acceptanceNamedPaths(text)) if (!named.includes(path)) named.push(path);
	}
	const parentDirectory = (path: string): string => {
		const at = path.lastIndexOf("/");
		return at <= 0 ? "." : path.slice(0, at);
	};
	const derivation = deriveAcceptancePaths(named.map(path => ({
		path,
		exists: tree.files.has(path),
		directoryExists: parentDirectory(path) === "." || tree.dirs.has(parentDirectory(path)),
	})));
	return { rev, paths: derivation.missing };
}

function missingFileFinding(item: Item, path: string, rev: string): Finding {
	const parent = path.slice(0, path.lastIndexOf("/"));
	return {
		index: 0, letter: null, phase: null, reason: "box-file-missing", line: path,
		detail: `BEAD_BOX_FILE_MISSING ${item.id}: acceptance names ${path}, which is absent at ${rev} and whose parent directory ${parent} is absent too`,
	};
}

export function judgeItem(item: Item, opts?: { admission?: boolean; repo?: string; rev?: string }) {
	const boxes = parseBoxes(item.acceptance).filter(box => box.letter !== "v");
	const baselineBoxes = item.baseline === null ? null : parseBoxes(item.baseline).filter(box => box.letter !== "v");
	const before = new Set(baselineBoxes === null ? [] : baselineBoxes.map(key));
	const refused: Finding[] = [];
	const legacy: Finding[] = [];
	const advisory: Finding[] = [];
	const tree = missingFilesAt(item, item.repo ?? opts?.repo, item.rev ?? opts?.rev ?? "HEAD");
	const treeError = tree !== null && "error" in tree ? tree.error : undefined;
	const missingFiles = tree !== null && "paths" in tree ? tree.paths : [];
	const treeRev = tree !== null && "paths" in tree ? tree.rev : (item.rev ?? opts?.rev ?? "HEAD");
	const declaredPaths = parseDeclaredPaths(item.description ?? "", item.labels ?? []);
	for (const path of missingFiles) refused.push(missingFileFinding(item, path, treeRev));
	for (const box of boxes) {
		const outside = plantOutsidePaths(box, declaredPaths);
		if (outside !== null) (before.has(key(box)) ? legacy : refused).push(outside);
	}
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
	for (const box of boxes) {
		const load = hostLoad(box);
		if (load !== null) (before.has(key(box)) ? legacy : refused).push(load);
	}
	// Ordinary tracker lint owns its own zero-box rules. A requested admission
	// verdict must still report the conveyor's prerequisite when no boxes exist.
	if (boxes.length > 0 || opts?.admission) {
		const covered = [...refused, ...legacy].some(entry => entry.reason !== "host-load" && entry.reason !== "unsourced-expectation");
		const verdict = notAdmissible(item.acceptance, covered);
		const unchanged = baselineBoxes !== null && JSON.stringify(baselineBoxes.map(key).sort()) === JSON.stringify(boxes.map(key).sort());
		if (verdict !== null) {
			if (opts?.admission) (unchanged ? legacy : refused).push(verdict);
			else advisory.push(verdict);
		}
	}
	return { id: item.id, boxes: boxes.length, replayable, refused, legacy, advisory, missingFiles,
		...(treeError === undefined ? {} : { treeError }) };
}

if (import.meta.main) {
	let items: Item[] = [];
	try {
		const doc = JSON.parse(await Bun.stdin.text()) as { items?: unknown };
		if (!Array.isArray(doc.items)) throw new Error("items must be an array");
		items = doc.items.map((raw, n) => {
			const row = raw as Partial<Item>;
			if (typeof row.acceptance !== "string" || (row.baseline !== null && row.baseline !== undefined && typeof row.baseline !== "string")) throw new Error(`item ${n}: acceptance must be a string and baseline a string or null`);
			for (const field of ["description", "repo", "rev"] as const) {
				if (row[field] !== undefined && typeof row[field] !== "string") throw new Error(`item ${n}: ${field} must be a string when present`);
			}
			return { id: String(row.id ?? n), acceptance: row.acceptance, baseline: row.baseline ?? null,
				...(row.description === undefined ? {} : { description: row.description }),
				...(row.labels === undefined ? {} : { labels: row.labels }),
				...(row.repo === undefined ? {} : { repo: row.repo }),
				...(row.rev === undefined ? {} : { rev: row.rev }) };
		});
	} catch (error) {
		process.stderr.write(`box-lint: BOX_LINT_INPUT_INVALID ${(error as Error).message}\n`);
		process.exit(2);
	}
	const admission = process.argv.includes("--admission");
	const argv = process.argv.slice(2);
	const flag = (name: string): string | undefined => {
		for (let at = 0; at < argv.length; at++) {
			if (argv[at] === name) return argv[at + 1];
			if (argv[at]?.startsWith(`${name}=`)) return argv[at]!.slice(name.length + 1);
		}
		return undefined;
	};
	const repo = flag("--repo") ?? process.cwd();
	const rev = flag("--rev") ?? "HEAD";
	process.stdout.write(`${JSON.stringify({ schema: "box-lint/v1", items: items.map(item => judgeItem(item, { admission, repo, rev })) })}\n`);
}
