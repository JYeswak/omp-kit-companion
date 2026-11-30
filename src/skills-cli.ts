/** `omp-kit skills`: find an installed skill by task; generate the manualSkills list that keeps a small core in the catalog. */
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { applyMutation, inspectPendingMutations, undoMutation } from "./mutations.ts";
import { run } from "./kitlib/run.ts";
import { hybridSearch, vectorPath } from "./skill-embed.ts";
import { canaryReport, readSearchLog, scanSessionReads } from "./skill-canary.ts";
import {
	DEFAULT_LIMIT, MAX_LIMIT, SkillFindError, catalogCost, discoverViaOmp, entriesFrom, loadIndex, renderPlain, scanRoots, type Discovery,
} from "./skill-find.ts";
import {
	DEFAULT_MUST_KEEP, DEFAULT_TOP, SkillManualError, currentManualSkills, planConfigWrite, planManual, readProfileConfig, scanSkillUsage, sessionRoots, setManualSkills,
	type ManualPlan, type ProfileConfig,
} from "./skill-manual.ts";

const MIN_OMP_MANUAL_SKILLS = "18.17.0"; // Upstream v18.17.0 CHANGELOG, #18114.
const OMP_MANUAL_SKILLS_UNSUPPORTED = Symbol("omp-manual-skills-unsupported");

const findSchema: DataSchema = { type: "object", required: ["overall", "query", "strong", "hits", "index", "elapsed_ms"], properties: {
	overall: { enum: ["OK"] }, query: { type: "string" }, strong: { type: "boolean" }, elapsed_ms: { type: "number" },
	hits: { type: "array", items: { type: "object", required: ["name", "description", "uri", "score", "confidence"] } },
	index: { type: "object", required: ["skills", "source", "reason", "age_s", "stale"] },
} };
const manualSchema: DataSchema = { type: "object", required: ["overall", "action", "profile", "core", "patterns", "total", "hidden", "catalog_before", "catalog_after"], properties: {
	overall: { enum: ["PLAN", "APPLIED", "NO_CHANGE"] }, action: { enum: ["PLAN", "APPLIED", "NO_CHANGE"] }, profile: { type: "string" },
	core: { type: "array", items: { type: "string" } }, patterns: { type: "array", items: { type: "string" } },
	total: { type: ["number", "null"] }, hidden: { type: "number" }, receipt_id: { type: ["string", "null"] },
	catalog_before: { type: ["object", "null"] }, catalog_after: { type: ["object", "null"] },
	log_queries: { type: "boolean" },
} };

const canarySchema: DataSchema = { type: "object", required: ["overall", "profile", "window_days", "report"], properties: {
	overall: { enum: ["OK"] }, profile: { type: "string" }, window_days: { type: "number" }, report: { type: "object" },
	transcript_files: { type: "number" }, truncated: { type: "boolean" },
} };

export const SKILLS_COMMAND: Command = {
	name: "skills", description: "Find an installed skill by task, and generate the manualSkills list that keeps a small core in the prompt catalog",
	usage: "skills find QUERY... | skills manual", flags: [], example: "omp-kit skills find verify a tracker bead --json", runnable: false,
	subcommands: [{
		name: "find", description: "Rank every installed skill against a task description (BM25 over name, description and trigger phrases); local, no model call; the index rebuilds itself when any SKILL.md changes",
		usage: "skills find QUERY... [--limit N] [--refresh] [--root DIR]... [--cache FILE]", argument: "QUERY", maxArguments: 64,
		flags: [
			{ name: "--limit", value: "N", description: `Hits to return, 1-${MAX_LIMIT} (default ${DEFAULT_LIMIT})` },
			{ name: "--refresh", description: "Rebuild the index from live discovery before answering" },
			{ name: "--bm25", description: "Rank with BM25F alone; by default nomic-embed-text vectors from the local Ollama are fused in when they answer within 150 ms" },
			{ name: "--root", value: "DIR", repeatable: true, description: "Index <DIR>/<skill>/SKILL.md directories instead of asking omp skill list (fixtures, other stores)" },
			{ name: "--cache", value: "FILE", description: "Index cache file (default $XDG_CACHE_HOME/omp-kit/skill-find/index-v1-<profile>.json)" },
		],
		example: "omp-kit skills find worktree isolation for a risky experiment --json", runnable: false, dataSchema: findSchema,
	}, {
		name: "canary-report", description: "Read-only: join the skill_search query log with a profile's session transcripts to show searches per session, searches with no read afterwards, hidden skills read via search vs by name, and hidden skills read with no search (possible misses)",
		usage: "skills canary-report [--profile NAME] [--since DAYS] [--root DIR]...", flags: [
			{ name: "--profile", value: "NAME", description: "OMP profile whose sessions and manualSkills are read (default: default)" },
			{ name: "--since", value: "DAYS", description: "Window in days, 1-90 (default 14)" },
			{ name: "--root", value: "DIR", repeatable: true, description: "Discover <DIR>/<skill>/SKILL.md directories instead of asking omp skill list" },
		],
		example: "omp-kit skills canary-report --profile canary --since 7 --json", runnable: false, dataSchema: canarySchema,
	}, {
		name: "manual", description: "Plan (default) or write skills.manualSkills so only a core (plus the must-keep list) stays in the catalog and every other skill is found through skill_search; --remove is the kill switch",
		usage: "skills manual [--profile NAME] (--core NAMES | --core-file FILE | --from-history DAYS [--top N]) [--log-queries] [--apply --yes] | skills manual --remove [--profile NAME] [--apply --yes]",
		flags: [
			{ name: "--profile", value: "NAME", description: "OMP profile whose config.yml is planned or written (default: default)" },
			{ name: "--core", value: "NAMES", description: "Comma-separated skill names that stay listed" },
			{ name: "--core-file", value: "FILE", description: "File of skill names that stay listed, one per line; # comments allowed" },
			{ name: "--from-history", value: "DAYS", description: "Rank skills by how many session transcripts read them in the last DAYS days (1-90) and keep the top N" },
			{ name: "--top", value: "N", description: `Core size for --from-history (default ${DEFAULT_TOP})` },
			{ name: "--remove", description: "Kill switch: remove skills.manualSkills and turn off query logging without running skill discovery" },
			{ name: "--root", value: "DIR", repeatable: true, description: "Discover <DIR>/<skill>/SKILL.md directories instead of asking omp skill list" },
			{ name: "--apply", description: "Write the change through the kit's receipted mutation (needs --yes)" },
			{ name: "--log-queries", description: "Opt this explicitly named profile into local, redacted canary query logging; off unless requested" },
			{ name: "--yes", description: "Confirm the requested write in noninteractive mode" },
			{ name: "--must-keep", value: "FILE", description: `File of skill names merged into every planned core regardless of read counts, one per line (replaces the shipped default of ${DEFAULT_MUST_KEEP.length}: ${DEFAULT_MUST_KEEP.join(", ")})` },
		],
		example: "omp-kit skills manual --profile claude --from-history 14 --top 25 --json", runnable: false, mutation: true, dataSchema: manualSchema,
	}],
};

const refuse = (code: string, message: string, remediation: string, exit = 2): CliResult =>
	({ code: exit, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" });

const text = (value: string | true | undefined): string | undefined => typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

function integer(value: string | true | undefined, name: string, min: number, max: number): number | CliResult | undefined {
	if (value === undefined) return undefined;
	const parsed = typeof value === "string" && /^\d{1,6}$/.test(value) ? Number(value) : NaN;
	if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return refuse("SKILLS_USAGE", `${name} must be an integer from ${min} through ${max}`, `Pass ${name} N within ${min}..${max}.`);
	return parsed;
}

export async function skillsFindCommand(request: ParsedCommand): Promise<CliResult> {
	const query = (request.argument ?? "").trim();
	if (query.length < 2) return refuse("SKILLS_USAGE", "skills find needs a query of at least two characters", "Run omp-kit skills find <task in a few words>.");
	const limit = integer(request.flags.get("--limit"), "--limit", 1, MAX_LIMIT);
	if (typeof limit === "object") return limit;
	const roots = (text(request.flags.get("--root")) ?? "").split("\n").filter(Boolean);
	const cache = text(request.flags.get("--cache"));
	if (cache !== undefined && (!isAbsolute(cache) || resolve(cache) !== cache)) return refuse("SKILLS_USAGE", "--cache must be an absolute normalized path", "Pass an absolute cache file path.");
	if (roots.some(root => !isAbsolute(root))) return refuse("SKILLS_USAGE", "--root must be an absolute directory", "Pass absolute --root directories.");
	try {
		const started = performance.now();
		const { index, status } = await loadIndex({ ...(cache ? { cachePath: cache } : {}), ...(roots.length ? { roots } : {}), refresh: request.flags.has("--refresh") });
		const bm25Only = request.flags.has("--bm25");
		const { result, embed } = bm25Only
			? { result: index.search(query, limit ?? DEFAULT_LIMIT), embed: { used: false, ms: 0, note: "disabled by --bm25" } }
			: await hybridSearch(index, query, limit ?? DEFAULT_LIMIT, vectorPath(status.cache_path), process.env, true);
		const elapsed = Math.round((performance.now() - started) * 10) / 10;
		return { code: 0, data: { overall: "OK", query, strong: result.strong, mode: result.mode, hits: result.hits, index: status, embed, elapsed_ms: elapsed, text: renderPlain(result, status, embed) }, verification: "PERFORMED" };
	} catch (error) {
		if (error instanceof SkillFindError) return refuse(error.code, error.message, "Check omp is on PATH (omp skill list --json), or index a directory with --root.", 3);
		throw error;
	}
}

function coreNames(request: ParsedCommand, discovered: ReadonlySet<string>, home: string): { core: string[]; evidence: unknown } | CliResult {
	const inline = text(request.flags.get("--core")), file = text(request.flags.get("--core-file")), days = text(request.flags.get("--from-history"));
	if ([inline, file, days].filter(value => value !== undefined).length !== 1)
		return refuse("CORE_REQUIRED", "choose exactly one of --core, --core-file, --from-history", "The core is an operator decision: pass --core a,b,c, --core-file FILE, or --from-history DAYS [--top N].");
	if (inline !== undefined) return { core: inline.split(",").map(name => name.trim()).filter(Boolean), evidence: null };
	if (file !== undefined) {
		if (!isAbsolute(file)) return refuse("SKILLS_USAGE", "--core-file must be an absolute path", "Pass an absolute file path.");
		let body: string;
		try { body = readFileSync(file, "utf8"); } catch { return refuse("SKILLS_USAGE", `cannot read ${file}`, "Pass a readable core file."); }
		return { core: body.split("\n").map(line => line.replace(/#.*$/, "").trim()).filter(Boolean), evidence: null };
	}
	const window = integer(days, "--from-history", 1, 90);
	if (typeof window === "object") return window;
	const top = integer(request.flags.get("--top"), "--top", 1, 200);
	if (typeof top === "object") return top;
	const scan = scanSkillUsage(sessionRoots(home), window!, discovered);
	if (scan.usage.length === 0) return refuse("NO_HISTORY", `no skill reads found in session transcripts from the last ${window} days`, "Widen --from-history or pass --core.", 3);
	const chosen = scan.usage.slice(0, top ?? DEFAULT_TOP);
	return { core: chosen.map(item => item.name), evidence: { window_days: window, ranked: chosen, files_scanned: scan.files_scanned, files_skipped_oversize: scan.files_skipped_oversize, bytes_scanned: scan.bytes_scanned, truncated: scan.truncated } };
}

/** Skills merged into every planned core: the shipped default, or exactly the names in `--must-keep FILE`. */
function mustKeepNames(request: ParsedCommand): { names: string[] } | CliResult {
	const file = text(request.flags.get("--must-keep"));
	if (file === undefined) return { names: [...DEFAULT_MUST_KEEP] };
	if (!isAbsolute(file)) return refuse("SKILLS_USAGE", "--must-keep must be an absolute path", "Pass an absolute file path.");
	let body: string;
	try { body = readFileSync(file, "utf8"); } catch { return refuse("SKILLS_USAGE", "cannot read the --must-keep file", "Pass a readable file of skill names, one per line."); }
	return { names: body.split("\n").map(line => line.replace(/#.*$/, "").trim()).filter(Boolean) };
}

export async function skillsManualCommand(request: ParsedCommand, env: NodeJS.ProcessEnv = process.env): Promise<CliResult> {
	const home = env.HOME ?? homedir();
	const profile = text(request.flags.get("--profile")) ?? "default";
	if (profile !== "default" && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile)) return refuse("SKILLS_USAGE", "--profile is not a safe OMP profile name", "Use a name from ~/.omp/profiles.");
	if (!isAbsolute(home) || resolve(home) !== home) return refuse("INVALID_HOME", "an absolute HOME is required", "Run with an absolute HOME.");
	const remove = request.flags.has("--remove");
	const logQueries = request.flags.has("--log-queries");
	if (logQueries && (remove || profile === "default")) return refuse("SKILLS_USAGE", "--log-queries requires a named --profile and cannot be used with --remove", "Name the canary profile when planning or applying.");
	const profileEnv = { ...env, OMP_PROFILE: profile === "default" ? undefined : profile, PI_PROFILE: undefined, PI_CODING_AGENT_DIR: undefined };
	const roots = (text(request.flags.get("--root")) ?? "").split("\n").filter(Boolean);
	try {
		const discover: Discovery = roots.length ? () => scanRoots(roots) : () => discoverViaOmp(profileEnv);
		const entries = remove ? null : entriesFrom(await discover()).entries;
		if (entries?.length === 0) return refuse("NO_SKILLS", "discovery returned no readable skills", "Check omp skill list --json.", 3);
		const names = entries?.map(entry => entry.name) ?? [];
		let config: ProfileConfig | null = null;
		try { config = readProfileConfig(home, profile); } catch (error) {
			if (request.flags.has("--apply") || !(error instanceof SkillManualError) || error.code !== "NO_CONFIG") throw error;
		}
		let core: string[] = [], evidence: unknown = null, patterns: string[] | null = null, plan: ManualPlan | null = null, mustKeepMissing: string[] = [], mustKeepUsed: string[] = [];
		if (!remove) {
			const chosen = coreNames(request, new Set(names), home);
			if ("code" in chosen) return chosen;
			const kept = mustKeepNames(request);
			if ("code" in kept) return kept;
			if (!chosen.core.some(name => names.includes(name))) return refuse("CORE_EMPTY", "none of the requested core skills exist in this discovery", "Check the names against omp skill list --json.");
			plan = planManual(names, [...chosen.core, ...kept.names]);
			mustKeepMissing = kept.names.filter(name => !names.includes(name));
			mustKeepUsed = kept.names;
			({ core, patterns } = plan);
			evidence = chosen.evidence;
		}
		const hidden = new Set(plan?.hidden ?? []);
		const hiddenCount = hidden.size;
		const current = (!remove && config ? currentManualSkills(config.bytes.toString("utf8")) : []).map(pattern => new Bun.Glob(pattern));
		const catalogBefore = entries === null ? null : catalogCost(entries, new Set(names.filter(name => !current.some(glob => glob.match(name)))));
		const catalogAfter = entries === null ? null : catalogCost(entries, new Set(names.filter(name => !hidden.has(name))));
		const yaml = patterns === null ? "" : `skills:\n  manualSkills:\n${patterns.map(pattern => `    - ${JSON.stringify(pattern)}`).join("\n")}\n`;
		let receipt: string | null = null, action: "PLAN" | "APPLIED" | "NO_CHANGE" = "PLAN";
		let effectError: NonNullable<CliResult["errors"]>[number] | undefined;
		if (request.flags.has("--apply")) {
			const next = setManualSkills(config!.bytes.toString("utf8"), patterns, logQueries);
			const stateRoot = join(env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(home, ".local", "state"), "omp-kit");
			if (inspectPendingMutations(stateRoot).length > 0) return refuse("PENDING_RECOVERY", "an earlier kit mutation is pending recovery", "Run omp-kit audit, then recover or undo it before applying.");
			if (!remove && await effectiveManualSkills(profileEnv) === OMP_MANUAL_SKILLS_UNSUPPORTED)
				return refuse("OMP_UNSUPPORTED", "This OMP does not support skills.manualSkills; nothing was written.",
					`Use OMP ${MIN_OMP_MANUAL_SKILLS} or newer to apply a manual catalog.`, 3);
			const mutation = planConfigWrite(stateRoot, config!, next);
			if (mutation === null) action = "NO_CHANGE";
			else {
				receipt = applyMutation(mutation).id;
				action = "APPLIED";
			}
			if (receipt !== null || remove) {
				const effective = await effectiveManualSkills(profileEnv);
				if (!Array.isArray(effective) || JSON.stringify(effective) !== JSON.stringify(patterns ?? [])) {
					if (remove) {
						// Do not reverse a privacy opt-out because a separate catalog readback failed.
						effectError = { code: "EFFECT_UNVERIFIED",
							message: `Canary query logging is off for profile ${profile}; the effective skills.manualSkills could not be verified.`,
							remediation: "Check omp config get skills.manualSkills and any overriding config layers." };
					} else {
						undoMutation(stateRoot, receipt!, { confirmed: true });
						return refuse("EFFECT_UNVERIFIED", `omp config get skills.manualSkills does not show the written list for profile ${profile}; the write was undone (receipt ${receipt})`, "Another config layer overrides this profile's setting; set it where OMP reads it.", 3);
					}
				}
			}
		}
		const lines = [
			`${remove ? "REMOVE" : "PLAN"} skills.manualSkills for profile ${profile}${config ? ` (${config.path})` : " (no config.yml yet)"}`,
			plan === null ? "remove the catalog filter (no skill discovery needed)" : `core ${core.length} kept listed, ${hiddenCount} of ${names.length} hidden by ${plan.patterns.length} pattern(s): ${plan.patterns.join("  ")}`,
			...(catalogBefore && catalogAfter ? [
				`catalog before: ${catalogBefore.skills} skills, ${catalogBefore.bytes} B (~${catalogBefore.tokens_est} tokens, chars/3.5 estimate)`,
				`catalog after:  ${catalogAfter.skills} skills, ${catalogAfter.bytes} B (~${catalogAfter.tokens_est} tokens, chars/3.5 estimate)`,
			] : []),
			...(plan?.unknown_core.length ? [`unknown core names ignored: ${plan.unknown_core.join(", ")}`] : []),
			...(plan ? [`must-keep merged: ${mustKeepUsed.length - mustKeepMissing.length} of ${mustKeepUsed.length}${mustKeepMissing.length ? ` (not installed: ${mustKeepMissing.join(", ")})` : ""}`] : []),
			`canary query logging after apply: ${logQueries ? "ON (sanitized queries, local only)" : "OFF"}`,
			action === "APPLIED" ? `APPLIED receipt ${receipt}; undo with: omp-kit undo ${receipt} --yes` : action === "NO_CHANGE" ? "NO_CHANGE: the config already holds this" : "dry run: nothing was written; add --apply --yes to write",
			`kill switch: omp-kit skills manual --profile ${profile} --remove --apply --yes (or omp-kit undo RECEIPT --yes)`,
		];
		return {
			code: effectError ? 3 : 0,
			data: { overall: action, action, profile, core, patterns: patterns ?? [], total: entries?.length ?? null, hidden: hiddenCount,
				unknown_core: plan?.unknown_core ?? [], must_keep: remove ? [] : mustKeepUsed, must_keep_not_installed: mustKeepMissing, receipt_id: receipt, evidence, catalog_before: catalogBefore, catalog_after: catalogAfter, yaml, config_path: config?.path ?? null, log_queries: logQueries,
				text: lines.join("\n") },
			...(effectError ? { errors: [effectError] } : {}),
			commands: receipt ? [`omp-kit undo ${receipt} --yes`] : [], verification: "UNVERIFIED",
		};
	} catch (error) {
		if (error instanceof SkillFindError) return refuse(error.code, error.message, "Check omp is on PATH (omp skill list --json), or use --root.", 3);
		if (error instanceof SkillManualError) return refuse(error.code, error.message, "Nothing was written. Edit the config by hand or use omp config set skills.manualSkills.", 3);
		throw error;
	}
}

/** What OMP itself reports for skills.manualSkills under this environment (profile, layers and overlays resolved). */
async function effectiveManualSkills(env: NodeJS.ProcessEnv): Promise<string[] | null | typeof OMP_MANUAL_SKILLS_UNSUPPORTED> {
	const environment: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) if (value !== undefined) environment[key] = value;
	try {
		const result = await run([env.OMP_KIT_OMP ?? "omp", "config", "get", "skills.manualSkills", "--json"], { deadline_s: 30, max_output_bytes: 1 << 20, env: environment });
		if (result.timed_out || result.truncated) return null;
		if (result.rc !== 0) {
			const reason = Buffer.from(result.stderr).toString("utf8").trimStart().split("\n", 1)[0]?.trimEnd();
			return result.rc === 1 && reason === "Unknown setting: skills.manualSkills" ? OMP_MANUAL_SKILLS_UNSUPPORTED : null;
		}
		const parsed: unknown = JSON.parse(Buffer.from(result.stdout).toString("utf8"));
		const value = parsed && typeof parsed === "object" && "value" in parsed ? parsed.value : null;
		return Array.isArray(value) && value.every(item => typeof item === "string") ? value : null;
	} catch { return null; }
}

/** Join the skill_search query log with the profile's session transcripts; read-only. */
export async function skillsCanaryCommand(request: ParsedCommand, env: NodeJS.ProcessEnv = process.env): Promise<CliResult> {
	const home = env.HOME ?? homedir();
	const profile = text(request.flags.get("--profile")) ?? "default";
	if (profile !== "default" && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile)) return refuse("SKILLS_USAGE", "--profile is not a safe OMP profile name", "Use a name from ~/.omp/profiles.");
	if (!isAbsolute(home) || resolve(home) !== home) return refuse("INVALID_HOME", "an absolute HOME is required", "Run with an absolute HOME.");
	const days = integer(request.flags.get("--since"), "--since", 1, 90);
	if (typeof days === "object") return days;
	const window = days ?? 14;
	const roots = (text(request.flags.get("--root")) ?? "").split("\n").filter(Boolean);
	const profileEnv = { ...env, OMP_PROFILE: profile === "default" ? undefined : profile, PI_PROFILE: undefined, PI_CODING_AGENT_DIR: undefined };
	try {
		const { entries } = entriesFrom(await (roots.length ? scanRoots(roots) : discoverViaOmp(profileEnv)));
		const names = entries.map(entry => entry.name);
		const patterns = await effectiveManualSkills(profileEnv);
		if (!Array.isArray(patterns)) return refuse("EFFECT_UNVERIFIED", "omp config get skills.manualSkills did not return a list for this profile", "Check omp config get skills.manualSkills under this profile.", 3);
		const globs = patterns.map(pattern => new Bun.Glob(pattern));
		const hidden = new Set(names.filter(name => globs.some(glob => glob.match(name))));
		const since = Date.now() - window * 86_400_000;
		const sessionsDir = profile === "default" ? join(home, ".omp", "agent", "sessions") : join(home, ".omp", "profiles", profile, "agent", "sessions");
		const scan = scanSessionReads([sessionsDir], since, new Set(names));
		const searches = readSearchLog(env, since, profile);
		const report = canaryReport(searches, scan.sessions, hidden, !scan.truncated);
		const lines = [
			`canary report, profile ${profile}, last ${window} days: ${report.searches} searches in ${report.sessions_with_search} sessions (mean ${report.searches_per_session.mean}, max ${report.searches_per_session.max}); ${report.hidden_skills} skills hidden`,
			`searches with no read of a hit afterwards: ${report.searches_without_read.count} (${Math.round(report.searches_without_read.rate * 100)}%)`,
			`hidden skills read: ${report.hidden_reads.via_search} after a search listed them, ${report.hidden_reads.by_name} by name`,
			`possible misses (hidden skill read in a session that never searched): ${report.hidden_reads_without_any_search.map(item => `${item.name} x${item.reads}`).join(", ") || "none"}`,
			`fallbacks: ${Object.entries(report.fallbacks).map(([code, count]) => `${code} x${count}`).join(", ") || "none"}`,
			...((report.log_sessions_without_transcript ?? 0) > 0 ? [`${report.log_sessions_without_transcript} logged session(s) have no transcript`] : []),
			...(scan.truncated ? ["transcript inventory incomplete: missing transcript count is unknown; read counts may be incomplete"] : []),
		];
		return { code: 0, data: { overall: "OK", profile, window_days: window, report, transcript_files: scan.files, truncated: scan.truncated, text: lines.join("\n") }, verification: "PERFORMED" };
	} catch (error) {
		if (error instanceof SkillFindError) return refuse(error.code, error.message, "Check omp is on PATH (omp skill list --json), or use --root.", 3);
		throw error;
	}
}
