// affected-tests.ts — CIGATE1 (ompkit-v66l.27.1): select the test files a pushed diff affects.
//
// Usage: bun scripts/affected-tests.ts --root DIR [--changed-file PATH ...] [--explain] [--order path|distance]
//            [--status-out FILE] [--scan-only]
//        bun scripts/affected-tests.ts --plan --budget-secs N --workers K [--timings FILE] [--deferred-out FILE]
//            [--changed-file PATH ...] -- TEST...   (wall-budget plan; see planBudget)
//        bun scripts/affected-tests.ts --root DIR --importers [--changed-file PATH ...]
//            (tip files importing the deleted changed paths; the gate adds them to the
//            changed set before selection)
//
// DIR is the exact-commit export the gate judges (no .git needed). Test files are bun suites
// (*.test.ts and kin), shell suites (*.test.sh) and python suites (*_test.py, test_*.py). A test file
// is selected when
//   (a) it is itself a changed path that still exists, or
//   (b) it reaches a changed path through static edges: an import/export/require/import() that Bun's
//       own parser finds (Bun.Transpiler.scanImports, so no regex reads source), followed
//       transitively, or a literal path naming the changed file (a test that spawns `src/cli.ts` or
//       runs `$ROOT/scripts/x.sh`), one hop from the change, or
//   (c) EMBEDDEP1 (ompkit-fp72.120.16.197): it reaches a file generated from a changed path. A
//       producer declares `EMBEDS = {output: [inputs]}` as JSON data (installer/embed-bootstrap.py);
//       a change to an input counts as a change to its outputs, like a Bazel genrule's outs, or
//   (d) the change is a rule file PACK/ID.md and the test loads that rule: it calls a rule loader
//       (an exported `loadRule*` function) and names ID, or it is, imports or names a source that
//       calls a loader on the PACK directory (ttsr-harness.ts on "rules").
//   (e) TREESCAN1 (ompkit-fl9ry): the test declares the tree it scans. A test that lints or scans
//       a whole scope (src/, extensions/) instead of importing one file names that scope in a
//       scan-declaration comment line holding space-separated globs (for example, src slash star-star
//       slash star-dot-ts); a change adding or modifying a file under the scope selects the test,
//       one hop from the change, even when no import or naming edge reaches the change yet.
//   (f) AFFECTEDCALLERS1 (ompkit-th9gj): a test holding every directory component of the changed
//       path and its basename as separate string literals (join(root, "scripts", file) over a
//       bare-name array) is selected, one hop from the change. Both are required, so a common
//       basename ("index.ts", "cli.ts") alone selects nothing; a literal inside a comment does not count.
// A change to a shared runtime (FULL_SUITE_TRIGGERS) is a FULL plan: every test file is affected.
// stdout: one selected test path per line, sorted. stderr: a one-line summary; with --explain, one
// `path <- changed` line per selection naming the changed path that pulled it in. --status-out FILE
// writes `FULL <trigger,...>` or `SELECTED`, so a gate can run or require the full suite instead of
// budgeting a FULL plan as an ordinary selection.
// Exit 0 with an empty stdout means no test is affected; 2 is a usage, unreadable-root or
// malformed-EMBEDS error.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative, sep } from "node:path";
import process from "node:process";

const SOURCE_EXT = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"];
const TEST_SUFFIX = [".test.ts", ".test.tsx", ".test.mts", ".test.js", ".test.mjs", ".test.sh", "_test.py"];
// Text scanned for literal path references: sources plus the shell and python that run them.
const SCANNED_EXT = [...SOURCE_EXT, ".sh", ".py"];
// SELECTRECALL1 (ompkit-rrxut): a literal data path in non-test source is a first-hop naming edge
// when it names a file in this closed extension list.
const NAMED_DATA_EXT = [".tsv", ".json", ".toml", ".yml", ".yaml", ".md", ".csv"];
// Never source: VCS state, dependencies, peers' scratch (var/agent-tmp) and build output.
const SKIP_DIR: Record<string, true> = { ".git": true, node_modules: true, var: true, dist: true };
const FIXTURE_DIR = "tests/fixtures/";
// EMBEDDEP1: measured 2026-11-04 at 0bc1a2eb4f (var/sitrep/groupreap-reland-plan.md in omp-kit), 360 of
// 441 test files reach one of these through imports, spawned paths or a compiled binary, so a subset
// saves nothing, and the GROUPREAP1 push (5aa8569fd9) ran 4 files while the 55 s wall budget deferred
// the rest to a paused CI. Like an Nx sharedGlobals input, a change to one affects every test.
// SELECTRECALL1 (ompkit-rrxut): a toolchain pin or lockfile change affects every test; package.json is
// not a pin trigger because the selector sees only changed paths and every advance bumps its version.
export const FULL_SUITE_TRIGGERS: readonly string[] = ["scripts/pysafe.py", "scripts/kitlib_run.py", "src/kitlib/run.ts", ".bun-version", "bun.lock", ".rch/config.toml"];
// cli is the collecting folder (779 test files), not a subject; a composite src name carrying it never selects tests/cli/**.
const SUITE_SUBJECT_EXCLUDE: Record<string, true> = { cli: true };
// CLIGUARDPIN1 (ompkit-rrxut.1): the command registry (cli.ts, commands.ts) decides which verbs a
// stock runner exposes without fleet tools. Its capability guard must run even when the optional
// wall budget is exhausted, and must exist rather than let a registry change look fully covered.
const STOCK_RUNNER_REGISTRY: readonly string[] = ["src/cli.ts", "src/commands.ts"];
const STOCK_RUNNER_GUARD = "tests/cli/tool-gating.test.ts";
// A generated-file producer declares its outputs and their inputs on lines starting at this marker.
const EMBEDS_MARKER = "\nEMBEDS = {";

export type Selection = { tests: string[]; reasons: Map<string, string>; distance: Map<string, number>; full: string[]; pinned: string[] };

function walk(root: string, at = ""): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(join(root, at), { withFileTypes: true })) {
		const rel = at ? `${at}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			if (!Object.hasOwn(SKIP_DIR, entry.name)) out.push(...walk(root, rel));
		} else if (entry.isFile()) out.push(rel);
	}
	return out;
}

export function isTestFile(rel: string): boolean {
	if (rel.startsWith(FIXTURE_DIR)) return false;
	const name = rel.slice(rel.lastIndexOf("/") + 1);
	return TEST_SUFFIX.some((suffix) => name.endsWith(suffix)) || (name.startsWith("test_") && name.endsWith(".py"));
}

function loaderFor(rel: string): "ts" | "tsx" | "js" {
	if (rel.endsWith(".tsx")) return "tsx";
	return rel.endsWith(".js") || rel.endsWith(".mjs") || rel.endsWith(".cjs") ? "js" : "ts";
}

function resolveSpecifier(files: ReadonlySet<string>, fromRel: string, spec: string): string | null {
	if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
	const bare = spec.split("?")[0] ?? spec;
	const base = normalize(join(dirname(fromRel), bare)).split(sep).join("/");
	if (base.startsWith("../")) return null;
	const candidates = [base, ...SOURCE_EXT.map((ext) => base + ext), ...SOURCE_EXT.map((ext) => `${base}/index${ext}`)];
	// TypeScript sources may import "./x.js" meaning ./x.ts.
	for (const js of [".js", ".mjs"]) if (base.endsWith(js)) candidates.push(base.slice(0, -js.length) + (js === ".js" ? ".ts" : ".mts"));
	return candidates.find((candidate) => files.has(candidate)) ?? null;
}

/** A character that can continue a repo-relative path token: [A-Za-z0-9_.-/], by char code. */
function isPathChar(code: number): boolean {
	return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) ||
		code === 95 || code === 46 || code === 45 || code === 47;
}

// A literal path in non-test source is a dependency when it names code (SCANNED_EXT) or a named data
// file (NAMED_DATA_EXT). Any other literal path in a source string (an image, a log) is ignored.

/**
 * Literal paths a source names: repo-relative ("src/cli.ts", "scripts/fresh-gate.sh"), relative to
 * the source ("../../src/cli.ts" in a resolve(import.meta.dir, ...) call), or the repo-relative tail
 * of a rooted one ("$ROOT/scripts/x.sh" reads as the token "ROOT/scripts/x.sh"; the longest tail
 * that names a repo file counts). Tokens are maximal runs of path characters; a trailing sentence
 * "." is dropped. EMBEDDEP1: a run of quoted segments separated only by commas and whitespace, as in
 * join(root, "scripts", "ttsr-harness.ts"), names the path its segments join to.
 */
function referencedPaths(text: string, files: ReadonlySet<string>, fromRel: string): string[] {
	const found: string[] = [];
	const fromDir = dirname(fromRel);
	let segments: string[] = [];
	let segmentsEnd = -1;
	let at = 0;
	while (at < text.length) {
		if (!isPathChar(text.charCodeAt(at))) { at++; continue; }
		const start = at;
		let slash = false;
		while (at < text.length && isPathChar(text.charCodeAt(at))) {
			if (text.charCodeAt(at) === 47) slash = true;
			at++;
		}
		const quote = text.charCodeAt(start - 1);
		if ((quote === 34 || quote === 39) && text.charCodeAt(at) === quote) {
			let joins = segmentsEnd >= 0 && start - 1 - segmentsEnd <= 8;
			for (let gap = segmentsEnd; joins && gap < start - 1; gap++) {
				const code = text.charCodeAt(gap);
				joins = code === 44 || code === 32 || code === 9 || code === 10 || code === 13;
			}
			if (!joins) segments = [];
			segments.push(text.slice(start, at));
			segmentsEnd = at + 1;
			for (let first = segments.length - 2; first >= 0; first--) {
				const joined = segments.slice(first).join("/");
				if (files.has(joined)) { found.push(joined); break; }
			}
		}
		if (!slash) continue;
		let end = at;
		while (end > start && text.charCodeAt(end - 1) === 46) end--;
		const token = text.slice(start, end);
		if (files.has(token)) { found.push(token); continue; }
		if (token.startsWith("./") || token.startsWith("../")) {
			const target = normalize(join(fromDir, token)).split(sep).join("/");
			if (files.has(target)) { found.push(target); continue; }
		}
		for (let slashAt = token.indexOf("/"); slashAt !== -1; slashAt = token.indexOf("/", slashAt + 1)) {
			const tail = token.slice(slashAt + 1);
			if (files.has(tail)) { found.push(tail); break; }
		}
	}
	return found;
}

/**
 * Top-level module names a Python source imports (`import a, b as c` and `from a.b import x`): the first dotted
 * component of each, read line by line without a regex. Relative imports (`from . import x`) are skipped.
 */
function pythonImports(text: string): string[] {
	const out = new Set<string>();
	const isIdent = (word: string) => word.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(word);
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line.startsWith("from ")) {
			const module = line.slice(5).trim().split(/\s+/, 1)[0] ?? "";
			const head = module.split(".", 1)[0] ?? "";
			if (isIdent(head)) out.add(head);
		} else if (line.startsWith("import ")) {
			for (const part of line.slice(7).split("#", 1)[0]!.split(",")) {
				const head = (part.trim().split(/\s+/, 1)[0] ?? "").split(".", 1)[0] ?? "";
				if (isIdent(head)) out.add(head);
			}
		}
	}
	return [...out];
}

/**
 * A producer's declared generated files: `EMBEDS = {` at the start of a line, then a JSON object
 * mapping each output to the repo paths it is generated from, closed by a `}` line. The producer
 * reads the same literal, so the declaration cannot drift from what it generates.
 */
export function declaredEmbeds(text: string, rel: string): Record<string, string[]> {
	const start = text.indexOf(EMBEDS_MARKER) + EMBEDS_MARKER.length - 1;
	const end = text.indexOf("\n}", start);
	let parsed: unknown;
	try { parsed = JSON.parse(end === -1 ? "" : text.slice(start, end + 2)); }
	catch { throw new Error(`EMBEDS in ${rel} is not a JSON object closed by a "}" line`); }
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error(`EMBEDS in ${rel} is not a JSON object`);
	for (const [output, inputs] of Object.entries(parsed)) {
		if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every((input) => typeof input === "string" && input !== ""))
			throw new Error(`EMBEDS in ${rel}: ${output} must map to a non-empty list of input paths`);
	}
	return parsed as Record<string, string[]>;
}

// TREESCAN1 (ompkit-fl9ry): a repo-wide lint test scans a whole scope instead of importing one file,
// so import reachability never selects it for a brand-new file in its scope (PIPELINE1 f70ba27f landed
// GREEN, then tests/cli/ownership-registry.test.ts failed on main with UNREGISTERED_PID_WRITER for the
// new src/bead-pipeline.ts). Such a test declares its scanned scope in a comment line carrying the scan
// marker and space-separated globs; the marker name is built below so this file's own header never reads
// as a declaration. Only "*" (any run within one segment), "**" (zero or more whole segments) and "?"
// (one character) are special.
const SCAN_MARKER = ["AFFECTED", "SCAN:"].join("-");

// AFFECTEDCALLERS1 (ompkit-th9gj): string literal values a suite holds, skipping comments so a
// basename or directory in prose is not a literal. Single/double quotes for every source; template
// literals for TS; escapes honored (except inside shell single quotes).
function stringLiterals(text: string, rel: string): Set<string> {
	const out = new Set<string>();
	const shellOrPy = rel.endsWith(".sh") || rel.endsWith(".py");
	let i = 0;
	while (i < text.length) {
		const c = text.charCodeAt(i);
		if (shellOrPy && c === 35) {
			while (i < text.length && text.charCodeAt(i) !== 10) i++;
			continue;
		}
		if (!shellOrPy && c === 47 && text.charCodeAt(i + 1) === 47) {
			while (i < text.length && text.charCodeAt(i) !== 10) i++;
			continue;
		}
		if (!shellOrPy && c === 47 && text.charCodeAt(i + 1) === 42) {
			const end = text.indexOf("*/", i + 2);
			i = end === -1 ? text.length : end + 2;
			continue;
		}
		if (c === 34 || c === 39 || (!shellOrPy && c === 96)) {
			const quote = c;
			let j = i + 1;
			while (j < text.length) {
				const d = text.charCodeAt(j);
				if (d === 92 && !(shellOrPy && quote === 39)) j += 2;
				else if (d === quote) break;
				else j++;
			}
			if (j < text.length) {
				out.add(text.slice(i + 1, j));
				i = j + 1;
				continue;
			}
		}
		i++;
	}
	return out;
}

/** Globs a test declares as its scanned scope: every scan-marker comment line's tokens, in order. */
export function declaredScanGlobs(text: string): string[] {
	const out: string[] = [];
	for (const line of text.split("\n")) {
		const at = line.indexOf(SCAN_MARKER);
		if (at < 0) continue;
		for (const token of line.slice(at + SCAN_MARKER.length).trim().split(/\s+/)) {
			if (token !== "") out.push(token);
		}
	}
	return out;
}

/** One path segment against "*", "?", and literals: no regex, linear in both lengths. */
function segmentMatches(pattern: string, name: string): boolean {
	let px = 0, nx = 0, star = -1, match = 0;
	while (nx < name.length) {
		if (px < pattern.length && (pattern[px] === "?" || pattern[px] === name[nx])) { px++; nx++; }
		else if (px < pattern.length && pattern[px] === "*") { star = px++; match = nx; }
		else if (star >= 0) { px = star + 1; nx = ++match; }
		else return false;
	}
	while (px < pattern.length && pattern[px] === "*") px++;
	return px === pattern.length;
}

/** A repo-relative glob over "/"-separated segments: "*" stays in its segment, "**" spans zero or
 * more whole segments, so src slash star-star slash star-dot-ts matches src/a.ts and src/k/run.ts. */
export function scanGlobMatches(pattern: string, path: string): boolean {
	const psegs = pattern.split("/");
	const segs = path.split("/");
	const rec = (pi: number, si: number): boolean => {
		if (pi === psegs.length) return si === segs.length;
		if (psegs[pi] === "**") {
			for (let k = si; k <= segs.length; k++) if (rec(pi + 1, k)) return true;
			return false;
		}
		if (si === segs.length) return false;
		return segmentMatches(psegs[pi] as string, segs[si] as string) && rec(pi + 1, si + 1);
	};
	return rec(0, 0);
}

/**
 * Tip files that import a deleted path: for each deleted repo path, every kept
 * source whose import/export/require/import() specifier resolves to it (relative
 * specifiers, with or without an extension; TypeScript "./x.js" means ./x.ts), or
 * whose Python import names its module stem from the same directory (or scripts/),
 * or whose shell `source`/`. ` operand resolves to it (relative, repo-relative, or
 * `$(dirname "$0")`-anchored, with or without the .sh extension).
 * Resolution reuses resolveSpecifier/pythonImports against the tip tree plus the
 * deleted paths, so only specifiers that would have reached the file count. A
 * deleted module's importers join the changed set before selection, so their
 * suites run even when the importers themselves are unchanged.
 *
 * Out of scope: dynamic/computed imports of a deleted path (variable specifiers,
 * eval, generated `source` lines). Such an importer's own suite must be selected
 * some other way: its own change entry, an explicit mapping, or a naming edge.
 */
export function findImportersOfDeleted(root: string, deleted: readonly string[]): string[] {
	const gone = new Set(deleted.filter((path) => path !== "" && !path.startsWith("/")));
	if (gone.size === 0) return [];
	const all = walk(root);
	const augmented = new Set([...all, ...gone]);
	const strippedSh = new Map<string, string>();
	for (const path of gone) {
		if (path.endsWith(".sh")) strippedSh.set(path.slice(0, -".sh".length), path);
	}
	const found = new Set<string>();
	for (const rel of all) {
		const text = readFileSync(join(root, rel), "utf8");
		if (SOURCE_EXT.some((ext) => rel.endsWith(ext))) {
			let imports: { path: string }[] = [];
			try { imports = new Bun.Transpiler({ loader: loaderFor(rel) }).scanImports(text); }
			catch { /* An unparsable source contributes no import edges. */ }
			for (const item of imports) {
				const target = resolveSpecifier(augmented, rel, item.path);
				if (target !== null && gone.has(target)) { found.add(rel); break; }
			}
		} else if (rel.endsWith(".py")) {
			for (const module of pythonImports(text)) {
				if ([join(dirname(rel), `${module}.py`), `scripts/${module}.py`].some((target) => gone.has(target))) {
					found.add(rel);
					break;
				}
			}
		} else if (rel.endsWith(".sh") && strippedSh.size > 0) {
			for (const match of text.matchAll(SH_SOURCE_RE)) {
				const word = firstShellWord(text.slice((match.index ?? 0) + match[0].length));
				if (word === null) continue;
				const target = resolveShOperand(rel, word);
				const stripped = target === null ? null : target.endsWith(".sh") ? target.slice(0, -".sh".length) : target;
				if (stripped !== null && strippedSh.has(stripped)) { found.add(rel); break; }
			}
		}
	}
	return [...found].sort();
}

// A shell `source`/`. ` command: line-start or after a command separator, with a
// space following, so mid-word `.` and bare `source` names never match. The
// operand is read by firstShellWord, which understands quotes and nesting that
// a flat pattern cannot (notably `"$(dirname "$0")/..."`). Heredoc bodies and
// other inert text are read as code: a conservative over-selection that can only
// add suites, never silently drop a real importer.
const SH_SOURCE_RE = /(?:^|[;|&]|\bthen\b|\bdo\b)[ \t]*(?:source|\.)(?=[ \t])/gm;

// First shell word of the text after a command: quotes pair (with `$( )`
// nesting tracked, so inner quotes like `"$(dirname "$0")/..."` do not toggle
// the outer state), backslash escapes outside single quotes, and blanks, newlines,
// `;`/`#` end the word only when unquoted. Adjacent-quote concatenation and line
// continuations are outside the pinned subset: unbalanced state fails visibly
// with null and the line contributes no importer. Linear in the rest length.
// Tested quoted, escaped, nested, heredoc and prefix-plus-junk inputs.
function firstShellWord(rest: string): string | null {
	let i = 0;
	while (i < rest.length && (rest[i] === " " || rest[i] === "\t")) i++;
	if (i >= rest.length || rest[i] === "#" || rest[i] === ";") return null;
	let out = "";
	let quote: string | null = null;
	let depth = 0;
	while (i < rest.length) {
		const c = rest[i];
		if (quote === null && (c === " " || c === "\t" || c === "\n" || c === "\r" || c === ";" || c === "#")) break;
		if (quote !== "'" && c === "\\" && i + 1 < rest.length) {
			const n = rest[i + 1];
			if (quote === null || n === "$" || n === "`" || n === '"' || n === "\\" || n === "\n") out += n;
			else out += c + n;
			i += 2;
			continue;
		}
		if ((c === '"' || c === "'") && quote === null) { quote = c; out += c; i++; continue; }
		if (c === quote && depth === 0) { quote = null; out += c; i++; continue; }
		if (quote !== "'" && c === "$" && rest[i + 1] === "(") { depth++; out += "$("; i += 2; continue; }
		if (depth > 0 && c === ")") { depth--; out += c; i++; continue; }
		out += c;
		i++;
	}
	if (quote !== null || depth !== 0) return null;
	return out === "" ? null : out;
}

/** A shell `source`/`. ` operand resolved against its file: relative, repo-relative,
 * or `$(dirname "$0")`-anchored; env-absolute, bare PATH names, and `..` escapes
 * do not resolve. Returns the repo-relative candidate, or null. */
function resolveShOperand(fromRel: string, operand: string): string | null {
	let bare = operand.trim();
	if (bare.length >= 2 && ((bare.startsWith('"') && bare.endsWith('"')) || (bare.startsWith("'") && bare.endsWith("'")))) {
		bare = bare.slice(1, -1).trim();
	}
	const dirPrefixes = ['$(dirname "$0")/', "$(dirname $0)/", "${0%/*}/"];
	const anchored = dirPrefixes.find((prefix) => bare.startsWith(prefix));
	let base: string | null = null;
	if (anchored !== undefined) base = normalize(join(dirname(fromRel), bare.slice(anchored.length))).split(sep).join("/");
	else if (bare.startsWith("./") || bare.startsWith("../")) base = normalize(join(dirname(fromRel), bare)).split(sep).join("/");
	else if (bare.startsWith("/") || bare.startsWith("$") || !bare.includes("/")) return null;
	else base = bare;
	if (base.startsWith("../")) return null;
	return base;
}

// NAMEDSUITE1: a suite is named after what it judges. tests/cli/br-shim.test.sh runs scripts/br-shim.sh but builds that path
// at run time, so no literal reference shows the edge: a change to the script selected neither the suite nor the REVIEWROUTE1
// regression it caught (found by the 0.2.140 verdict, not by the push gate or hosted CI). Same-stem sources are named by
// their suite, one hop like any naming edge.
function suiteNamedTargets(test: string, files: ReadonlySet<string>): string[] {
	if (!test.startsWith("tests/cli/")) return [];
	const file = test.slice("tests/cli/".length);
	const suffix = TEST_SUFFIX.find((candidate) => file.endsWith(candidate));
	if (suffix === undefined) return [];
	const stem = file.slice(0, -suffix.length);
	return ["scripts", "src", "extensions"].flatMap((dir) => [".sh", ".py", ".ts"].map((ext) => `${dir}/${stem}${ext}`)).filter((candidate) => files.has(candidate));
}
// SIBLINGTEST1 (ompkit-8rteu): a changed code path selects a test beside it with the same
// stem (extensions/foo.ts -> extensions/foo.test.ts, scripts/bar.sh -> scripts/bar.test.sh),
// even when that suite reaches the code only through a runtime path no static edge shows.
function siblingTests(path: string, files: ReadonlySet<string>): string[] {
	if (isTestFile(path) || path.startsWith(FIXTURE_DIR)) return [];
	if (!SCANNED_EXT.some((ext) => path.endsWith(ext))) return [];
	const slash = path.lastIndexOf("/");
	const dir = slash === -1 ? "" : path.slice(0, slash);
	const name = path.slice(slash + 1);
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return [];
	const stem = name.slice(0, dot);
	const prefix = dir ? `${dir}/` : "";
	return TEST_SUFFIX.map((suffix) => `${prefix}${stem}${suffix}`).filter((test) => files.has(test));
}

// A covering suite not named after its stem is an explicit fallback pair.
const SCRIPT_TEST_PAIRS: Record<string, readonly string[]> = {
	"scripts/check-push-identity.sh": ["tests/cli/push-identity-startup.test.ts"],
};

/** Tracked index paths when ROOT is a git toplevel (else null): --scan-only ignores untracked files. */
async function trackedAtRoot(root: string): Promise<ReadonlySet<string> | null> {
	try {
		const { runSync } = await import("../src/kitlib/run.ts");
		const top = runSync(["git", "-C", root, "rev-parse", "--show-toplevel"], { deadline_s: 5000 });
		if (top.rc !== 0) return null;
		const topPath = Buffer.from(top.stdout).toString().trim();
		if (topPath === "" || realpathSync(topPath) !== realpathSync(root)) return null;
		const listed = runSync(["git", "-C", root, "ls-files", "-z"], { deadline_s: 5000 });
		if (listed.rc !== 0) return null;
		return new Set(Buffer.from(listed.stdout).toString().split("\0").filter((path) => path !== ""));
	} catch { return null; }
}

export function selectAffected(root: string, changed: readonly string[], tracked?: ReadonlySet<string>): Selection {
	const walked = walk(root);
	const all = tracked ? walked.filter((path) => tracked.has(path)) : walked;
	const files = new Set(all);
	const changes = tracked ? changed.filter((path) => tracked.has(path)) : changed;
	// importers[x] = sources whose import graph reaches x in one step; namers[x] = sources that name
	// x as a literal path. Imports are followed transitively. A naming edge counts only as the first
	// hop from a changed file: a test that spawns src/cli.ts runs when cli.ts itself changes, not
	// whenever any module cli.ts imports changes (that would select every CLI suite for every src
	// edit, ~55 suites, which is CI's full run, not an affected set).
	const importers = new Map<string, Set<string>>();
	const namers = new Map<string, Set<string>>();
	const edge = (graph: Map<string, Set<string>>, from: string, to: string) => {
		if (from === to) return;
		let set = graph.get(to);
		if (!set) graph.set(to, (set = new Set()));
		set.add(from);
	};
	// FRESHGATEFIXTURE1 (ompkit-fp72.120.16.87): two dependency kinds the gate missed on 2026-11-02, each costing a
	// release full-suite cycle: a test that reads a fixture by joined path segments (join(root, "tests", "fixtures",
	// "legacy-suite-metrics.patch")) and a Python test that imports a script module after sys.path.insert.
	const fixtureByBase = new Map<string, string[]>();
	for (const rel of all) {
		if (!rel.startsWith(FIXTURE_DIR)) continue;
		const base = rel.slice(rel.lastIndexOf("/") + 1);
		fixtureByBase.set(base, [...(fixtureByBase.get(base) ?? []), rel]);
	}
	// EMBEDDEP1: input -> outputs generated from it, from every producer's declared EMBEDS data.
	const embedOutputs = new Map<string, string[]>();
	// TREESCAN1: test -> globs of the tree it declares it scans (scan-marker comment lines).
	const scanGlobs = new Map<string, string[]>();
	// AFFECTEDCALLERS1: test -> its text, so rule (f) parses literals only for candidate suites.
	const testTexts = new Map<string, string>();
	const pinnedSet = new Set<string>();
	// Rule loaders are the exported `loadRule*` functions; callers are every source calling one.
	const loaderNames = new Set<string>();
	const ruleTexts = new Map<string, string>();
	for (const rel of all) {
		if (!SCANNED_EXT.some((ext) => rel.endsWith(ext))) continue;
		const text = readFileSync(join(root, rel), "utf8");
		if (rel.endsWith(".py") && !isTestFile(rel) && !rel.startsWith(FIXTURE_DIR) && text.includes(EMBEDS_MARKER)) {
			for (const [output, inputs] of Object.entries(declaredEmbeds(text, rel))) {
				for (const input of inputs) embedOutputs.set(input, [...(embedOutputs.get(input) ?? []), output]);
			}
		}
		if (!rel.startsWith(FIXTURE_DIR) && text.includes("loadRule")) {
			ruleTexts.set(rel, text);
			if (text.includes("export function loadRule") && SOURCE_EXT.some((ext) => rel.endsWith(ext))) {
				try {
					for (const name of new Bun.Transpiler({ loader: loaderFor(rel) }).scan(text).exports) {
						if (name.startsWith("loadRule")) loaderNames.add(name);
					}
				} catch { /* An unparsable module exports no loader. */ }
			}
		}
		if (SOURCE_EXT.some((ext) => rel.endsWith(ext))) {
			let imports: { path: string }[] = [];
			try { imports = new Bun.Transpiler({ loader: loaderFor(rel) }).scanImports(text); }
			catch { /* An unparsable source still contributes its literal path references below. */ }
			for (const item of imports) {
				const target = resolveSpecifier(files, rel, item.path);
				if (target) edge(importers, rel, target);
			}
		}
		if (rel.endsWith(".py")) {
			for (const module of pythonImports(text)) {
				for (const target of [join(dirname(rel), `${module}.py`), `scripts/${module}.py`]) {
					if (files.has(target)) edge(importers, rel, target);
				}
			}
		}
		for (const target of referencedPaths(text, files, rel)) {
			if (isTestFile(rel) || SCANNED_EXT.some((ext) => target.endsWith(ext)) || NAMED_DATA_EXT.some((ext) => target.endsWith(ext))) edge(namers, rel, target);
		}
		if (isTestFile(rel)) {
			const globs = declaredScanGlobs(text);
			if (globs.length > 0) scanGlobs.set(rel, globs);
			testTexts.set(rel, text);
			for (const target of suiteNamedTargets(rel, files)) edge(namers, rel, target);
			for (const [base, fixtures] of fixtureByBase) {
				if (!text.includes(`"${base}"`) && !text.includes(`'${base}'`)) continue;
				for (const fixture of fixtures) edge(namers, rel, fixture);
			}
		}
	}
	const reasons = new Map<string, string>();
	// Hops from the nearest change: 0 for a changed test, 1 for a direct importer or namer, and so on.
	const distance = new Map<string, number>();
	const select = (test: string, origin: string, hops: number) => {
		if (!isTestFile(test) || !files.has(test)) return;
		if (!reasons.has(test)) reasons.set(test, origin);
		if (hops < (distance.get(test) ?? Number.POSITIVE_INFINITY)) distance.set(test, hops);
	};
	// Every test reaching START: START itself, its namers one hop, then importers transitively.
	const reach = (start: string, origin: string, offset: number) => {
		if (!files.has(start)) return;
		const seen = new Map<string, number>([[start, offset]]);
		const queue = [start];
		for (const namer of namers.get(start) ?? []) {
			if (!seen.has(namer)) { seen.set(namer, offset + 1); queue.push(namer); }
		}
		while (queue.length > 0) {
			const node = queue.shift() as string;
			const hops = seen.get(node) as number;
			select(node, origin, hops);
			for (const next of importers.get(node) ?? []) {
				if (!seen.has(next)) { seen.set(next, hops + 1); queue.push(next); }
			}
		}
	};
	const callers = [...ruleTexts].filter(([, text]) => [...loaderNames].some((name) => text.includes(`${name}(`)));
	for (const start of changes) {
		reach(start, start, 0);
		for (const test of [...siblingTests(start, files), ...(SCRIPT_TEST_PAIRS[start] ?? [])]) select(test, start, 1);
		// A generated output changes with its input, so every test reaching the output is affected.
		for (const output of embedOutputs.get(start) ?? []) reach(output, start, 1);
		// EXTLOADGATE1 (ompkit-1ra0d.107): shipped extensions load unbundled in the package with src/
		// outside it, so any change to an extensions/*.ts source or the packaged root package.json
		// affects the extension load gate suite even when no static edge reaches it (a8374beb7f
		// shipped a ../src/ import the commit gate never ran).
		if (start === "package.json" || (start.startsWith("extensions/") && start.endsWith(".ts"))) {
			select("tests/cli/package-release.test.ts", start, 1);
		}
		// SAME-SUBJECT SUITE (ompkit-huwrf): a composite source name selects the suite directory named by
		// any of its hyphen/underscore tokens (src/bead-pipeline.ts -> tests/pipeline/**), so a spawned
		// script, an env-overridden dynamic import, or a sibling test with no static edge still runs.
		if (start.startsWith("src/") && SOURCE_EXT.some((ext) => start.endsWith(ext))) {
			const stem = start.slice("src/".length, start.lastIndexOf("."));
			const tokens = stem.split(/[-_]/);
			if (tokens.length > 1) {
				for (const token of new Set(tokens)) {
					if (!token || Object.hasOwn(SUITE_SUBJECT_EXCLUDE, token)) continue;
					const prefix = `tests/${token}/`;
					for (const test of all) if (test.startsWith(prefix) && isTestFile(test)) select(test, start, 1);
				}
			}
		}
		// CLIGUARDPIN1: a change to the command registry keeps its stock-runner guard past the budget;
		// a tree missing that guard cannot claim the route is covered.
		if (STOCK_RUNNER_REGISTRY.includes(start)) {
			if (!files.has(STOCK_RUNNER_GUARD)) throw new Error(`stock-runner guard ${STOCK_RUNNER_GUARD} is missing on ${start}`);
			select(STOCK_RUNNER_GUARD, start, 1);
			pinnedSet.add(STOCK_RUNNER_GUARD);
		}
		// TREESCAN1: a change adding or modifying a file under a test's declared scanned scope selects
		// that test, even when no import or naming edge reaches the change (a new file has no importers
		// yet). One hop, like any naming edge.
		for (const [test, globs] of scanGlobs) {
			if (!globs.some((glob) => scanGlobMatches(glob, start))) continue;
			select(test, start, 1);
			if (files.has(test)) pinnedSet.add(test);
		}
		// AFFECTEDCALLERS1 rule (f): every directory component of the changed path and its basename
		// held as separate string literals in one suite (join(root, "scripts", file) over bare names).
		const slash = start.lastIndexOf("/");
		if (slash > 0) {
			const parts = start.slice(0, slash).split("/");
			const basename = start.slice(slash + 1);
			const needed = [...parts, basename];
			for (const [test, text] of testTexts) {
				// Cheap quote-bounded check first; only candidates pay for comment-aware parsing.
				if (!needed.every((part) => text.includes(`"${part}"`) || text.includes(`'${part}'`) || text.includes("`" + part + "`"))) continue;
				const literals = stringLiterals(text, test);
				if (needed.every((part) => literals.has(part))) select(test, `${start} (dir-and-basename)`, 1);
			}
		}
		// A rule file PACK/ID.md: tests that load ID through a loader, and the sources loading the
		// whole PACK with the tests that import or spawn them (one hop: the harness's own suites).
		const parts = start.split("/");
		if (parts.length !== 2 || !start.endsWith(".md")) continue;
		const [pack, file] = parts as [string, string];
		const id = file.slice(0, -".md".length);
		const quoted = (word: string, text: string) => text.includes(`"${word}"`) || text.includes(`'${word}'`) || text.includes(`\`${word}\``);
		for (const [rel, text] of callers) {
			if (quoted(id, text)) select(rel, start, 1);
			if (!quoted(pack, text)) continue;
			select(rel, start, 1);
			for (const user of [...(importers.get(rel) ?? []), ...(namers.get(rel) ?? [])]) select(user, start, 2);
		}
	}
	// A shared runtime changed: the plan is FULL, every test is affected.
	const full = FULL_SUITE_TRIGGERS.filter((trigger) => changes.includes(trigger));
	if (full.length > 0) {
		const farthest = Math.max(0, ...distance.values()) + 1;
		for (const test of all) select(test, `${full[0]} (shared runtime, FULL plan)`, farthest);
	}
	return { tests: [...reasons.keys()].sort(), reasons, distance, full, pinned: [...pinnedSet].sort() };
}

// A file with no CI timing is planned at 10 s.
const UNTIMED_MS = 10_000;

/**
 * Wall-budget plan (CIGATE1 rule 3): tests in nearest-first order, kept while the predicted wall of
 * K workers, max(total / K, longest file), stays within the budget. A changed test file, and the
 * first test, always run; whatever does not fit is deferred to CI by name.
 * TREESCAN1: a test pinned to its declared scanned scope always runs, even over budget. A deferred
 * scope suite is a skipped lint: the next new file under that scope would land unjudged, the exact
 * PIPELINE1 miss, and the verdict would still print PARTIAL rc 0.
 */
export function planBudget(tests: readonly string[], changed: ReadonlySet<string>, durations: Readonly<Record<string, number>>, budgetMs: number, workers: number, pinned: ReadonlySet<string> = new Set()): { run: string[]; deferred: string[]; predictedMs: number } {
	const run: string[] = [];
	const deferred: string[] = [];
	let total = 0;
	let longest = 0;
	for (const test of tests) {
		const ms = durations[test] ?? UNTIMED_MS;
		const predicted = Math.max((total + ms) / workers, Math.max(longest, ms));
		if (pinned.has(test) || changed.has(test) || run.length === 0 || predicted <= budgetMs) {
			run.push(test);
			total += ms;
			longest = Math.max(longest, ms);
		} else deferred.push(test);
	}
	return { run, deferred, predictedMs: Math.max(total / workers, longest) };
}

const USAGE = "usage: affected-tests.ts --root DIR [--changed-file PATH ...] [--explain] [--order path|distance] [--status-out FILE] [--scan-only]\n" +
	"       affected-tests.ts --plan [--root DIR] --budget-secs N --workers K [--timings FILE ...] [--deferred-out FILE] [--changed-file PATH ...] -- TEST...\n" +
	"       affected-tests.ts --root DIR --importers [--changed-file PATH ...]\n";

export async function runAffectedTests(argv: readonly string[]): Promise<number> {
	let root = "";
	let explain = false;
	let importersOnly = false;
	let order = "path";
	let plan = false;
	let scanOnly = false;
	let budgetSecs = Number.NaN;
	let workers = Number.NaN;
	const timings: string[] = [];
	let deferredOut = "";
	let statusOut = "";
	const changed: string[] = [];
	let i = 0;
	for (; i < argv.length; i++) {
		const arg = argv[i];
		const value = argv[i + 1];
		if (arg === "--") { i++; break; }
		if (arg === "--explain") explain = true;
		else if (arg === "--importers") importersOnly = true;
		else if (arg === "--plan") plan = true;
		else if (arg === "--scan-only") scanOnly = true;
		else if (value === undefined) { process.stderr.write(USAGE); return 2; }
		else if (arg === "--root") { root = value; i++; }
		else if (arg === "--changed-file") { changed.push(value); i++; }
		else if (arg === "--order" && (value === "path" || value === "distance")) { order = value; i++; }
		else if (arg === "--budget-secs") { budgetSecs = Number(value); i++; }
		else if (arg === "--workers") { workers = Number(value); i++; }
		else if (arg === "--timings") { timings.push(value); i++; }
		else if (arg === "--deferred-out") { deferredOut = value; i++; }
		else if (arg === "--status-out") { statusOut = value; i++; }
		else { process.stderr.write(USAGE); return 2; }
	}
	if (plan) {
		if (!(budgetSecs > 0) || !Number.isInteger(workers) || workers < 1) { process.stderr.write(USAGE); return 2; }
		// Later tables override earlier ones: the committed CI table first, then this machine's measured
		// bun and script tables (GATESPEED1: the CI table has no shell suites, so 56 suites measured at
		// up to 440 s were each planned at the 10 s default and every scripts push blew the budget).
		const durations: Record<string, number> = {};
		for (const table of timings) {
			if (!existsSync(table)) continue;
			const parsed: unknown = JSON.parse(readFileSync(table, "utf8"));
			if (typeof parsed === "object" && parsed !== null && "files" in parsed && typeof parsed.files === "object" && parsed.files !== null)
				Object.assign(durations, parsed.files as Record<string, number>);
		}
		// TREESCAN1: with --root, the plan pins tests whose declared scanned scope covers a changed
		// path: a deferred scope suite is a skipped lint. Without --root there is no tree to read
		// declarations from, so nothing is pinned.
		let pinned = new Set<string>();
		if (root && existsSync(root) && statSync(root).isDirectory()) {
			try { pinned = new Set(selectAffected(root, changed.filter((path) => path !== "")).pinned); }
			catch (error) {
				process.stderr.write(`affected-tests: ${error instanceof Error ? error.message : String(error)}\n`);
				return 2;
			}
		}
		const result = planBudget(argv.slice(i).filter((test) => test !== ""), new Set(changed), durations, budgetSecs * 1000, workers, pinned);
		for (const test of result.run) process.stdout.write(`${test}\n`);
		if (deferredOut) writeFileSync(deferredOut, result.deferred.map((test) => `${test}\n`).join(""), { flag: "a" });
		process.stderr.write(`affected-tests plan: run ${result.run.length}, defer ${result.deferred.length}, predicted ${Math.round(result.predictedMs / 1000)} s on ${workers} workers against a ${budgetSecs} s budget\n`);
		for (const test of result.deferred) process.stderr.write(`focused: deferred ${test} (over the ${budgetSecs} s wall budget); the release's full suite runs it\n`);
		return 0;
	}
	if (!root || !existsSync(root) || !statSync(root).isDirectory()) {
		process.stderr.write(`affected-tests: --root is not a directory: ${root || "(missing)"}\n`);
		return 2;
	}
	if (importersOnly) {
		for (const importer of findImportersOfDeleted(root, changed.filter((path) => path !== ""))) process.stdout.write(`${importer}\n`);
		return 0;
	}
	if (scanOnly) {
		const tracked = await trackedAtRoot(root);
		let selection: Selection;
		try { selection = selectAffected(root, changed.filter((path) => path !== ""), tracked ?? undefined); }
		catch (error) {
			process.stderr.write(`affected-tests: ${error instanceof Error ? error.message : String(error)}\n`);
			return 2;
		}
		for (const test of selection.pinned) process.stdout.write(`${test}\n`);
		if (explain) for (const test of selection.pinned) process.stderr.write(`affected: ${test} <- ${selection.reasons.get(test)} (${selection.distance.get(test)} hops)\n`);
		if (statusOut) writeFileSync(statusOut, selection.full.length > 0 ? `FULL ${selection.full.join(",")}\n` : "SELECTED\n");
		if (selection.pinned.length > 0) process.stderr.write(`affected-tests scan-only: ${selection.pinned.length} pinned source-scan test(s) from ${changed.length} changed paths under ${relative(process.cwd(), root) || "."}\n`);
		return 0;
	}
	let selection: Selection;
	try { selection = selectAffected(root, changed.filter((path) => path !== "")); }
	catch (error) {
		process.stderr.write(`affected-tests: ${error instanceof Error ? error.message : String(error)}\n`);
		return 2;
	}
	const { tests: byPath, reasons, distance, full } = selection;
	const tests = order === "distance"
		? [...byPath].sort((left, right) => (distance.get(left) ?? 0) - (distance.get(right) ?? 0) || left.localeCompare(right))
		: byPath;
	for (const test of tests) process.stdout.write(`${test}\n`);
	if (explain) for (const test of tests) process.stderr.write(`affected: ${test} <- ${reasons.get(test)} (${distance.get(test)} hops)\n`);
	if (statusOut) writeFileSync(statusOut, full.length > 0 ? `FULL ${full.join(",")}\n` : "SELECTED\n");
	if (full.length > 0) {
		process.stderr.write(`affected-tests: FULL plan: ${full.join(", ")} ${full.length === 1 ? "is a shared runtime" : "are shared runtimes"}, so all ${tests.length} test files are affected from ${changed.length} changed paths under ${relative(process.cwd(), root) || "."}\n`);
		return 0;
	}
	const direct = tests.filter((test) => distance.get(test) === 0).length;
	process.stderr.write(`affected-tests: ${tests.length} selected (${direct} changed, ${tests.length - direct} reach a changed path) from ${changed.length} changed paths under ${relative(process.cwd(), root) || "."}\n`);
	return 0;
}

if (import.meta.main) runAffectedTests(process.argv.slice(2)).then((code) => process.exit(code));

