// ship-doc.test.ts: the gate for docs/ship.md (ompkit-ytzx5, DOCSHIP1).
//
// The doc is one walk from idea to used. Its fences carry markers (verified,
// walk, file, planned); this file parses them and refuses a doc a reader could
// not follow: a verified block that fails in an isolated HOME, a planned block
// whose command already exists or whose bead is not a row of the plan, a file
// block with no path, a br line the kit's own guard would refuse, a step with
// no "Who runs this" line, provenance a reader outside the kit cannot open.
//
// Seams: SHIP_DOC (the doc, default docs/ship.md) and SHIP_AGENTS (the
// AGENTS.md text, default AGENTS.md) let tests/scripts/ship-doc-plant.sh point
// the same checks at a planted copy. The walk itself is DOCWALK1's.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = resolve(import.meta.dir, "../..");
const DOC_PATH = resolve(ROOT, process.env.SHIP_DOC ?? "docs/ship.md");
const AGENTS_PATH = resolve(ROOT, process.env.SHIP_AGENTS ?? "AGENTS.md");
const TSV_PATH = join(ROOT, "docs/planning/plan-beads.tsv");
const LABEL = "docs/ship.md";

// ---------------------------------------------------------------- fences ----

type Kind = "verified" | "walk" | "planned" | "file" | "sample" | "unmarked";

interface Block {
	kind: Kind;
	lang: string;
	attrs: Record<string, string>;
	extraTokens: string[];
	line: number; // 1-based line of the opening fence
	fence: number; // backticks in the opening fence
	body: string;
	bodyLine: number;
}

const MARKERS = new Set(["verified", "walk", "planned", "file"]);

function parseInfo(info: string): { lang: string; marker: string | null; attrs: Record<string, string>; extra: string[] } {
	const attrs: Record<string, string> = {};
	const extra: string[] = [];
	let lang = "";
	let marker: string | null = null;
	const re = /([A-Za-z_]+)=("[^"]*"|'[^']*'|\S+)|(\S+)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(info)) !== null) {
		if (m[1] !== undefined) {
			const raw = m[2] ?? "";
			attrs[m[1]] = /^(".*"|'.*')$/s.test(raw) ? raw.slice(1, -1) : raw;
		} else {
			const word = m[3] ?? "";
			if (lang === "") lang = word;
			else if (marker === null && MARKERS.has(word)) marker = word;
			else extra.push(word);
		}
	}
	return { lang, marker, attrs, extra };
}

/** CommonMark fences: an opening run of 3+ backticks, closed by a run at least as long. */
function parseBlocks(md: string): { blocks: Block[]; errors: string[] } {
	const lines = md.split("\n");
	const blocks: Block[] = [];
	const errors: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const open = /^(`{3,})([^`]*)$/.exec(lines[i] ?? "");
		if (!open) continue;
		const fence = (open[1] ?? "").length;
		let end = -1;
		for (let j = i + 1; j < lines.length; j++) {
			const close = /^(`{3,})\s*$/.exec(lines[j] ?? "");
			if (close && (close[1] ?? "").length >= fence) { end = j; break; }
		}
		if (end < 0) {
			errors.push(`${LABEL}:${i + 1}: fence of ${fence} backticks is never closed (a file block whose content holds a fence needs a longer outer fence)`);
			break;
		}
		const info = parseInfo(open[2] ?? "");
		let kind: Kind;
		if (info.marker === "file") kind = "file";
		else if (info.marker === "verified" || info.marker === "walk" || info.marker === "planned") kind = info.marker;
		else if (info.lang === "sh") kind = "unmarked";
		else kind = "sample";
		blocks.push({
			kind, lang: info.lang, attrs: info.attrs, extraTokens: info.extra,
			line: i + 1, fence, body: lines.slice(i + 1, end).join("\n"), bodyLine: i + 2,
		});
		i = end;
	}
	return { blocks, errors };
}

// ----------------------------------------------------------------- shell ----

interface Part { q: "s" | "d" | "b"; text: string }
interface Word { parts: Part[]; text: string }
interface Cmd { words: Word[]; pos: number }

/** Just enough shell to find simple commands: quotes, $( ), operators, comments. */
function parseShell(src: string): Cmd[] {
	const out: Cmd[] = [];
	let i = 0;
	function list(stopAtParen: boolean): void {
		let words: Word[] = [];
		let parts: Part[] = [];
		let wordStart = -1;
		let cmdPos = -1;
		const addPart = (q: Part["q"], text: string): void => {
			if (wordStart < 0) wordStart = i;
			const last = parts[parts.length - 1];
			if (q === "b" && last?.q === "b") last.text += text;
			else parts.push({ q, text });
		};
		const endWord = (): void => {
			if (parts.length > 0) {
				if (words.length === 0) cmdPos = wordStart;
				words.push({ parts, text: parts.map(p => p.text).join("") });
			}
			parts = [];
			wordStart = -1;
		};
		const endCmd = (): void => {
			endWord();
			if (words.length > 0) out.push({ words, pos: cmdPos });
			words = [];
		};
		while (i < src.length) {
			const c = src[i] ?? "";
			if (c === "'") {
				const close = src.indexOf("'", i + 1);
				const stop = close < 0 ? src.length : close;
				const start = i;
				const text = src.slice(i + 1, stop);
				i = stop + 1;
				if (wordStart < 0) wordStart = start;
				parts.push({ q: "s", text });
			} else if (c === '"') {
				if (wordStart < 0) wordStart = i;
				i++;
				let text = "";
				while (i < src.length && src[i] !== '"') {
					if (src[i] === "\\") { text += src.slice(i, i + 2); i += 2; continue; }
					if (src[i] === "$" && src[i + 1] === "(") {
						const from = i;
						i += 2;
						list(true);
						text += src.slice(from, i);
						continue;
					}
					text += src[i];
					i++;
				}
				i++;
				parts.push({ q: "d", text });
			} else if (c === "\\") {
				if (src[i + 1] === "\n") { i += 2; continue; }
				addPart("b", src.slice(i, i + 2));
				i += 2;
			} else if (c === "$" && src[i + 1] === "(") {
				const from = i;
				i += 2;
				list(true);
				addPart("b", src.slice(from, i));
			} else if (c === "#" && parts.length === 0) {
				while (i < src.length && src[i] !== "\n") i++;
			} else if (c === " " || c === "\t") {
				endWord();
				i++;
			} else if (c === "&" && src[i - 1] === ">") {
				addPart("b", c);
				i++;
			} else if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(") {
				endCmd();
				i++;
			} else if (c === ")") {
				endCmd();
				i++;
				if (stopAtParen) return;
			} else {
				addPart("b", c);
				i++;
			}
		}
		endCmd();
	}
	list(false);
	return out.sort((a, b) => a.pos - b.pos);
}

/** The command's words with leading assignments and a group brace removed. */
function head(cmd: Cmd): Word[] {
	let k = 0;
	while (k < cmd.words.length) {
		const w = cmd.words[k];
		if (!w) break;
		const first = w.parts[0];
		if (first?.q === "b" && /^[A-Za-z_]\w*=/.test(first.text)) { k++; continue; }
		if (w.text === "{" || w.text === "!") { k++; continue; }
		break;
	}
	return cmd.words.slice(k);
}

const isLiteral = (w: Word): boolean => w.parts.length > 0 && w.parts.every(p => p.q === "s");

// ------------------------------------------------------------ capabilities ----

interface CapFlag { name: string; description?: string }
interface CapCmd { name: string; flags?: CapFlag[]; subcommands?: CapCmd[] }
interface Caps { commands: CapCmd[]; global_flags: CapFlag[] }

function kitCommandWords(body: string): string[] | null {
	for (const cmd of parseShell(body)) {
		const words = head(cmd);
		if (words[0]?.text === "omp-kit") return words.slice(1).map(w => w.text);
	}
	return null;
}

/** Does the first omp-kit command of a block already exist in `capabilities --json`? */
function resolvesNow(body: string, caps: Caps): { resolved: boolean; why: string } {
	const words = kitCommandWords(body);
	if (!words) return { resolved: false, why: "no omp-kit command in the block" };
	let k = 0;
	const path: string[] = [];
	while (k < words.length && !(words[k] ?? "").startsWith("-")) { path.push(words[k] ?? ""); k++; }
	const flagWords = words.slice(k).filter(w => w.startsWith("--")).map(w => w.split("=")[0] ?? w);
	const cmd = caps.commands.find(c => c.name === path[0]);
	if (!cmd) return { resolved: false, why: `unknown command "${path[0] ?? ""}"` };
	let sub: CapCmd | undefined;
	if ((cmd.subcommands ?? []).length > 0) {
		sub = cmd.subcommands?.find(s => s.name === path[1]);
		if (!sub) return { resolved: false, why: `unknown subcommand "${cmd.name} ${path[1] ?? ""}"` };
	}
	const known = new Map<string, CapFlag>();
	for (const f of [...caps.global_flags, ...(cmd.flags ?? []), ...(sub?.flags ?? [])]) known.set(f.name, f);
	for (const flag of flagWords) {
		if (!known.has(flag)) return { resolved: false, why: `unknown flag ${flag}` };
	}
	for (const flag of flagWords) {
		const refusal = /refused with ((?:--[\w-]+[\s/,]*(?:or\s+)?)+)/.exec(known.get(flag)?.description ?? "");
		for (const other of refusal?.[1]?.match(/--[\w-]+/g) ?? []) {
			if (flagWords.includes(other)) return { resolved: false, why: `${flag} is refused with ${other}` };
		}
	}
	return { resolved: true, why: "command and every flag resolve" };
}

// ------------------------------------------------------------- block lint ----

interface Ctx { tsvKeys: Set<string>; caps: Caps }

const SPEC: Record<string, { required: string[]; optional: string[] }> = {
	verified: { required: ["rc"], optional: ["contains", "contains_err"] },
	walk: { required: ["step", "mode", "rc"], optional: ["contains", "lane"] },
	file: { required: ["path"], optional: [] },
	planned: { required: ["bead"], optional: [] },
};
const MODES = new Set(["any", "ovnfs", "shared"]);
const STEP_RE = /^([0-9]+)([a-z]?)$/;

function stepOrder(step: string): [number, number] | null {
	const m = STEP_RE.exec(step);
	return m ? [Number(m[1]), m[2] ? (m[2].charCodeAt(0) - 96) : 0] : null;
}

const VARS = ["REPO", "SEAT", "DIR", "CAP", "BEAD", "WORK", "CK", "LEDGERS", "DB", "SHA", "LEAD", "VERIFIER", "SESSION", "FAMILY", "CHILD"];

function pathPattern(path: string): RegExp | null {
	const m = /^\$([A-Z]+)\/(.+)$/.exec(path);
	if (!m) return null;
	const rest = (m[2] ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?:\\$${m[1]}|\\$\\{${m[1]}\\}|<${m[1]}>)/${rest}(?![\\w.-])`);
}

function lintBlocks(blocks: Block[], ctx: Ctx): string[] {
	const found: string[] = [];
	let previous: [number, number] | null = null;
	let previousStep = "";
	const seen = new Set<string>();
	for (const b of blocks) {
		const at = `${LABEL}:${b.line}: ${b.kind} block`;
		if (b.kind === "unmarked") { found.push(`${at}: an sh block with no marker; nobody runs it (use verified, walk or planned, or fence it as text)`); continue; }
		if (b.kind === "sample") continue;
		const spec = SPEC[b.kind];
		if (!spec) continue;
		for (const word of b.extraTokens) found.push(`${at}: unexpected token "${word}" in the fence line`);
		for (const key of Object.keys(b.attrs)) {
			if (!spec.required.includes(key) && !spec.optional.includes(key)) found.push(`${at}: unknown key "${key}" (allowed: ${[...spec.required, ...spec.optional].join(", ")})`);
		}
		if (b.kind === "file") {
			if (!b.attrs.path) found.push(`${at}: file block has no path`);
		} else {
			for (const key of spec.required) if (!b.attrs[key]) found.push(`${at}: missing ${key}=`);
		}
		if (b.attrs.rc !== undefined && !/^\d+$/.test(b.attrs.rc)) found.push(`${at}: rc=${b.attrs.rc} is not an integer`);
		if (b.body.trim() === "" && b.kind !== "file") found.push(`${at}: empty body`);
		if (b.kind === "verified" && b.attrs.contains === undefined && b.attrs.contains_err === undefined) {
			found.push(`${at}: verified block needs contains= or contains_err=`);
		}
		if (b.kind === "walk") {
			const step = b.attrs.step ?? "";
			const order = stepOrder(step);
			if (!order) found.push(`${at}: step=${step} does not match ^[0-9]+[a-z]?$`);
			else {
				if (seen.has(step)) found.push(`${at}: step=${step} repeats an earlier walk step`);
				else if (previous && (order[0] < previous[0] || (order[0] === previous[0] && order[1] <= previous[1]))) {
					found.push(`${at}: step=${step} is out of order after step=${previousStep}`);
				}
				seen.add(step);
				previous = order;
				previousStep = step;
			}
			const mode = b.attrs.mode ?? "";
			if (mode !== "" && !MODES.has(mode)) found.push(`${at}: mode=${mode} is not one of any, ovnfs, shared`);
			if (b.attrs.lane !== undefined && b.attrs.lane !== "conveyor") found.push(`${at}: lane=${b.attrs.lane} is not conveyor`);
			if (b.attrs.lane === "conveyor" && mode !== "ovnfs") found.push(`${at}: lane=conveyor is only valid with mode=ovnfs`);
		}
		if (b.kind === "planned") {
			const key = b.attrs.bead ?? "";
			if (key !== "" && !ctx.tsvKeys.has(key)) found.push(`${at}: bead=${key} is not a row of docs/planning/plan-beads.tsv`);
			const r = resolvesNow(b.body, ctx.caps);
			if (r.resolved) found.push(`${at}: bead=${key} already resolves in capabilities --json (${r.why}); convert this block to walk or verified`);
		}
	}
	// a file block must come before the first walk block that reads its path
	for (const b of blocks) {
		if (b.kind !== "file" || !b.attrs.path) continue;
		const re = pathPattern(b.attrs.path);
		if (!re) continue;
		for (const w of blocks) {
			if (w.kind === "walk" && re.test(w.body) && w.line < b.line) {
				found.push(`${LABEL}:${b.line}: file block ${b.attrs.path} comes after the walk block at line ${w.line} that reads it`);
				break;
			}
		}
	}
	return found;
}

// ------------------------------------------------------------- walk lint ----

const LINT_READ = ["--title", "--description", "--description-file", "--design", "--acceptance-criteria", "--notes", "--actor", "--status", "-l", "--deps"];

/** The value word of an inline --db=VALUE, with its quoting kept. */
function dbInline(w: Word): Word {
	const rest = w.parts.slice(1);
	return { parts: rest, text: rest.map(p => p.text).join("") };
}

interface BrCall { words: Word[]; sub: string; db: Word | null; pos: number }

function brCall(cmd: Cmd): BrCall | null {
	const words = head(cmd);
	if (words[0]?.text !== "br") return null;
	let db: Word | null = null;
	let k = 1;
	let sub = "";
	for (; k < words.length; k++) {
		const w = words[k];
		if (!w) break;
		if (w.text === "--actor" || w.text === "--db") {
			if (w.text === "--db") db = words[k + 1] ?? null;
			k++;
			continue;
		}
		if (w.text.startsWith("--db=")) { db = dbInline(w); continue; }
		if (w.text.startsWith("-")) continue;
		sub = w.text;
		break;
	}
	for (; k < words.length; k++) {
		const w = words[k];
		if (w?.text === "--db") db = words[k + 1] ?? null;
		else if (w?.text.startsWith("--db=")) db = dbInline(w);
	}
	return { words, sub, db, pos: cmd.pos };
}

function lintWalkShell(blocks: Block[]): string[] {
	const found: string[] = [];
	for (const b of blocks) {
		if (b.kind !== "walk") continue;
		const cmds = parseShell(b.body);
		const cds = cmds.filter(c => head(c)[0]?.text === "cd").map(c => c.pos);
		const afterCd = (pos: number): boolean => cds.some(p => p < pos);
		const where = (c: Cmd): string => `${LABEL}:${b.bodyLine + (b.body.slice(0, c.pos).match(/\n/g)?.length ?? 0)}`;
		for (const cmd of cmds) {
			const words = head(cmd);
			const br = brCall(cmd);
			if (br) {
				const literalDb = br.db !== null && isLiteral(br.db);
				if (!literalDb && !afterCd(cmd.pos)) {
					found.push(`${where(cmd)}: walk step=${b.attrs.step}: br ${br.sub} has no cd before it in its block and no literal --db (a bash call starts in the session directory, where br finds the home tracker)`);
				}
				if (br.sub === "create" || br.sub === "update") {
					for (let k = 1; k < br.words.length; k++) {
						const w = br.words[k];
						if (!w) continue;
						for (const flag of LINT_READ) {
							let value: Word | null = null;
							if (w.text === flag) value = br.words[k + 1] ?? null;
							else if (w.text.startsWith(`${flag}=`)) {
								const rest = w.parts.slice(1);
								value = { parts: rest, text: rest.map(p => p.text).join("") };
								if (w.parts[0]?.q === "b" && w.parts[0].text === `${flag}=` && rest.length > 0) { /* checked below */ } else value = null;
							}
							if (value === null) { if (w.text === flag || w.text.startsWith(`${flag}=`)) found.push(`${where(cmd)}: walk step=${b.attrs.step}: br ${br.sub} ${flag} has no literal value`); continue; }
							if (!isLiteral(value)) {
								found.push(`${where(cmd)}: walk step=${b.attrs.step}: br ${br.sub} ${flag} value ${JSON.stringify(value.text)} is not a single-quoted literal or '<NAME>' placeholder (the kit's guard refuses it: BEAD_LINT_UNEVALUABLE)`);
							}
						}
					}
				}
				continue;
			}
			if (words[0]?.text !== "omp-kit") continue;
			const rest = words.slice(1).map(w => w.text);
			const sub = rest[0] ?? "";
			const hasProject = rest.some(w => w === "--repo" || w === "--project" || w.startsWith("--repo=") || w.startsWith("--project="));
			const needsCd = (sub === "land" && rest.includes("--paths")) || sub === "reserve" || sub === "release";
			if (needsCd && !afterCd(cmd.pos)) {
				found.push(`${where(cmd)}: walk step=${b.attrs.step}: omp-kit ${sub} has no cd "$REPO" before it in its block (it acts on the directory you stand in)`);
			}
			const needsProject = sub === "intake"
				|| (sub === "preflight" && ["claim", "in-review", "close"].includes(rest[1] ?? ""))
				|| (sub === "doctor" && rest.join(" ").includes("--scope beads"));
			if (needsProject && !hasProject && !afterCd(cmd.pos)) {
				found.push(`${where(cmd)}: walk step=${b.attrs.step}: omp-kit ${sub} names no project (--repo or --project) and follows no cd in its block`);
			}
		}
	}
	return found;
}

/** "Done looks like" lines, "Doctor:" lines and repair-table rows that name a project-bound command. */
function lintProseProject(md: string, blocks: Block[]): string[] {
	const found: string[] = [];
	const lines = md.split("\n");
	const fenced = new Set<number>();
	for (const b of blocks) for (let n = b.line; n <= b.bodyLine + b.body.split("\n").length; n++) fenced.add(n);
	let inRepair = false;
	for (let n = 1; n <= lines.length; n++) {
		const line = lines[n - 1] ?? "";
		if (/^## /.test(line)) inRepair = /^## Repair table/.test(line);
		if (fenced.has(n)) continue;
		if (!(inRepair && line.startsWith("|")) && !/Done looks like|^Doctor:/.test(line)) continue;
		for (const span of line.matchAll(/`+([^`]+)`+/g)) {
			const text = span[1] ?? "";
			const bound = /\bomp-kit\s+(?:intake\b|preflight\s+(?:claim|in-review|close)\b|doctor\s+--scope\s+beads\b)/.test(text);
			if (bound && !/--(?:repo|project)\b/.test(text) && !/^\s*cd\s/.test(text)) {
				found.push(`${LABEL}:${n}: \`${text.slice(0, 80)}\` names no project (--repo or --project) and follows no cd`);
			}
		}
	}
	return found;
}

// --------------------------------------------------------- walk machinery ----

function substitutePlaceholders(src: string, vars: Record<string, string>): string {
	return src.replace(/<([A-Z]+)>/g, (whole, name: string) => (name in vars ? (vars[name] ?? whole) : whole));
}

function substituteVars(src: string, vars: Record<string, string>): string {
	const names = Object.keys(vars).sort((a, b) => b.length - a.length).join("|");
	if (names === "") return src;
	const re = new RegExp(`\\$\\{(${names})\\}|\\$(${names})(?![A-Za-z0-9_])`, "g");
	return src.replace(re, (_whole, a: string | undefined, b: string | undefined) => vars[a ?? b ?? ""] ?? "");
}

/** What the walk does with file blocks: substitute the doc's variables only, make the parent directory, write. */
function writeFileBlocks(blocks: Block[], vars: Record<string, string>): string[] {
	const written: string[] = [];
	for (const b of blocks) {
		if (b.kind !== "file" || !b.attrs.path) continue;
		const target = substituteVars(b.attrs.path, vars);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, `${substituteVars(b.body, vars)}\n`);
		written.push(target);
	}
	return written;
}

// -------------------------------------------------------------- doc rules ----

function sections(md: string): Map<string, string> {
	const out = new Map<string, string>();
	const lines = md.split("\n");
	let name = "";
	let buf: string[] = [];
	let fenceOpen = "";
	const flush = (): void => { if (name !== "") out.set(name, buf.join("\n")); };
	for (const line of lines) {
		const f = /^(`{3,})/.exec(line);
		if (f) {
			if (fenceOpen === "") fenceOpen = f[1] ?? "";
			else if ((f[1] ?? "").length >= fenceOpen.length && /^`+\s*$/.test(line)) fenceOpen = "";
		}
		const h = fenceOpen === "" ? /^## (.+)$/.exec(line) : null;
		if (h) { flush(); name = h[1] ?? ""; buf = []; continue; }
		buf.push(line);
	}
	flush();
	return out;
}

const WHO_STEPS = [5, 6, 7, 9, 10];
const BREAK_GLASS_KEYS = ["LANDSTATUS1", "EVENTWAKE1", "CICLOSE1a", "CICLOSE1b", "VERIFYIDENT1"];

function lintConveyor(md: string, tsvKeys: Set<string>): string[] {
	const found: string[] = [];
	const secs = sections(md);
	for (const n of WHO_STEPS) {
		const key = [...secs.keys()].find(k => new RegExp(`^Step ${n}:`).test(k));
		if (!key) { found.push(`step ${n}: no "## Step ${n}:" heading`); continue; }
		if (!/^\*\*Who runs this:\*\*/m.test(secs.get(key) ?? "")) found.push(`step ${n}: no "**Who runs this:**" line`);
	}
	const routeKey = [...secs.keys()].find(k => /^The route\b/.test(k));
	if (!routeKey) found.push('no "## The route" section');
	else {
		const rows = (secs.get(routeKey) ?? "").split("\n").filter(l => l.startsWith("|") && !/^\|[\s|:-]+$/.test(l));
		if (rows.length - 1 !== 4) found.push(`"## The route" table has ${Math.max(rows.length - 1, 0)} rows, expected 4`);
	}
	const glassKey = [...secs.keys()].find(k => /^Break-glass\b/.test(k));
	if (!glassKey) found.push('no "## Break-glass" section');
	else {
		const text = secs.get(glassKey) ?? "";
		for (const key of BREAK_GLASS_KEYS) {
			if (!new RegExp(`\\b${key}\\b`).test(text)) found.push(`"## Break-glass" does not name ${key}`);
			else if (!tsvKeys.has(key)) found.push(`"## Break-glass" names ${key}, which is not a row of docs/planning/plan-beads.tsv`);
		}
	}
	return found;
}

const PROVENANCE: [string, RegExp][] = [
	["round tag", /\bR\d+-/],
	["V-row id", /\bV\d{1,3}\b/],
	["decision id", /\bD\d{2}\b/],
	["round reference", /\bround \d/i],
	["source file:line cite", /[\w./-]+\.(?:ts|py|sh):\d+/],
];

function lintProvenance(md: string): string[] {
	const found: string[] = [];
	md.split("\n").forEach((line, i) => {
		for (const [name, re] of PROVENANCE) {
			const m = re.exec(line);
			if (m) found.push(`${LABEL}:${i + 1}: ${name} "${m[0]}" (a reader outside the kit cannot open it)`);
		}
	});
	return found;
}

function lintAgents(text: string, root: string): string[] {
	const found: string[] = [];
	const lines = text.split("\n");
	const mission = lines.find(l => l.startsWith("**Mission:**"));
	if (mission === undefined) found.push('AGENTS.md has no line that opens with "**Mission:**"');
	else {
		if (!mission.startsWith('**Mission:** read ROADMAP.md "Mission" before planning.')) found.push(`AGENTS.md mission line does not open with the ROADMAP.md reword: ${mission.slice(0, 80)}`);
		if (mission.includes(".omp/mission.toml")) found.push("AGENTS.md mission line cites .omp/mission.toml");
	}
	lines.forEach((line, i) => {
		for (const m of line.matchAll(/\.omp\/[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*/g)) {
			const cited = m[0].replace(/[.,;:]+$/, "");
			if (!existsSync(join(root, cited))) found.push(`AGENTS.md:${i + 1}: cites ${cited}, which is absent from the tree`);
		}
	});
	return found;
}

// --------------------------------------------------------------- fixtures ----

const FIXTURE_CAPS: Caps = {
	global_flags: [{ name: "--json" }],
	commands: [
		{ name: "status", flags: [] },
		{
			name: "land",
			flags: [
				{ name: "--paths" }, { name: "--checkout" }, { name: "--bead" },
				{ name: "--review", description: "auto reviews first (refused with --paths/--patch/--base)" },
			],
		},
		{ name: "pipeline", subcommands: [{ name: "run", flags: [{ name: "--bead" }] }, { name: "serve", flags: [{ name: "--repo" }] }] },
		{ name: "quickstart", flags: [] },
	],
};
const FIXTURE_CTX: Ctx = { tsvKeys: new Set(["ISOCFG1", "PIPECHECK1", "LANDREVIEW1"]), caps: FIXTURE_CAPS };

const fence = (info: string, body: string, ticks = "```"): string => `${ticks}${info}\n${body}\n${ticks}\n`;

// ------------------------------------------------------------ real inputs ----

const doc = readFileSync(DOC_PATH, "utf8");
const parsed = parseBlocks(doc);
const tsvKeys = new Set<string>(readFileSync(TSV_PATH, "utf8").split("\n").slice(1).map(l => l.split("\t")[0] ?? "").filter(k => k !== ""));

let scratch = "";
function scratchDir(): string {
	if (!scratch) {
		// the kit refuses receipt state under /tmp, so stage under the repo's own scratch root
		scratch = join(ROOT, "var", "agent-tmp", `ship-doc-${process.pid}-${Date.now()}`);
		mkdirSync(scratch, { recursive: true });
	}
	return scratch;
}
afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

function kitEnv(home: string): Record<string, string> {
	for (const k of ["tmp", "config", "cache", "data", "state"]) mkdirSync(join(home, k), { recursive: true });
	const bin = join(scratchDir(), "bin");
	mkdirSync(bin, { recursive: true });
	const shim = join(bin, "omp-kit");
	if (!existsSync(shim)) {
		writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(ROOT, "src/cli.ts")}" "$@"\n`);
		chmodSync(shim, 0o755);
	}
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	return {
		...env,
		HOME: home,
		TMPDIR: join(home, "tmp"),
		XDG_CONFIG_HOME: join(home, "config"),
		XDG_CACHE_HOME: join(home, "cache"),
		XDG_DATA_HOME: join(home, "data"),
		XDG_STATE_HOME: join(home, "state"),
		PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
	};
}

let capsCache: Caps | null = null;
async function realCaps(): Promise<Caps> {
	if (capsCache) return capsCache;
	const child = await run([process.execPath, join(ROOT, "src/cli.ts"), "capabilities", "--json"], {
		deadline_s: fixtureDeadlineS(60), cwd: ROOT, env: kitEnv(join(scratchDir(), "caps-home")),
	});
	if (child.rc !== 0) throw new Error(`capabilities --json failed (${child.rc}): ${new TextDecoder().decode(child.stderr).slice(0, 500)}`);
	const envelope: unknown = JSON.parse(new TextDecoder().decode(child.stdout));
	const data = envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : null;
	if (!data || typeof data !== "object" || !("commands" in data) || !("global_flags" in data)) throw new Error("capabilities --json has no data.commands and data.global_flags");
	capsCache = { commands: data.commands as CapCmd[], global_flags: data.global_flags as CapFlag[] };
	return capsCache;
}

// ------------------------------------------------------------------ tests ----

test("markers: the parser reads rc, contains, mode, lane, bead and file attributes", () => {
	const md = [
		fence('sh verified rc=3 contains="two words"', "omp-kit quickstart"),
		fence("sh walk step=4b mode=ovnfs lane=conveyor rc=0 contains='x y'", "echo hi"),
		fence("sh planned bead=ISOCFG1", "omp-kit isolation show"),
		fence("text file path=$DIR/a.md", "body"),
		fence("text", "sample"),
	].join("");
	const { blocks, errors } = parseBlocks(md);
	expect(errors).toEqual([]);
	expect(blocks.map(b => b.kind)).toEqual(["verified", "walk", "planned", "file", "sample"]);
	expect(blocks[0]?.attrs).toEqual({ rc: "3", contains: "two words" });
	expect(blocks[1]?.attrs).toEqual({ step: "4b", mode: "ovnfs", lane: "conveyor", rc: "0", contains: "x y" });
	expect(blocks[2]?.attrs.bead).toBe("ISOCFG1");
	expect(blocks[3]?.attrs.path).toBe("$DIR/a.md");
	expect(blocks[3]?.body).toBe("body");
});

test("markers: walk step ids are unique, ordered by number then letter, and carry a valid mode and lane", () => {
	const walk = (info: string): string => fence(`sh walk ${info} rc=0`, "echo x");
	const lint = (md: string): string[] => lintBlocks(parseBlocks(md).blocks, FIXTURE_CTX);
	expect(lint(walk("step=2 mode=any") + walk("step=2a mode=any") + walk("step=2b mode=shared") + walk("step=10 mode=any"))).toEqual([]);
	expect(lint(walk("step=2 mode=any") + walk("step=2 mode=any")).join("\n")).toContain("repeats an earlier walk step");
	expect(lint(walk("step=3 mode=any") + walk("step=2b mode=any")).join("\n")).toContain("step=2b is out of order after step=3");
	expect(lint(walk("step=2b mode=any") + walk("step=2a mode=any")).join("\n")).toContain("step=2a is out of order");
	expect(lint(walk("step=2ab mode=any")).join("\n")).toContain("does not match ^[0-9]+[a-z]?$");
	expect(lint(walk("step=2 mode=both")).join("\n")).toContain("mode=both is not one of any, ovnfs, shared");
	expect(lint(walk("step=2 mode=any lane=conveyor")).join("\n")).toContain("lane=conveyor is only valid with mode=ovnfs");
	expect(lint(walk("step=2 mode=ovnfs lane=conveyor"))).toEqual([]);
	expect(lint(walk("step=2 mode=ovnfs lane=pipeline")).join("\n")).toContain("lane=pipeline is not conveyor");
	expect(lint(walk("step=2 mode=any color=red")).join("\n")).toContain('unknown key "color"');
});

test("markers: every block of the real doc is well formed", () => {
	expect(parsed.errors).toEqual([]);
	expect(parsed.blocks.length).toBeGreaterThan(30);
	expect(parsed.blocks.filter(b => b.kind === "verified").length).toBeGreaterThan(0);
	expect(parsed.blocks.filter(b => b.kind === "walk").length).toBeGreaterThan(0);
	const structural = lintBlocks(parsed.blocks.filter(b => b.kind !== "planned"), { tsvKeys, caps: { commands: [], global_flags: [] } });
	expect(structural).toEqual([]);
});

test("planned: resolution against capabilities finds commands, subcommands, flags and refused combinations", () => {
	const r = (body: string): boolean => resolvesNow(body, FIXTURE_CAPS).resolved;
	expect(r("omp-kit status --json")).toBe(true);
	expect(r('cd "$REPO" || exit 1\nomp-kit land --checkout x --bead y --json')).toBe(true);
	expect(r("omp-kit isolation show --json")).toBe(false);
	expect(r("omp-kit pipeline check --bead x")).toBe(false);
	expect(r("omp-kit pipeline serve --repo . --plan")).toBe(false);
	expect(r("omp-kit pipeline serve --repo . --json")).toBe(true);
	expect(r("omp-kit status --nope")).toBe(false);
	expect(r("omp-kit quickstart --situation alone")).toBe(false);
	expect(resolvesNow("omp-kit land --paths a --review auto --json", FIXTURE_CAPS).why).toBe("--review is refused with --paths");
	expect(r("echo no kit command here")).toBe(false);
});

test("planned: a planned block fails when its command resolves, its bead is not a row, or its key is unknown", () => {
	const lint = (md: string): string[] => lintBlocks(parseBlocks(md).blocks, FIXTURE_CTX);
	expect(lint(fence("sh planned bead=ISOCFG1", "omp-kit isolation show --json"))).toEqual([]);
	expect(lint(fence("sh planned bead=ISOCFG1", "omp-kit status --json")).join("\n")).toMatch(/planned block: bead=ISOCFG1 already resolves/);
	expect(lint(fence("sh planned bead=NOSUCH1", "omp-kit isolation show")).join("\n")).toContain("bead=NOSUCH1 is not a row of docs/planning/plan-beads.tsv");
	expect(lint(fence("sh planned bead=ISOCFG1 owner=me", "omp-kit isolation show")).join("\n")).toContain('unknown key "owner"');
	expect(lint(fence("sh planned", "omp-kit isolation show")).join("\n")).toContain("missing bead=");
});

test("planned: every planned block of the real doc names a plan row and does not resolve yet", async () => {
	const planned = parsed.blocks.filter(b => b.kind === "planned");
	expect(planned.length).toBeGreaterThan(0);
	expect(lintBlocks(planned, { tsvKeys, caps: await realCaps() })).toEqual([]);
});

test("verified blocks pass in the isolated HOME", async () => {
	const blocks = parsed.blocks.filter(b => b.kind === "verified");
	expect(blocks.length).toBeGreaterThan(0);
	const home = join(scratchDir(), "verified-home");
	for (const b of blocks) {
		const script = join(scratchDir(), `verified-${b.line}.sh`);
		writeFileSync(script, `${b.body}\n`);
		const child = await run(["sh", script], { deadline_s: fixtureDeadlineS(120), cwd: ROOT, env: kitEnv(home) });
		const stdout = new TextDecoder().decode(child.stdout);
		const stderr = new TextDecoder().decode(child.stderr);
		const expectErr = b.attrs.contains === undefined;
		const fragment = b.attrs.contains ?? b.attrs.contains_err ?? "";
		const ok = child.rc === Number(b.attrs.rc) && (expectErr ? stderr : stdout).includes(fragment);
		if (!ok) {
			throw new Error(
				`${LABEL}:${b.line}: verified block (${b.body.split("\n", 1)[0]}) failed: expected rc=${b.attrs.rc} with ${JSON.stringify(fragment)} ` +
				`in ${expectErr ? "stderr" : "stdout"}, observed rc=${child.rc} stdout=${JSON.stringify(stdout.slice(0, 600))} stderr=${JSON.stringify(stderr.slice(0, 600))}`,
			);
		}
	}
});

test("file blocks: each has a path and sits before the first walk block that reads it", () => {
	const lint = (md: string): string[] => lintBlocks(parseBlocks(md).blocks, FIXTURE_CTX);
	expect(lint(fence("text file", "x")).join("\n")).toContain("file block has no path");
	const read = fence("sh walk step=1 mode=any rc=0", 'cat "$DIR/bead.md"');
	const write = fence("text file path=$DIR/bead.md", "x");
	expect(lint(write + read)).toEqual([]);
	expect(lint(read + write).join("\n")).toContain("comes after the walk block at line 1 that reads it");
	// a longer file name must not satisfy a shorter one's reader
	expect(lint(fence("sh walk step=1 mode=any rc=0", 'cat "$DIR/bead-src.md"') + fence("text file path=$DIR/bead.md", "x"))).toEqual([]);
	expect(parsed.blocks.filter(b => b.kind === "file").length).toBeGreaterThan(5);
	expect(lintBlocks(parsed.blocks.filter(b => b.kind === "file" || b.kind === "walk"), { tsvKeys, caps: { commands: [], global_flags: [] } })).toEqual([]);
});

test("br-literals-and-fences: the walk replaces <NAME> with $NAME and only the doc's variables in file blocks", () => {
	const vars = { DIR: "/scratch/d", BEAD: "proj-abc" };
	expect(substitutePlaceholders("br --actor '<SEAT>' update '<BEAD>' --description-file '<DIR>/x.md' <UNKNOWN>", { ...vars, SEAT: "Fox" }))
		.toBe("br --actor 'Fox' update 'proj-abc' --description-file '/scratch/d/x.md' <UNKNOWN>");
	expect(substituteVars('grep -q hello "${1:-docs/hello.md}" $DIR/a ${BEAD} $DIRECTORY $HOME', vars))
		.toBe('grep -q hello "${1:-docs/hello.md}" /scratch/d/a proj-abc $DIRECTORY $HOME');
});

test("br-literals-and-fences: a file block whose content has a fence needs a longer fence than its content", () => {
	const inner = "```text\n### slug\n```";
	const good = parseBlocks(fence("text file path=$DIR/p.md", `# plan\n\n${inner}\nafter`, "````"));
	expect(good.errors).toEqual([]);
	expect(good.blocks).toHaveLength(1);
	expect(good.blocks[0]?.body).toBe(`# plan\n\n${inner}\nafter`);
	// the same content in a three-backtick fence ends at the inner fence and strands the rest
	const bad = parseBlocks(fence("text file path=$DIR/p.md", `# plan\n\n${inner}\nafter`));
	expect(bad.blocks[0]?.body).toBe("# plan\n\n```text\n### slug");
	expect(bad.errors.join("\n")).toContain("never closed");
});

test("br-literals-and-fences: br create and update write lint-read flag values as single-quoted literals", () => {
	const lint = (body: string): string[] => lintWalkShell(parseBlocks(fence("sh walk step=1 mode=any rc=0", body)).blocks);
	expect(lint(`cd '/r' && B="$(br create --title 'T' --description-file '<DIR>/b.md' --acceptance-criteria '- [ ] [a] x\n- [ ] [b] y' -t task -p 2 --json | jq -er .id)"`)).toEqual([]);
	expect(lint(`cd '/r' && br --actor '<SEAT>' update '<BEAD>' --claim --json`)).toEqual([]);
	expect(lint(`cd '/r' && br create --title "$T" --json`).join("\n")).toContain('--title value "$T" is not a single-quoted literal');
	expect(lint(`cd '/r' && br update '<BEAD>' --actor "$SEAT" --status in_review`).join("\n")).toContain("--actor value");
	expect(lint(`cd '/r' && br create --title '$X' -l "$L" --json`).join("\n")).toContain("-l value");
	expect(lint(`cd '/r' && br create --deps=\"$D\" --title 't'`).join("\n")).toContain("--deps");
});

test("br-literals-and-fences: every br line has a cd before it in its block or a literal --db", () => {
	const lint = (body: string): string[] => lintWalkShell(parseBlocks(fence("sh walk step=6 mode=any rc=0", body)).blocks);
	expect(lint("cd '/r' && br dep cycles --json")).toEqual([]);
	expect(lint('cd "$REPO" || exit 1   # br finds its tracker from here\nDB="$(br info --json | jq -er .database_path)"')).toEqual([]);
	expect(lint("br show 'x' --json --db '/r/.beads/beads.db'")).toEqual([]);
	expect(lint("br --db='/r/.beads/beads.db' show 'x'")).toEqual([]);
	expect(lint('br --db="$DB" show x').join("\n")).toContain("no literal --db");
	expect(lint("br dep cycles --json").join("\n")).toContain("br dep has no cd before it in its block");
	expect(lint('br show x --db "$DB"').join("\n")).toContain("no literal --db");
	// a cd that comes after the br line does not count
	expect(lint("br info --json\ncd '/r'").join("\n")).toContain("br info has no cd before it");
	// a br word inside a quoted string is not a br command
	expect(lint("echo 'br create --title \"$X\"'")).toEqual([]);
});

test("br-literals-and-fences: land --paths, reserve and release follow a cd; project-bound verbs name their project", () => {
	const lint = (body: string): string[] => lintWalkShell(parseBlocks(fence("sh walk step=9 mode=any rc=0", body)).blocks);
	expect(lint('cd "$REPO" || exit 1\nomp-kit land --paths a --message m --apply --yes --json')).toEqual([]);
	expect(lint('omp-kit land --paths a --message m').join("\n")).toContain('omp-kit land has no cd "$REPO"');
	expect(lint('omp-kit land --checkout x --bead y')).toEqual([]);
	expect(lint('omp-kit reserve a b --reason x').join("\n")).toContain("omp-kit reserve has no cd");
	expect(lint('omp-kit release a').join("\n")).toContain("omp-kit release has no cd");
	expect(lint('WORK="$REPO"; cd "$WORK" && omp-kit reserve a --reason x')).toEqual([]);
	expect(lint('omp-kit intake --from joshua --text t').join("\n")).toContain("omp-kit intake names no project");
	expect(lint('omp-kit intake --from joshua --text t --repo "$REPO"')).toEqual([]);
	expect(lint('omp-kit preflight claim "$B" --actor x').join("\n")).toContain("omp-kit preflight names no project");
	expect(lint('omp-kit preflight commit --message m')).toEqual([]);
	expect(lint('omp-kit doctor --scope beads --json').join("\n")).toContain("omp-kit doctor names no project");
	expect(lint('cd "$REPO" || exit 1\nomp-kit doctor --scope beads --json')).toEqual([]);
	const prose = (text: string): string[] => lintProseProject(text, parseBlocks(text).blocks);
	expect(prose("Done looks like: `omp-kit preflight claim \"$BEAD\" --actor x` is clean.").join("\n")).toContain("names no project");
	expect(prose("Done looks like: `omp-kit preflight claim \"$BEAD\" --project \"$REPO\"` is clean.")).toEqual([]);
	expect(prose("Doctor: `cd '<REPO>' && omp-kit doctor --scope beads --json`.")).toEqual([]);
	expect(prose("## Repair table\n\n| a | `omp-kit doctor --scope beads --json` |\n\n## Next\n\n| b | `omp-kit doctor --scope beads --json` |").join("\n")).toContain(":3:");
});

test("br-literals-and-fences: the real doc's walk blocks and prose pass every shell rule", () => {
	expect(lintWalkShell(parsed.blocks)).toEqual([]);
	expect(lintProseProject(doc, parsed.blocks)).toEqual([]);
	// the lint saw real commands: the doc has br lines and project-bound verbs to judge
	const walkText = parsed.blocks.filter(b => b.kind === "walk").map(b => b.body).join("\n");
	expect(/\bbr create\b/.test(walkText)).toBe(true);
	expect(/\bbr dep\b/.test(walkText)).toBe(true);
	expect(/omp-kit land --paths/.test(walkText)).toBe(true);
	expect(/omp-kit reserve/.test(walkText)).toBe(true);
});

test("br-literals-and-fences: the doc defines every variable the walk substitutes", () => {
	const paragraph = doc.split("\n").find(l => l.startsWith("Variables (set once")) ?? "";
	expect(paragraph).not.toBe("");
	for (const name of VARS) expect(paragraph).toContain(`\`$${name}\``);
});

test("br-literals-and-fences: the walk writes file blocks, creating .git/info and keeping the script's own ${1:-x}", () => {
	const base = join(scratchDir(), "walk-files");
	const repo = join(base, "repo");
	const vars = { REPO: repo, DIR: join(base, "dir"), WORK: repo, BEAD: "proj-zz9", SEAT: "Fox" };
	const written = writeFileBlocks(parsed.blocks, vars);
	expect(written.length).toBe(parsed.blocks.filter(b => b.kind === "file").length);
	expect(readFileSync(join(repo, ".git/info/exclude"), "utf8")).toBe(".beads/\n");
	expect(readFileSync(join(repo, "tests/hello.sh"), "utf8")).toBe('grep -q hello "${1:-docs/hello.md}"\n');
	expect(readFileSync(join(vars.DIR, "msg.txt"), "utf8")).toMatch(/\n\nBead: proj-zz9\n$/);
	const plan = readFileSync(join(vars.DIR, "PLAN_core.md"), "utf8");
	expect(plan).toContain("```text\n### hello-page");
	expect(plan.trimEnd().endsWith("}}")).toBe(true);
	for (const file of ["docs/hello.md", ".gitignore"]) expect(existsSync(join(repo, file))).toBe(true);
});

test("conveyor-route: steps 5, 6, 7, 9 and 10 each carry a Who runs this line", () => {
	expect(lintConveyor(doc, tsvKeys).filter(m => m.startsWith("step "))).toEqual([]);
	const mini = (body: string): string => `## Step 5: Claim\n\n${body}\n\n## Step 6: Build\n`;
	expect(lintConveyor(mini("**Who runs this:** the station."), tsvKeys).filter(m => m.startsWith("step 5"))).toEqual([]);
	expect(lintConveyor(mini("Run it yourself."), tsvKeys).join("\n")).toContain('step 5: no "**Who runs this:**" line');
	expect(lintConveyor("## Step 6: only\n**Who runs this:** x", tsvKeys).join("\n")).toContain('step 5: no "## Step 5:" heading');
});

test('conveyor-route: "## The route" has its four rows', () => {
	expect(lintConveyor(doc, tsvKeys).filter(m => m.includes("The route"))).toEqual([]);
	const table = (rows: number): string => `## The route\n\n| If | You are | Do |\n|---|---|---|\n${Array.from({ length: rows }, (_, i) => `| c${i} | a | d |`).join("\n")}\n\n## Next\n`;
	expect(lintConveyor(table(4), tsvKeys).filter(m => m.includes("The route"))).toEqual([]);
	expect(lintConveyor(table(3), tsvKeys).join("\n")).toContain('"## The route" table has 3 rows, expected 4');
	expect(lintConveyor(table(5), tsvKeys).join("\n")).toContain("has 5 rows");
});

test('conveyor-route: "## Break-glass" names its five beads, each a row of the plan', () => {
	expect(lintConveyor(doc, tsvKeys).filter(m => m.includes("Break-glass"))).toEqual([]);
	const glass = `## Break-glass: x\n\n${BREAK_GLASS_KEYS.join(" ")}\n`;
	expect(lintConveyor(glass, tsvKeys).filter(m => m.includes("Break-glass"))).toEqual([]);
	expect(lintConveyor(glass.replace("CICLOSE1b", "CICLOSE1c"), tsvKeys).join("\n")).toContain("does not name CICLOSE1b");
	expect(lintConveyor(glass, new Set(["LANDSTATUS1"])).join("\n")).toContain("EVENTWAKE1, which is not a row of docs/planning/plan-beads.tsv");
	expect(lintConveyor("## Step 5: x\n", tsvKeys).join("\n")).toContain('no "## Break-glass" section');
});

test("agents-md-records: the mission line stays the ROADMAP.md reword and every cited .omp record exists", () => {
	const text = readFileSync(AGENTS_PATH, "utf8");
	expect(lintAgents(text, ROOT)).toEqual([]);
});

test("agents-md-records: a mission line citing .omp/mission.toml, or a citation of an absent record, is refused", () => {
	const ok = '**Mission:** read ROADMAP.md "Mission" before planning. Every open bead serves one pillar.\n';
	expect(lintAgents(ok, ROOT)).toEqual([]);
	expect(lintAgents('**Mission:** read .omp/mission.toml before planning.\n', ROOT).join("\n")).toContain("does not open with the ROADMAP.md reword");
	expect(lintAgents(`${ok.trimEnd()} See .omp/mission.toml.\n`, ROOT).join("\n")).toContain("cites .omp/mission.toml");
	expect(lintAgents(`${ok}Records: .omp/no-such-record.toml.\n`, ROOT).join("\n")).toContain("AGENTS.md:2: cites .omp/no-such-record.toml, which is absent from the tree");
	expect(lintAgents("no mission here\n", ROOT).join("\n")).toContain('no line that opens with "**Mission:**"');
});

test("no-provenance: the doc carries no round tag, V-row id, decision id, round reference or source line cite", () => {
	expect(lintProvenance(doc)).toEqual([]);
});

test("no-provenance: each provenance shape is caught on its line and ordinary text is not", () => {
	const hit = (line: string): string => lintProvenance(`fine\n${line}\n`).join("\n");
	expect(hit("see R3-S5 here")).toContain(`${LABEL}:2: round tag "R3-"`);
	expect(hit("row V59 says")).toContain('V-row id "V59"');
	expect(hit("per D19, we")).toContain('decision id "D19"');
	expect(hit("RAN in round 8")).toContain('round reference "round 8"');
	expect(hit("at src/cli.ts:120 the")).toContain('source file:line cite "src/cli.ts:120"');
	expect(hit("scripts/x.sh:7")).toContain("source file:line cite");
	for (const fine of ["a round of review", "version V1234 and D123", "route R-3 hotfix", "src/cli.ts is the entry", "sha f5f11799 and eacca401", "line 3: x"]) {
		expect(hit(fine)).toBe("");
	}
});
