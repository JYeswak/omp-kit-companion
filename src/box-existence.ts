/**
 * BOXEXISTS1 (ompkit-rhy9.44): one static acceptance-box existence check reused by review approve and land admission.
 * It reads the candidate commit tree only: no box command is executed. Every problem is reported at once, and each
 * refusal names the bead, the box, the missing/empty item and the existing names nearby so the author can repair the
 * box without another landing round trip.
 */
import { runSync } from "./kitlib/run.ts";
import { commandOf, expectedOf, parseBoxes } from "./verify.ts";
import type { Box } from "./verify.ts";

export interface BoxTree {
	readonly paths: readonly string[];
	has(path: string): boolean;
	read(path: string): string | null;
}

export interface BoxExistenceRefusal {
	code: "BOX_EXISTENCE_REFUSED";
	message: string;
	remediation: string;
}

interface Word { text: string; quoted: boolean; operator: boolean }

const FILTER_FLAGS = new Set(["-t", "--test-name-pattern", "--testNamePattern", "--grep"]);
const VALUE_FLAGS = new Set([
	"-t", "--test-name-pattern", "--testNamePattern", "--grep", "--timeout", "--rerun-each", "--bail",
	"--preload", "--config", "--cwd", "--root", "--path-ignore-patterns", "--reporter", "--reporter-outfile",
	"--coverage-reporter", "--coverage-dir", "--junit", "--max-concurrency", "--seed", "-e", "--eval", "-p", "--print",
]);
const WRAPPERS = new Set(["env", "command", "exec", "time", "nohup", "nice"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const TEST_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const SCRIPT_EXT = /\.(?:sh|ts|tsx|js|jsx|mjs|cjs|py)$/i;
const TEST_NAME = /(?:^|\.)(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs|sh|py)$/i;
const KNOWN_BIN_PACKAGES: Readonly<Record<string, string>> = {
	tsc: "typescript",
	tsserver: "typescript",
	tsx: "tsx",
	vitest: "vitest",
	jest: "jest",
	vite: "vite",
	eslint: "eslint",
	prettier: "prettier",
	biome: "@biomejs/biome",
	esbuild: "esbuild",
	playwright: "@playwright/test",
};
const DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

/** Quote-aware shell words; empty quoted words survive because `-t ''` is an empty filter, not a missing value. */
function shellWords(command: string): Word[] {
	const words: Word[] = [];
	let text = "";
	let quoted = false;
	let single = false;
	let double = false;
	let escaped = false;
	const flush = (): void => {
		if (text !== "" || quoted) words.push({ text, quoted, operator: false });
		text = "";
		quoted = false;
	};
	for (let index = 0; index < command.length; index += 1) {
		const char = command[index]!;
		if (escaped) { text += char; escaped = false; continue; }
		if (single) {
			if (char === "'") single = false;
			else text += char;
			continue;
		}
		if (double) {
			if (char === '"') double = false;
			else if (char === "\\") escaped = true;
			else text += char;
			continue;
		}
		if (char === "\\") { escaped = true; continue; }
		if (char === "'") { single = true; quoted = true; continue; }
		if (char === '"') { double = true; quoted = true; continue; }
		if (char === " " || char === "\t" || char === "\r") { flush(); continue; }
		if (char === "\n" || char === ";") { flush(); words.push({ text: ";", quoted: false, operator: true }); continue; }
		if ("&|()<>".includes(char)) {
			if ((char === ">" || char === "<") && !quoted && /^\d+$/.test(text)) {
				text = "";
				quoted = false;
			} else flush();
			words.push({ text: char, quoted: false, operator: true });
			continue;
		}
		text += char;
	}
	flush();
	return words;
}

function splitCommands(words: readonly Word[]): Word[][] {
	const out: Word[][] = [];
	let current: Word[] = [];
	for (const word of words) {
		if (word.operator) {
			if (current.length > 0) out.push(current);
			current = [];
		} else current.push(word);
	}
	if (current.length > 0) out.push(current);
	return out;
}

function repoPath(text: string): string | null {
	let path = text;
	while (path.startsWith("./")) path = path.slice(2);
	path = path.replace(/\/{2,}/g, "/");
	if (path === "" || path.startsWith("/") || path.startsWith("~") || path.startsWith("-")) return null;
	if (/[$*?=:]/.test(path) || path.includes("://")) return null;
	const parts = path.split("/");
	if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
	return path;
}

function looksLikePath(text: string): boolean {
	const path = repoPath(text);
	if (path === null) return false;
	return path.includes("/") || SCRIPT_EXT.test(path);
}

function basename(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

function dirname(path: string): string {
	const cut = path.lastIndexOf("/");
	return cut < 0 ? "" : path.slice(0, cut);
}

function resolveBoxPath(context: BoxContext, text: string): string | null {
	const path = repoPath(text);
	if (path === null) return null;
	if (context.baseDir === "") return path;
	return repoPath(`${context.baseDir}/${path}`);
}

function directoryExists(tree: BoxTree, path: string): boolean {
	if (path === "") return true;
	return tree.paths.some((entry) => entry.startsWith(`${path}/`));
}

function nodeModulesBinPath(path: string): { dir: string; bin: string } | null {
	const prefix = "node_modules/.bin/";
	if (path.startsWith(prefix)) {
		const bin = path.slice(prefix.length).split("/")[0] ?? "";
		return bin === "" ? null : { dir: "", bin };
	}
	const marker = "/node_modules/.bin/";
	const at = path.lastIndexOf(marker);
	if (at < 0) return null;
	const bin = path.slice(at + marker.length).split("/")[0] ?? "";
	return bin === "" ? null : { dir: path.slice(0, at), bin };
}

function isTestOrScriptPath(text: string): boolean {
	const path = repoPath(text);
	if (path === null) return false;
	const base = basename(path);
	return /\.sh$/i.test(base) || TEST_NAME.test(base) || /^test_.+\.py$/i.test(base) || (path.startsWith("tests/") && /\.[A-Za-z0-9]+$/.test(base));
}

function kindOfPath(path: string): string {
	if (/\.sh$/i.test(path)) return "shell script";
	const base = basename(path);
	if (TEST_NAME.test(base) || path.startsWith("tests/") || /^test_.+\.py$/i.test(base)) return "test file";
	return "command path";
}

function normalizeName(value: string): string {
	return value.toLowerCase().replace(/[-_.]/g, "");
}

function distance(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length === 0) return b.length;
	if (b.length === 0) return a.length;
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i += 1) {
		const current = [i];
		for (let j = 1; j <= b.length; j += 1) {
			current[j] = Math.min(
				(current[j - 1] ?? 0) + 1,
				(previous[j] ?? 0) + 1,
				(previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
		}
		previous = current;
	}
	return previous[b.length] ?? Math.max(a.length, b.length);
}

function nearest<T>(target: string, items: readonly T[], nameOf: (item: T) => string, limit = 5): T[] {
	const wanted = normalizeName(target);
	return [...items]
		.map((item, index) => ({ item, index, score: distance(wanted, normalizeName(nameOf(item))), length: nameOf(item).length }))
		.sort((left, right) => left.score - right.score || left.length - right.length || left.index - right.index)
		.slice(0, limit)
		.map((entry) => entry.item);
}

function nearPaths(tree: BoxTree, missing: string): string[] {
	const dir = dirname(missing);
	const sameDir = tree.paths.filter((path) => dirname(path) === dir);
	const pool = sameDir.length > 0 ? sameDir : tree.paths;
	return nearest(basename(missing), pool, (path) => basename(path)).map((path) => path);
}

function decodeLiteral(text: string): string {
	return text.replace(/\\(.)/g, "$1");
}

/** Declared `test(...)`/`it(...)` names in one Bun test file, read statically. */
function declaredTestNames(content: string): string[] {
	const names: string[] = [];
	const pattern = /(?:^|[^\w$.])(?:test|it)(?:\.[A-Za-z_$][\w$]*(?:\([^()]*\))?)*[ \t\r\n]*\([ \t\r\n]*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/g;
	for (const match of content.matchAll(pattern)) {
		const raw = match[1] ?? match[2] ?? match[3];
		if (raw !== undefined) names.push(decodeLiteral(raw));
	}
	return [...new Set(names)];
}

function filterMatches(title: string, filter: string): boolean {
	try {
		const expression = new RegExp(filter);
		expression.lastIndex = 0;
		if (expression.test(title)) return true;
	} catch { /* invalid pattern: fall back to Bun's literal-substring reading */ }
	return title.includes(filter);
}

function existingTestNamesForFilter(filter: string, names: readonly string[]): string[] {
	return nearest(filter, names, (name) => name, 5);
}

interface BoxContext {
	bead: string;
	box: Box;
	boxTag: string;
	tree: BoxTree;
	issues: Map<string, string>;
	checkedPaths: Set<string>;
	expectedPass: number | null;
	countRuns: { file: string; filter: string; matches: string[] }[];
	baseDir: string;
}

function addIssue(context: BoxContext, key: string, detail: string): void {
	if (!context.issues.has(key)) context.issues.set(key, `bead ${context.bead} box ${context.boxTag}: ${detail}`);
}

function checkPath(context: BoxContext, rawPath: string, kindLabel?: string): string | null {
	const path = resolveBoxPath(context, rawPath);
	if (path === null) return null;
	if (context.checkedPaths.has(path)) return path;
	context.checkedPaths.add(path);
	if (context.tree.has(path)) return path;
	const tool = nodeModulesBinPath(path);
	if (tool !== null) {
		const manifest = tool.dir === "" ? "package.json" : `${tool.dir}/package.json`;
		const content = context.tree.read(manifest);
		if (content === null) {
			addIssue(context, `tool:${path}`, `command path ${path} needs a readable ${manifest} declaring the ${tool.bin} package; existing names: ${nearPaths(context.tree, manifest).join(", ") || "(none)"}`);
			return null;
		}
		let parsed: unknown;
		try { parsed = JSON.parse(content); } catch {
			addIssue(context, `tool:${path}`, `package.json ${manifest} is not valid JSON to declare the ${tool.bin} package for command path ${path}`);
			return null;
		}
		const declared = new Set<string>();
		if (typeof parsed === "object" && parsed !== null) {
			for (const section of DEP_SECTIONS) {
				const block = (parsed as Record<string, unknown>)[section];
				if (typeof block === "object" && block !== null) for (const name of Object.keys(block as Record<string, unknown>)) declared.add(name);
			}
		}
		const alias = KNOWN_BIN_PACKAGES[tool.bin];
		const packageDeclared = declared.has(tool.bin) || [...declared].some((name) => name.endsWith(`/${tool.bin}`)) || (alias !== undefined && declared.has(alias));
		if (packageDeclared) return path;
		addIssue(context, `tool:${path}`, `command path ${path} names tool ${tool.bin} but ${manifest} declares no dependency for it; declared dependencies: ${declared.size > 0 ? [...declared].sort().join(", ") : "(none)"}`);
		return null;
	}
	const existing = nearPaths(context.tree, path);
	const label = kindLabel ?? kindOfPath(path);
	addIssue(
		context,
		`missing:${path}`,
		`missing ${label} ${path}; existing names: ${existing.length > 0 ? existing.join(", ") : "(none)"}`,
	);
	return null;
}

function inspectBunTest(words: readonly Word[], start: number, context: BoxContext, skip: Set<number>): void {
	const files: string[] = [];
	const namedFiles: string[] = [];
	const filters: string[] = [];
	for (let index = start; index < words.length; index += 1) {
		const token = words[index]!;
		const text = token.text;
		if (text === "--") continue;
		if (text.startsWith("-")) {
			const equals = text.indexOf("=");
			const flag = equals >= 0 ? text.slice(0, equals) : text;
			if (FILTER_FLAGS.has(flag)) {
				let value: string;
				if (equals >= 0) value = text.slice(equals + 1);
				else if (index + 1 < words.length) {
					index += 1;
					skip.add(index);
					value = words[index]!.text;
				} else value = "";
				filters.push(value);
				continue;
			}
			if (VALUE_FLAGS.has(flag)) {
				if (equals < 0 && index + 1 < words.length) { index += 1; skip.add(index); }
				continue;
			}
			continue;
		}
		if (!looksLikePath(text)) continue;
		const path = resolveBoxPath(context, text);
		if (path === null) continue;
		namedFiles.push(path);
		const existing = checkPath(context, text, kindOfPath(path));
		if (existing !== null) files.push(existing);
	}
	for (const filter of filters) {
		if (filter.trim() !== "") continue;
		for (const file of namedFiles.length > 0 ? namedFiles : [""]) {
			const content = file !== "" && TEST_EXT.test(file) ? context.tree.read(file) : null;
			const declared = content === null ? [] : declaredTestNames(content);
			addIssue(
				context,
				`empty-filter:${file}`,
				`empty -t filter${file === "" ? "" : ` on ${file}`} matches no declared test; existing test names: ${declared.length > 0 ? declared.join(", ") : "(none)"}`,
			);
		}
	}
	for (const file of files) {
		if (!TEST_EXT.test(file)) continue;
		const content = context.tree.read(file);
		if (content === null) continue;
		const declared = declaredTestNames(content);
		for (const filter of filters) {
			if (filter.trim() === "") continue;
			const matches = declared.filter((name) => filterMatches(name, filter));
			if (matches.length === 0) {
				const existingNames = existingTestNamesForFilter(filter, declared);
				addIssue(
					context,
					`filter:${file}:${filter}`,
					`filter ${JSON.stringify(filter)} matches no declared test in ${file}; existing names: ${existingNames.length > 0 ? existingNames.map((name) => JSON.stringify(name)).join(", ") : "(none)"}`,
				);
				continue;
			}
			if (filters[0] === filter) context.countRuns.push({ file, filter, matches });
		}
	}
}

function inspectPlantParent(words: readonly Word[], scriptIndex: number, context: BoxContext, skip: Set<number>, depth: number): void {
	const scriptToken = words[scriptIndex]!;
	checkPath(context, scriptToken.text, "shell script");
	const fileIndex = scriptIndex + 1;
	const envIndex = scriptIndex + 2;
	const fileWord = words[fileIndex];
	const envWord = words[envIndex];
	if (fileWord === undefined || envWord === undefined) return;
	skip.add(fileIndex); skip.add(envIndex);
	const file = resolveBoxPath(context, fileWord.text);
	const variable = envWord.text;
	const separator = words.findIndex((word, index) => index > envIndex && word.text === "--");
	if (separator >= 0) for (let index = envIndex + 1; index < separator; index += 1) skip.add(index);
	if (file === null || !looksLikePath(fileWord.text)) return;
	const existing = checkPath(context, fileWord.text, kindOfPath(file));
	if (existing === null) return;
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) return;
	const content = context.tree.read(existing);
	if (content === null) return;
	if (content.includes(variable)) return;
	const names = [...new Set(content.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? [])].filter((name) => name !== variable).slice(0, 5);
	addIssue(
		context,
		`plant:${existing}:${variable}`,
		`plant-parent variable ${variable} is not read by ${existing}; existing names in file: ${names.length > 0 ? names.join(", ") : "(none)"}`,
	);
	if (separator >= 0) {
		for (let index = separator + 1; index < words.length; index += 1) skip.add(index);
		inspectWords(words.slice(separator + 1), context, depth + 1);
	}
}

function stripWrappers(words: readonly Word[], start: number): number {
	let index = start;
	for (;;) {
		let advanced = false;
		while (index < words.length) {
			const text = words[index]!.text;
			if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) { index += 1; advanced = true; } else break;
		}
		const text = words[index]?.text;
		if (text !== undefined && WRAPPERS.has(basename(text))) {
			index += 1;
			while (index < words.length) {
				const option = words[index]!.text;
				if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(option)) { index += 1; continue; }
				if (!option.startsWith("-")) break;
				index += (option === "-u" || option === "-C" || option === "-S") ? 2 : 1;
			}
			advanced = true;
			continue;
		}
		if (!advanced) return index;
	}
}

function applyBaseOverride(words: readonly Word[], start: number, context: BoxContext): BoxContext {
	let base = context.baseDir;
	for (let index = start + 1; index < words.length; index += 1) {
		const text = words[index]!.text;
		let value: string | null = null;
		if (text === "--root" || text === "-C") {
			const following = words[index + 1]?.text;
			if (following !== undefined && !following.startsWith("-")) { value = following; index += 1; }
		} else if (text.startsWith("--root=")) value = text.slice("--root=".length);
		else if (text.startsWith("-C") && text.length > 2 && !text.startsWith("--")) value = text.slice(2);
		if (value === null) continue;
		if (value === "." || value === "./") { base = context.baseDir; continue; }
		if (value.includes("`") || value.startsWith("/") || value.startsWith("~") || value.startsWith("-")) continue;
		const resolved = resolveBoxPath({ ...context, baseDir: base }, value);
		if (resolved === null) continue;
		if (!directoryExists(context.tree, resolved)) {
			addIssue(context, `base:${resolved}`, `missing base directory ${resolved} named by --root/-C; existing names: ${nearPaths(context.tree, `${resolved}/package.json`).join(", ") || "(none)"}`);
			continue;
		}
		base = resolved;
	}
	return base === context.baseDir ? context : { ...context, baseDir: base };
}

function inspectCd(words: readonly Word[], start: number, context: BoxContext): void {
	const args: string[] = [];
	for (let index = start + 1; index < words.length; index += 1) {
		const text = words[index]!.text;
		if (text === "--") continue;
		if (text.startsWith("-")) { args.push(text); continue; }
		args.push(text);
	}
	const raw = args.find((arg) => !arg.startsWith("-"));
	if (raw === undefined) {
		addIssue(context, "cd:missing", "cd without a literal repository directory cannot judge following paths");
		return;
	}
	if (raw === "." || raw === "./") return;
	if (raw.includes("`") || raw.includes("$") || raw.startsWith("/") || raw.startsWith("~") || raw.startsWith("-")) {
		addIssue(context, `cd:${raw}`, `cd ${raw} is not a literal repository directory; following paths cannot be judged`);
		return;
	}
	const resolved = resolveBoxPath(context, raw);
	if (resolved === null) {
		addIssue(context, `cd:${raw}`, `cd ${raw} leaves the repository or is not a literal repository directory; following paths cannot be judged`);
		return;
	}
	if (!directoryExists(context.tree, resolved)) {
		addIssue(context, `cd:${resolved}`, `missing cd directory ${resolved}; existing names: ${nearPaths(context.tree, `${resolved}/package.json`).join(", ") || "(none)"}`);
		return;
	}
	context.baseDir = resolved;
}

function inspectWords(words: readonly Word[], context: BoxContext, depth = 0, inheritedSkip?: Set<number>): void {
	if (depth > 4 || words.length === 0) return;
	const skip = inheritedSkip ?? new Set<number>();
	const start = stripWrappers(words, 0);
	const commandWord = words[start];
	if (commandWord === undefined) { scanRemaining(words, skip, context); return; }
	const commandText = commandWord.text;
	const commandBase = basename(commandText);
	if (commandBase === "cd") {
		inspectCd(words, start, context);
		return;
	}
	const scoped = applyBaseOverride(words, start, context);
	const next = words[start + 1];
	if (SHELLS.has(commandBase)) {
		const flagIndex = words.findIndex((word, index) => index > start && /^-[A-Za-z]*c$/.test(word.text));
		if (flagIndex >= 0 && words[flagIndex + 1] !== undefined) {
			skip.add(flagIndex + 1);
			inspectWords(shellWords(words[flagIndex + 1]!.text), { ...scoped }, depth + 1);
			return;
		}
		const scriptIndex = words.findIndex((word, index) => index > start && !word.text.startsWith("-"));
		if (scriptIndex >= 0) {
			const scriptPath = resolveBoxPath(scoped, words[scriptIndex]!.text);
			if (basename(scriptPath ?? "") === "plant-parent.sh") {
				inspectPlantParent(words, scriptIndex, scoped, skip, depth);
				scanRemaining(words, skip, scoped);
				return;
			}
			if (scriptPath !== null && looksLikePath(words[scriptIndex]!.text)) checkPath(scoped, words[scriptIndex]!.text, kindOfPath(scriptPath));
		}
		scanRemaining(words, skip, scoped);
		return;
	}
	if (commandBase === "plant-parent.sh") {
		inspectPlantParent(words, start, scoped, skip, depth);
		scanRemaining(words, skip, scoped);
		return;
	}
	if (commandBase === "eval") {
		for (let index = start + 1; index < words.length; index += 1) inspectWords(shellWords(words[index]!.text), { ...scoped }, depth + 1);
		return;
	}
	if (commandBase === "bun") {
		if (next?.text === "test") {
			inspectBunTest(words, start + 2, scoped, skip);
			scanRemaining(words, skip, scoped);
			return;
		}
		const scriptIndex = next?.text === "run" ? start + 2 : start + 1;
		const script = words[scriptIndex];
		if (script !== undefined && !script.text.startsWith("-") && looksLikePath(script.text)) checkPath(scoped, script.text, kindOfPath(resolveBoxPath(scoped, script.text) ?? script.text));
		scanRemaining(words, skip, scoped);
		return;
	}
	if (commandBase === "node" || commandBase === "tsx" || commandBase === "deno" || commandBase === "python" || commandBase === "python3") {
		const scriptIndex = words.findIndex((word, index) => index > start && !word.text.startsWith("-"));
		if (scriptIndex >= 0 && looksLikePath(words[scriptIndex]!.text)) checkPath(scoped, words[scriptIndex]!.text, kindOfPath(resolveBoxPath(scoped, words[scriptIndex]!.text) ?? words[scriptIndex]!.text));
		scanRemaining(words, skip, scoped);
		return;
	}
	if (commandBase === "npx" || commandBase === "bunx") {
		scanRemaining(words, skip, scoped);
		return;
	}
	if (looksLikePath(commandText)) checkPath(scoped, commandText, kindOfPath(resolveBoxPath(scoped, commandText) ?? commandText));
	scanRemaining(words, skip, scoped);
}

function scanRemaining(words: readonly Word[], skip: Set<number>, context: BoxContext): void {
	for (let index = 0; index < words.length; index += 1) {
		if (skip.has(index)) continue;
		const text = words[index]!.text;
		if (text.startsWith("-")) {
			const flag = text.includes("=") ? text.slice(0, text.indexOf("=")) : text;
			if (VALUE_FLAGS.has(flag) && !text.includes("=") && index + 1 < words.length) skip.add(index + 1);
			continue;
		}
		const resolved = resolveBoxPath(context, text);
		const isTool = resolved !== null && nodeModulesBinPath(resolved) !== null;
		if (isTestOrScriptPath(text) || isTool) checkPath(context, text, kindOfPath(resolved ?? repoPath(text) ?? text));
	}
}

function inspectBox(context: BoxContext): void {
	const command = commandOf(context.box.body);
	if (command === null) return;
	const words = shellWords(command);
	for (const segment of splitCommands(words)) inspectWords(segment, context, 0, new Set<number>());
	if (context.expectedPass !== null && context.countRuns.length > 0) {
		const unique = new Map<string, { file: string; filter: string; matches: string[] }>();
		for (const run of context.countRuns) unique.set(`${run.file}\0${run.filter}`, run);
		const runs = [...unique.values()];
		const total = runs.reduce((sum, run) => sum + run.matches.length, 0);
		if (total !== context.expectedPass) {
			const titles = runs.flatMap((run) => run.matches.map((title) => `${JSON.stringify(title)} in ${run.file}`));
			const filterText = runs.map((run) => JSON.stringify(run.filter)).join(", ");
			addIssue(
				context,
				"count",
				`box states ${context.expectedPass} pass but filter ${filterText} matches ${total} declared test(s): ${titles.length > 0 ? titles.join(", ") : "(none)"}`,
			);
		}
	}
}

function expectedPassCount(body: string): number | null {
	const expected = expectedOf(body);
	if (expected === null) return null;
	const match = /^(\d+)\s+pass(?:\s|$)/i.exec(expected.trim());
	return match === null ? null : Number(match[1]);
}

/** The pure static check: every issue across every box, with no command run. */
export function boxExistenceRefusal(bead: string, acceptance: string, tree: BoxTree): BoxExistenceRefusal | null {
	const boxes = parseBoxes(acceptance);
	const allIssues = new Map<string, string>();
	for (const box of boxes) {
		const context: BoxContext = {
			bead,
			box,
			boxTag: box.letter !== null ? `[${box.letter}]` : `#${box.index}`,
			tree,
			issues: allIssues,
			checkedPaths: new Set<string>(),
			expectedPass: expectedPassCount(box.body),
			countRuns: [],
			baseDir: "",
		};
		inspectBox(context);
	}
	if (allIssues.size === 0) return null;
	const details = [...allIssues.values()];
	return {
		code: "BOX_EXISTENCE_REFUSED",
		message: `Static box existence refused bead ${bead}: ${details.join(" | ")}`,
		remediation: `Repair the acceptance box(es) named for bead ${bead} in the candidate commit, then retry; no tests were executed.`,
	};
}

/** Read the candidate commit's tree through git; file bodies are read by object, never from the worktree. */
export function commitBoxTree(repo: string, commit: string): BoxTree | null {
	const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" } as Record<string, string>;
	const listed = runSync(["git", "-C", repo, "ls-tree", "-r", "-z", "--name-only", commit], {
		deadline_s: 30, max_output_bytes: 8 * 1024 * 1024, env,
	});
	if (listed.rc !== 0 || listed.timed_out || listed.killed || listed.truncated || listed.total_truncated) return null;
	const paths = new TextDecoder().decode(listed.stdout).split("\0").filter((path) => path !== "");
	const pathSet = new Set(paths);
	const cache = new Map<string, string | null>();
	return {
		paths,
		has(path: string): boolean {
			if (pathSet.has(path)) return true;
			const prefix = path.endsWith("/") ? path : `${path}/`;
			return paths.some((candidate) => candidate.startsWith(prefix));
		},
		read(path: string): string | null {
			const cached = cache.get(path);
			if (cached !== undefined) return cached;
			if (!pathSet.has(path)) { cache.set(path, null); return null; }
			const blob = runSync(["git", "-C", repo, "cat-file", "blob", `${commit}:${path}`], {
				deadline_s: 15, max_output_bytes: 2 * 1024 * 1024, env,
			});
			const body = blob.rc === 0 && !blob.timed_out && !blob.killed && !blob.truncated && !blob.total_truncated
				? new TextDecoder().decode(blob.stdout) : null;
			cache.set(path, body);
			return body;
		},
	};
}

/** Static box existence against a candidate commit; an unreadable tree refuses rather than admitting unproven. */
export function candidateBoxExistenceRefusal(repo: string, bead: string, acceptance: string, commit: string): BoxExistenceRefusal | null {
	const tree = commitBoxTree(repo, commit);
	if (tree === null) {
		return {
			code: "BOX_EXISTENCE_REFUSED",
			message: `Static box existence refused bead ${bead}: candidate commit ${commit} tree could not be read`,
			remediation: `Repair the candidate commit tree in ${repo} and retry; no tests were executed.`,
		};
	}
	return boxExistenceRefusal(bead, acceptance, tree);
}
