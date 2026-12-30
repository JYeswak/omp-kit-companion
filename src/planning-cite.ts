/**
 * PLANCITE1 (ompkit-31lxl7): BAR row 2 citation resolution.
 *
 * Conservative claim detector for planning documents:
 * - Explicit `FACT:` (or bracketed/bold FACT) marks a load-bearing claim and requires a citation.
 * - Explicit `HYPOTHESIS:`, `OPEN:` or `TARGET:` marks a target statement (no citation required).
 * - An unmarked sentence is load-bearing only when it contains an artifact reference (a
 *   path-shaped token with `/` or a recognized file extension, or a backticked command) AND a
 *   present-tense state predicate (ships, exists, is defined, has, uses, ...). A bare `x.y.z`
 *   version is not an artifact reference. Ordinary plan prose without both stays untouched.
 * - A sentence with a future marker (will/shall/going to/plans to/eventually) and an artifact
 *   reference is a target statement: it must be marked HYPOTHESIS/OPEN/TARGET, never FACT.
 * - A `FACT:` sentence with a future marker fails TARGET_MARKED_FACT.
 *
 * A citation resolves if it is one of:
 * - path:line or path:start-end with an existing regular file and the line range within the
 *   file (pinned by the repository revision); relative paths must be inside the repository root
 *   and committed symlinks are followed, then containment is re-asserted against the real root
 *   and real target; an absolute path resolves only when the named regular file exists;
 * - a commit sha (commit/sha/revision <7-40 hex> or bare 40-hex) resolvable with git when the
 *   root is a git checkout (`<root>/.git`), otherwise a 7-40 hex commit/hash shape;
 * - a tracker id (ompkit-*, br-*, J-YYYY-MM-DD-N, bead:/issue:/br: id, Board/PR #N) or tracker link;
 * - command + output + ISO date, e.g. `` `bun test x` -> 2 pass (2026-12-18) ``;
 * - a sha256/hash digest (64 hex or hash:<16+ hex>).
 *
 * Paths mentioned without a line are checked for existence only (no line-count read); a missing
 * file is an unresolved citation naming that file. Tokens in flag-operand position
 * (`--content payload.json`) and bare version tokens are not file citations. Complete fenced
 * examples in other languages are skipped. In a text work item, path declarations and typed
 * acceptance commands describe targets; their surrounding prose remains subject to the check.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { runSync } from "./kitlib/run.ts";
import { shellTokens } from "./fleet-guard/scratch.ts";
import { commandOf, parseBoxes, unreplayableReason } from "./verify.ts";

export type CitationFindingCode = "CITATION_MISSING" | "CITATION_UNRESOLVED" | "TARGET_MARKED_FACT" | "TARGET_UNMARKED" | "PLAN_CITATION_MALFORMED";
export type CitationFinding = { code: CitationFindingCode; line: number; claim: string; message: string; artifact?: string };
export type PlanCitationReport = {
	status: "PASS" | "FAIL" | "NOT_APPLICABLE";
	findings: CitationFinding[];
	lines_scanned: number;
	load_bearing_claims: number;
	target_statements: number;
	resolved_citations: number;
};
export type CitationCheckOptions = { root?: string };
export type CitationScoreSnapshot = { planText?: string | null; stage?: string; repoPath?: string };
export type CitationScoreTarget = (name: string, fallback: number | boolean) => number | boolean;
export type CitationScorePut = (name: string, value: unknown, target: unknown, status: "PASS" | "FAIL" | "UNKNOWN" | "NOT_APPLICABLE", evidence?: Record<string, unknown>) => void;

export function emptyPlanCitationReport(): PlanCitationReport {
	return { status: "NOT_APPLICABLE", findings: [], lines_scanned: 0, load_bearing_claims: 0, target_statements: 0, resolved_citations: 0 };
}

const PATH_TOKEN_RE = /(?<![\w:./-])(\/?(?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonl|toml|md|mdx|py|rs|go|rb|sh|bash|yml|yaml|c|h|cc|cpp|hpp|java|swift|kt|css|scss|html|sql|lock|txt|cfg|ini|plist))(?![:\w])/g;
const COMMAND_RE = /^(?:omp-kit|bun|git|br|npm|pnpm|yarn|sh|bash|node|python3?|cargo|go|gh|curl|rg)\b/;
const PATH_LINE_RE = /(?<![\w:./-])(\/?(?:[\w.-]+\/)*[\w.-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?(?::\d+)?/g;
const VERSION_RE = /\b\d+\.\d+\.\d+\b/;
const URL_RE = /https?:\/\/[^\s)]+/g;
const FUTURE_RE = /\b(?:will|shall|going to|plans? to|eventually)\b/i;
const PRESENT_PREDICATE_RE = /\b(?:ships?|exists?|is implemented|implemented in|is defined|defined in|lives?|resides?|located|contains?|exports?|imports?|provides?|supports?|has|have|uses?|used by|depends? on|requires?|returns?|accepts?|declares?|defines?|records?|reads?|writes?|parses?|checks?|enforces?|runs?|available|present|currently|today|already|includes?|holds?|owns?|tracks?|adds?|removes?|passes?|fails?|is|are)\b/i;
const TRACKER_ID_RE = /(?:\b(?:bead|tracker|issue|br)\s*[:#]\s*[A-Za-z0-9._-]+|\bompkit-[a-z0-9]{3,}(?:[.-][a-z0-9]+)*\b|\bbr-[a-z0-9]{4,}\b|\bJ-\d{4}-\d{2}-\d{2}-\d+\b|\b(?:Board|PR|issue)\s+#\d+\b)/i;
const TRACKER_URL_RE = /(?:https?:\/\/[^\s)]+\/(?:issues?|pulls?|tickets?|tasks?|beads?)\/[^\s)]+|\b(?:issue|pr):\/\/\S+)/i;
const ISO_DATE_RE = /\b(?:19|20)\d{2}-\d{2}-\d{2}\b/;
const OUTPUT_MARKER_RE = /(?:->|=>|\boutput\b|\bstdout\b|\bexit code \d+\b|\bexit \d+\b|\brc[ =]?-?\d+\b)/i;
const COMMIT_PREFIX_RE = /\b(?:commit|sha|revision)\s*[:#]?\s*`?([0-9a-f]{7,40})`?/i;
const COMMIT_BARE_RE = /(?<![0-9a-f])([0-9a-f]{40})(?![0-9a-f])/i;
const HASH_RE = /(?:\bsha256\s*[:=]?\s*[0-9a-f]{64}\b|\bhash\s*[:=]?\s*[0-9a-f]{16,64}\b|(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f]))/i;
const MARKER_RE = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[\s*(FACT|HYPOTHESIS|HYPOTHESES|OPEN|TARGET)\s*\]|(?:\*\*|\()?(FACT|HYPOTHESIS|HYPOTHESES|OPEN|TARGET)(?:\*\*|\))?\s*[:\-—])\s*/i;

type Marker = "FACT" | "TARGET" | null;
function markerOf(sentence: string): Marker {
	const match = MARKER_RE.exec(sentence);
	if (!match) return null;
	const word = (match[1] ?? match[2] ?? "").toUpperCase();
	return word === "FACT" ? "FACT" : "TARGET";
}
function stripUrls(text: string): string { return text.replace(URL_RE, " "); }
function inlineCodeSpans(text: string): string[] {
	const spans: string[] = [];
	const pattern = /`([^`\n]+)`/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(text)) !== null) if (match[1]) spans.push(match[1].trim());
	return spans;
}
function hasArtifactReference(text: string): boolean {
	for (const span of inlineCodeSpans(text)) {
		const pathLike = /^[\w./-]+$/.test(span) && /(?:\/|\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonl|toml|md|mdx|py|rs|go|rb|sh|yml|yaml))$/.test(span);
		if (COMMAND_RE.test(span) || pathLike) return true;
	}
	const clean = stripUrls(text);
	PATH_TOKEN_RE.lastIndex = 0;
	return PATH_TOKEN_RE.test(clean);
}
function splitSentences(line: string): string[] {
	const sentences: string[] = [];
	let start = 0, inCode = false;
	for (let index = 0; index < line.length; index++) {
		const char = line[index]!;
		if (char === "`") { inCode = !inCode; continue; }
		if (inCode) continue;
		const next = line[index + 1];
		if ((char === "." || char === "!" || char === "?" || char === ";") && (next === undefined || /\s/.test(next))) {
			const sentence = line.slice(start, index + 1).trim();
			if (sentence) sentences.push(sentence);
			start = index + 1;
		}
	}
	const rest = line.slice(start).trim();
	if (rest) sentences.push(rest);
	return sentences;
}
type PathResolution = { ok: boolean; reason?: string };
function resolvePathRange(root: string, pathText: string, start: number, end: number | null): PathResolution {
	const external = isAbsolute(pathText);
	const absolute = external ? resolve(pathText) : resolve(root, pathText);
	if (!external) {
		const rel = relative(root, absolute);
		if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return { ok: false, reason: "path escapes the repository root" };
	}
	let stat;
	try { stat = statSync(absolute); } catch { return { ok: false, reason: "file does not exist" }; }
	if (!stat.isFile()) return { ok: false, reason: "path is not a regular file" };
	if (!external) {
		let realRoot: string;
		try { realRoot = realpathSync(root); } catch { realRoot = root; }
		let realAbsolute: string;
		try { realAbsolute = realpathSync(absolute); } catch { return { ok: false, reason: "file does not exist" }; }
		const realRel = relative(realRoot, realAbsolute);
		if (!realRel || realRel === ".." || realRel.startsWith(".." + sep) || isAbsolute(realRel)) return { ok: false, reason: "path escapes the repository root" };
	}
	if (end === null && start === 1) return { ok: true };
	let text: string;
	try { text = readFileSync(absolute, "utf8"); } catch { return { ok: false, reason: "file is unreadable" }; }
	const count = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
	const last = end ?? start;
	if (start < 1 || last < start || last > count) return { ok: false, reason: "line range " + start + (end === null ? "" : "-" + end) + " is outside the file (" + count + " lines)" };
	return { ok: true };
}
type GitCache = { repo: boolean | null; commits: Map<string, boolean> };
function isGitRoot(root: string): boolean {
	if (root === "") return false;
	try { lstatSync(resolve(root, ".git")); return true; } catch { return false; }
}
function commitResolves(root: string, sha: string, cache: GitCache): boolean {
	if (cache.repo === null) cache.repo = isGitRoot(root);
	if (!/^[0-9a-f]{7,40}$/i.test(sha)) return false;
	if (!cache.repo) return true;
	const key = sha.toLowerCase();
	const cached = cache.commits.get(key);
	if (cached !== undefined) return cached;
	const result = runSync(["git", "-C", root, "rev-parse", "--verify", "--quiet", sha + "^{commit}"], { deadline_s: 5, max_output_bytes: 65536 });
	const ok = result.rc === 0 && !result.timed_out && !result.truncated;
	cache.commits.set(key, ok);
	return ok;
}
function checkSentence(sentence: string, lineNumber: number, root: string, gitCache: GitCache, report: PlanCitationReport): void {
	const marker = markerOf(sentence);
	const future = FUTURE_RE.test(sentence);
	const artifact = hasArtifactReference(sentence);
	if (marker === "TARGET") {
		report.target_statements++;
		return;
	}
	if (marker === "FACT" && future) {
		report.target_statements++;
		report.findings.push({ code: "TARGET_MARKED_FACT", line: lineNumber, claim: sentence,
			message: "target statement is marked FACT; mark planned outcomes HYPOTHESIS or OPEN: " + sentence });
		return;
	}
	if (marker !== "FACT") {
		if (future && artifact) {
			report.target_statements++;
			report.findings.push({ code: "TARGET_UNMARKED", line: lineNumber, claim: sentence,
				message: "target statement about an artifact must be marked HYPOTHESIS or OPEN: " + sentence });
			return;
		}
		if (!artifact || !PRESENT_PREDICATE_RE.test(sentence)) return;
	}
	report.load_bearing_claims++;
	const clean = stripUrls(sentence);
	const pathLineMatches: Array<{ path: string; start: number; end: number | null }> = [];
	PATH_LINE_RE.lastIndex = 0;
	for (let match = PATH_LINE_RE.exec(clean); match !== null; match = PATH_LINE_RE.exec(clean)) {
		if (!match[1] || !match[2]) continue;
		const start = Number(match[2]);
		const end = match[3] === undefined ? null : Number(match[3]);
		pathLineMatches.push({ path: match[1], start, end });
	}
	const pathLinePaths = new Set(pathLineMatches.map((item) => item.path));
	const citedPaths = new Set<string>();
	const unresolvedPaths = new Set<string>();
	let resolvedCount = 0;
	for (const item of pathLineMatches) {
		const resolution = resolvePathRange(root, item.path, item.start, item.end);
		if (resolution.ok) {
			if (!citedPaths.has(item.path)) { citedPaths.add(item.path); resolvedCount++; }
		} else {
			unresolvedPaths.add(item.path);
			report.findings.push({ code: "CITATION_UNRESOLVED", line: lineNumber, claim: sentence, artifact: item.path,
				message: "citation " + item.path + ":" + item.start + (item.end === null ? "" : "-" + item.end) + " is unresolved: " + (resolution.reason ?? "invalid") + "; claim: " + sentence });
		}
	}
	const flagOperands = new Set<string>();
	const flagPattern = /--[\w-]+(?:\s+|=)`?([^\s`]+)`?/g;
	for (let match = flagPattern.exec(clean); match !== null; match = flagPattern.exec(clean)) {
		const operand = match[1]?.replace(/^[<"']+|[>"',.;)]+$/g, "");
		if (operand) flagOperands.add(operand);
	}
	PATH_TOKEN_RE.lastIndex = 0;
	for (let match = PATH_TOKEN_RE.exec(clean); match !== null; match = PATH_TOKEN_RE.exec(clean)) {
		const pathText = match[1];
		if (!pathText || pathLinePaths.has(pathText) || citedPaths.has(pathText) || unresolvedPaths.has(pathText)) continue;
		if (flagOperands.has(pathText) || VERSION_RE.test(pathText)) continue;
		const existence = resolvePathRange(root, pathText, 1, null);
		if (existence.ok) {
			if (isAbsolute(pathText) && !citedPaths.has(pathText)) { citedPaths.add(pathText); resolvedCount++; }
			continue;
		}
		unresolvedPaths.add(pathText);
		report.findings.push({ code: "CITATION_UNRESOLVED", line: lineNumber, claim: sentence, artifact: pathText,
			message: "referenced file " + pathText + " is unresolved: " + (existence.reason ?? "missing") + "; claim: " + sentence });
	}
	const commitMatch = COMMIT_PREFIX_RE.exec(sentence) ?? COMMIT_BARE_RE.exec(clean);
	if (commitMatch?.[1]) {
		if (commitResolves(root, commitMatch[1], gitCache)) resolvedCount++;
		else {
			unresolvedPaths.add("commit:" + commitMatch[1]);
			report.findings.push({ code: "CITATION_UNRESOLVED", line: lineNumber, claim: sentence, artifact: commitMatch[1],
				message: "commit citation " + commitMatch[1] + " is unresolved in " + root + "; claim: " + sentence });
		}
	}
	if (TRACKER_ID_RE.test(sentence) || TRACKER_URL_RE.test(sentence)) resolvedCount++;
	if (HASH_RE.test(sentence)) resolvedCount++;
	if (ISO_DATE_RE.test(sentence) && OUTPUT_MARKER_RE.test(sentence) && inlineCodeSpans(sentence).some((span) => COMMAND_RE.test(span) || span.includes(" "))) resolvedCount++;
	report.resolved_citations += resolvedCount;
	if (resolvedCount === 0 && unresolvedPaths.size === 0) {
		report.findings.push({ code: "CITATION_MISSING", line: lineNumber, claim: sentence,
			message: "load-bearing claim has no resolvable citation (path:line, commit, tracker id, command+output+date, or hash): " + sentence });
	}
}
// The converter owns full item validation. Citation checking also runs on draft items;
// require a work-item heading and a complete text fence before interpreting any fields.
const ITEM_HEADING_RE = /^###[ \t]+[a-z0-9][a-z0-9-]*(?<!-)[ \t]+\S/;
const FENCE_LANGUAGE_RE = /^```([^`\s]*)$/;
const ITEM_FIELD_RE = /^(type|priority|labels|depends-on|relates|remove-depends-on|existing|parent|discovered-from|WHAT|WHY|ACCEPTANCE|NO-CLAIM|OUTPUT|INPUT|ORACLE|paths|plant-parent):/;
const DECLARED_PATH_TOKEN_RE = /^[\w@+{}.-]+(?:\/[\w@+{}.-]+)*\/?$/;
const PLANT_PARENT_VALUE_RE = /^\S+[ \t]+[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:[ \t]+\[[^\]]*\])?$/;
const BOX_RC_RE = /^->[ \t]+rc[ \t]+[0-9]+$/;

function isDeclaredPathToken(token: string): boolean {
	// A bare word or a word followed only by a sentence-ending period is not a path.
	return DECLARED_PATH_TOKEN_RE.test(token)
		&& (token.includes("/") || (token.includes(".") && !token.endsWith(".")));
}

function repeatsExpectedOperand(words: string, command: string): boolean {
	// A subjectless check like “exists at new.test.ts” can restate the command's
	// expected operand. A claim with its own subject or an explicit FACT is prose.
	const predicate = PRESENT_PREDICATE_RE.exec(words);
	if (predicate?.index !== 0) return false;
	const operand = words.slice(predicate[0].length).trimStart().replace(/^(?:at|in)[ \t]+/, "");
	return /^[^\s`]+$/.test(operand) && hasArtifactReference(operand)
		&& shellTokens(command).some((token) => token.text.replace(/^\.\//, "") === operand.replace(/^\.\//, ""));
}

function boxCitationProse(line: string, acceptance: boolean, report: PlanCitationReport): string {
	if (!line.startsWith("- [")) return line;
	const [box] = parseBoxes(line);
	if (!box) return line;
	const body = box.body.replace(/^(?:control|planted)[ \t]*:[ \t]*/i, "");
	const fallback = markerOf(body) === null ? line : body;
	if (!acceptance || box.checked || box.letter === null || box.letter === "v" || box.phase === null) return fallback;
	const command = commandOf(body);
	const start = body.indexOf("`");
	if (!command?.trim() || start <= 0) return fallback;
	const outcome = body.slice(start + command.length + 2).trimStart();
	if (!BOX_RC_RE.test(outcome) || unreplayableReason(box) !== null) return fallback;
	const words = body.slice(0, start).trimEnd();
	report.target_statements++;
	return repeatsExpectedOperand(words, command) ? "" : words;
}

export function checkPlanCitations(planText: unknown, options: CitationCheckOptions = {}): PlanCitationReport {
	const report = emptyPlanCitationReport();
	try {
		if (typeof planText !== "string") return report;
		report.status = "PASS";
		if (!planText.trim()) return report;
		const root = resolve(options.root ?? process.cwd());
		const gitCache: GitCache = { repo: null, commits: new Map() };
		let fenceEnd = -1;
		let skipFence = false;
		let workItem = false;
		let acceptance = false;
		const lines = planText.split(/\r?\n/);
		for (let index = 0; index < lines.length; index++) {
			const line = lines[index]!.trim();
			report.lines_scanned++;
			if (index === fenceEnd) continue;
			if (index > fenceEnd && line.startsWith("```")) {
				const language = FENCE_LANGUAGE_RE.exec(line)?.[1]?.toLowerCase();
				let complete = language !== undefined;
				fenceEnd = index + 1;
				for (; fenceEnd < lines.length; fenceEnd++) {
					const boundary = lines[fenceEnd]!.trim();
					if (boundary === "```") break;
					if (boundary.startsWith("```")) complete = false;
				}
				complete &&= fenceEnd < lines.length;
				skipFence = complete && language !== "" && language !== "text" && language !== "markdown" && language !== "md";
				workItem = complete && line === "```text" && ITEM_HEADING_RE.test(lines[index + 1]!.trim());
				acceptance = false;
				continue;
			}
			if ((index < fenceEnd && skipFence) || !line) continue;
			if (/^\s*Planning-Review\s*:/i.test(line)) continue;
			if (/^\s*(?:<!--|\||-{3,}\s*$)/.test(line)) continue;
			let prose = line;
			if (index < fenceEnd && workItem) {
				const field = ITEM_FIELD_RE.exec(line);
				if (field) {
					const key = field[1];
					prose = line.slice(field[0].length).trimStart();
					const declaration = key === "paths"
						? prose.split(/\s+/).every(isDeclaredPathToken)
						: key === "plant-parent" && PLANT_PARENT_VALUE_RE.test(prose);
					if (declaration) {
						report.target_statements++;
						for (const sentence of splitSentences(prose)) {
							if (markerOf(sentence) === "FACT") checkSentence(sentence, index + 1, root, gitCache, report);
						}
						continue;
					}
					acceptance = key === "ACCEPTANCE";
				}
			}
			prose = boxCitationProse(prose, index < fenceEnd && workItem && acceptance, report);
			for (const sentence of splitSentences(prose)) checkSentence(sentence, index + 1, root, gitCache, report);
		}
		if (report.findings.length) report.status = "FAIL";
		return report;
	} catch (error) {
		report.status = "FAIL";
		report.findings.push({ code: "PLAN_CITATION_MALFORMED", line: 0, claim: "",
			message: "plan citation check could not parse the document: " + (error instanceof Error ? error.message : String(error)) });
		return report;
	}
}
export function scoreClaimCitations(snapshot: CitationScoreSnapshot, target: CitationScoreTarget, put: CitationScorePut): void {
	if (snapshot.planText === undefined) return;
	const metricTarget = target("claim_citations", true);
	if (snapshot.stage?.toLowerCase() === "build") {
		put("claim_citations", null, metricTarget, "NOT_APPLICABLE", { stage: "build" });
		return;
	}
	if (snapshot.planText === null) {
		put("claim_citations", null, metricTarget, "UNKNOWN", { reason: "plan text unavailable" });
		return;
	}
	const root = snapshot.repoPath && snapshot.repoPath.trim() ? snapshot.repoPath : process.cwd();
	const report = checkPlanCitations(snapshot.planText, { root });
	const status = report.status === "FAIL" ? "FAIL" : "PASS";
	put("claim_citations", {
		findings: report.findings.length,
		load_bearing_claims: report.load_bearing_claims,
		target_statements: report.target_statements,
		resolved_citations: report.resolved_citations,
	}, metricTarget, status, { root, lines_scanned: report.lines_scanned, findings: report.findings });
}
