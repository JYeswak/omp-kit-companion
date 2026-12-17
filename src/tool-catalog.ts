/** kitlib tool catalog: one probeable inventory of the installed CLIs, skills and libraries.
 *
 * The catalog is data (`scripts/kitlib-tools.tsv`) read by both this module and `scripts/kitlib_tools.py`.
 * A row names the tool, its profiles, its job, the skill that teaches it and a bounded probe. The catalog
 * never installs or executes a tool beyond the declared probe; missing and unknown stay visible.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { run } from "./kitlib/run.ts";
import { usageGapReport, type UsageOptions, type UsageReport } from "./tool-usage.ts";

export type ToolKind = "cli" | "builtin" | "omp" | "mcp" | "library";
export type ToolStatus = "available" | "missing" | "unknown";

export interface ToolSpec {
	readonly name: string;
	readonly profiles: readonly string[];
	readonly kind: ToolKind;
	readonly job: string;
	readonly skill: string;
	readonly probe: string;
	readonly install: string;
	readonly line: number;
}

export interface ToolReport extends ToolSpec {
	readonly status: ToolStatus;
	readonly path: string | null;
	readonly version: string | null;
	readonly reason: string;
}

export interface DiscoveredTool {
	readonly name: string;
	readonly path: string;
}

export interface DiscoveryReport {
	readonly scanned: number;
	readonly truncated: boolean;
	readonly uncatalogued: readonly DiscoveredTool[];
}

export interface CatalogReport {
	readonly overall: "OK" | "FINDINGS";
	readonly profile: string | null;
	readonly catalog: string;
	readonly total: number;
	readonly available: number;
	readonly missing: number;
	readonly unknown: number;
	readonly tools: readonly ToolReport[];
	readonly install_plan: readonly string[];
	readonly discovery?: DiscoveryReport;
	readonly usage?: UsageReport;
	readonly text: string;
}

export class ToolCatalogError extends Error {
	readonly code: string;
	readonly line: number | null;
	constructor(code: string, message: string, line: number | null = null) {
		super(message);
		this.name = "ToolCatalogError";
		this.code = code;
		this.line = line;
	}
}

const COLUMNS = ["name", "profiles", "kind", "job", "skill", "probe", "install"] as const;
const KIND: Record<ToolKind, true> = { cli: true, builtin: true, omp: true, mcp: true, library: true };
const NAME = /^[a-z0-9][a-z0-9+._-]*$/;
/** Tools the fleet has retired; naming one in the catalog would recommend a dead surface. */
const RETIRED = new Set(["cass"]);

/** The catalog ships beside the release root; OMP_KIT_TOOL_CATALOG overrides it for fixtures. */
export function defaultCatalogPath(): string {
	const override = process.env["OMP_KIT_TOOL_CATALOG"];
	if (override !== undefined && override !== "") return resolve(override);
	const root = Bun.main.endsWith(".ts") ? resolve(import.meta.dir, "..") : resolve(dirname(process.execPath), "..");
	return join(root, "scripts", "kitlib-tools.tsv");
}

/** Parse the tab-separated catalog. Malformed rows, duplicates and unknown kinds refuse by line. */
export function parseToolCatalog(text: string): ToolSpec[] {
	const lines = text.split(/\r?\n/);
	let header: string[] | null = null;
	const seen = new Set<string>();
	const tools: ToolSpec[] = [];
	for (let index = 0; index < lines.length; index++) {
		const raw = lines[index] ?? "";
		if (raw.trim() === "" || raw.trimStart().startsWith("#")) continue;
		const fields = raw.split("\t");
		if (header === null) {
			header = fields;
			if (header.length !== COLUMNS.length || header.some((name, at) => name !== COLUMNS[at])) {
				throw new ToolCatalogError("BAD_HEADER", `catalog header must be ${COLUMNS.join(", ")}`, index + 1);
			}
			continue;
		}
		if (fields.length !== COLUMNS.length) {
			throw new ToolCatalogError("BAD_ROW", `expected ${COLUMNS.length} tab-separated fields, got ${fields.length}`, index + 1);
		}
		const [name, profilesText, kindText, job, skill, probe, install] = fields.map(field => field.trim());
		if (!NAME.test(name ?? "")) throw new ToolCatalogError("BAD_NAME", `invalid tool name ${JSON.stringify(name)}`, index + 1);
		if (RETIRED.has(name!)) throw new ToolCatalogError("RETIRED_TOOL", `retired tool ${name}; name its replacement instead`, index + 1);
		if (seen.has(name!)) throw new ToolCatalogError("DUPLICATE_NAME", `duplicate tool ${name}`, index + 1);
		if (KIND[kindText as ToolKind] !== true) throw new ToolCatalogError("BAD_KIND", `unknown kind ${JSON.stringify(kindText)}`, index + 1);
		const profiles = (profilesText ?? "").split(",").map(profile => profile.trim()).filter(Boolean);
		if (profiles.length === 0) throw new ToolCatalogError("BAD_PROFILES", `tool ${name} has no profile`, index + 1);
		if (!job || !install) throw new ToolCatalogError("BAD_ROW", `tool ${name} needs a job and an install hint`, index + 1);
		seen.add(name!);
		tools.push({ name: name!, profiles, kind: kindText as ToolKind, job: job!, skill: skill || "-", probe: probe || "none", install: install!, line: index + 1 });
	}
	if (header === null) throw new ToolCatalogError("EMPTY", "catalog has no header");
	return tools;
}

export function loadToolCatalog(path = defaultCatalogPath()): ToolSpec[] {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		throw new ToolCatalogError("UNREADABLE", `cannot read catalog ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return parseToolCatalog(text);
}

function probeArgs(spec: ToolSpec): string[] | null {
	if (spec.probe === "none" || spec.probe === "manual") return null;
	return spec.probe.split(/\s+/).filter(Boolean);
}

async function probe(spec: ToolSpec, env: Record<string, string | undefined>): Promise<ToolReport> {
	const base = { ...spec, path: null, version: null };
	if (spec.kind === "omp") return { ...base, status: "available", reason: "OMP builtin; provided by the harness" };
	if (spec.kind === "mcp" || spec.kind === "library" || spec.probe === "manual") {
		return { ...base, status: "unknown", reason: `${spec.kind} or manual probe; load the skill to confirm availability` };
	}
	const path = Bun.which(spec.name, { PATH: env["PATH"] ?? "" });
	if (path === null) return { ...base, status: "missing", reason: "not found on PATH" };
	const args = probeArgs(spec);
	if (args === null) return { ...base, path, status: "available", reason: "present; no probe requested" };
	try {
		const childEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
		const result = await run([path, ...args], { deadline_s: 5, max_output_bytes: 4096, env: childEnv });
		const text = new TextDecoder().decode(result.stdout).trim().split("\n")[0]?.trim() ?? "";
		if (result.rc === 0 && text !== "") return { ...base, path, version: text, status: "available", reason: `probe ${spec.probe} rc 0` };
		return { ...base, path, status: "unknown", reason: `probe ${spec.probe} rc ${String(result.rc)}${result.timed_out ? " (timed out)" : ""}${text ? `: ${text.slice(0, 120)}` : ""}` };
	} catch (error) {
		return { ...base, path, status: "unknown", reason: `probe failed: ${error instanceof Error ? error.message : String(error)}` };
	}
}


/** PATH executables not named by the catalog. Bounded by directories, files and results; no symlink loops. */
export function discoverUncatalogued(tools: readonly ToolSpec[], env: Record<string, string | undefined>,
	options: { limit?: number; maxEntries?: number } = {}): DiscoveryReport {
	const limit = options.limit ?? 5000;
	const maxEntries = options.maxEntries ?? 100_000;
	const known = new Set(tools.map(tool => tool.name));
	const seen = new Set<string>();
	const uncatalogued: DiscoveredTool[] = [];
	let scanned = 0;
	let truncated = false;
	for (const dir of (env["PATH"] ?? "").split(":")) {
		if (dir === "" || scanned >= maxEntries || uncatalogued.length >= limit) { if (scanned >= maxEntries || uncatalogued.length >= limit) truncated = true; continue; }
		let entries: import("node:fs").Dirent[];
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
		for (const entry of entries) {
			if (scanned >= maxEntries || uncatalogued.length >= limit) { truncated = true; break; }
			if (entry.name.startsWith(".")) continue;
			if (entry.isDirectory()) continue;
			const path = `${dir}/${entry.name}`;
			try {
				const stat = statSync(path);
				if (!stat.isFile()) continue;
				scanned++;
				if (known.has(entry.name) || seen.has(entry.name) || (stat.mode & 0o111) === 0) continue;
			} catch { continue; }
			seen.add(entry.name);
			uncatalogued.push({ name: entry.name, path });
		}
	}
	uncatalogued.sort((a, b) => a.name.localeCompare(b.name));
	return { scanned, truncated, uncatalogued };
}

export async function catalogReport(profile: string | null = null,
	options: { catalog?: string; env?: Record<string, string | undefined>; discover?: boolean; query?: string; usage?: UsageOptions } = {}): Promise<CatalogReport> {
	const catalog = resolve(options.catalog ?? defaultCatalogPath());
	const query = (options.query ?? "").trim().toLowerCase();
	const terms = query === "" ? [] : query.split(/\s+/);
	const all = loadToolCatalog(catalog);
	if (profile !== null && profile !== "all") {
		const known = new Set(all.flatMap(tool => tool.profiles));
		if (!known.has(profile)) throw new ToolCatalogError("UNKNOWN_PROFILE", `unknown profile ${JSON.stringify(profile)}; known profiles: ${[...known].sort().join(", ")}`);
	}
	const tools = all
		.filter(tool => profile === null || profile === "all" || tool.profiles.includes(profile))
		.filter(tool => terms.length === 0 || terms.every(term => `${tool.name} ${tool.job} ${tool.skill} ${tool.profiles.join(" ")}`.toLowerCase().includes(term)));
	const env = options.env ?? process.env;
	const reports: ToolReport[] = [];
	for (const tool of tools) reports.push(await probe(tool, env));
	const available = reports.filter(tool => tool.status === "available").length;
	const missing = reports.filter(tool => tool.status === "missing").length;
	const unknown = reports.filter(tool => tool.status === "unknown").length;
	const installPlan = [...new Set(reports.filter(tool => tool.status === "missing" && tool.install !== "-").map(tool => tool.install))].sort();
	const discovery = options.discover ? discoverUncatalogued(tools, env) : undefined;
	const usage = options.usage ? await usageGapReport({ catalog, ...options.usage }) : undefined;
	const noMatch = terms.length > 0 && reports.length === 0;
	const lines = [`tool catalog${profile ? ` profile=${profile}` : ""}: ${reports.length} tool(s), ${available} available, ${missing} missing, ${unknown} unknown`];
	if (noMatch) lines.push(`  no tool matched query ${JSON.stringify(query)}`);
	for (const tool of reports) {
		const state = tool.status === "available" ? `OK ${tool.version ?? ""}`.trim() : tool.status === "missing" ? `MISSING (${tool.install === "-" ? "no install hint" : tool.install})` : `UNKNOWN (${tool.reason})`;
		lines.push(`  ${tool.name.padEnd(16)} ${state}${tool.skill !== "-" ? `  skill=${tool.skill}` : ""}`);
	}
	if (installPlan.length > 0) lines.push(`install plan: ${installPlan.join("; ")}`);
	if (discovery) lines.push(`uncatalogued PATH tools: ${discovery.uncatalogued.length}${discovery.truncated ? " (truncated)" : ""}`);
	if (usage) lines.push(usage.text);
	return {
		overall: noMatch || missing > 0 || unknown > 0 || usage?.overall === "FINDINGS" ? "FINDINGS" : "OK",
		profile,
		catalog,
		total: reports.length,
		available,
		missing,
		unknown,
		tools: reports,
		install_plan: installPlan,
		...(discovery ? { discovery } : {}),
		...(usage ? { usage } : {}),
		text: lines.join("\n"),
	};
}

export async function toolsCatalogCommand(request: ParsedCommand): Promise<CliResult> {
	const profile = typeof request.flags.get("--profile") === "string" ? String(request.flags.get("--profile")) : null;
	const catalog = typeof request.flags.get("--catalog") === "string" ? String(request.flags.get("--catalog")) : undefined;
	try {
		const query = typeof request.flags.get("--query") === "string" ? String(request.flags.get("--query")) : undefined;
		const usage = request.flags.has("--usage") ? {
			root: typeof request.flags.get("--root") === "string" ? String(request.flags.get("--root")) : undefined,
			days: flagInt(request, "--days", 7),
			sessions: flagInt(request, "--sessions", 200),
			maxFileBytes: flagInt(request, "--max-file-bytes", 64 * 1024 * 1024),
			limit: flagInt(request, "--limit", 40),
		} : undefined;
		const report = await catalogReport(profile, { catalog, discover: request.flags.has("--discover"), ...(query === undefined ? {} : { query }), ...(usage === undefined ? {} : { usage }) });
		return { code: 0, data: report, verification: "PERFORMED" };
	} catch (error) {
		const code = error instanceof ToolCatalogError ? error.code : "CATALOG_FAILED";
		const message = error instanceof Error ? error.message : String(error);
		return {
			code: 2,
			data: { overall: "REFUSED", code, message, text: `tool catalog REFUSED ${code}: ${message}` },
			errors: [{ code, message, remediation: "Fix the catalog row or pass --catalog PATH; no tool was probed." }],
			verification: "NOT_RUN",
		};
	}
}

function flagInt(request: ParsedCommand, name: string, fallback: number): number {
	const raw = request.flags.get(name);
	if (raw === undefined || raw === true) return fallback;
	const value = Number(raw);
	if (!Number.isFinite(value)) throw new Error(`${name} expects a number`);
	return Math.trunc(value);
}
