/**
 * PLANSKILLS1 slice 2 (ompkit-ilz0d2): bake the skills that already solve a plan section into the
 * plan, before its first review round (J-2026-12-18-46), and refuse a plan whose must-have skill
 * items are neither covered by an acceptance box nor given a written not-applicable reason.
 *
 * Shape: `runPlanningSkills({ plan, rank })` splits the plan into sections, ranks the installed
 * skills per section (the same index `skills find` reads, injected here so tests and the CLI share
 * one code path), and writes `skills.json` beside the plan:
 *   { kind, plan, plan_sha256, corpus_fingerprint, sections: [ { section_id, heading_path,
 *     traits, ranked: [{skill, score}], chosen: [{skill, author?, source?, items: [...]}] } ] }
 * `checkPlanSkills(skillsJson, context)` returns findings; `SKILL_UNCOVERED` is the one that fails
 * `planning score` and shows up in `planning convert --dry-run`.
 *
 * Determinism: sections and rankings are sorted; the corpus fingerprint is a sha256 over the ranked
 * skill names and descriptions, so adding a SKILL.md changes the fingerprint and the ranking without
 * a manual step.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { YAML } from "bun";
import { defaultCachePath, INDEX_SCHEMA, launchProfile } from "./skill-find.ts";

export type PlanSkillItem = { item: string; covered_by: string | null; reason: string | null };
export type PlanSkillChosen = { skill: string; author?: string; source?: string; items: PlanSkillItem[] };
export type PlanSkillRanked = { skill: string; score: number };
export type PlanSkillSection = {
	section_id: string;
	heading_path: string;
	text_sha256: string;
	traits: string[];
	ranked: PlanSkillRanked[];
	chosen: PlanSkillChosen[];
};
export type PlanSkillsDoc = {
	kind: "planning-skills";
	plan: string;
	plan_sha256: string;
	corpus_fingerprint: string;
	sections: PlanSkillSection[];
};
export type PlanSkillFinding = { code: string; section_id: string | null; detail: string; remediation: string };
export type PlanSkillsContext = { planText?: string; corpus?: readonly SkillCorpusRow[] };

/** Always-on families by plan trait (J-2026-12-18-46): a trait makes every family required. */
export const TRAIT_FAMILIES: Record<string, readonly string[]> = {
	cli: ["agent-ergonomics-and-intuitiveness-maximization-for-cli-tools", "canonical-cli-scoping", "shippable-cli-bar"],
	installer: ["installer-workmanship"],
	python: ["python-best-practices"],
	typescript: ["typescript-best-practices"],
	rust: ["rust-best-practices"],
	schema: ["schema-validator-duo", "testing-schema-pinned-fixtures"],
	frontend: ["frontend-foundations"],
	backend: ["backend-foundations"],
	tests_table: ["oracle-gates", "fix-flaky-tests"],
	reproducible: ["how-we-work"],
};

/**
 * Must-have items per family skill. Each item is one alternative group: a covering box satisfies
 * the positive side, or a written reason satisfies the not-applicable side; covering either one
 * side satisfies the item (never both mandatory items).
 */
const SKILL_MUST_ITEMS: Record<string, readonly string[]> = {
	"agent-ergonomics-and-intuitiveness-maximization-for-cli-tools": ["an acceptance box that replays the command with exit-code and stdout/stderr checks, or a written reason the CLI rules do not apply"],
	"canonical-cli-scoping": ["an argv/flag/output scope box, or a written reason it does not apply"],
	"shippable-cli-bar": ["the shippable CLI checklist boxes, or a written reason it does not apply"],
	"installer-workmanship": ["an install/uninstall box, or a written reason no installer ships"],
	"python-best-practices": ["a lint/test box for the Python surface, or a written reason no Python surface ships"],
	"typescript-best-practices": ["a typecheck/test box for the TypeScript surface, or a written reason no TypeScript surface ships"],
	"rust-best-practices": ["a clippy/test box for the Rust surface, or a written reason no Rust surface ships"],
	"schema-validator-duo": ["a schema-validator pair box, or a written reason no schema ships"],
	"testing-schema-pinned-fixtures": ["a schema-pinned fixture box, or a written reason no schema ships"],
	"frontend-foundations": ["a site/frontend check box (story, foundations, direction), or a written reason no frontend ships"],
	"backend-foundations": ["a service contract box, or a written reason no service ships"],
	"oracle-gates": ["the `## Tests` table rows naming the gate rung and planted-negative/mutant for each behaviour, or a written reason no gate table ships"],
	"fix-flaky-tests": ["a determinism rule for every test row, or a written reason no flaky-prone tests ship"],
	"how-we-work": ["the two-machine byte-compare box (how-we-work section 2), or a written reason single-machine work needs no cross-machine compare"],
};

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*)$/;

function hashText(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function finding(code: string, sectionId: string | null, detail: string, remediation: string): PlanSkillFinding {
	return { code, section_id: sectionId, detail, remediation };
}

/** Split a plan into H2/H3 sections at fence depth 0; deterministic and order preserving. */
export function splitPlanSections(planText: string): { heading_path: string; text: string }[] {
	const out: { heading_path: string; text: string }[] = [];
	let h1 = "";
	let stack: { level: number; title: string }[] = [];
	let buf: string[] = [];
	let path = "";
	let inFence = false;
	let marker = "";
	const flush = () => {
		const body = buf.join("\n").trim();
		if (path && body) out.push({ heading_path: path, text: body });
		buf = [];
	};
	for (const line of planText.split("\n")) {
		const fm = FENCE.exec(line);
		if (fm) {
			if (!inFence) {
				inFence = true;
				marker = fm[1]!;
			} else if (fm[1] === marker) inFence = false;
			if (path) buf.push(line);
			continue;
		}
		if (inFence) {
			if (path) buf.push(line);
			continue;
		}
		const hm = HEADING.exec(line);
		if (hm) {
			const level = hm[1]!.length;
			const title = hm[2]!.trim();
			if (level === 1) {
				flush();
				h1 = title;
				stack = [];
				path = "";
				continue;
			}
			if (level === 2 || level === 3) {
				flush();
				while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop();
				stack.push({ level, title });
				path = [h1, ...stack.map((s) => s.title)].filter((p) => p !== "").join(" / ");
				buf = [line];
				continue;
			}
		}
		if (path) buf.push(line);
	}
	flush();
	return out;
}

/** Traits a plan shows; each trait makes its families required. */
export function planTraits(sections: { heading_path: string; text: string }[]): string[] {
	const whole = sections.map((s) => `${s.heading_path}\n${s.text}`).join("\n").toLowerCase();
	const traits: string[] = [];
	const has = (re: RegExp) => re.test(whole);
	if (has(/\bcli\b|--[a-z][a-z-]{2,}|omp-kit [a-z]/)) traits.push("cli");
	if (has(/installer|install\.sh|curl -fsSL/)) traits.push("installer");
	if (has(/python|\.py\b/)) traits.push("python");
	if (has(/typescript|\.ts\b|bun test/)) traits.push("typescript");
	if (has(/\brust\b|cargo|clippy/)) traits.push("rust");
	if (has(/schema|\.jsonl?\b contract|validat/)) traits.push("schema");
	if (has(/frontend|site|page|html|css/)) traits.push("frontend");
	if (has(/service|api|endpoint|worker/)) traits.push("backend");
	if (has(/## tests|gate rung|mutant/)) traits.push("tests_table");
	if (has(/byte-identical|two machines|reproduc/)) traits.push("reproducible");
	return traits.sort();
}

export type RankedSkill = { skill: string; score: number };
export type SkillsRanker = (sectionText: string, sectionHeading: string) => RankedSkill[];
export type SkillCorpusRow = { name: string; description: string; author?: string; source?: string };

function cleanMetaValue(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed === "" || trimmed.toLowerCase() === "null" ? undefined : trimmed;
}

function parseFrontmatterBlock(block: string | undefined): { author?: string; source?: string; description?: string; name?: string; hide?: boolean } {
	if (block === undefined) return {};
	let parsed: unknown = null;
	try {
		parsed = YAML.parse(block);
	} catch {
		parsed = null;
	}
	const data = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
	const metadata = data && typeof data.metadata === "object" && data.metadata !== null && !Array.isArray(data.metadata)
		? data.metadata as Record<string, unknown> : null;
	const author = cleanMetaValue(metadata?.author) ?? cleanMetaValue(data?.author);
	const source = cleanMetaValue(metadata?.source) ?? cleanMetaValue(data?.source);
	const description = typeof data?.description === "string" ? data.description : undefined;
	const name = typeof data?.name === "string" ? data.name : undefined;
	const hide = data?.hide === true || data?.hide === "true" || data?.["disable-model-invocation"] === true || data?.disableModelInvocation === true;
	return { ...(author === undefined ? {} : { author }), ...(source === undefined ? {} : { source }), ...(description === undefined ? {} : { description }),
		...(name === undefined ? {} : { name }), ...(hide ? { hide } : {}) };
}

function frontmatterMeta(block: string | undefined): { author?: string; source?: string } {
	const parsed = parseFrontmatterBlock(block);
	return { ...(parsed.author === undefined ? {} : { author: parsed.author }), ...(parsed.source === undefined ? {} : { source: parsed.source }) };
}

/** Frontmatter author/source (including nested metadata) for one SKILL.md; absent when unreadable. */
export function readSkillMeta(file: string): { author?: string; source?: string } {
	try {
		const text = readFileSync(file, "utf8");
		const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
		return frontmatterMeta(front?.[1]);
	} catch {
		return {};
	}
}

/**
 * Read the installed skills index the same way `skills find` does: name plus description per
 * SKILL.md under each root. Sorted, so the fingerprint and every ranking are deterministic.
 */
export function readSkillCorpus(roots: readonly string[]): SkillCorpusRow[] {
	const out: SkillCorpusRow[] = [];
	for (const root of roots) {
		let entries: string[];
		try {
			entries = readdirSync(root).sort();
		} catch {
			continue;
		}
		for (const entry of entries) {
			const file = join(root, entry, "SKILL.md");
			try {
				if (!statSync(file).isFile()) continue;
			} catch {
				continue;
			}
			const text = readFileSync(file, "utf8");
			const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
			const parsed = parseFrontmatterBlock(front?.[1]);
			if (parsed.hide === true) continue;
			const row: SkillCorpusRow = { name: parsed.name ?? entry, description: (parsed.description ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
				source: parsed.source ?? `root:${basename(root)}` };
			if (parsed.author !== undefined) row.author = parsed.author;
			out.push(row);
		}
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function corpusFingerprint(corpus: readonly SkillCorpusRow[]): string {
	const h = createHash("sha256");
	for (const row of [...corpus].sort((a, b) => a.name.localeCompare(b.name))) h.update(`${row.name}\n${row.description}\n`);
	return h.digest("hex");
}

function skillRootStamp(root: string): string | null {
	try {
		const { mtimeMs } = statSync(root);
		const names: string[] = [];
		for (const entry of readdirSync(root, { withFileTypes: true })) {
			if (entry.isDirectory() || entry.isSymbolicLink()) names.push(entry.name);
		}
		return createHash("sha256").update(JSON.stringify([mtimeMs, names.sort()])).digest("hex");
	} catch {
		return null;
	}
}

export type IndexedSkillEntry = { name: string; description: string; file?: string; source?: string };

/** One builder for both the CLI index entries and score/convert cache entries: same names, normalized descriptions, order. */
export function corpusFromIndexEntries(entries: readonly IndexedSkillEntry[], options: { metadata?: boolean } = {}): SkillCorpusRow[] {
	return entries.map((entry) => {
		const meta = options.metadata === true && typeof entry.file === "string" ? readSkillMeta(entry.file) : {};
		const row: SkillCorpusRow = { name: entry.name, description: entry.description.slice(0, 400), source: meta.source ?? entry.source ?? "unknown" };
		if (meta.author !== undefined) row.author = meta.author;
		return row;
	}).sort((a, b) => a.name.localeCompare(b.name));
}

export type AvailableSkillCorpus = { corpus: SkillCorpusRow[] | null; error: string | null };

/** Synchronous corpus for score/convert from the same skill-find cache entries the CLI index uses; fail closed. */
export function loadAvailableSkillCorpus(options: { planPath?: string; repoPath?: string; env?: NodeJS.ProcessEnv; argv?: readonly string[] } = {}): AvailableSkillCorpus {
	const env = options.env ?? process.env;
	const cachePath = defaultCachePath(env, launchProfile(env, options.argv ?? process.argv));
	let cacheEntries: IndexedSkillEntry[] | null = null;
	let cacheExists = false;
	let cacheRoots: string[] = [];
	try {
		const raw = readFileSync(cachePath, "utf8");
		cacheExists = true;
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			return { corpus: null, error: `skill cache is not valid JSON at ${cachePath}: ${error instanceof Error ? error.message : String(error)}` };
		}
		if (!isObject(parsed) || parsed.schema !== INDEX_SCHEMA || !Array.isArray(parsed.entries)) {
			return { corpus: null, error: `skill cache has unexpected shape at ${cachePath} (expected schema ${INDEX_SCHEMA})` };
		}
		const entries: IndexedSkillEntry[] = [];
		for (const rawEntry of parsed.entries) {
			if (!isObject(rawEntry) || typeof rawEntry.name !== "string" || typeof rawEntry.description !== "string") {
				return { corpus: null, error: `skill cache has a malformed entry at ${cachePath}` };
			}
			entries.push({ name: rawEntry.name, description: rawEntry.description,
				...(typeof rawEntry.file === "string" ? { file: rawEntry.file } : {}),
				...(typeof rawEntry.source === "string" ? { source: rawEntry.source } : {}) });
		}
		cacheEntries = entries;
		const roots = new Set<string>();
		for (const entry of entries) if (entry.file) roots.add(dirname(dirname(entry.file)));
		cacheRoots = [...roots];
		if (!isObject(parsed.roots)) return { corpus: null, error: `skill cache has unexpected shape at ${cachePath} (missing roots)` };
		for (const root of cacheRoots) {
			const storedStamp = parsed.roots[root];
			if (typeof storedStamp !== "string" || storedStamp !== skillRootStamp(root)) {
				return { corpus: null, error: `skill cache is stale at ${cachePath}: root ${root} changed since discovery` };
			}
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			return { corpus: null, error: `skill cache is unreadable at ${cachePath}: ${error instanceof Error ? error.message : String(error)}` };
		}
	}
	const rootsPresent = cacheRoots.length === 0 || cacheRoots.some((root) => { try { return statSync(root).isDirectory(); } catch { return false; } });
	if (cacheEntries !== null && cacheEntries.length > 0 && rootsPresent) return { corpus: corpusFromIndexEntries(cacheEntries), error: null };
	const fallbackRoots = new Set<string>();
	for (const root of (env.OMP_KIT_SKILL_HOMES ?? "").split(":").filter(Boolean)) fallbackRoots.add(root);
	if (options.planPath) fallbackRoots.add(join(dirname(options.planPath), "skills"));
	if (options.repoPath) fallbackRoots.add(join(options.repoPath, "skills"));
	const existing = [...fallbackRoots].filter((root) => { try { return statSync(root).isDirectory(); } catch { return false; } });
	if (existing.length > 0) {
		const rows = readSkillCorpus(existing);
		if (rows.length > 0) return { corpus: rows, error: null };
	}
	if (!cacheExists) return { corpus: null, error: `skill cache unavailable at ${cachePath}` };
	if (cacheEntries !== null && cacheEntries.length > 0) return { corpus: null, error: `skill cache roots are missing at ${cachePath}` };
	return { corpus: null, error: `skill cache has no entries at ${cachePath}` };
}

export function readAvailableSkillCorpus(options: { planPath?: string; repoPath?: string; env?: NodeJS.ProcessEnv; argv?: readonly string[] } = {}): SkillCorpusRow[] | null {
	return loadAvailableSkillCorpus(options).corpus;
}

/** The default ranker: token overlap between the section and a skill's name plus description. */
export function tokenRanker(corpus: readonly SkillCorpusRow[]): SkillsRanker {
	const tokens = (text: string): Set<string> => new Set(text.toLowerCase().match(/[a-z0-9-]{4,}/g) ?? []);
	const corpusTokens = corpus.map((row) => ({ row, set: tokens(`${row.name} ${row.description}`) }));
	return (sectionText: string, heading: string): RankedSkill[] => {
		const want = tokens(`${heading} ${sectionText}`);
		const scored = corpusTokens.map(({ row, set }) => {
			let hits = 0;
			for (const t of want) if (set.has(t)) hits += 1;
			return { skill: row.name, score: hits };
		});
		return scored
			.filter((s) => s.score > 0)
			.sort((a, b) => (b.score - a.score) || a.skill.localeCompare(b.skill))
			.slice(0, 10);
	};
}

export type RunPlanningSkillsOptions = {
	planPath: string;
	outPath?: string;
	rank?: SkillsRanker;
	corpus?: readonly SkillCorpusRow[];
	top?: number;
};

/** Split, rank, choose and write `skills.json` beside the plan. Never modifies the plan. */
export function runPlanningSkills(options: RunPlanningSkillsOptions): { doc: PlanSkillsDoc; outPath: string; findings: PlanSkillFinding[] } {
	const planText = readFileSync(options.planPath, "utf8");
	const sections = splitPlanSections(planText);
	const corpus = options.corpus ?? [];
	const rank = options.rank ?? tokenRanker(corpus);
	const top = options.top ?? 3;
	const meta = new Map(corpus.map((row) => [row.name, row]));
	const chosenFor = (skill: string): PlanSkillChosen => {
		const row = meta.get(skill);
		const names = SKILL_MUST_ITEMS[skill] ?? [`apply ${skill}'s must-have items to this section`];
		return {
			skill,
			...(row?.author ? { author: row.author } : {}),
			...(row?.source ? { source: row.source } : {}),
			items: names.map((item) => ({ item, covered_by: null, reason: null })),
		};
	};
	const rows: PlanSkillSection[] = sections.map((section, index) => {
		const ranked = rank(section.text, section.heading_path).slice(0, 10);
		const traits = planTraits([section]);
		const chosen: PlanSkillChosen[] = ranked.slice(0, top).map((r) => chosenFor(r.skill));
		// Always-on families are added by rule, not by score (J-2026-12-18-46): every family for a
		// trait is required even when the ranker did not surface it.
		for (const trait of traits) {
			for (const required of TRAIT_FAMILIES[trait] ?? []) {
				if (!chosen.some((c) => c.skill === required)) chosen.push(chosenFor(required));
			}
		}
		return {
			section_id: `s${String(index + 1).padStart(3, "0")}`,
			heading_path: section.heading_path,
			text_sha256: hashText(section.text),
			traits,
			ranked,
			chosen,
		};
	});
	const doc: PlanSkillsDoc = {
		kind: "planning-skills",
		plan: options.planPath,
		plan_sha256: hashText(planText),
		corpus_fingerprint: corpusFingerprint(corpus),
		sections: rows,
	};
	const outPath = options.outPath ?? join(dirname(options.planPath), "skills.json");
	writeFileSync(outPath, `${JSON.stringify(doc, null, 1)}\n`);
	return { doc, outPath, findings: checkPlanSkills(doc, { planText, corpus }) };
}

/**
 * A covering box must name a real acceptance box in the current plan: the typed prefix
 * `§<section> row <row-id>` refers to a numbered `## <N>. ...` section and a markdown
 * table data row inside that section. Trailing detail after whitespace is allowed, but
 * generic prose with no typed prefix (or a prefix that does not resolve) is refused.
 */
const TYPED_BOX_REF = /^§(\d+)\s+row\s+([A-Za-z0-9][A-Za-z0-9._-]*)(?=$|\s)/;
const NUMBERED_H2 = /^(\d+)\.\s/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
/**
 * Bare placeholders that say nothing about why a must-have item does not apply. This is
 * intentionally conservative: only an exact placeholder (ignoring case, spacing and a
 * trailing period) is refused, so a real reason that merely mentions "not applicable"
 * with its own detail still passes.
 */
const GENERIC_NA_REASONS: Record<string, true> = {
	"n/a": true,
	"n.a": true,
	na: true,
	"not applicable": true,
	none: true,
	todo: true,
};

type PlanBoxIndex = ReadonlyMap<string, ReadonlySet<string>>;

/** Numbered H2 sections with the markdown table data row IDs beneath each one. */
function planBoxIndex(planText: string): PlanBoxIndex {
	const index = new Map<string, Set<string>>();
	let inFence = false;
	let marker = "";
	let current: Set<string> | null = null;
	let table: string[] = [];
	const flushTable = () => {
		if (current !== null && table.length >= 2 && TABLE_SEPARATOR.test(table[1]!)) {
			for (const row of table.slice(2)) {
				const cells = row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
				const id = cells[0]?.trim() ?? "";
				if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) current.add(id);
			}
		}
		table = [];
	};
	for (const line of planText.split("\n")) {
		const fm = FENCE.exec(line);
		if (fm) {
			flushTable();
			if (!inFence) {
				inFence = true;
				marker = fm[1]!;
			} else if (fm[1] === marker) {
				inFence = false;
			}
			continue;
		}
		if (inFence) continue;
		const hm = HEADING.exec(line);
		if (hm) {
			flushTable();
			const level = hm[1]!.length;
			if (level === 1) current = null;
			else if (level === 2) {
				const numbered = NUMBERED_H2.exec(hm[2]!.trim());
				if (numbered) {
					const rows = index.get(numbered[1]!) ?? new Set<string>();
					index.set(numbered[1]!, rows);
					current = rows;
				} else current = null;
			}
			continue;
		}
		if (/^\s*\|/.test(line)) {
			if (current !== null) table.push(line);
			continue;
		}
		flushTable();
	}
	flushTable();
	return index;
}

function validItemCoverage(item: PlanSkillItem, planBoxes: PlanBoxIndex | null): boolean {
	const box = typeof item.covered_by === "string" ? item.covered_by.trim() : "";
	const reason = typeof item.reason === "string" ? item.reason.trim() : "";
	const normalizedReason = reason.toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim();
	const hasBox = box !== "";
	const hasReason = reason !== "" && GENERIC_NA_REASONS[normalizedReason] !== true;
	if (hasBox === hasReason) return false;
	if (hasReason) return true;
	if (planBoxes === null) return false;
	const match = TYPED_BOX_REF.exec(box);
	return match !== null && (planBoxes.get(match[1]!)?.has(match[2]!) ?? false);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate and normalize parsed skills.json shape; returns an error string instead of throwing. */
export function validatePlanSkillsDoc(value: unknown): { doc: PlanSkillsDoc | null; error: string | null } {
	if (!isObject(value)) return { doc: null, error: "root is not a JSON object" };
	if (value.kind !== "planning-skills") return { doc: null, error: "kind must be 'planning-skills'" };
	if (typeof value.plan !== "string" || typeof value.plan_sha256 !== "string" || typeof value.corpus_fingerprint !== "string")
		return { doc: null, error: "plan, plan_sha256 and corpus_fingerprint must be strings" };
	if (!Array.isArray(value.sections)) return { doc: null, error: "sections must be an array" };
	const sections: PlanSkillSection[] = [];
	for (let index = 0; index < value.sections.length; index++) {
		const rawSection = value.sections[index];
		if (!isObject(rawSection)) return { doc: null, error: `sections[${index}] is not an object` };
		if (typeof rawSection.section_id !== "string" || typeof rawSection.heading_path !== "string" || typeof rawSection.text_sha256 !== "string")
			return { doc: null, error: `sections[${index}] needs string section_id, heading_path and text_sha256` };
		if (!Array.isArray(rawSection.traits) || !rawSection.traits.every((trait) => typeof trait === "string"))
			return { doc: null, error: `sections[${index}].traits must be an array of strings` };
		if (!Array.isArray(rawSection.ranked)) return { doc: null, error: `sections[${index}].ranked must be an array` };
		const ranked: PlanSkillRanked[] = [];
		for (const rawRank of rawSection.ranked) {
			if (!isObject(rawRank) || typeof rawRank.skill !== "string" || typeof rawRank.score !== "number")
				return { doc: null, error: `sections[${index}].ranked entries need string skill and number score` };
			ranked.push({ skill: rawRank.skill, score: rawRank.score });
		}
		if (!Array.isArray(rawSection.chosen)) return { doc: null, error: `sections[${index}].chosen must be an array` };
		const chosen: PlanSkillChosen[] = [];
		for (const rawChosen of rawSection.chosen) {
			if (!isObject(rawChosen) || typeof rawChosen.skill !== "string" || !Array.isArray(rawChosen.items))
				return { doc: null, error: `sections[${index}].chosen entries need string skill and items array` };
			if (rawChosen.author !== undefined && typeof rawChosen.author !== "string") return { doc: null, error: `sections[${index}] chosen author must be a string` };
			if (rawChosen.source !== undefined && typeof rawChosen.source !== "string") return { doc: null, error: `sections[${index}] chosen source must be a string` };
			const items: PlanSkillItem[] = [];
			for (const rawItem of rawChosen.items) {
				if (!isObject(rawItem) || typeof rawItem.item !== "string") return { doc: null, error: `sections[${index}].chosen items need a string item` };
				if (rawItem.covered_by !== undefined && rawItem.covered_by !== null && typeof rawItem.covered_by !== "string")
					return { doc: null, error: `sections[${index}].chosen covered_by must be a string or null` };
				if (rawItem.reason !== undefined && rawItem.reason !== null && typeof rawItem.reason !== "string")
					return { doc: null, error: `sections[${index}].chosen reason must be a string or null` };
				items.push({ item: rawItem.item, covered_by: typeof rawItem.covered_by === "string" ? rawItem.covered_by : null,
					reason: typeof rawItem.reason === "string" ? rawItem.reason : null });
			}
			chosen.push({ skill: rawChosen.skill, ...(typeof rawChosen.author === "string" ? { author: rawChosen.author } : {}),
				...(typeof rawChosen.source === "string" ? { source: rawChosen.source } : {}), items });
		}
		sections.push({ section_id: rawSection.section_id, heading_path: rawSection.heading_path, text_sha256: rawSection.text_sha256,
			traits: rawSection.traits as string[], ranked, chosen });
	}
	return { doc: { kind: "planning-skills", plan: value.plan, plan_sha256: value.plan_sha256, corpus_fingerprint: value.corpus_fingerprint, sections }, error: null };
}

/** Coverage, staleness and shape checks for a skills.json document. Never throws on malformed input. */
export function checkPlanSkills(doc: PlanSkillsDoc, context: PlanSkillsContext = {}): PlanSkillFinding[] {
	const findings: PlanSkillFinding[] = [];
	if (!isObject(doc) || !Array.isArray(doc.sections)) {
		return [finding("SKILL_UNCOVERED", null, "skills.json is malformed: sections is not an array", "Run omp-kit planning skills --plan PLAN.md --json, then fill cover")];
	}
	if (doc.sections.some((section) => !isObject(section) || !Array.isArray(section.traits) || !Array.isArray(section.chosen) ||
		section.chosen.some((chosen) => !isObject(chosen) || !Array.isArray(chosen.items) || chosen.items.some((item) => !isObject(item))))) {
		return [finding("SKILL_UNCOVERED", null, "skills.json is malformed: sections, chosen and items must be valid arrays of objects",
			"Regenerate skills.json with omp-kit planning skills --plan PLAN.md --json")];
	}
	if (doc.sections.length === 0) {
		findings.push(finding("SKILL_UNCOVERED", null, "skills.json has no sections; an empty or whitespace plan cannot pass", "Write a plan with H2/H3 sections, then run omp-kit planning skills --plan PLAN.md --json"));
	}
	if (context.planText !== undefined) {
		const expectedPlanHash = hashText(context.planText);
		if (doc.plan_sha256 !== expectedPlanHash) {
			findings.push(finding("SKILL_UNCOVERED", null,
				`skills.json is stale: plan_sha256 ${doc.plan_sha256} does not match the current plan ${expectedPlanHash}`,
				"Re-run omp-kit planning skills --plan PLAN.md --json and refill coverage"));
		}
		const current = splitPlanSections(context.planText);
		if (current.length === 0) {
			findings.push(finding("SKILL_UNCOVERED", null, "current plan has no H2/H3 sections; an empty or whitespace plan cannot pass",
				"Write a plan with H2/H3 sections, then run omp-kit planning skills --plan PLAN.md --json"));
		} else {
			if (doc.sections.length !== current.length) {
				findings.push(finding("SKILL_UNCOVERED", null,
					`skills.json section set does not match the current plan: stored ${doc.sections.length}, current ${current.length} (missing or extra section)`,
					"Re-run omp-kit planning skills --plan PLAN.md --json and refill coverage"));
			}
			const count = Math.min(doc.sections.length, current.length);
			for (let index = 0; index < count; index++) {
				const stored = doc.sections[index]!;
				const actual = current[index]!;
				const expectedId = `s${String(index + 1).padStart(3, "0")}`;
				const drift = stored.section_id !== expectedId ? "section_id"
					: stored.heading_path !== actual.heading_path ? "heading_path"
					: stored.text_sha256 !== hashText(actual.text) ? "text_sha256"
					: JSON.stringify(stored.traits) !== JSON.stringify(planTraits([actual])) ? "traits" : null;
				if (drift !== null) {
					findings.push(finding("SKILL_UNCOVERED", typeof stored.section_id === "string" ? stored.section_id : null,
						`section ${expectedId} does not match the current plan (${drift} drifted)`,
						"Re-run omp-kit planning skills --plan PLAN.md --json and refill coverage"));
				}
			}
		}
	}
	if (context.corpus !== undefined) {
		const known = new Set(context.corpus.map((row) => row.name));
		const expectedFingerprint = corpusFingerprint(context.corpus);
		if (doc.corpus_fingerprint !== expectedFingerprint) {
			findings.push(finding("SKILL_UNCOVERED", null,
				`skills.json is stale: corpus_fingerprint ${doc.corpus_fingerprint} does not match the current corpus ${expectedFingerprint}`,
				"Re-run omp-kit planning skills --plan PLAN.md --json and refill coverage"));
		}
		for (const section of doc.sections) {
			for (const chosen of Array.isArray(section.chosen) ? section.chosen : []) {
				if (!known.has(chosen.skill)) {
					findings.push(finding("SKILL_ITEM_UNCOVERED", section.section_id,
						`chosen skill '${chosen.skill}' is not in the installed skill corpus`,
						"Install the skill or remove it from skills.json, then re-run omp-kit planning skills --plan PLAN.md --json"));
				}
			}
		}
	}
	const planBoxes = context.planText === undefined ? null : planBoxIndex(context.planText);
	const traits = new Set<string>();
	for (const section of doc.sections) if (Array.isArray(section.traits)) for (const trait of section.traits) traits.add(trait);
	for (const trait of [...traits].sort()) {
		for (const family of TRAIT_FAMILIES[trait] ?? []) {
			const covered = doc.sections.some((section) =>
				Array.isArray(section.chosen) && section.chosen.some((c) => c.skill === family && Array.isArray(c.items) &&
					c.items.length > 0 && c.items.every((item) => validItemCoverage(item, planBoxes))),
			);
			if (!covered) {
				findings.push(finding("SKILL_UNCOVERED", null,
					`plan trait '${trait}' needs ${family} with a covering box or a written reason`,
					`Add coverage for ${family} in skills.json, or write why it does not apply`));
			}
		}
	}
	for (const section of doc.sections) {
		for (const chosen of Array.isArray(section.chosen) ? section.chosen : []) {
			if (!Array.isArray(chosen.items) || chosen.items.length === 0) {
				findings.push(finding("SKILL_ITEM_UNCOVERED", section.section_id,
					`${section.heading_path}: ${chosen.skill} has no must-have items`,
					"Re-run omp-kit planning skills --plan PLAN.md --json and cover every must-have item"));
				continue;
			}
			for (const item of chosen.items) {
				const box = typeof item.covered_by === "string" ? item.covered_by.trim() : "";
				const reason = typeof item.reason === "string" ? item.reason.trim() : "";
				if (box !== "" && reason !== "") {
					findings.push(finding("SKILL_ITEM_UNCOVERED", section.section_id,
						`${section.heading_path}: ${chosen.skill} item '${item.item}' names both a covering box and a reason; choose exactly one`,
						"Name the acceptance box that covers the item, or write the not-applicable reason, not both"));
				} else if (box === "" && reason === "") {
					const detail = typeof item.covered_by === "string" ? "has an empty covering box"
						: typeof item.reason === "string" ? "has an empty reason"
						: "has neither a covering box nor a written reason";
					findings.push(finding("SKILL_ITEM_UNCOVERED", section.section_id,
						`${section.heading_path}: ${chosen.skill} item '${item.item}' ${detail}`,
						"Name the acceptance box that covers the item, or write the not-applicable reason"));
				} else if (box !== "") {
					const where = `${section.heading_path}: ${chosen.skill} item '${item.item}'`;
					const match = TYPED_BOX_REF.exec(box);
					if (match === null) {
						findings.push(finding("SKILL_UNCOVERED", section.section_id,
							`${where} covered_by '${box}' is not a typed plan box reference (§<section> row <row-id>)`,
							"Name a real plan table row as §<section> row <row-id>, or write why the item does not apply"));
					} else if (planBoxes === null) {
						findings.push(finding("SKILL_UNCOVERED", section.section_id,
							`${where} covered_by '${box}' cannot resolve without the plan text`,
							"Check skills.json beside a readable plan so typed box references resolve against the plan"));
					} else {
						const sectionNumber = match[1]!;
						const rowId = match[2]!;
						const rows = planBoxes.get(sectionNumber);
						if (rows === undefined) {
							findings.push(finding("SKILL_UNCOVERED", section.section_id,
								`${where} covered_by '${box}' does not resolve: section §${sectionNumber} is not in the plan`,
								"Reference a numbered section and table row that exist in the current plan"));
						} else if (!rows.has(rowId)) {
							findings.push(finding("SKILL_UNCOVERED", section.section_id,
								`${where} covered_by '${box}' does not resolve: row ${rowId} is not a table row in section §${sectionNumber}`,
								"Reference a real table row ID beneath the named section in the current plan"));
						}
					}
				} else if (GENERIC_NA_REASONS[reason.toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim()] === true) {
					findings.push(finding("SKILL_UNCOVERED", section.section_id,
						`${section.heading_path}: ${chosen.skill} item '${item.item}' reason '${reason}' is a generic placeholder`,
						"Write a specific reason why this item does not apply, or name the plan table row that covers it"));
				}
			}
		}
	}
	return findings;
}

export type LoadedPlanSkills = { doc: PlanSkillsDoc | null; error: string | null; missing: boolean };

export function loadPlanSkills(path: string): LoadedPlanSkills {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { doc: null, error: null, missing: true };
		return { doc: null, error: error instanceof Error ? error.message : String(error), missing: false };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { doc: null, error: error instanceof Error ? error.message : String(error), missing: false };
	}
	const validated = validatePlanSkillsDoc(parsed);
	return { doc: validated.doc, error: validated.error, missing: false };
}

export function readPlanSkills(path: string): PlanSkillsDoc | null {
	return loadPlanSkills(path).doc;
}

export function skillsJsonPath(planPath: string): string {
	return join(dirname(planPath), "skills.json");
}

/** Read `skills.json` beside the plan and return structured findings; malformed files never throw. */
export function readSkillsBesidePlan(planPath: string, options: { corpus?: readonly SkillCorpusRow[]; repoPath?: string } = {}): { path: string; doc: PlanSkillsDoc | null; findings: PlanSkillFinding[] } {
	const path = skillsJsonPath(planPath);
	const loaded = loadPlanSkills(path);
	if (loaded.missing) {
		return { path, doc: null, findings: [finding("SKILL_UNCOVERED", null,
			`skills.json is missing beside the plan (${path})`,
			"Run omp-kit planning skills --plan PLAN.md --json, then name a covering box or written reason for every must-have item")] };
	}
	if (loaded.error !== null || loaded.doc === null) {
		return { path, doc: null, findings: [finding("SKILL_UNCOVERED", null,
			`skills.json is malformed (${path}): ${loaded.error ?? "invalid shape"}`,
			"Regenerate skills.json with omp-kit planning skills --plan PLAN.md --json")] };
	}
	let planText: string;
	try {
		planText = readFileSync(planPath, "utf8");
	} catch (error) {
		return { path, doc: loaded.doc, findings: [finding("SKILL_UNCOVERED", null,
			`plan file is unreadable (${planPath}): ${error instanceof Error ? error.message : String(error)}`,
			"Pass a readable plan file path")] };
	}
	let corpus = options.corpus;
	let corpusError: string | null = null;
	if (corpus === undefined) {
		const loadedCorpus = loadAvailableSkillCorpus({ planPath, ...(options.repoPath === undefined ? {} : { repoPath: options.repoPath }) });
		corpus = loadedCorpus.corpus ?? undefined;
		corpusError = loadedCorpus.error;
	}
	const findings = checkPlanSkills(loaded.doc, { planText, ...(corpus === undefined ? {} : { corpus }) });
	if (corpusError !== null) {
		findings.unshift(finding("SKILL_UNCOVERED", null, `cannot verify the installed corpus: ${corpusError}`,
			"Run omp-kit skills find once to build the skill cache, or set OMP_KIT_SKILL_HOMES, then re-run omp-kit planning skills --plan PLAN.md --json"));
	}
	return { path, doc: loaded.doc, findings };
}

/** `planning score` metric: FAIL on a missing/stale/malformed skills.json or any uncovered item. */
export function scorePlanSkillsMetric(
	snapshot: { repoPath: string; planPath: string | null; planText?: string | null; stage?: string },
	target: (name: string, fallback: number | boolean) => number | boolean,
	put: (name: string, value: unknown, target: unknown, status: "PASS" | "FAIL" | "UNKNOWN" | "NOT_APPLICABLE", evidence?: Record<string, unknown>) => void,
): void {
	if (snapshot.stage?.toLowerCase() === "build") {
		put("plan_skills", null, target("plan_skills", true), "NOT_APPLICABLE", { stage: "build" });
		return;
	}
	// FAILDARK1: an unreadable plan (null text, e.g. a plan over MAX_RECEIPT_BYTES) must be reported, not
	// dropped. Returning here removed the metric from the set, so its weight vanished and a plan with no
	// skills.json could score overall PASS. claim_citations reports the same state as UNKNOWN; mirror it.
	if (snapshot.planText === undefined || snapshot.planPath === null) return;
	if (snapshot.planText === null) {
		put("plan_skills", null, target("plan_skills", true), "UNKNOWN", { reason: "plan text unavailable" });
		return;
	}
	const planAbs = isAbsolute(snapshot.planPath) ? snapshot.planPath : join(snapshot.repoPath, snapshot.planPath);
	const coverage = readSkillsBesidePlan(planAbs, { repoPath: snapshot.repoPath });
	put("plan_skills", { findings: coverage.findings.map((entry) => entry.code) }, target("plan_skills", true),
		coverage.findings.length === 0 ? "PASS" : "FAIL",
		{ skills_json: coverage.path, skills_json_present: coverage.doc !== null, findings: coverage.findings });
}

/** `planning convert --dry-run` report lines for the plan's skills coverage. */
export function planningSkillsLines(findings: readonly PlanSkillFinding[] | undefined): string[] {
	if (findings === undefined) return [];
	const lines = ["", "Planning skills (skills.json beside the plan):"];
	if (!findings.length) lines.push("(all must-have items covered)");
	else for (const entry of findings) lines.push(`- ${entry.code}${entry.section_id === null ? "" : " " + entry.section_id}: ${entry.detail}`);
	return lines;
}
