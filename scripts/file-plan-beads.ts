#!/usr/bin/env bun
/**
 * file-plan-beads.ts — files a plan's beads in the form the tracker, the create guard and the pipeline read
 * (FILERUN1 ompkit-igvyh; the filing contract and description template of the plan's section 7.0).
 *
 *   bun scripts/file-plan-beads.ts --plan PLAN.md --tsv docs/planning/plan-beads.tsv [--repo DIR] [--apply] [--keep]
 *
 * Dry run by default. Per tsv row (`key  id  size  blocked_by`) whose id is empty and whose `plan:KEY` is not already
 * an external ref in the tracker, it cuts the bead from the plan (a `#### KEY: title  [S]` section of section 7.1, or a
 * row of the section 7.2 table), writes the ten column-0 description lines of section 7.0 (GOAL, NATIVE, EXISTING,
 * DECISION, BEST, WHAT, WHY, FIX, Pitfalls, paths) and the section's bullets below them, runs the NATIVE search itself
 * and records its match count, then runs `scripts/bead_lint.py --admission-stdin`, `scripts/box-lint.ts` and
 * `parseDeclaredPaths` (src/bead-pipeline.ts) over every result. One refusal anywhere files nothing.
 *
 * With --apply it files each bead with argv (`br create --description-file D --acceptance-criteria AC --external-ref
 * plan:KEY`), rewrites the `changelog.d/{ID}.md` placeholder to fragmentPathFor(id) with `br update
 * --description-file`, adds the hard `blocked_by` edges with `br dep add BLOCKED BLOCKER` by id (a `soft:` token is
 * left out), and writes the id column of the tsv back after every create, so a killed run resumes by ref.
 * Exit 0 clean, 1 refused or a tracker call failed, 2 usage.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fragmentPathFor, parseDeclaredPaths } from "../src/bead-pipeline.ts";
import { run } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";

const HERE = import.meta.dir;
const PLACEHOLDER = "changelog.d/{ID}.md";
const SEARCH_ROOTS = ["src", "docs", "scripts"];
const STOPWORDS = new Set([
	"the", "and", "for", "with", "from", "that", "this", "into", "when", "only", "each", "every", "not", "its", "are", "has", "have",
	"files", "file", "form", "reads", "read", "src", "docs", "scripts", "test", "tests", "plan", "plans", "bead", "beads",
]);

type Env = Record<string, string>;

export interface PlanBead {
	key: string;
	/** `KEY: heading`, backticks removed. */
	title: string;
	heading: string;
	kind: "section" | "row";
	context: string | null;
	rationale: string | null;
	iface: string | null;
	tests: string | null;
	pathsRaw: string | null;
	/** Acceptance boxes, one `- [ ] [x] ...` line each. */
	boxes: string[];
	/** The section's bullets verbatim, acceptance excluded. */
	bullets: string[];
	rank: number | null;
	/** The DECISION line's reason when the Context's first clause is not it (a section 7.2 row has no Context). */
	because: string | null;
}

export interface TsvRow { key: string; id: string; size: string; blockedBy: string }

const strip = (text: string): string => text.replace(/`/g, "").replace(/\s+/g, " ").trim();
const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

export function firstSentence(text: string): string {
	const m = /^([\s\S]+?[.!?])(?=\s|$)/.exec(text.trim());
	return (m?.[1] ?? text).trim();
}

export function lastSentence(text: string): string {
	const parts = text.trim().split(/(?<=[.!?])\s+(?=[A-Z`(0-9])/);
	return (parts[parts.length - 1] ?? text).trim();
}

/** The first clause of a sentence, backticks removed: up to a semicolon, comma, opening parenthesis or spaced dash, without the closing period. */
export function firstClause(text: string): string {
	return firstSentence(text).replace(/`/g, "").split(/[;,(]|\s[—–]\s/)[0]!.replace(/[.!?]$/, "").trim();
}

function norm(label: string): string {
	return label.toLowerCase().replace(/[.:\s]+$/g, "").trim();
}

interface Bullet { label: string; text: string; raw: string }

function sectionBullets(lines: string[]): Bullet[] {
	const bullets: { label: string; rest: string; raw: string[] }[] = [];
	for (const line of lines) {
		const m = /^- \*\*(.+?)\*\*(.*)$/.exec(line);
		if (m !== null) {
			bullets.push({ label: norm(m[1]!), rest: m[2]!.trim(), raw: [line] });
			continue;
		}
		const last = bullets[bullets.length - 1];
		if (last === undefined) continue;
		if (line.trim() === "") continue;
		last.raw.push(line);
		if (!/^\s+- \[[ xX]\]\s/.test(line)) last.rest = `${last.rest} ${line.trim()}`.trim();
	}
	return bullets.map(b => ({ label: b.label, text: b.rest, raw: b.raw.join("\n") }));
}

function boxesOf(raw: string): string[] {
	const boxes: string[] = [];
	for (const line of raw.split("\n")) {
		if (/^\s*- \[[ xX]\]\s/.test(line)) boxes.push(line.trim().replace(/^- \[[xX]\]/, "- [ ]"));
		else if (boxes.length > 0 && line.trim() !== "" && !/^- \*\*/.test(line)) boxes[boxes.length - 1] += ` ${line.trim()}`;
	}
	return boxes;
}

function parseRanks(text: string): Map<string, number> {
	const ranks = new Map<string, number>();
	for (const line of text.split("\n")) {
		const m = /^\|\s*(\d+)\s*\|\s*`?([A-Z][A-Z0-9]*[0-9][a-z]?)\b/.exec(line);
		if (m !== null && !ranks.has(m[2]!)) ranks.set(m[2]!, Number(m[1]));
	}
	return ranks;
}

const SECTION = /^#### ([A-Z][A-Z0-9]*[0-9][a-z]?): (.+?)(?:\s+\[([A-Z]+)\])?\s*$/;

function splitRow(line: string): string[] {
	const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/);
	return cells.map(cell => cell.replace(/\\\|/g, "|").trim());
}

export function parsePlan(text: string): Map<string, PlanBead> {
	const beads = new Map<string, PlanBead>();
	const ranks = parseRanks(text);
	const lines = text.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const m = SECTION.exec(lines[i]!);
		if (m === null) continue;
		const body: string[] = [];
		for (i++; i < lines.length && !/^#{1,4} /.test(lines[i]!); i++) body.push(lines[i]!);
		i--;
		const key = m[1]!;
		const bullets = sectionBullets(body);
		const get = (label: string): string | null => bullets.find(b => b.label === label)?.text ?? null;
		const acceptance = bullets.find(b => b.label === "acceptance");
		const heading = strip(m[2]!);
		beads.set(key, {
			key, heading, title: `${key}: ${heading}`, kind: "section",
			context: get("context"), rationale: get("rationale"), iface: get("interface"), tests: get("tests"),
			pathsRaw: get("paths"), boxes: acceptance === undefined ? [] : boxesOf(acceptance.raw),
			bullets: bullets.filter(b => b.label !== "acceptance").map(b => b.raw), rank: ranks.get(key) ?? null, because: null,
		});
	}
	// Section 7.2: a table whose header names Bead, Change, paths, Control and Planted.
	let header: string[] | null = null;
	for (const line of lines) {
		if (!line.startsWith("|")) { header = null; continue; }
		const cells = splitRow(line);
		const lower = cells.map(c => c.toLowerCase());
		if (lower.includes("bead") && lower.includes("change") && lower.includes("control") && lower.includes("planted")) { header = lower; continue; }
		if (header === null || /^[-:\s|]+$/.test(line)) continue;
		const col = (name: string): string => cells[header!.indexOf(name)] ?? "";
		const key = strip(col("bead")).split(" ")[0] ?? "";
		if (!/^[A-Z][A-Z0-9]*[0-9][a-z]?$/.test(key) || beads.has(key)) continue;
		const change = col("change");
		const heading = strip(change.split(/;| \(/)[0]!).slice(0, 140);
		const relieves = col("relieves"), sheet = col("sheet"), size = col("size"), paths = col("paths");
		const testFiles = paths.split(/\s+/).filter(p => /^tests\//.test(p)).join(" ");
		const control = /^control:\s*/i.test(col("control")) ? col("control").replace(/^control:\s*/i, "") : col("control");
		const planted = /^planted:\s*/i.test(col("planted")) ? col("planted").replace(/^planted:\s*/i, "") : col("planted");
		beads.set(key, {
			key, heading, title: `${key}: ${heading}`, kind: "row",
			context: change, rationale: `${change} (relieves ${relieves}; plan ${sheet})`, iface: change,
			tests: `unit tests ${testFiles === "" ? "named in paths" : testFiles}; the control and planted boxes in the acceptance are its proof and carry no e2e script (R1-S5)`,
			pathsRaw: paths,
			boxes: [`- [ ] [a] [build] control: ${control}`, `- [ ] [b] [build] planted: ${planted}`],
			bullets: [
				`- **Change.** ${change}`, `- **Relieves.** ${relieves}`, `- **Size.** ${size}`, `- **paths:** ${paths}`, `- **Sheet.** ${sheet}`,
				`- **Blocked-by:** ${col("blocked-by")}`,
				"- **Filed deferred (section 7.2).** Undeferred when the named condition holds; the lead lifts it as an admission decision.",
			],
			rank: ranks.get(key) ?? null, because: `it is a section 7.2 nice-to-have of the plan relieving ${relieves}`,
		});
	}
	return beads;
}

export function parseTsv(text: string): TsvRow[] {
	const lines = text.split("\n").filter(l => l.trim() !== "");
	const head = (lines[0] ?? "").split("\t").map(h => h.trim());
	if (head.join(",") !== "key,id,size,blocked_by") throw new Error(`tsv header must be key<TAB>id<TAB>size<TAB>blocked_by, got ${JSON.stringify(lines[0] ?? "")}`);
	return lines.slice(1).map((line, n) => {
		const f = line.split("\t");
		if (f.length > 4 || f.length < 1 || (f[0] ?? "").trim() === "") throw new Error(`tsv row ${String(n + 2)} is not key<TAB>id<TAB>size<TAB>blocked_by: ${JSON.stringify(line)}`);
		return { key: f[0]!.trim(), id: (f[1] ?? "").trim(), size: (f[2] ?? "").trim(), blockedBy: (f[3] ?? "").trim() };
	});
}

function renderTsv(rows: TsvRow[]): string {
	return `${["key\tid\tsize\tblocked_by", ...rows.map(r => `${r.key}\t${r.id}\t${r.size}\t${r.blockedBy}`)].join("\n")}\n`;
}

const PATH_TOKEN = /^[A-Za-z0-9_@+\-.{}]+(?:\/[A-Za-z0-9_@+\-.{}]+)*\/?$/;

/** The declared paths of a `paths:` value, or why it is not a path list. Prose is never split into words. */
export function readPaths(raw: string): { paths: string[] } | { error: string } {
	const value = raw.replace(/`/g, "").trim().replace(/(?<=[A-Za-z0-9}])\.$/, "");
	if (value === "") return { error: "the paths: value is empty" };
	if (value === "none") return { paths: ["none"] };
	const tokens = value.split(/\s+/);
	for (const t of tokens) {
		if (!PATH_TOKEN.test(t) || !(t.includes("/") || t.includes(".")) || t.split("/").includes("..")) {
			return { error: `the paths: value is prose, not a space-separated list of repo-relative paths (first bad token ${JSON.stringify(t)}): ${JSON.stringify(value.slice(0, 120))}` };
		}
	}
	return { paths: tokens };
}

/** Three distinctive words of the title for the NATIVE search: the longest not-stopword tokens, in title order. */
export function titleKeywords(heading: string): string[] {
	const tokens = heading.replace(/[/.]/g, " ").match(/[A-Za-z0-9][A-Za-z0-9_-]*/g) ?? [];
	const seen = new Set<string>();
	const picked = tokens.map((t, i) => ({ t, i })).filter(({ t }) => t.length >= 4 && !STOPWORDS.has(t.toLowerCase()) && !/^\d+$/.test(t) &&
		(seen.has(t.toLowerCase()) ? false : (seen.add(t.toLowerCase()), true)));
	picked.sort((a, b) => b.t.length - a.t.length || a.i - b.i);
	return picked.slice(0, 3).sort((a, b) => a.i - b.i).map(p => p.t);
}

function oneLine(text: string): string { return text.replace(/\s+/g, " ").trim(); }

/** The ten column-0 lines of section 7.0, then the section's bullets verbatim. Throws a refusal naming the key and the missing field. */
export function buildDescription(bead: PlanBead, nativeCount: number, pathsLine: string): string {
	const need = (value: string | null, what: string): string => {
		if (value === null || value.trim() === "") throw new Error(`${bead.key}: the section has no ${what}`);
		return oneLine(value);
	};
	const context = need(bead.context, "Context bullet");
	const rationale = need(bead.rationale, "Rationale bullet");
	const tests = need(bead.tests, "Tests bullet");
	const sentence = firstSentence(context);
	// A derived line shorter than eight words gets the first sentence of Context appended (LINTGRAMMAR1).
	const fill = (line: string): string => (words(line) < 8 && !line.includes(sentence) ? `${line} (${sentence})` : line);
	const keys = titleKeywords(bead.heading);
	const native = `checked at filing: rg -n '${keys.join("|")}' ${SEARCH_ROOTS.join(" ")} matched ${String(nativeCount)} files`;
	const head = [
		`GOAL: ${fill(rationale)}`,
		`NATIVE: ${native}`,
		`EXISTING: ${fill(sentence)}`,
		`DECISION: ${fill(`BUILD ${bead.heading} because ${bead.because ?? firstClause(context)}`)}`,
		`BEST: ${fill(bead.kind === "row" ? `make the failure impossible, not documented: ${bead.heading}` : lastSentence(rationale))}`,
		`WHAT: ${bead.heading}`,
		`WHY: ${fill(rationale)}`,
		`FIX: ${fill(oneLine(bead.iface ?? context))}`,
		`Pitfalls: ${tests}`,
		`paths: ${pathsLine}`,
	];
	return `${head.join("\n")}\n\n${bead.bullets.join("\n")}\n`;
}

async function sh(argv: string[], env: Env, cwd: string, stdin?: string, deadline = 120) {
	const r = await run(argv, { deadline_s: deadline, cwd, env, ...(stdin === undefined ? {} : { stdin }) });
	const dec = new TextDecoder();
	return { rc: r.rc, out: dec.decode(r.stdout), err: dec.decode(r.stderr) };
}

/** The id in `br create --json` output, or "" when the output is not that. */
function createdId(text: string): string {
	try {
		const doc: unknown = JSON.parse(text);
		if (doc !== null && typeof doc === "object" && "id" in doc && typeof doc.id === "string") return doc.id;
	} catch { /* not JSON: no id */ }
	return "";
}

/** The tracker's plan:KEY external refs, key -> id. */
async function trackerRefs(env: Env, repo: string): Promise<Map<string, string>> {
	const r = await sh(["br", "list", "--json", "--limit", "0", "--status", "all", "--fields", "id,external_ref"], env, repo, undefined, 300);
	if (r.rc !== 0) throw new Error(`br list failed (rc ${String(r.rc)}), so which plan:KEY refs exist is unknown: ${r.err.slice(0, 200)}`);
	let doc: { issues?: { id?: unknown; external_ref?: unknown }[] };
	try { doc = JSON.parse(r.out); } catch { throw new Error("br list --json returned invalid JSON"); }
	const refs = new Map<string, string>();
	for (const row of doc.issues ?? []) {
		const m = typeof row.external_ref === "string" ? /^plan:(.+)$/.exec(row.external_ref) : null;
		if (m !== null && typeof row.id === "string" && !refs.has(m[1]!)) refs.set(m[1]!, row.id);
	}
	return refs;
}

async function nativeMatches(bead: PlanBead, env: Env, repo: string): Promise<number> {
	const roots = SEARCH_ROOTS.filter(d => existsSync(join(repo, d)));
	const pattern = titleKeywords(bead.heading).join("|");
	if (pattern === "" || roots.length === 0) return 0;
	const r = await sh(["rg", "-l", "-e", pattern, "--", ...roots], env, repo);
	if (r.rc === 1) return 0;
	if (r.rc !== 0) throw new Error(`${bead.key}: the NATIVE search \`rg -l -e '${pattern}'\` failed (rc ${String(r.rc)}): ${r.err.slice(0, 200)}`);
	return r.out.split("\n").filter(l => l.trim() !== "").length;
}

const ID_TOKEN = /^[a-z][a-z0-9]*-[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

export interface FileOptions {
	plan: string;
	tsv: string;
	repo: string;
	apply: boolean;
	env: Env;
	keep?: boolean;
	log?: (line: string) => void;
}

export interface FileResult {
	ok: boolean;
	refusals: string[];
	failures: string[];
	created: { key: string; id: string }[];
	mapped: { key: string; id: string }[];
	/** Rows that would be created (dry run) or were. */
	selected: string[];
	descriptions: Record<string, string>;
	acceptance: Record<string, string>;
	edges: { added: number; softSkipped: number; planned: number };
	scratch: string | null;
}

function priorityOf(rank: number | null): number {
	return rank === null ? 2 : rank <= 15 ? 0 : rank <= 45 ? 1 : 2;
}

export async function fileBeads(opts: FileOptions): Promise<FileResult> {
	const log = opts.log ?? ((): void => {});
	const res: FileResult = { ok: false, refusals: [], failures: [], created: [], mapped: [], selected: [], descriptions: {}, acceptance: {}, edges: { added: 0, softSkipped: 0, planned: 0 }, scratch: null };
	const beads = parsePlan(readFileSync(opts.plan, "utf8"));
	const rows = parseTsv(readFileSync(opts.tsv, "utf8"));
	const refs = await trackerRefs(opts.env, opts.repo);
	const seen = new Set<string>();
	for (const row of rows) {
		if (seen.has(row.key)) res.refusals.push(`${row.key}: the tsv lists this key twice`);
		seen.add(row.key);
		if (row.id === "") {
			const known = refs.get(row.key);
			if (known !== undefined) { row.id = known; res.mapped.push({ key: row.key, id: known }); }
		}
	}
	const idOf = new Map(rows.filter(r => r.id !== "").map(r => [r.key, r.id]));
	const todo = rows.filter(r => r.id === "");
	res.selected = todo.map(r => r.key);

	// Edges first: an unreadable blocker refuses the run before anything is filed.
	const edges: { blocked: string; blocker: string }[] = [];
	for (const row of rows) {
		for (const token of row.blockedBy.split(/[\s,]+/).filter(Boolean)) {
			if (token.startsWith("soft:")) { res.edges.softSkipped++; continue; }
			if (!seen.has(token) && !ID_TOKEN.test(token)) res.refusals.push(`${row.key}: blocked_by names ${JSON.stringify(token)}, which is neither a key in the tsv nor a tracker id`);
			else edges.push({ blocked: row.key, blocker: token });
		}
	}

	const work = ownedTmp("file-plan-beads", { autoCleanup: opts.keep !== true });
	res.scratch = work.path;
	try {
		const priority = new Map<string, number>();
		const labels = new Map<string, string[]>();
		const records: Record<string, unknown>[] = [];
		const targets: string[] = [];
		for (const row of todo) {
			const bead = beads.get(row.key);
			if (bead === undefined) { res.refusals.push(`${row.key}: no \`#### ${row.key}:\` section or section 7.2 row in ${opts.plan}`); continue; }
			const problems: string[] = [];
			if (bead.pathsRaw === null) problems.push(`${bead.key}: no readable paths line (the section has no "- **paths:**" bullet)`);
			const read = bead.pathsRaw === null ? null : readPaths(bead.pathsRaw);
			if (read !== null && "error" in read) problems.push(`${bead.key}: ${read.error}`);
			if (bead.boxes.length === 0) problems.push(`${bead.key}: the section has no acceptance boxes (\`- [ ] [a] [build] ...\` lines under **Acceptance:**)`);
			if (read === null || "error" in read || problems.length > 0) { res.refusals.push(...problems); continue; }
			const declared = read.paths;
			let description: string;
			try {
				const count = await nativeMatches(bead, opts.env, opts.repo);
				description = buildDescription(bead, count, declared.join(" "));
			} catch (error) { res.refusals.push(error instanceof Error ? error.message : String(error)); continue; }
			const back = parseDeclaredPaths(description, []);
			if (back.join(" ") !== declared.join(" ")) {
				res.refusals.push(`${bead.key}: parseDeclaredPaths reads ${JSON.stringify(back)} from the description, not the declared ${JSON.stringify(declared)}`);
				continue;
			}
			const acceptance = bead.boxes.join("\n");
			res.descriptions[bead.key] = description;
			res.acceptance[bead.key] = acceptance;
			writeFileSync(join(work.path, `${bead.key}.desc.txt`), description);
			writeFileSync(join(work.path, `${bead.key}.acc.txt`), acceptance);
			priority.set(bead.key, priorityOf(bead.rank));
			labels.set(bead.key, [...new Set(["plan:flywheel", ...(bead.boxes.some(b => /^- \[ \] \[[a-z]\] \[live\]/.test(b)) ? ["lane:manual"] : [])])]);
			records.push({ id: `plan-${bead.key.toLowerCase()}`, title: bead.title, description, acceptance_criteria: acceptance, labels: labels.get(bead.key), status: bead.kind === "row" ? "deferred" : "open", priority: priority.get(bead.key), issue_type: "task", created_at: new Date().toISOString(), dependencies: [] });
			targets.push(`plan-${bead.key.toLowerCase()}`);
		}

		if (records.length > 0) {
			const lint = await sh(["python3", "-I", join(HERE, "bead_lint.py"), "--admission-stdin"], opts.env, opts.repo, JSON.stringify({ records, targets }), 120);
			let verdict: { rows?: { id: string; failures: string[] }[]; error?: string } = {};
			try { verdict = JSON.parse(lint.out); } catch { /* fail closed below */ }
			if (verdict.rows === undefined) res.refusals.push(`bead_lint.py --admission-stdin gave no verdict (rc ${String(lint.rc)}): ${(verdict.error ?? lint.err ?? lint.out).slice(0, 300)}`);
			else for (const row of verdict.rows) if (row.failures.length > 0) res.refusals.push(`${row.id.replace(/^plan-/, "").toUpperCase()}: bead_lint ${row.failures.join(" ; ").slice(0, 400)}`);
			const boxes = await sh([process.execPath, join(HERE, "box-lint.ts")], opts.env, opts.repo, JSON.stringify({ items: records.map(r => ({ id: r.id, acceptance: r.acceptance_criteria, baseline: null })) }), 120);
			let boxVerdict: { items?: { id: string; refused: { detail: string }[] }[] } = {};
			try { boxVerdict = JSON.parse(boxes.out); } catch { /* fail closed below */ }
			if (boxVerdict.items === undefined) res.refusals.push(`box-lint.ts gave no verdict (rc ${String(boxes.rc)}): ${boxes.err.slice(0, 300)}`);
			else for (const item of boxVerdict.items) if (item.refused.length > 0) res.refusals.push(`${String(item.id).replace(/^plan-/, "").toUpperCase()}: box lint refused ${item.refused.map(f => f.detail).join(" ; ").slice(0, 400)}`);
		}
		if (res.refusals.length > 0) return res;

		res.edges.planned = edges.length;
		if (!opts.apply) { res.ok = true; return res; }

		const save = (): void => {
			const fresh = rows.map(r => ({ ...r, id: idOf.get(r.key) ?? r.id }));
			writeFileSync(opts.tsv, renderTsv(fresh));
		};
		const kindOf = (key: string): "section" | "row" => beads.get(key)?.kind ?? "section";
		for (const row of todo) {
			const bead = beads.get(row.key)!;
			const argv = ["br", "create", "--title", bead.title, "--type", "task", "--priority", String(priority.get(row.key)),
				"--description-file", join(work.path, `${row.key}.desc.txt`), "--acceptance-criteria", res.acceptance[row.key]!,
				"--external-ref", `plan:${row.key}`, "--labels", labels.get(row.key)!.join(","), "--json"];
			if (kindOf(row.key) === "row") argv.push("--status", "deferred");
			const made = await sh(argv, opts.env, opts.repo);
			const id = createdId(made.out);
			if (made.rc !== 0 || id === "") { res.failures.push(`${row.key}: br create failed (rc ${String(made.rc)}): ${(made.err || made.out).slice(0, 300)}`); continue; }
			idOf.set(row.key, id);
			res.created.push({ key: row.key, id });
			save();
			log(`filed ${row.key} -> ${id}`);
			const description = res.descriptions[row.key]!;
			if (description.includes(PLACEHOLDER)) {
				const finalText = description.split(PLACEHOLDER).join(fragmentPathFor(id));
				const file = join(work.path, `${row.key}.final.txt`);
				writeFileSync(file, finalText);
				const up = await sh(["br", "update", id, "--description-file", file], opts.env, opts.repo);
				if (up.rc !== 0) res.failures.push(`${row.key}: br update ${id} failed (rc ${String(up.rc)}): ${(up.err || up.out).slice(0, 300)}`);
			}
			if (kindOf(row.key) === "row") {
				const note = await sh(["br", "comments", "add", id, "-m", "Filed deferred (section 7.2): undeferred when the named condition holds; the lead lifts it as an admission decision."], opts.env, opts.repo);
				if (note.rc !== 0) res.failures.push(`${row.key}: deferral comment on ${id} failed (rc ${String(note.rc)}): ${(note.err || note.out).slice(0, 300)}`);
			}
		}
		save();
		for (const e of edges) {
			const blocked = idOf.get(e.blocked);
			const blocker = idOf.get(e.blocker) ?? (seen.has(e.blocker) ? undefined : e.blocker);
			if (blocked === undefined || blocker === undefined) { res.failures.push(`edge ${e.blocked} <- ${e.blocker}: an end has no bead id (its create failed)`); continue; }
			const r = await sh(["br", "dep", "add", blocked, blocker], opts.env, opts.repo);
			if (r.rc === 0) res.edges.added++;
			else res.failures.push(`edge ${blocked} <- ${blocker}: br dep add failed (rc ${String(r.rc)}): ${(r.err || r.out).slice(0, 300)}`);
		}
		res.ok = res.failures.length === 0;
		return res;
	} finally {
		if (opts.keep !== true) work.cleanup();
	}
}

function usage(): never {
	process.stderr.write("usage: bun scripts/file-plan-beads.ts --plan PLAN.md --tsv docs/planning/plan-beads.tsv [--repo DIR] [--apply] [--keep]\n");
	process.exit(2);
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	let plan = "", tsv = "", repo = process.cwd(), apply = false, keep = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i]!;
		if (a === "--plan") plan = args[++i] ?? "";
		else if (a === "--tsv") tsv = args[++i] ?? "";
		else if (a === "--repo") repo = args[++i] ?? "";
		else if (a === "--apply") apply = true;
		else if (a === "--keep") keep = true;
		else usage();
	}
	if (plan === "" || tsv === "" || repo === "") usage();
	mkdirSync(repo, { recursive: true });
	const env: Env = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	const result = await fileBeads({ plan, tsv, repo, apply, env, keep, log: line => console.log(line) });
	for (const line of result.refusals) console.log(`REFUSED ${line}`);
	for (const line of result.failures) console.log(`FAILED ${line}`);
	console.log(`${apply ? "applied" : "dry run"}: ${String(result.selected.length)} to file, ${String(result.mapped.length)} mapped by plan:KEY ref, ${String(result.created.length)} created, edges ${apply ? `added ${String(result.edges.added)}` : `planned ${String(result.edges.planned)}`}, soft left out ${String(result.edges.softSkipped)}${result.scratch !== null && keep ? `, scratch ${result.scratch}` : ""}`);
	process.exit(result.ok ? 0 : 1);
}
