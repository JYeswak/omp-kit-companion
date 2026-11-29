/**
 * skill-manual: generate the `skills.manualSkills` list that keeps a small core in a seat's `<skills>` catalog.
 *
 * `manualSkills` (OMP >= 18.17) keeps matching skills loaded and reachable through skill://NAME and
 * /skill:NAME but removes them from the model's catalog, the same as frontmatter `hide: true`. Unlike
 * `includeSkills` it never makes a skill unreachable, so a hidden skill stays findable through skill_search
 * and readable once found. The setting is glob patterns matched with Bun.Glob; a single extglob negation
 * pattern expresses "everything except the core".
 *
 * Nothing here runs a model or reads a skill body. The core is a decision the operator owns: a file of names,
 * a --core list, or a ranking derived from how many session transcripts actually read each skill.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { YAML } from "bun";
import { planMutation, type Image, type MutationPlan } from "./mutations.ts";

export const DEFAULT_TOP = 25;

export class SkillManualError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = "SkillManualError";
	}
}

export type ManualPlan = {
	core: string[];
	patterns: string[];
	/** Skills the patterns hide, in name order. */
	hidden: string[];
	total: number;
	/** Core names the discovery did not list: a typo or a removed skill, reported and not planned around. */
	unknown_core: string[];
};

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;

/**
 * `names` is every discoverable skill; `core` the ones to keep listed. OMP matches each pattern with Bun.Glob,
 * which has extglob negation, so one pattern `!(a|b|c)` hides every name except the core, and a skill
 * installed tomorrow is hidden by default instead of silently re-entering the catalog. The negation does not
 * match a name containing a slash, so namespaced collision aliases (plugin/name) are hidden by the one-level
 * namespace glob, or by their own names when a namespaced core skill exists. The plan is verified with Bun.Glob
 * against the full name list: it must hide exactly the non-core set, never a core skill.
 */
export function planManual(names: readonly string[], core: readonly string[]): ManualPlan {
	const all = [...new Set(names)].sort();
	const known = new Set(all);
	const keep = [...new Set(core.filter(name => known.has(name)))].sort();
	const flat = keep.filter(name => !name.includes("/"));
	if (flat.length === 0) throw new SkillManualError("CORE_EMPTY", "the core needs at least one skill whose name has no '/'");
	const unsafe = flat.filter(name => !SAFE_NAME.test(name));
	if (unsafe.length > 0) throw new SkillManualError("UNSAFE_NAME", `core names with glob metacharacters cannot be written as a pattern: ${unsafe.join(", ")}`);
	const namespaced = all.filter(name => name.includes("/") && !keep.includes(name));
	const patterns = [`!(${flat.join("|")})`];
	if (namespaced.length > 0) patterns.push(...(keep.length === flat.length ? ["*/*"] : namespaced));
	const hidden = verifyPlan(all, keep, patterns);
	return { core: keep, patterns, hidden, total: all.length, unknown_core: core.filter(name => !known.has(name)) };
}

/**
 * The self-check: evaluate the patterns with Bun.Glob (OMP's matcher) over every discoverable name. They must hide
 * exactly the non-core set; a pattern that leaks a core skill or misses a non-core one is a refusal, not a plan.
 */
export function verifyPlan(all: readonly string[], keep: readonly string[], patterns: readonly string[]): string[] {
	const globs = patterns.map(pattern => new Bun.Glob(pattern));
	const hidden = all.filter(name => globs.some(glob => glob.match(name)));
	const hiddenSet = new Set(hidden);
	const leaked = keep.filter(name => hiddenSet.has(name));
	const missed = all.filter(name => !keep.includes(name) && !hiddenSet.has(name));
	if (leaked.length > 0 || missed.length > 0)
		throw new SkillManualError("PLAN_UNVERIFIED", `patterns do not hide exactly the non-core set (hides core: ${leaked.join(",") || "none"}; misses: ${missed.slice(0, 5).join(",") || "none"})`);
	return hidden;
}

/**
 * Skills a seat must always see regardless of read counts: the rules agents are told to read first and the
 * guards whose absence from the catalog would hide an obligation. A shipped default; `--must-keep FILE` replaces it.
 */
export const DEFAULT_MUST_KEEP: readonly string[] = [
	"how-we-work", "secret-emission-discipline", "dcg", "sbh", "ovnfs", "fleet-board", "verification-before-completion",
	"omp-kit-guide", "omp-kit-native", "zeststream-tmp", "beads-br", "commit",
];

export type SkillUsage = { name: string; sessions: number; reads: number };
export type UsageScan = { usage: SkillUsage[]; files_scanned: number; files_skipped_oversize: number; bytes_scanned: number; truncated: boolean };

const SKILL_REF = /(?:skill:\/\/|\/skills\/)([A-Za-z0-9][A-Za-z0-9_.-]*)/g;
const CHUNK_BYTES = 8 * 1024 * 1024;
const FILE_BYTES_MAX = 512 * 1024 * 1024;
const TOTAL_BYTES_MAX = 4 * 1024 * 1024 * 1024;
const LINE_BYTES_MAX = 16 * 1024 * 1024;
const WALK_DEPTH_MAX = 4;

export function* jsonlLines(path: string, chunkBytes = CHUNK_BYTES): Generator<string> {
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.alloc(chunkBytes);
		let carry = "";
		for (;;) {
			const bytes = readSync(fd, buffer, 0, buffer.length, null);
			if (bytes === 0) break;
			const parts = (carry + buffer.toString("utf8", 0, bytes)).split("\n");
			carry = parts.pop() ?? "";
			if (carry.length > LINE_BYTES_MAX) carry = "";
			yield* parts;
		}
		if (carry) yield carry;
	} finally { closeSync(fd); }
}

export function readsOf(line: string): string[] {
	if (!line.includes('"toolCall"') || (!line.includes("skill://") && !line.includes("/SKILL.md"))) return [];
	let row: unknown;
	try { row = JSON.parse(line); } catch { return []; }
	const names: string[] = [];
	const content = typeof row === "object" && row !== null && "message" in row && typeof row.message === "object" && row.message !== null && "content" in row.message ? row.message.content : null;
	if (!Array.isArray(content)) return names;
	for (const block of content) {
		if (typeof block !== "object" || block === null || !("type" in block) || block.type !== "toolCall") continue;
		if (!("name" in block) || (block.name !== "read" && block.name !== "bash") || !("arguments" in block)) continue;
		for (const match of JSON.stringify(block.arguments).matchAll(SKILL_REF)) if (match[1]) names.push(match[1].replace(/\.$/, ""));
	}
	return names;
}

/**
 * Per skill: the session files whose assistant tool calls (read or bash) named it as skill://NAME or
 * .../skills/NAME/SKILL.md, and the total of such calls. A tool result that merely mentions a skill does not count.
 * `now` and the mtime window bound the files; subagent sessions are files too, so they count as sessions.
 */
export function scanSkillUsage(sessionRoots: readonly string[], days: number, known: ReadonlySet<string>, now = Date.now(), deadlineMs = 120_000): UsageScan {
	const cutoff = now - days * 86_400_000;
	const files: string[] = [];
	const walk = (dir: string, depth: number): void => {
		let names: string[];
		try { names = readdirSync(dir); } catch { return; }
		for (const name of names.sort()) {
			const path = join(dir, name);
			let stat;
			try { stat = lstatSync(path); } catch { continue; }
			if (stat.isSymbolicLink()) continue;
			if (stat.isDirectory()) { if (depth < WALK_DEPTH_MAX) walk(path, depth + 1); continue; }
			if (stat.isFile() && name.endsWith(".jsonl") && stat.mtimeMs >= cutoff) files.push(path);
		}
	};
	for (const root of sessionRoots) walk(root, 0);
	const sessions = new Map<string, Set<string>>();
	const reads = new Map<string, number>();
	const scan = { files_scanned: 0, files_skipped_oversize: 0, bytes_scanned: 0, truncated: false };
	const started = performance.now();
	for (const path of files) {
		if (scan.bytes_scanned >= TOTAL_BYTES_MAX || performance.now() - started > deadlineMs) { scan.truncated = true; break; }
		let size: number;
		try { size = lstatSync(path).size; } catch { continue; }
		if (size > FILE_BYTES_MAX) { scan.files_skipped_oversize += 1; continue; }
		scan.files_scanned += 1;
		scan.bytes_scanned += size;
		try {
			for (const line of jsonlLines(path)) {
				for (const name of readsOf(line)) {
					if (!known.has(name)) continue;
					reads.set(name, (reads.get(name) ?? 0) + 1);
					(sessions.get(name) ?? sessions.set(name, new Set()).get(name)!).add(path);
				}
			}
		} catch { continue; }
	}
	const usage = [...reads].map(([name, count]): SkillUsage => ({ name, sessions: sessions.get(name)!.size, reads: count }))
		.sort((a, b) => b.sessions - a.sessions || b.reads - a.reads || (a.name < b.name ? -1 : 1));
	return { usage, ...scan };
}

/** The session roots OMP writes transcripts to: the default agent and every named profile. */
export function sessionRoots(home: string): string[] {
	const roots = [join(home, ".omp", "agent", "sessions")];
	try {
		for (const profile of readdirSync(join(home, ".omp", "profiles")).sort()) roots.push(join(home, ".omp", "profiles", profile, "agent", "sessions"));
	} catch { /* no named profiles */ }
	return roots;
}

/* ---- config.yml edit: only the skills.manualSkills block, every other byte preserved ---- */

const indentOf = (line: string): number => line.length - line.trimStart().length;
const blank = (line: string): boolean => line.trim() === "" || line.trimStart().startsWith("#");
const INSERTED_SKILLS = "skills: # omp-kit inserted";
const LOG_QUERIES_KEY = "manualSkills: # omp-kit log-queries";
const SKILLS_HEADER = /^skills:[ \t]*(?:#[^\r]*)?\r?$/;
const LOG_CONFIG_BYTES_MAX = 1 << 20;

function manualBlock(lines: readonly string[], skillsAt: number) {
	let end = skillsAt + 1;
	while (end < lines.length && (blank(lines[end]!) || indentOf(lines[end]!) > 0)) end += 1;
	while (end > skillsAt + 1 && blank(lines[end - 1]!)) end -= 1;
	const child = lines.slice(skillsAt + 1, end);
	const firstKey = child.find(line => !blank(line));
	const indent = firstKey === undefined ? 2 : indentOf(firstKey);
	const keyAt = child.findIndex(line => indentOf(line) === indent && line.trimStart().startsWith("manualSkills:"));
	let valueEnd = keyAt + 1;
	for (let i = valueEnd; keyAt >= 0 && i < child.length; i += 1) {
		const line = child[i]!;
		if (blank(line)) continue;
		if (indentOf(line) <= indent && !line.trimStart().startsWith("- ")) break;
		valueEnd = i + 1;
	}
	return { child, end, indent, keyAt, valueEnd };
}

/** Only the named profile's own canary marker grants consent; do not consult inherited settings. */
export function profileLogsSkillQueries(home: string, profile: string, agentOverride?: string): boolean {
	const dir = profileAgentDir(home, profile);
	if (agentOverride !== undefined && dir !== agentOverride) return false;
	try {
		const fd = openSync(join(dir, "config.yml"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.size > LOG_CONFIG_BYTES_MAX || stat.size === 0) return false;
			const bytes = Buffer.alloc(stat.size);
			if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return false;
			const text = bytes.toString("utf8");
			if (!text.includes(LOG_QUERIES_KEY)) return false;
			const lines = text.replace(/^\uFEFF/, "").split("\n");
			const skillsAt = lines.findIndex(line => SKILLS_HEADER.test(line));
			if (skillsAt < 0) return false;
			const { child, keyAt } = manualBlock(lines, skillsAt);
			return child[keyAt]?.trim() === LOG_QUERIES_KEY;
		} finally {
			closeSync(fd);
		}
	} catch { return false; }
}

/** `patterns === null` removes the block. Throws SkillManualError("UNSUPPORTED_SHAPE") rather than guess at flow-style YAML. */
export function setManualSkills(text: string, patterns: readonly string[] | null, logQueries = false): string {
	const before = YAML.parse(text) as unknown;
	if (before !== null && (typeof before !== "object" || Array.isArray(before))) throw new SkillManualError("UNSUPPORTED_SHAPE", "config root is not a mapping");
	const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
	const lines = text.slice(bom.length).split("\n");
	const skillsAt = lines.findIndex(line => SKILLS_HEADER.test(line));
	const expected = structuredClone((before ?? {}) as Record<string, unknown>);
	if (skillsAt < 0 && Object.hasOwn(expected, "skills")) throw new SkillManualError("UNSUPPORTED_SHAPE", "top-level skills is not a block mapping");
	if (skillsAt < 0 && patterns === null) return text;
	const cr = text.includes("\r\n") ? "\r" : "";
	const block = (indent: number) => patterns === null ? [] : [
		`${" ".repeat(indent)}${logQueries ? LOG_QUERIES_KEY : "manualSkills:"}`,
		...patterns.map(pattern => `${" ".repeat(indent + 2)}- ${JSON.stringify(pattern)}`),
	];
	const skills = typeof expected.skills === "object" && expected.skills !== null ? expected.skills as Record<string, unknown> : {};
	if (skillsAt < 0) {
		// Insert before content (after an optional document header), never after a block scalar or into its EOF.
		let at = 0;
		for (let i = 0; i < lines.length; i += 1) {
			const line = lines[i]!;
			if (/^---(?:[ \t]+#[^\r]*)?[ \t]*\r?$/.test(line)) { at = i + 1; break; }
			if (!blank(line) && !line.startsWith("%")) break;
		}
		lines.splice(at, 0, ...[INSERTED_SKILLS, ...block(2)].map(line => line + cr));
	} else {
		const { child, end, indent, keyAt, valueEnd } = manualBlock(lines, skillsAt);
		if (keyAt < 0 && patterns === null) return text;
		if (keyAt >= 0 && patterns !== null &&
			JSON.stringify(skills.manualSkills) === JSON.stringify(patterns) && (child[keyAt]!.trim() === LOG_QUERIES_KEY) === logQueries) return text;
		if (keyAt >= 0) lines.splice(skillsAt + 1 + keyAt, valueEnd - keyAt);
		if (patterns !== null) {
			const at = keyAt < 0 ? skillsAt + 1 : end - (valueEnd - keyAt);
			lines.splice(at, 0, ...block(indent).map((line, i, blockLines) => line + (at < lines.length || i < blockLines.length - 1 ? cr : "")));
		} else if (lines[skillsAt]!.trimEnd() === INSERTED_SKILLS && Object.keys(skills).length === 1) {
			lines.splice(skillsAt, 1);
		}
	}
	const result = bom + lines.join("\n");
	if (logQueries && Buffer.byteLength(result) > LOG_CONFIG_BYTES_MAX) throw new SkillManualError("UNSUPPORTED_SHAPE", "profile config is too large for the canary log consent check");
	if (patterns === null) delete skills.manualSkills; else skills.manualSkills = [...patterns];
	if (Object.keys(skills).length > 0) expected.skills = skills;
	else if (lines[skillsAt] && SKILLS_HEADER.test(lines[skillsAt]!)) expected.skills = null;
	else delete expected.skills;
	let after: unknown;
	try { after = YAML.parse(result); } catch { throw new SkillManualError("EDIT_UNVERIFIED", "the edited config does not parse; nothing was written"); }
	if (JSON.stringify(sortKeys(after ?? {})) !== JSON.stringify(sortKeys(expected))) throw new SkillManualError("EDIT_UNVERIFIED", "the edited config differs from the intended change beyond skills.manualSkills; nothing was written");
	return result;
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, sortKeys(item)]));
	return value;
}

/** Patterns currently set in a config's skills.manualSkills (empty when none). */
export function currentManualSkills(text: string): string[] {
	const data = YAML.parse(text) as unknown;
	const skills = typeof data === "object" && data !== null && "skills" in data ? data.skills : null;
	const list = typeof skills === "object" && skills !== null && "manualSkills" in skills ? skills.manualSkills : null;
	return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

export type ProfileConfig = { profile: string; path: string; bytes: Buffer; image: Image };

const profileAgentDir = (home: string, profile: string) =>
	profile === "default" ? join(home, ".omp", "agent") : join(home, ".omp", "profiles", profile, "agent");

/** Profile config.yml, never a symlink, never beside a second config file that also sets manualSkills. */
export function readProfileConfig(home: string, profile: string): ProfileConfig {
	const dir = profileAgentDir(home, profile);
	const path = join(dir, "config.yml");
	let stat;
	try { stat = lstatSync(path); } catch { throw new SkillManualError("NO_CONFIG", `${path} does not exist; the kit creates no profile config unasked`); }
	if (!stat.isFile() || stat.isSymbolicLink()) throw new SkillManualError("UNSAFE_PATH", `${path} is not a regular file`);
	for (const other of ["config.yaml", "config.json", "settings.json"]) {
		let body: string;
		try { body = readFileSync(join(dir, other), "utf8"); } catch { continue; }
		if (body.includes("manualSkills")) throw new SkillManualError("DUAL_CONFIG", `${other} also sets manualSkills beside config.yml; OMP merges them differently, so a one-file edit cannot be proven effective`);
	}
	const bytes = readFileSync(path);
	return { profile, path, bytes, image: { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, mode: stat.mode & 0o7777, uid: stat.uid, gid: stat.gid } };
}

/** One guarded file mutation (receipt + undo through the kit's mutation machinery). */
export function planConfigWrite(stateRoot: string, config: ProfileConfig, next: string): MutationPlan | null {
	const bytes = Buffer.from(next);
	if (bytes.equals(config.bytes)) return null;
	return planMutation({
		stateRoot, roots: [{ id: "profile", path: dirname(config.path) }],
		files: [{ root: "profile", relativePath: "config.yml", expectedBefore: config.image, after: { bytes, mode: config.image.mode, uid: config.image.uid, gid: config.image.gid } }],
	});
}
