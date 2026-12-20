/**
 * `omp-kit site`: the spec-v1 site pipeline as installed verbs.
 *
 * One implementation, three drivers: this handler, the browser-driven measurement, and the
 * scripts themselves. `render` refuses a slot it cannot fill (named code); `check` re-proves
 * the same rules on the bytes and returns the failing codes; `selftest` runs the planted
 * negatives, which must all fire. The scripts under `scripts/site/` hold the logic so a worker
 * without the CLI can still run the pipeline and get the same answer.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Command, DataSchema } from "./commands.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { run } from "./kitlib/run.ts";
import { releaseRoot } from "./paths.ts";
import { publishSite } from "./site-publish.ts";

// In a checkout the scripts live beside this module. In the compiled binary import.meta.url is
// $bunfs, so the installed release's own root is the only path that can exist there. Resolved
// lazily: the gate harness compiles the CLI to a bare file, and a boot-time throw there would
// fail every `--version` for a verb that was never called.
// The spec ships with the release's `skills` root, so the catalogue resolves the same way the
// scripts do: beside this module in a checkout, under the install prefix when compiled.
function specV2Path(): string {
	const rel = join("skills", "frontend-foundations", "reference", "spec", "v2", "catalog.json");
	if (Bun.main.endsWith(".ts")) return resolve(dirname(fileURLToPath(import.meta.url)), "..", rel);
	try { return join(releaseRoot(process.execPath), rel); } catch { return join(dirname(process.execPath), "..", rel); }
}
function siteDir(): string {
	if (Bun.main.endsWith(".ts")) return resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "site");
	try { return join(releaseRoot(process.execPath), "scripts", "site"); }
	catch { return join(dirname(process.execPath), "..", "scripts", "site"); }
}
const RUN_DEADLINE_S = 120;
const decoder = new TextDecoder();

const refusal = (code: string, message: string, hint?: string): CliResult =>
	({ code: 2, data: { overall: "REFUSED", code, text: message, hint: hint ?? null }, verification: "NOT_RUN" });

const baseSchema: DataSchema = { type: "object", required: ["overall", "text"], properties: {
	overall: { enum: ["OK", "REFUSED", "FINDINGS", "SELFTEST_PASS", "ERROR"] },
	text: { type: "string" },
	code: { type: ["string", "null"] },
	failed: { type: "array", items: { type: "object" } },
	passed: { type: ["number", "null"] },
	total: { type: ["number", "null"] },
} };

async function bun(args: readonly string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
	const res = await run(["bun", ...args], { deadline_s: RUN_DEADLINE_S, max_output_bytes: 4 * 1024 * 1024 });
	return { code: res.rc, stdout: decoder.decode(res.stdout), stderr: decoder.decode(res.stderr) };
}

// JSON.parse returns `any`; naming the boundary shape here is the one unchecked cast in the file.
const asRecord = (raw: string): Record<string, unknown> => {
	try { const parsed: unknown = JSON.parse(raw); return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {}; }
	catch { return {}; }
};
function failedCodes(failed: unknown): string[] {
	if (!Array.isArray(failed)) return [];
	return failed.map((f) => {
		if (f && typeof f === "object" && "code" in f && typeof f.code === "string") return f.code;
		return "UNKNOWN";
	});
}

/** The parser joins positionals into one space-separated string. */
const positionals = (request: ParsedCommand): string[] => (request.argument ?? "").trim().split(/\s+/).filter(Boolean);

export async function siteRenderCommand(request: ParsedCommand): Promise<CliResult> {
	const [content, out] = positionals(request);
	if (!content || !out) return refusal("SITE_ARGS", "site render needs <content.json> <out.html>", "omp-kit site render content.json out.html");
	const res = await bun([join(siteDir(), "render.mjs"), content, out]);
	const parsed = asRecord(res.stdout.trim().split("\n").pop() ?? "{}");
	if (res.code === 0 && parsed.ok === true) {
		return { code: 0, data: { ...parsed, overall: "OK", text: `rendered ${out} (${String(parsed.bytes)} bytes, spec ${String(parsed.spec)})` }, verification: "PERFORMED" };
	}
	if (res.code === 3) {
		return { code: 3, data: { overall: "REFUSED", code: String(parsed.refused ?? "RENDER_REFUSED"), text: String(parsed.detail ?? res.stderr), hint: "Fix the content; never hand-edit the rendered file." }, verification: "PERFORMED" };
	}
	return { code: 2, data: { overall: "ERROR", code: "SITE_RENDER_FAILED", text: res.stderr.trim() || `render exited ${String(res.code)}` }, verification: "NOT_RUN" };
}

export async function siteCheckCommand(request: ParsedCommand): Promise<CliResult> {
	const [page] = positionals(request);
	const story = typeof request.flags.get("--story") === "string" ? String(request.flags.get("--story")) : null;
	if (!page && !story) return refusal("SITE_ARGS", "site check needs <page.html> or --story <lessons.json>", "omp-kit site check out.html --story lessons.json");
	const args = [join(siteDir(), "check.mjs"), ...(page ? [page] : []), ...(story ? ["--story", story] : []), ...(request.flags.has("--browser") ? ["--browser"] : [])];
	const res = await bun(args);
	const parsed = asRecord(res.stdout);
	if (typeof parsed.ok !== "boolean") {
		return { code: 2, data: { overall: "ERROR", code: "SITE_CHECK_UNPARSABLE", text: res.stderr.trim() || res.stdout }, verification: "NOT_RUN" };
	}
	const ok = parsed.ok === true;
	const failed = Array.isArray(parsed.failed) ? parsed.failed : [];
	const target = page ?? story ?? "(story)";
	return {
		code: ok ? 0 : 1,
		data: { overall: ok ? "OK" : "FINDINGS",
			text: ok ? `${String(parsed.passed)}/${String(parsed.total)} rules pass on ${target}` : `${failed.length} rules fail: ${failedCodes(failed).join(", ")}`,
			failed, passed: typeof parsed.passed === "number" ? parsed.passed : null, total: typeof parsed.total === "number" ? parsed.total : null,
			// The first failing rule is the code, so a refusal names CREDIT_MISSING rather than a generic summary.
			code: ok ? null : (failedCodes(failed)[0] ?? "SITE_CHECK_FINDINGS") },
		verification: "PERFORMED",
	};
}

/** CREDIT1: the story data alone, before a page exists. `site check` proves the page and its story
 *  together; this verb refuses a lessons.json whose install items lose their author, source or license. */
export async function siteCreditsCommand(request: ParsedCommand): Promise<CliResult> {
	const [story] = positionals(request);
	if (!story) return refusal("SITE_ARGS", "site credits needs <lessons.json>", "omp-kit site credits lessons.json");
	const res = await bun([join(siteDir(), "check.mjs"), "--story", story]);
	const parsed = asRecord(res.stdout);
	if (typeof parsed.ok !== "boolean") {
		return { code: 2, data: { overall: "ERROR", code: "SITE_CREDITS_UNPARSABLE", text: res.stderr.trim() || res.stdout }, verification: "NOT_RUN" };
	}
	const ok = parsed.ok === true;
	const failed = Array.isArray(parsed.failed) ? parsed.failed : [];
	return { code: ok ? 0 : 1, data: { overall: ok ? "OK" : "FINDINGS",
		text: ok ? `every install item in ${story} names its author, source and license` : `${failed.length} credit rule(s) fail: ${failedCodes(failed).join(", ")}`,
		failed, code: ok ? null : (failedCodes(failed)[0] ?? "SITE_CREDITS_FINDINGS") }, verification: "PERFORMED" };
}

export async function siteMetricsCommand(request: ParsedCommand): Promise<CliResult> {
	const dir = typeof request.flags.get("--dir") === "string" ? String(request.flags.get("--dir")) : undefined;
	const res = await bun([join(siteDir(), "metrics.mjs"), ...(dir ? [dir] : [])]);
	const parsed = asRecord(res.stdout);
	const m = parsed.metrics && typeof parsed.metrics === "object" ? parsed.metrics as Record<string, unknown> : null;
	if (!m) return { code: 2, data: { overall: "ERROR", code: "SITE_METRICS_UNPARSABLE", text: res.stderr.trim() || res.stdout }, verification: "NOT_RUN" };
	const ok = parsed.ok === true;
	return { code: ok ? 0 : 1, data: { overall: ok ? "OK" : "FINDINGS",
		text: `${String(m.sites)} sites · decisions_open ${String(m.decisions_open)} · hand_fixes/site ${String(m.hand_fixes_per_site)} · first_pass ${String(m.first_pass_yield)} · browser_unverified ${String(m.browser_unverified_sites)} · slowest ${String(m.time_to_first_green_minutes)} min · decision_findings/site ${String(m.decision_findings_per_site)}`,
		metrics: m, unmeasured: parsed.unmeasured ?? [], code: ok ? null : "SITE_METRICS_FINDINGS" }, verification: "PERFORMED" };
}

/** The catalogue filter, separated from IO so its edge cases are testable without a subprocess. */
export function filterCatalog(items: readonly Record<string, unknown>[], opts: { class?: string | null; status?: string }): Record<string, unknown>[] {
	const wantClass = opts.class ?? null;
	const wantStatus = opts.status ?? "advertised";
	return items.filter((it) => (wantClass ? it.class === wantClass : true) && (wantStatus === "all" ? true : it.status === wantStatus));
}

export function catalogCounts(items: readonly Record<string, unknown>[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const it of items) counts[String(it.class)] = (counts[String(it.class)] ?? 0) + 1;
	return counts;
}

export async function siteCatalogCommand(request: ParsedCommand): Promise<CliResult> {
	const path = specV2Path();
	let catalog: Record<string, unknown>;
	try { catalog = asRecord(readFileSync(path, "utf8")); } catch (e) {
		return { code: 2, data: { overall: "ERROR", code: "SITE_CATALOG_UNAVAILABLE", text: `cannot read ${path}: ${String(e)}` }, verification: "NOT_RUN" };
	}
	const all = Array.isArray(catalog.items) ? catalog.items as Record<string, unknown>[] : [];
	const wantClass = typeof request.flags.get("--class") === "string" ? String(request.flags.get("--class")) : null;
	const wantStatus = typeof request.flags.get("--status") === "string" ? String(request.flags.get("--status")) : "advertised";
	const rows = filterCatalog(all, { class: wantClass, status: wantStatus });
	const counts = catalogCounts(all);
	if (request.flags.has("--json")) {
		return { code: 0, data: { overall: "OK", text: `${rows.length} item(s) from ${path}`, items: rows, counts, spec: catalog.spec_version ?? null }, verification: "PERFORMED" };
	}
	const lines = rows.map((it) => `${String(it.id)}@${String(it.version)}  ${String(it.class)}/${String(it.tier)}  ${String(it.status)}  ${String(it.what_it_shows ?? "")}`.trim());
	return { code: 0, data: { overall: "OK", text: lines.length ? lines.join("\n") : `no items match (${wantClass ?? "any class"}, ${wantStatus})`, items: rows, counts, spec: catalog.spec_version ?? null }, verification: "PERFORMED" };
}

export async function siteReviewCommand(request: ParsedCommand): Promise<CliResult> {
	const parts = positionals(request);
	const sub = parts[0];
	if (sub !== "record" && sub !== "show") return refusal("SITE_ARGS", "site review record <page.html> --verdict pass|fail --cue <text> | site review show --page <page.html> [--level 1]", "omp-kit site review show --page out.html --level 1");
	const args: string[] = [];
	if (sub === "record") {
		const page = parts[1];
		if (!page) return refusal("SITE_ARGS", "site review record needs <page.html>", "omp-kit site review record out.html --verdict pass --cue 'reads correctly'");
		args.push("record", page);
		for (const f of ["--verdict", "--dir"]) if (typeof request.flags.get(f) === "string") args.push(f, String(request.flags.get(f)));
		const cue = request.flags.get("--cue");
		if (typeof cue === "string") for (const c of cue.split(";").map((s) => s.trim()).filter(Boolean)) args.push("--cue", c);
	} else {
		const page = typeof request.flags.get("--page") === "string" ? String(request.flags.get("--page")) : parts[1];
		const digest = typeof request.flags.get("--digest") === "string" ? String(request.flags.get("--digest")) : null;
		if (!page && !digest) return refusal("SITE_ARGS", "site review show needs --page <page.html> or --digest <sha>", "omp-kit site review show --page out.html --level 1");
		if (page) args.push("show", "--page", page);
		if (digest) args.push("show", "--digest", digest);
		for (const f of ["--level", "--dir"]) if (typeof request.flags.get(f) === "string") args.push(f, String(request.flags.get(f)));
	}
	const res = await bun([join(siteDir(), "review.mjs"), ...args]);
	const parsed = asRecord(res.stdout.trim().split("\n").pop() ?? "{}");
	const ok = res.code === 0 && parsed.ok === true;
	return { code: ok ? 0 : 1, data: { ...parsed, overall: ok ? "OK" : "FINDINGS",
		text: ok ? (sub === "record" ? `receipt recorded for ${String(parsed.receipt?.reviewer_id ?? "")}` : `digest ${String(parsed.digest ?? "").slice(0, 12)}: ${String(parsed.distinct_seats?.length ?? 0)} of ${String(parsed.need ?? 1)} distinct seats`)
			: String(parsed.detail ?? parsed.code ?? "review refused"),
		code: ok ? null : String(parsed.code ?? "SITE_REVIEW_FINDINGS") }, verification: "PERFORMED" };
}

export async function siteVisualCommand(request: ParsedCommand): Promise<CliResult> {
	const [sub, id] = positionals(request);
	if (sub !== "render" || !id) return refusal("SITE_ARGS", "site visual render <id> --data <file> [--out <file>]", "omp-kit site visual render arch_map --data map.json --out map.html");
	const data = request.flags.get("--data");
	if (typeof data !== "string") return refusal("SITE_ARGS", "site visual render needs --data <file>", "omp-kit site visual render arch_map --data map.json");
	const out = typeof request.flags.get("--out") === "string" ? ["--out", String(request.flags.get("--out"))] : [];
	const res = await bun([join(siteDir(), "visuals.mjs"), "render", id, "--data", data, ...out]);
	const parsed = asRecord(res.stdout.trim().split("\n").pop() ?? "{}");
	if (res.code === 0 && parsed.ok === true) {
		return { code: 0, data: { ...parsed, overall: "OK", text: `rendered ${id} (${String(parsed.primitives)} primitives, ${String(parsed.labels)} live labels, equivalent ${String(parsed.equivalent_count)} rows, ${String(parsed.height)} px tall)` }, verification: "PERFORMED" };
	}
	if (res.code === 3) return { code: 3, data: { overall: "REFUSED", code: String(parsed.code ?? "VISUAL_REFUSED"), text: String(parsed.detail ?? res.stderr) }, verification: "PERFORMED" };
	return { code: 2, data: { overall: "ERROR", code: "SITE_VISUAL_FAILED", text: res.stderr.trim() || `visual exited ${String(res.code)}` }, verification: "NOT_RUN" };
}

export async function siteScoreCommand(request: ParsedCommand): Promise<CliResult> {
	const args = positionals(request);
	if (args.length < 2) return refusal("SITE_ARGS", "site score needs <page-extract.json> <reference-extract.json...>", "omp-kit site score page.json ref-a.json ref-b.json");
	const res = await bun([join(siteDir(), "score.mjs"), ...args]);
	const parsed = asRecord(res.stdout);
	if (!Array.isArray(parsed.rows)) {
		return { code: 2, data: { overall: "ERROR", code: "SITE_SCORE_UNPARSABLE", text: res.stderr.trim() || res.stdout }, verification: "NOT_RUN" };
	}
	const rawRows = parsed.rows as Record<string, unknown>[];
	const failed = rawRows.filter((r) => r.verdict !== "PASS").map((r) => String(r.axis));
	const ok = parsed.ok === true;
	// Floors wording: this measures counts and sizes, not quality, so it says "floors met" and never "PASS".
	const rows = rawRows.map((r) => ({ ...r, verdict: r.verdict === "PASS" ? "met" : "below" }));
	return { code: ok ? 0 : 1, data: { overall: ok ? "OK" : "FINDINGS",
		text: ok ? `floors met on ${rows.length} axes against ${String(parsed.reference_files ?? args.length - 1)} reference extracts` : `floors not met: ${failed.length} axes below: ${failed.join(", ")}`,
		rows, page: parsed.page ?? null, references: parsed.references ?? [], code: ok ? null : "SITE_SCORE_FINDINGS" }, verification: "PERFORMED" };
}

export async function siteNewCommand(request: ParsedCommand): Promise<CliResult> {
	const [archetype] = positionals(request);
	if (!archetype) return refusal("SITE_ARGS", "site new needs <archetype>", "omp-kit site new hero --out hero.content.json --foundations frontend.foundations.json");
	const args = [join(siteDir(), "new.mjs"), archetype];
	for (const f of ["--out", "--foundations", "--beat", "--beats", "--story"]) {
		if (typeof request.flags.get(f) === "string") args.push(f, String(request.flags.get(f)));
	}
	if (request.flags.has("--replace-story")) args.push("--replace-story");
	const res = await bun(args);
	const parsed = asRecord(res.stdout.trim().split("\n").pop() ?? "{}");
	if (res.code === 0 && parsed.ok === true) {
		const slots = Array.isArray(parsed.slots) ? parsed.slots as string[] : [];
		const story = parsed.story && typeof parsed.story === "object" ? parsed.story as Record<string, unknown> : {};
		const foundations = parsed.foundations && typeof parsed.foundations === "object" ? parsed.foundations as Record<string, unknown> : {};
		return { code: 0, data: { ...parsed, overall: "OK",
			text: `scaffolded ${archetype} -> ${String(parsed.out ?? archetype)} on ${String(parsed.beat ?? "beat-1")} (slots: ${slots.join(", ")}); ${String(foundations.decided ?? 0)} foundations at ${String(foundations.path ?? "frontend.foundations.json")} (${String(foundations.created ?? false) ? "created" : "merged"}), story ${String(story.beats ?? 0)} beats from ${String(story.source ?? "scaffold")}; replace every __placeholder__ before render` }, verification: "PERFORMED" };
	}
	if (res.code === 3) return { code: 3, data: { overall: "REFUSED", code: String(parsed.code ?? "R18_UNKNOWN_TOKEN"), text: String(parsed.detail ?? res.stderr), hint: "Known archetypes: hero, opener, claim, instrument_section, compare, ledger, gallery, close" }, verification: "PERFORMED" };
	return { code: 2, data: { overall: "ERROR", code: "SITE_NEW_FAILED", text: res.stderr.trim() || `new exited ${String(res.code)}` }, verification: "NOT_RUN" };
}

export async function sitePublishCommand(request: ParsedCommand): Promise<CliResult> {
	const [dist] = positionals(request);
	const project = request.flags.get("--project");
	if (!dist || typeof project !== "string" || !project.trim()) {
		return refusal("SITE_ARGS", "site publish needs <dist> --project <pages-project> [--preview]", "omp-kit site publish dist --project my-pages --preview");
	}
	const outcome = await publishSite({ distDir: dist, projectDir: process.cwd(), project: project.trim(), preview: request.flags.has("--preview") });
	return { code: outcome.code, verification: outcome.refused ? "NOT_RUN" : "PERFORMED", data: { overall: outcome.overall,
		code: outcome.ok ? null : (outcome.findings[0]?.code ?? "SITE_PUBLISH_FAILED"), text: outcome.text,
		findings: outcome.findings, pageDigest: outcome.pageDigest, distDigest: outcome.distDigest,
		...(outcome.deploy ? { deploy: outcome.deploy } : {}) } };
}

export async function siteSelftestCommand(): Promise<CliResult> {
	const res = await bun([join(siteDir(), "check-negatives.mjs")]);
	const ok = res.code === 0;
	return { code: ok ? 0 : 1, data: { overall: ok ? "SELFTEST_PASS" : "FINDINGS",
		text: ok ? "every planted negative fired and the control page passed" : res.stdout.trim().split("\n").filter((l) => l.startsWith("FAIL")).join("; ") || "selftest failed",
		code: ok ? null : "SITE_SELFTEST_FINDINGS" }, verification: "PERFORMED" };
}

export const siteCommand: Command = {
	name: "site",
	description: "Render and verify a spec-v1 page: the renderer refuses undecided slots, the checker re-proves them on the bytes",
	usage: "site render <content.json> <out.html> | site check <page.html> | site selftest",
	flags: [],
	example: "omp-kit site check out.html",
	runnable: false,
	subcommands: [
		{ name: "render", description: "Fill the spec-v1 grammar from content; refuse a slot the content cannot fill", usage: "site render <content.json> <out.html>", argument: "CONTENT OUT", maxArguments: 2, flags: [], example: "omp-kit site render content.json out.html", runnable: false, dataSchema: baseSchema },
		{ name: "check", description: "Run every markup rule from refusals.json against a rendered page, plus the credit rules against the story data", usage: "site check [<page.html>] [--story <lessons.json>] [--browser]", argument: "PAGE", maxArguments: 1, flags: [
			{ name: "--story", value: "FILE", description: "The story data (lessons.json): check its install items and their credits on the page" },
			{ name: "--browser", description: "Also measure the four rules that need a browser (overflow at 200%, faces, fold, reduced motion); reports UNVERIFIED without Playwright" },
		], example: "omp-kit site check out.html --story lessons.json", runnable: false, dataSchema: baseSchema },
		{ name: "credits", description: "Check a story's install items: author, source and license on every one, and Jeffrey Emanuel's paid service on a JSM-library skill", usage: "site credits <lessons.json>", argument: "STORY", maxArguments: 1, flags: [], example: "omp-kit site credits lessons.json", runnable: false, dataSchema: baseSchema },
		{ name: "new", description: "Scaffold one archetype's content.json, the story spine and the decisions file: every required slot, the catalogue ids, one focal visual and the absent-visual fallback, one section named by its beat", usage: "site new <archetype> [--out <file>] [--foundations <file>] [--beat <n>] [--beats <n>] [--story <file>]", argument: "ARCHETYPE", maxArguments: 1, flags: [
			{ name: "--out", value: "FILE", description: "Where to write the scaffold, default <archetype>.content.json" },
			{ name: "--foundations", value: "FILE", description: "Decisions file to create or merge, default frontend.foundations.json beside --out" },
			{ name: "--beat", value: "N", description: "Which story beat this section answers, default 1; the section's id and beat key both name it" },
			{ name: "--beats", value: "N", description: "Beats in a scaffolded story spine, 3-7, default 3" },
			{ name: "--story", value: "FILE", description: "A written story spine (or a whole decisions document) to use instead of the scaffold" },
			{ name: "--replace-story", description: "Replace a complete story already in the decisions file; without it a differing --story is refused" },
		], example: "omp-kit site new hero --out hero.content.json --foundations frontend.foundations.json --beats 5", runnable: false, dataSchema: baseSchema },
		{ name: "review", description: "Record or verify a review receipt: a non-author verdict bound to the exact page digest", usage: "site review record <page> --verdict pass|fail --cue <text> | site review show --page <page> [--level 1]", argument: "record|show ARGS", maxArguments: 3, flags: [
			{ name: "--verdict", value: "PASS|FAIL", description: "record: the verdict" },
			{ name: "--cue", value: "TEXT", description: "record: the discriminating cue(s) the reviewer saw, separated by ;" },
			{ name: "--page", value: "FILE", description: "show: the page whose receipts to count" },
			{ name: "--digest", value: "SHA", description: "show: look receipts up by page digest prefix without the page file" },
			{ name: "--level", value: "N", description: "show: 1 requires three distinct seats, 0 requires one" },
			{ name: "--dir", value: "DIR", description: "Receipt store directory, default .omp-kit/site-reviews" },
		], example: "omp-kit site review show --page out.html --level 1", runnable: false, dataSchema: baseSchema },
		{ name: "visual", description: "Render one catalogue item standalone from its data: the rest state, its labels and its accessible equivalent", usage: "site visual render <id> --data <file> [--out <file>]", argument: "render ID", maxArguments: 2, flags: [
			{ name: "--data", value: "FILE", description: "The item's data JSON" },
			{ name: "--out", value: "FILE", description: "Write the standalone HTML instead of the summary line" },
		], example: "omp-kit site visual render arch_map --data map.json --out map.html", runnable: false, dataSchema: baseSchema },
		{ name: "score", description: "Score one page extract against the reference extracts: absolute floors and composition medians, one row per axis", usage: "site score <page-extract.json> <reference-extract.json...>", argument: "PAGE REF...", maxArguments: 64, flags: [], example: "omp-kit site score page.json ref-a.json ref-b.json", runnable: false, dataSchema: baseSchema },
		{ name: "publish", description: "Deploy a built site to Cloudflare Pages only after the owner-approved story, picked direction, passing truth/composition/accessibility reviews, and site and frontend checks hold for the exact page", usage: "site publish <dist> --project <pages-project> [--preview]", argument: "DIST", maxArguments: 1, flags: [
			{ name: "--project", value: "NAME", description: "Cloudflare Pages project name passed to wrangler" },
			{ name: "--preview", description: "Deploy to the preview branch instead of production" },
		], example: "omp-kit site publish dist --project my-pages --preview", runnable: false, dataSchema: baseSchema },
		{ name: "catalog", description: "List the spec-v2 visual catalogue: id@version, class, tier, status and what the item shows", usage: "site catalog [--json] [--class <c>] [--status <s>]", flags: [
			{ name: "--json", description: "Print the item contracts as JSON" },
			{ name: "--class", value: "CLASS", description: "Only this class (live_canvas_exhibit, diagram_set, instrument, plate, image_card)" },
			{ name: "--status", value: "STATUS", description: "advertised (default), blocked, supported, or all" },
		], example: "omp-kit site catalog --class diagram_set", runnable: false, dataSchema: baseSchema },
		{ name: "selftest", description: "Run the planted-negative suite: every rule must fire on its mutation", usage: "site selftest", flags: [], example: "omp-kit site selftest", runnable: false, dataSchema: baseSchema },
		{ name: "metrics", description: "Report the five numbers the tick measures: decisions_open, hand_fixes/site, first_pass_yield, time to green, decision findings/site", usage: "site metrics [--dir PATH]", flags: [
			{ name: "--dir", value: "PATH", description: "Directory of site records, default the cold-start cohort" },
		], example: "omp-kit site metrics --dir var/agent-tmp/coldstart", runnable: false, dataSchema: baseSchema },
	],
};
