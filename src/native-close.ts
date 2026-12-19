import { nativeIdentity, type NativeContext, type NativeExec } from "../extensions/native-identity.ts";
import { run } from "./kitlib/run.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { readPassingFrontend } from "../skills/frontend-foundations/scripts/check.mjs";
import type { CliResult, ParsedCommand } from "./cli.ts";

export const DESIGN_EXPORT = /\bexport(?:ed)?[ \t]+(?:sha[ \t]+)?([0-9a-f]{7,64})\b/;
export const DESIGN_SCREENSHOT = /\bscreenshot[ \t]+(sha256:[0-9a-f]{64})\b/;
export const DESIGN_LOOK = /\blook[ \t]+([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?![A-Za-z0-9_-])/;

export function isUiLabelList(labels: unknown): boolean {
	return Array.isArray(labels) && labels.some(label => label === "ui" || label === "frontend");
}

function refusal(code: string, message: string, remediation: string): CliResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

/** `frontend check --write-evidence` seals bytes at 0600 without fsync; the CLI supplies it as the writer. */
export function frontendEvidenceWrite(path: string, text: string): void {
	atomicReplaceBytes(path, Buffer.from(text), { mode: 0o600, durability: "none" });
}

/** `preflight close --design-only`: read-only exact-export receipts and the native design verification record. */
export async function designOnlyClosePreflight(request: ParsedCommand, repo: string): Promise<CliResult> {
	const reason = request.flags.get("--reason");
	const sha = typeof reason === "string" ? DESIGN_EXPORT.exec(reason)?.[1] : undefined;
	if (!sha) return refusal("DESIGNGATE1", "UI close needs an explicit export SHA in the transition comment or close reason.", "Cite `export <sha>` after running frontend check on that build.");
	const verdict = await checkTrackerDesignClose(process.env.OMP_KIT_DESIGN_PROJECT || repo, request.argument ?? "", { cwd: repo, env: process.env }, sha);
	return verdict.ok ? { code: 0, data: { overall: "PASS", export: verdict.sha, screenshot: verdict.screenshot } } :
		refusal("DESIGNGATE1", verdict.reason, "Run frontend check for all looks at the exact export and record an independent design review with its screenshot digest.");
}

export async function checkDesignArtifacts(cwd: string, sha: string, screenshot: string | null, look?: string): Promise<string | null> {
	const checked = await readPassingFrontend(cwd, run, sha);
	if ("refusal" in checked) return checked.refusal ?? "frontend evidence could not be read";
	if (look === undefined && checked.screenshots.size !== 1) return "the design record must name `look <name>` when several looks exist";
	const selected = look === undefined ? checked.screenshots.values().next().value : checked.screenshots.get(look);
	if (!selected) return "the design record names a missing frontend look";
	return screenshot !== null && selected.has(screenshot) ? null :
		"the independent design record must name `screenshot sha256:<digest>` of an image in this verified build and look";
}

type DesignTracker = { cwd: string; env: Record<string, string | undefined>; db?: string };
type DesignVerdict = { ok: true; sha: string; screenshot: string } | { ok: false; reason: string };

/** The CLI and shell shim read the same tracker comments; the close reason cannot supply a design review. */
export async function checkTrackerDesignClose(project: string, bead: string, tracker: DesignTracker, exportSha?: string): Promise<DesignVerdict> {
	const fail = (reason: string): DesignVerdict => ({ ok: false, reason });
	try {
		const { cwd, env, db } = tracker;
		const read = async (args: string[]) => {
			const r = await run([env.BR_REAL || "br", ...args, "--json", "--no-auto-import", "--no-auto-flush",
				...(db ? ["--db", db] : [])], { cwd, env, deadline_s: 3, max_output_bytes: 4 * 1024 * 1024 });
			if (r.rc !== 0 || r.timed_out || r.killed || r.truncated || r.total_truncated) throw new Error("incomplete tracker read");
			return JSON.parse(Buffer.from(r.stdout).toString("utf8"));
		};
		const data = await read(["show", bead]);
		const row = Array.isArray(data) && data.length === 1 ? data[0] : data;
		if (row?.id !== bead || typeof row.assignee !== "string" || !row.assignee.trim() ||
			row.status === "rework") return fail("no current independent design verification record");
		const raw = row.comments ?? await read(["comments", "list", bead]);
		if (!Array.isArray(raw)) return fail("cannot read native design verification comments");
		const comments: { author: string; text: string }[] = raw;
		if (comments.some(item => typeof item?.author !== "string" || !item.author.trim() ||
			typeof item.text !== "string" || item.text.length > 65_536)) return fail("unreadable design verification comments");
		const authors = new Set([row.assignee.trim().toLowerCase()]);
		for (const comment of comments) {
			if (/^DONE(?:[:\s]|$)/i.test(comment.text.trimStart())) authors.add(comment.author.trim().toLowerCase());
		}
		for (let i = comments.length - 1; i >= 0; i--) {
			const comment = comments[i]!;
			if (authors.has(comment.author.trim().toLowerCase())) continue;
			const text = comment.text.trimStart();
			const sha = DESIGN_EXPORT.exec(text)?.[1];
			const positive = /^(?:PASS|VERIFIED|CLOSED[ \t]+\S+[ \t]+by)\b/.test(text);
			const negative = /\b(?:FAIL(?:ED)?|REWORK|PENDING|ENVIRONMENT|UNVERIFIED)\b/.test(text);
			if (!positive && !(negative && (sha || /^REWORK\b/.test(text)))) continue;
			if (!positive || negative || !sha || (exportSha && !sha.startsWith(exportSha) && !exportSha.startsWith(sha))) {
				return fail("the newest design verification does not pass the requested export");
			}
			const screenshot = DESIGN_SCREENSHOT.exec(text)?.[1] ?? null;
			const requested = exportSha && exportSha.length > sha.length ? exportSha : sha;
			const artifact = await checkDesignArtifacts(project, requested, screenshot, DESIGN_LOOK.exec(text)?.[1]);
			return artifact !== null || screenshot === null ? fail(artifact ?? "missing screenshot digest") :
				{ ok: true, sha: requested, screenshot };
		}
		return fail("no independent design VERIFIED comment on the requested export");
	} catch {
		return fail("cannot read the native design review or its build evidence");
	}
}

/** Native callers use their own host identity, not an inherited seat actor. */
export async function checkNativeClose(ctx: NativeContext, bead: { id: string; assignee: string | null; acceptance: string | null; comments: readonly { author: string; text: string }[] }, _repo: string, _reason: string | null, _exec: NativeExec): Promise<void> {
	const identity = nativeIdentity(ctx);
	if (!identity) throw new Error("NATIVE_IDENTITY_UNBOUND");
	const authors = [bead.assignee, ...bead.comments.filter(comment => comment.text.trimStart().startsWith("DONE ")).map(comment => comment.author)];
	if (authors.some(author => author?.trim().toLowerCase() === identity.id.toLowerCase())) throw new Error("NATIVE_SELF_REFUSED: caller is the bead assignee or filer");
}
