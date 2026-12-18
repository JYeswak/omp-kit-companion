/**
 * `omp-kit site publish`: the one deploy path for a kit site.
 *
 * A deploy happens only after every gate holds for the exact page being
 * deployed: the owner-approved story digest matches the story block, the
 * owner picked one of 2-4 rendered directions, every review receipt for the
 * page digest is a valid pass (any fail or HOLD refuses and is named), and the
 * truth, composition and accessibility passes all exist. Only then do
 * `site check` and `frontend check` run, and only when both pass does the
 * wrangler deploy run. The dist digest is computed from the exact bytes sent.
 *
 * Boot discipline: this module never imports `scripts/site/*.mjs`.
 * `scripts/site/check.mjs` reads its token file at top level via
 * import.meta.url, which resolves under /$bunfs/root in the compiled binary
 * and throws at startup; a static import here would fail every `--version`
 * for a verb that was never called. The site check therefore runs through
 * the same subprocess path as `siteCheckCommand` (bun + siteDir() +
 * "check.mjs"), and receipt validity is a pure TS helper below. The frontend
 * checker (`skills/frontend-foundations/scripts/check.mjs`) takes no
 * top-level file reads and is already statically imported by `src/cli.ts`,
 * so importing it here adds no new bundle surface.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./kitlib/run.ts";
import { releaseRoot } from "./paths.ts";
import { checkFrontend } from "../skills/frontend-foundations/scripts/check.mjs";

const REQUIRED_PASSES = ["truth", "composition", "accessibility"] as const;
const RUN_DEADLINE_S = 120;
const decoder = new TextDecoder();

export type PublishGate = "dist" | "story" | "direction" | "review" | "site-check" | "frontend-check" | "deploy";

export interface PublishFinding {
	gate: PublishGate;
	code: string;
	detail: string;
}

export interface WranglerCall {
	argv: string[];
	distDir: string;
	project: string;
	preview: boolean;
	distDigest: string;
	pageDigest: string;
}

export interface PublishCheckResult {
	ok: boolean;
	text: string;
}

export interface PublishOptions {
	distDir: string;
	projectDir: string;
	project: string;
	preview?: boolean;
	approvalFile?: string;
	receiptsFile?: string;
	checks?: {
		siteCheck?: (pageFile: string, html: string) => PublishCheckResult | Promise<PublishCheckResult>;
		frontendCheck?: (projectDir: string, approvalFile: string) => PublishCheckResult | Promise<PublishCheckResult>;
	};
	wrangler?: (call: WranglerCall) => Promise<{ code: number | null; stdout: string; stderr: string }>;
}

export interface PublishOutcome {
	ok: boolean;
	refused: boolean;
	code: number;
	overall: "OK" | "REFUSED" | "ERROR";
	text: string;
	pageDigest: string | null;
	distDigest: string | null;
	findings: PublishFinding[];
	deploy: { argv: string[]; code: number | null; stdout: string; stderr: string } | null;
}

export const sha256Hex = (bytes: string | Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value ?? null) ?? "null";
	if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
	const obj = value as Record<string, unknown>;
	const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
	return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export const storyDigestOf = (story: unknown): string => `sha256:${sha256Hex(canonicalJson(story))}`;

const normalizeDigest = (value: string): string => {
	const v = value.trim().toLowerCase();
	return v.startsWith("sha256:") ? v.slice("sha256:".length) : v;
};

const asObject = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

function listFiles(dir: string, base: string, out: { full: string; path: string }[]): void {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) listFiles(full, base, out);
		else if (entry.isFile()) out.push({ full, path: relative(base, full).split("\\").join("/") });
		else throw new Error(`unsupported dist entry (symlink or special file): ${full}`);
	}
}

/** Deterministic digest of every file in dist, sorted by relative path. */
export function digestDist(distDir: string): { digest: string; files: number } | { error: string } {
	try {
		if (!existsSync(distDir) || !statSync(distDir).isDirectory()) return { error: `dist directory missing at ${distDir}` };
		const files: { full: string; path: string }[] = [];
		listFiles(distDir, distDir, files);
		if (files.length === 0) return { error: `dist directory ${distDir} is empty` };
		files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		const hash = createHash("sha256");
		for (const file of files) {
			const bytes = readFileSync(file.full);
			hash.update(file.path + "\0" + bytes.length + "\0");
			hash.update(bytes);
			hash.update("\0");
		}
		return { digest: `sha256:${hash.digest("hex")}`, files: files.length };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

function pickPage(distDir: string): { file: string; html: string } | { error: string } {
	const index = join(distDir, "index.html");
	if (existsSync(index) && statSync(index).isFile()) return { file: index, html: readFileSync(index, "utf8") };
	try {
		const files: { full: string; path: string }[] = [];
		listFiles(distDir, distDir, files);
		const htmls = files.map((f) => f.full).filter((f) => f.toLowerCase().endsWith(".html"));
		if (htmls.length === 1) return { file: htmls[0], html: readFileSync(htmls[0], "utf8") };
		if (htmls.length === 0) return { error: "dist has no HTML page; publish needs dist/index.html or a single .html file" };
		return { error: `dist has ${htmls.length} HTML pages; publish needs one page (dist/index.html or a single .html file)` };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

/** Pass names a review receipt covers: its `pass` field, or a cue starting with the pass name. */
export function receiptPasses(receipt: Record<string, unknown>): string[] {
	const out = new Set<string>();
	const add = (v: unknown) => {
		if (typeof v !== "string") return;
		const m = v.trim().toLowerCase().match(/^(truth|composition|accessibility)\b/);
		if (m) out.add(m[1]);
	};
	if (Array.isArray(receipt.pass)) for (const p of receipt.pass) add(p);
	else add(receipt.pass);
	if (Array.isArray(receipt.cues)) for (const cue of receipt.cues) add(cue);
	return [...out];
}

function installRoot(): string {
	if (Bun.main.endsWith(".ts")) return resolve(dirname(fileURLToPath(import.meta.url)), "..");
	try { return releaseRoot(process.execPath); }
	catch { return join(dirname(process.execPath), ".."); }
}

/** Same lazy resolution as site.ts: never evaluated at import time. */
function siteDir(): string {
	if (Bun.main.endsWith(".ts")) return resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "site");
	try { return join(releaseRoot(process.execPath), "scripts", "site"); }
	catch { return join(dirname(process.execPath), "..", "scripts", "site"); }
}

/**
 * What makes a receipt valid on its own terms: bound to the page, from a
 * different seat. Pure TS twin of the `receiptProblems` logic in
 * scripts/site/review.mjs (kept inline so this module never imports a script
 * that reads at top level); the injectable `checks` in PublishOptions keep
 * unit tests on plain node without a subprocess.
 */
function receiptProblems(receipt: Record<string, unknown>, html: string): string[] {
	const problems: string[] = [];
	if (!receipt || typeof receipt !== "object") return ["no receipt"];
	if (receipt.page_sha256 !== sha256Hex(html)) problems.push("page digest does not match these bytes");
	if (!receipt.reviewer_id) problems.push("no reviewer identity");
	if (!receipt.reviewer_session) problems.push("no reviewer session");
	const m = html.match(/<meta name="rendered-by" content="([^"]*)"/);
	const author = m && m[1] ? m[1] : null;
	// Fail closed: a page that does not name its renderer cannot prove a non-author pass.
	if (!author) problems.push("the page names no rendered-by seat, so a non-author receipt cannot be established");
	else if (receipt.reviewer_id === author) problems.push(`self-review: ${author} rendered this page`);
	if (!Array.isArray(receipt.cues) || receipt.cues.length < 1) problems.push("no cue recorded");
	if (receipt.verdict !== "pass" && receipt.verdict !== "fail") problems.push("verdict must be pass or fail");
	return problems;
}

/** The real site check: the same subprocess `site check` runs, never a bundled import. */
async function defaultSiteCheck(pageFile: string, _html: string): Promise<PublishCheckResult> {
	const res = await run(["bun", join(siteDir(), "check.mjs"), pageFile], { deadline_s: RUN_DEADLINE_S, max_output_bytes: 4 * 1024 * 1024 });
	if (res.rc !== 0 && !decoder.decode(res.stdout).trim()) {
		return { ok: false, text: decoder.decode(res.stderr).trim() || `check exited ${String(res.rc)}` };
	}
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(decoder.decode(res.stdout).trim()) as Record<string, unknown>;
	} catch {
		return { ok: false, text: decoder.decode(res.stderr).trim() || decoder.decode(res.stdout).trim() || `check exited ${String(res.rc)}` };
	}
	if (parsed.ok === true) return { ok: true, text: `${String(parsed.passed)}/${String(parsed.total)} rules pass` };
	const failed = Array.isArray(parsed.failed) ? parsed.failed : [];
	const codes = failed.map((f) => {
		if (f && typeof f === "object" && "code" in f && typeof f.code === "string") return f.code;
		return "UNKNOWN";
	});
	return { ok: false, text: `${codes.length} rules fail: ${codes.join(", ")}` };
}

async function defaultFrontendCheck(projectDir: string, approvalFile: string): Promise<PublishCheckResult> {
	const root = installRoot();
	const reference = join(root, "skills", "frontend-foundations", "references", "foundations.md");
	const messages: string[] = [];
	const findings: string[] = [];
	const flags = new Map<string, string | true>();
	flags.set("--approval", approvalFile);
	flags.set("--require-approval", true);
	const status = await checkFrontend(flags, {
		cwd: projectDir, reference, run,
		out: (text: string) => { messages.push(text); },
		err: (text: string) => { findings.push(text); },
	});
	return { ok: status === 0, text: [...messages, ...findings].join("\n") };
}

async function defaultWrangler(call: WranglerCall): Promise<{ code: number | null; stdout: string; stderr: string }> {
	const res = await run(call.argv, { deadline_s: 600, max_output_bytes: 4 * 1024 * 1024 });
	return { code: res.rc, stdout: decoder.decode(res.stdout), stderr: decoder.decode(res.stderr) };
}

function checkStory(doc: Record<string, unknown> | null, projectDir: string, approvalFile: string, findings: PublishFinding[]): string {
	const approvalPath = resolve(projectDir, approvalFile);
	const story = doc?.story;
	const storyOk = story !== undefined && story !== null && (typeof story === "object"
		? Object.keys(story as Record<string, unknown>).length > 0
		: String(story).trim().length > 0);
	if (!storyOk) {
		findings.push({ gate: "story", code: "SITE_PUBLISH_STORY_MISSING", detail: "story not approved: frontend.foundations.json has no story block" });
	}
	let approval: Record<string, unknown> | null = null;
	try { approval = asObject(JSON.parse(readFileSync(approvalPath, "utf8"))); }
	catch { approval = null; }
	if (!approval) {
		findings.push({ gate: "story", code: "SITE_PUBLISH_APPROVAL_MISSING", detail: `story not approved: owner approval file ${approvalPath} is missing or unreadable` });
		return approvalPath;
	}
	if (approval.decision !== "approve") {
		findings.push({ gate: "story", code: "SITE_PUBLISH_APPROVAL_DECISION", detail: `story not approved: approval decision is ${JSON.stringify(approval.decision)} (must be "approve")` });
	}
	const approver = typeof approval.approver === "string" ? approval.approver.trim() : "";
	if (!approver) {
		findings.push({ gate: "story", code: "SITE_PUBLISH_APPROVER_MISSING", detail: "story not approved: approval names no approver" });
	}
	if (storyOk) {
		const want = storyDigestOf(story);
		const named = typeof approval.storyDigest === "string" ? approval.storyDigest.trim() : "";
		if (!named || normalizeDigest(named) !== normalizeDigest(want)) {
			findings.push({ gate: "story", code: "SITE_PUBLISH_STORY_DIGEST",
				detail: `story not approved: ${approvalPath} names story digest ${named || "(none)"} but the story block digest is ${want}` });
		}
	}
	return approvalPath;
}

function checkDirections(doc: Record<string, unknown> | null, findings: PublishFinding[]): string[] {
	const directions = asObject(doc?.directions);
	const renderedRaw = directions && Array.isArray(directions.rendered) ? directions.rendered : null;
	let renderedIds: string[] | null = null;
	if (!renderedRaw || renderedRaw.length < 2 || renderedRaw.length > 4) {
		findings.push({ gate: "direction", code: "SITE_PUBLISH_DIRECTIONS_RENDERED",
			detail: `no owner pick: frontend.foundations.json directions.rendered must list 2-4 rendered directions (found ${renderedRaw ? renderedRaw.length : 0})` });
	} else {
		const entries = renderedRaw.map((r) => asObject(r));
		const ids = entries.map((e) => (e && typeof e.id === "string" ? e.id.trim() : "")).filter(Boolean);
		if (entries.some((e) => !e || typeof e.id !== "string" || !e.id.trim()) || new Set(ids).size !== renderedRaw.length) {
			findings.push({ gate: "direction", code: "SITE_PUBLISH_DIRECTIONS_INVALID",
				detail: "no owner pick: every entry in directions.rendered needs a unique non-empty id" });
		} else {
			renderedIds = ids;
		}
	}
	const picked = directions ? asObject(directions.picked) : null;
	if (!picked) {
		findings.push({ gate: "direction", code: "SITE_PUBLISH_DIRECTION_PICK_MISSING",
			detail: "no owner pick: frontend.foundations.json directions.picked is missing" });
		return renderedIds ?? [];
	}
	const pickedId = typeof picked.id === "string" ? picked.id.trim() : "";
	const by = typeof picked.by === "string" ? picked.by.trim() : "";
	const reason = typeof picked.reason === "string" ? picked.reason.trim() : "";
	if (!pickedId) {
		findings.push({ gate: "direction", code: "SITE_PUBLISH_DIRECTION_PICK_MISSING",
			detail: "no owner pick: directions.picked.id is missing" });
	} else if (renderedIds && !renderedIds.includes(pickedId)) {
		findings.push({ gate: "direction", code: "SITE_PUBLISH_DIRECTION_PICK_UNKNOWN",
			detail: `no owner pick: picked direction ${pickedId} is not one of the rendered directions (${renderedIds.join(", ")})` });
	}
	if (!by || !reason) {
		findings.push({ gate: "direction", code: "SITE_PUBLISH_DIRECTION_PICK_INCOMPLETE",
			detail: "no owner pick: directions.picked must record the picking owner (by) and the reason" });
	}
	return renderedIds ?? [];
}

function checkReviews(projectDir: string, receiptsFile: string | undefined, pageDigest: string, html: string, findings: PublishFinding[]): void {
	const receiptsPath = receiptsFile ? resolve(receiptsFile) : join(projectDir, ".omp-kit", "site-reviews", "receipts.json");
	let raw: unknown = null;
	if (existsSync(receiptsPath)) {
		try { raw = JSON.parse(readFileSync(receiptsPath, "utf8")); }
		catch (error) {
			findings.push({ gate: "review", code: "SITE_PUBLISH_RECEIPTS_UNREADABLE",
				detail: `review receipts at ${receiptsPath} are unreadable: ${error instanceof Error ? error.message : String(error)}` });
			return;
		}
	}
	if (raw !== null && !Array.isArray(raw)) {
		findings.push({ gate: "review", code: "SITE_PUBLISH_RECEIPTS_MALFORMED",
			detail: `review receipts at ${receiptsPath} must be a JSON array` });
		return;
	}
	const all = Array.isArray(raw) ? raw.map((r) => asObject(r)).filter((r): r is Record<string, unknown> => r !== null) : [];
	const mine = all.filter((r) => r.page_sha256 === pageDigest);
	if (mine.length === 0) {
		findings.push({ gate: "review", code: "SITE_PUBLISH_REVIEW_MISSING",
			detail: `no site review receipts for page digest ${pageDigest} at ${receiptsPath}` });
	}
	const covered = new Set<string>();
	for (const receipt of mine) {
		const verdictRaw = typeof receipt.verdict === "string" ? receipt.verdict.trim() : "";
		const verdict = verdictRaw.toUpperCase();
		const reviewer = typeof receipt.reviewer_id === "string" && receipt.reviewer_id.trim() ? receipt.reviewer_id.trim() : "(unknown reviewer)";
		const cues = Array.isArray(receipt.cues) ? receipt.cues.filter((c): c is string => typeof c === "string") : [];
		if (verdict !== "PASS") {
			const code = verdict === "HOLD" ? "SITE_PUBLISH_REVIEW_HOLD" : verdict === "FAIL" ? "SITE_PUBLISH_REVIEW_FAIL" : "SITE_PUBLISH_REVIEW_INVALID";
			findings.push({ gate: "review", code,
				detail: `review receipt for page digest ${pageDigest} by ${reviewer} returned ${verdictRaw || "(no verdict)"}${cues.length ? `: ${cues.join("; ")}` : ""}` });
			continue;
		}
		const problems = receiptProblems(receipt, html);
		if (problems.length > 0) {
			findings.push({ gate: "review", code: "SITE_PUBLISH_REVIEW_INVALID",
				detail: `review receipt for page digest ${pageDigest} by ${reviewer} is invalid: ${problems.join("; ")}` });
			continue;
		}
		for (const pass of receiptPasses(receipt)) covered.add(pass);
	}
	for (const need of REQUIRED_PASSES) {
		if (!covered.has(need)) {
			findings.push({ gate: "review", code: "SITE_PUBLISH_PASS_MISSING",
				detail: `missing ${need} pass: no valid passing review receipt for page digest ${pageDigest} covers ${need}` });
		}
	}
}

export async function publishSite(options: PublishOptions): Promise<PublishOutcome> {
	const distDir = resolve(options.distDir);
	const projectDir = resolve(options.projectDir);
	const findings: PublishFinding[] = [];
	const refused = (pageDigest: string | null, distDigest: string | null): PublishOutcome => ({
		ok: false, refused: true, code: 2, overall: "REFUSED",
		text: `site publish refused: ${findings.map((f) => f.detail).join("; ")}`,
		pageDigest, distDigest, findings, deploy: null,
	});
	const failed = (pageDigest: string | null, distDigest: string | null, detail: string, code = "SITE_PUBLISH_FAILED"): PublishOutcome => ({
		ok: false, refused: false, code: 2, overall: "ERROR", text: detail,
		pageDigest, distDigest, findings: [{ gate: "deploy", code, detail }], deploy: null,
	});

	const dist = digestDist(distDir);
	if ("error" in dist) {
		findings.push({ gate: "dist", code: "SITE_PUBLISH_DIST_UNREADABLE", detail: dist.error });
		return refused(null, null);
	}
	const page = pickPage(distDir);
	if ("error" in page) {
		findings.push({ gate: "dist", code: "SITE_PUBLISH_PAGE_UNREADABLE", detail: page.error });
		return refused(null, dist.digest);
	}
	const distDigest = dist.digest;
	const pageDigest = sha256Hex(page.html);

	const foundationsPath = join(projectDir, "frontend.foundations.json");
	let doc: Record<string, unknown> | null = null;
	try { doc = asObject(JSON.parse(readFileSync(foundationsPath, "utf8"))); }
	catch (error) {
		findings.push({ gate: "story", code: "SITE_PUBLISH_FOUNDATIONS_UNREADABLE",
			detail: `frontend.foundations.json unreadable at ${foundationsPath}: ${error instanceof Error ? error.message : String(error)}` });
	}
	const approvalPath = checkStory(doc, projectDir, options.approvalFile ?? "frontend.approval.json", findings);
	checkDirections(doc, findings);
	checkReviews(projectDir, options.receiptsFile, pageDigest, page.html, findings);
	if (findings.length > 0) return refused(pageDigest, distDigest);

	const siteResult = options.checks?.siteCheck
		? await options.checks.siteCheck(page.file, page.html)
		: await defaultSiteCheck(page.file, page.html);
	if (!siteResult.ok) {
		findings.push({ gate: "site-check", code: "SITE_PUBLISH_SITE_CHECK_FAILED",
			detail: `site check failed on ${page.file}: ${siteResult.text}` });
	}
	let frontResult: PublishCheckResult;
	try {
		frontResult = options.checks?.frontendCheck
			? await options.checks.frontendCheck(projectDir, approvalPath)
			: await defaultFrontendCheck(projectDir, approvalPath);
	} catch (error) {
		frontResult = { ok: false, text: error instanceof Error ? error.message : String(error) };
	}
	if (!frontResult.ok) {
		findings.push({ gate: "frontend-check", code: "SITE_PUBLISH_FRONTEND_CHECK_FAILED",
			detail: `frontend check failed in ${projectDir}: ${frontResult.text}` });
	}
	if (findings.length > 0) return refused(pageDigest, distDigest);

	const preview = options.preview === true;
	const argv = ["wrangler", "pages", "deploy", distDir, "--project-name", options.project, ...(preview ? ["--branch", "preview"] : [])];
	const call: WranglerCall = { argv, distDir, project: options.project, preview, distDigest, pageDigest };
	let res: { code: number | null; stdout: string; stderr: string };
	try {
		res = options.wrangler ? await options.wrangler(call) : await defaultWrangler(call);
	} catch (error) {
		return failed(pageDigest, distDigest, `site publish: wrangler could not start: ${error instanceof Error ? error.message : String(error)}`, "SITE_PUBLISH_DEPLOY_FAILED");
	}
	const deploy = { argv, code: res.code, stdout: res.stdout, stderr: res.stderr };
	if (res.code !== 0) {
		return {
			ok: false, refused: false, code: 2, overall: "ERROR",
			text: `site publish: wrangler exited ${String(res.code)}: ${res.stderr.trim() || res.stdout.trim()}`,
			pageDigest, distDigest,
			findings: [{ gate: "deploy", code: "SITE_PUBLISH_DEPLOY_FAILED", detail: `wrangler exited ${String(res.code)}` }],
			deploy,
		};
	}
	return {
		ok: true, refused: false, code: 0, overall: "OK",
		text: `published ${distDir} to ${options.project}${preview ? " (preview)" : ""} · dist ${distDigest} · page ${pageDigest}`,
		pageDigest, distDigest, findings: [], deploy,
	};
}
