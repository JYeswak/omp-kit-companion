import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { archiveCheckout } from "../checkout-reap.ts";
import { requireArchiveVolume } from "../kitlib/mountpoint.ts";
import { runSync } from "../kitlib/run.ts";
import { listOvnfsCheckouts, type OvnfsCheckoutRow } from "../ovnfs-checkouts.ts";
import { checkoutCreationCommand, checkoutStampFromTool, readCheckoutStamp, writeCheckoutStamp, type CheckoutList, type CheckoutPreserveContext, type CheckoutPreserveResult, type CheckoutStamp } from "./checkout-lifecycle.ts";

export interface ToolResultLike {
	toolName?: unknown;
	input?: unknown;
	content?: unknown;
	isError?: unknown;
	details?: unknown;
	toolCallId?: unknown;
}

function git(cwd: string, args: string[]): string | null {
	try {
		const run = runSync(["git", ...args], { cwd, deadline_s: 30, max_output_bytes: 1 << 20 });
		return run.rc === 0 && !run.truncated && !run.timed_out && !run.killed ? new TextDecoder().decode(run.stdout).trim() : null;
	} catch {
		return null;
	}
}

function headOf(cwd: string): string | undefined {
	const head = git(cwd, ["rev-parse", "--verify", "HEAD"]);
	return head !== null && /^[0-9a-f]{40}$/.test(head) ? head : undefined;
}

const PRIVATE_REFS = ["HEAD", "--branches", "--tags", "--glob=refs/stash"];
function privateCommit(cwd: string, sourceHead: string): string | null {
	return git(cwd, ["rev-list", "--max-count=1", ...PRIVATE_REFS, `^${sourceHead}`]);
}

/** A worktree can look clean after committing (including an empty commit). Keep it if its history is unproved. */
export function needsCheckoutCommitPreservation(row: OvnfsCheckoutRow): boolean {
	if (!existsSync(join(row.path, ".git"))) return false;
	const head = headOf(row.source);
	return head === undefined || privateCommit(row.path, head) !== "";
}

export function defaultPreserveCheckout(
	row: OvnfsCheckoutRow,
	ctx: CheckoutPreserveContext,
	options: { patchText?: string; tmpRoot?: string } = {},
): CheckoutPreserveResult {
	const sourceHead = headOf(ctx.sourceRepo);
	if (sourceHead === undefined) return { ok: false, reason: "source-head-unavailable" };
	const at = new Date(ctx.now).toISOString().replaceAll(":", "-");
	const destDir = join(ctx.archiveRoot, at.slice(0, 10), `${row.name}-${at.slice(11, -1)}`);
	const archive = archiveCheckout({
		name: row.name, checkoutPath: row.path, sourceRepo: ctx.sourceRepo,
		sourceHead: ctx.base ?? sourceHead, destDir, now: ctx.now, ...options,
	});
	const commitOnly = !archive.verified && archive.reason === "archive-empty-diff";
	if (!archive.verified && !commitOnly) return { ok: false, reason: archive.reason };
	const pending = privateCommit(row.path, sourceHead);
	if (pending === null) return { ok: false, reason: "checkout-history-unavailable" };
	if (pending === "") return archive.verified ? { ok: true, archiveDir: destDir } : { ok: false, reason: archive.reason };
	if (commitOnly) {
		try {
			requireArchiveVolume(destDir);
			mkdirSync(dirname(destDir), { recursive: true, mode: 0o700 });
			mkdirSync(destDir, { mode: 0o700 });
		} catch {
			return { ok: false, reason: "bundle-directory-unavailable" };
		}
	}

	const bundle = join(destDir, "commits.bundle");
	if (git(row.path, ["bundle", "create", bundle, ...PRIVATE_REFS, `^${sourceHead}`]) === null) {
		return { ok: false, reason: "bundle-create-failed" };
	}
	if (git(ctx.sourceRepo, ["bundle", "verify", bundle]) === null) {
		return { ok: false, reason: "bundle-verify-failed" };
	}
	const heads = git(ctx.sourceRepo, ["bundle", "list-heads", bundle]);
	if (!heads) return { ok: false, reason: "bundle-heads-unavailable" };
	try {
		const manifestPath = join(destDir, "manifest.json");
		const manifest = commitOnly ? {
			checkout: row.name, checkoutPath: row.path, source: ctx.sourceRepo, sourceHead,
			archivedAt: new Date(ctx.now).toISOString(), patch: null, patchBytes: 0,
		} : JSON.parse(readFileSync(manifestPath, "utf8"));
		writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, bundle: "commits.bundle", bundleHeads: heads.split("\n") }, null, 2)}\n`,
			{ mode: 0o600, flag: commitOnly ? "wx" : "w" });
	} catch {
		return { ok: false, reason: "manifest-update-failed" };
	}
	return { ok: true, archiveDir: destDir, bundle };
}

function resultCheckoutPaths(text: string): Set<string> {
	const paths = new Set<string>();
	for (const line of text.split("\n")) {
		const output = line.trim();
		if (output.startsWith("/")) {
			paths.add(output);
		} else if (output.startsWith("{")) {
			try {
				const path: unknown = JSON.parse(output)?.checkout?.path;
				if (typeof path === "string" && path.startsWith("/")) paths.add(path);
			} catch { /* not an ovnfs JSON result */ }
		}
	}
	return paths;
}

/** Stamp the created incarnation from the daemon's inventory, not a path inferred from shell output. */
export function recordCreatedCheckout(args: {
	command: string;
	result: ToolResultLike;
	session: string;
	seat: string;
	cwd: string;
	pid: number;
	list?: (cwd?: string) => CheckoutList;
}): CheckoutStamp | undefined {
	if (args.result.isError === true) return undefined;
	const details = args.result.details;
	if (typeof details === "object" && details !== null && "exitCode" in details &&
		typeof details.exitCode === "number" && details.exitCode !== 0) return undefined;
	const creation = checkoutCreationCommand(args.command);
	if (!creation || "refusal" in creation || !creation.name) return undefined;
	const content = args.result.content;
	const text = typeof content === "string" ? content : Array.isArray(content)
		? content.map((part) => typeof part?.text === "string" ? part.text : "").join("\n") : "";
	const paths = resultCheckoutPaths(text);
	if (paths.size === 0) return undefined;
	const listCwd = creation.cwd ? resolve(args.cwd, creation.cwd) : args.cwd;
	const listed = args.list ? args.list(listCwd) : listOvnfsCheckouts(listCwd);
	if ("unavailable" in listed) return undefined;
	const row = listed.rows.find((entry) => entry.name === creation.name && paths.has(entry.path));
	if (!row || (row.session !== null && row.session !== args.session)) return undefined;
	const created = Date.parse(row.created ?? "");
	if (!Number.isFinite(created)) return undefined;
	const previous = readCheckoutStamp(row.name);
	if (row.session === null && previous !== null && Date.parse(previous.created) === created) return undefined;
	const stamp = checkoutStampFromTool({
		name: row.name, path: row.path, source: row.source, seat: args.seat, session: args.session,
		pid: args.pid, base: headOf(row.path), now: created,
	});
	writeCheckoutStamp(stamp);
	return stamp;
}
