import { join } from "node:path";
import { diffOvnfsCheckout, isValidCheckoutName, listOvnfsCheckouts, pathMatchesLanded } from "./ovnfs-checkouts.ts";
import { preserveCheckout } from "./checkout-preservation.ts";
import { checkoutArchiveRoot } from "./checkout-reap.ts";
import { privateTipsRelativeToSource } from "./checkout-private-tips.ts";
import type { PrivateTip } from "./checkout-private-tips.ts";
import { runSync } from "./kitlib/run.ts";
import {
	checkoutOwnerStateRoot, ownerVerdictOf,
	type CustodyFiles, type NativePresence, type SettleCustody, type SettleDeps,
} from "./checkout-settle.ts";

const GIT_DEADLINE_S = 10;
const OVNFS_DEADLINE_S = 5;
const MAX_OUTPUT = 4 * 1024 * 1024;

type GitRead = { ok: true; text: string } | { ok: false; reason: string };

function gitRead(repo: string, args: string[], max = MAX_OUTPUT): GitRead {
	const run = runSync(["git", "--no-replace-objects", "-C", repo, ...args], { deadline_s: GIT_DEADLINE_S, max_output_bytes: max });
	if (run.rc !== 0 || run.timed_out || run.killed || run.truncated) return { ok: false, reason: `git ${args[0] ?? "read"} failed` };
	return { ok: true, text: new TextDecoder().decode(run.stdout) };
}

export function freshMainCommit(cwd: string): string | null {
	const read = gitRead(cwd, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}"]);
	return read.ok ? read.text.trim() || null : null;
}

export function isAncestorOf(repo: string, oid: string, tip: string): boolean {
	const run = runSync(["git", "--no-replace-objects", "-C", repo, "merge-base", "--is-ancestor", oid, tip], { deadline_s: GIT_DEADLINE_S, max_output_bytes: 64 * 1024 });
	return run.rc === 0 && !run.timed_out && !run.killed && !run.truncated;
}

export function privateCheckoutCommits(cwd: string, name: string): { head: string | null; base: string | null; branch: string | null; wip: string | null } | null {
	const listed = listOvnfsCheckouts(cwd);
	if ("unavailable" in listed) return null;
	const row = listed.rows.find((candidate) => candidate.name === name);
	if (row === undefined) return null;
	const headRead = gitRead(row.path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
	if (!headRead.ok) return null;
	const branchRead = gitRead(row.path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	const base = freshMainCommit(cwd);
	return { head: headRead.text.trim() || null, base, branch: branchRead.ok ? branchRead.text.trim() || null : null, wip: branchRead.ok ? branchRead.text.trim() || null : null };
}

function parseZ(lines: string): string[] {
	return lines.split("\0").filter((line) => line.length > 0);
}

function fileInventory(rowPath: string): (CustodyFiles & { modified: string[] }) | null {
	const status = gitRead(rowPath, ["status", "--ignored", "--porcelain=v1", "-z", "--untracked-files=all"]);
	if (!status.ok) return null;
	const untracked: string[] = [];
	const ignored: string[] = [];
	const stagedFromStatus: string[] = [];
	const modified: string[] = [];
	for (const entry of parseZ(status.text)) {
		if (entry.length < 4) continue;
		const xy = entry.slice(0, 2);
		const path = entry.slice(3);
		if (xy === "??") { untracked.push(path); continue; }
		if (xy === "!!") { ignored.push(path); continue; }
		if (xy[0] !== " " && xy[0] !== "?") stagedFromStatus.push(path);
		if (xy[1] !== " ") modified.push(path);
	}
	const cached = gitRead(rowPath, ["diff", "--cached", "--name-only", "-z"]);
	if (!cached.ok) return null;
	const staged = [...new Set([...stagedFromStatus, ...parseZ(cached.text)])].sort();
	const refs = gitRead(rowPath, ["for-each-ref", "--format=%(objectname) %(refname)"]);
	if (!refs.ok) return null;
	return { untracked, ignored, staged, modified, private_oids: [] };
}

/** Every checkout-private commit the source does not reach: ref tips AND reflog-only
 * commits (e.g. a commit followed by `git reset --hard HEAD~1`), classified in one
 * rev-list call against the source. A failed ref or reflog read is unknown. */
export function checkoutPrivateOids(rowPath: string, source: string, tip: string | null, retainedHead?: string): string[] | null {
	if (tip === null && retainedHead === undefined) return null;
	const refs = gitRead(rowPath, ["for-each-ref", "--format=%(objectname)%09%(*objectname)%09%(refname)"]);
	if (!refs.ok) return null;
	const tips: PrivateTip[] = [];
	for (const line of refs.text.split("\n")) {
		if (line.length === 0) continue;
		const [oid, peeled, ref] = line.trim().split("\t");
		if (!oid || !ref) continue;
		tips.push({ ref, oid: peeled && peeled.length > 0 ? peeled : oid });
	}
	const reflog = gitRead(rowPath, ["log", "-g", "--all", "--format=%H"]);
	if (!reflog.ok) return null;
	let index = 0;
	for (const line of reflog.text.split("\n")) {
		const oid = line.trim();
		if (!/^[0-9a-f]{40}$/.test(oid)) continue;
		tips.push({ ref: `reflog:${index}`, oid });
		index += 1;
	}
	const exclude: string[] = [];
	if (tip !== null) exclude.push(tip);
	if (retainedHead !== undefined) exclude.push(retainedHead);
	const classified = privateTipsRelativeToSource(source, tips, exclude);
	return [...new Set(classified.private.map((entry) => entry.oid))];
}

/** Exhaustive custody: ovnfs diff, Git status/ignored, staged-only, non-main refs and HEAD reachability.
 * Any probe that cannot complete makes the result unknown, and unknown never removes. */
export function captureCustody(input: {
	cwd: string;
	name: string;
	freshMain: string | null;
	pipeline?: { path: string; retainedHead?: string; transport: { executable: string; env: Record<string, string> } };
}): SettleCustody {
	const unknown = (reason: string): SettleCustody => ({ known: false, clean: false, diff_paths: [], untracked: [], ignored: [], staged: [], unlanded: [], head: null, base: null, reachable: null, unknown_reason: reason });
	let path = input.pipeline?.path;
	if (path === undefined) {
		const listed = listOvnfsCheckouts(input.cwd);
		if ("unavailable" in listed) return unknown("checkout-list-unavailable");
		path = listed.rows.find((candidate) => candidate.name === input.name)?.path;
		if (path === undefined) return unknown("checkout-row-missing");
	}
	const diff = diffOvnfsCheckout(input.cwd, input.name, input.pipeline?.transport);
	if ("unavailable" in diff || "unhandled" in diff) return unknown("diff-unavailable");
	const files = fileInventory(path);
	if (files === null) return unknown("file-state-unavailable");
	const headRead = gitRead(path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
	if (!headRead.ok) return unknown("head-unavailable");
	const head = headRead.text.trim() || null;
	const tip = input.freshMain;
	// The selected base or attempt ref is read from the repository, never the checkout.
	const hinted = input.pipeline?.retainedHead;
	const bound = hinted !== undefined && /^[0-9a-f]{40,64}$/.test(hinted)
		? gitRead(input.cwd, ["cat-file", "-t", hinted]) : null;
	const retainedHead = bound?.ok && bound.text.trim() === "commit" ? hinted : undefined;
	let reachable: boolean | null = null;
	const unlanded: string[] = [];
	if (head !== null) {
		if (tip === null && retainedHead === undefined) return unknown("main-tip-unavailable");
		reachable = head === retainedHead || (tip !== null && (head === tip || isAncestorOf(input.cwd, head, tip)));
		if (!reachable) unlanded.push(head);
	}
	const privateOids = checkoutPrivateOids(path, input.cwd, tip, retainedHead);
	if (privateOids === null) return unknown("private-refs-unavailable");
	unlanded.push(...privateOids);
	const diffPaths = new Set(files.modified);
	for (const change of diff.changes) {
		if (input.pipeline === undefined || reachable !== true || head === null ||
			pathMatchesLanded(input.cwd, path, change.path, head) !== true) diffPaths.add(change.path);
	}
	const clean = diffPaths.size === 0 && files.untracked.length === 0 && files.ignored.length === 0
		&& files.staged.length === 0 && unlanded.length === 0 && (head === null || reachable === true);
	return { known: true, clean, diff_paths: [...diffPaths].sort(), untracked: files.untracked, ignored: files.ignored, staged: files.staged, unlanded: [...new Set(unlanded)], head, base: tip, reachable, unknown_reason: null };
}

export function managedNativePresence(
	listed: { rows: ReadonlyArray<{ name: string; id?: string | null }> } | { unavailable: string },
	name: string,
	instance?: string | null,
): NativePresence {
	if ("unavailable" in listed) return "unknown";
	return listed.rows.some((row) => row.name === name && (instance === undefined || instance === null || row.id === instance)) ? "present" : "absent";
}

export function managedRemovalMatches(row: { name: string; id?: string | null; touched?: string | null }, name: string, fence: { instance: string; touched: string | null }): boolean {
	if (!isValidCheckoutName(name) || typeof fence.instance !== "string" || fence.instance === ""
		|| typeof fence.touched !== "string" || fence.touched === "") return false;
	return row.name === name && row.id === fence.instance && row.touched === fence.touched;
}

export function removeManagedCheckout(cwd: string, name: string, fence: { instance: string; touched: string | null }): boolean {
	if (!isValidCheckoutName(name) || typeof fence.instance !== "string" || fence.instance === ""
		|| typeof fence.touched !== "string" || fence.touched === "") return false;
	const listed = listOvnfsCheckouts(cwd);
	if ("unavailable" in listed) return false;
	const row = listed.rows.find((candidate) => candidate.name === name);
	if (row === undefined || !managedRemovalMatches(row, name, fence)) return false;
	const args = ["ovnfs", "rm", name, "--if-id", fence.instance, "--if-touched", fence.touched];
	const run = runSync(args, { cwd, deadline_s: OVNFS_DEADLINE_S, max_output_bytes: 256 * 1024 });
	return run.rc === 0 && !run.timed_out && !run.killed && !run.truncated;
}

export function productionSettleDeps(input: { cwd: string; home: string; xdgStateHome?: string | undefined }): SettleDeps {
	const cwd = input.cwd;
	const ownerRoot = checkoutOwnerStateRoot({ home: input.home, xdgStateHome: input.xdgStateHome });
	return {
		ownerRoot,
		list: () => listOvnfsCheckouts(cwd),
		diff: (name) => {
			const diff = diffOvnfsCheckout(cwd, name);
			if ("unavailable" in diff || "unhandled" in diff) return { available: false };
			return { available: true, changes: diff.changes };
		},
		captureCustody: (name) => captureCustody({ cwd, name, freshMain: freshMainCommit(cwd) }),
		privateCommits: (name) => privateCheckoutCommits(cwd, name),
		freshMain: () => freshMainCommit(cwd),
		isAncestor: (oid, tip) => isAncestorOf(cwd, oid, tip),
		preserve: (name, stamp, custody) => {
			const listed = listOvnfsCheckouts(cwd);
			if ("unavailable" in listed) return { ok: false, reason: listed.unavailable };
			const row = listed.rows.find((candidate) => candidate.name === name);
			const info = privateCheckoutCommits(cwd, name);
			if (row === undefined || info === null || info.head === null) return { ok: false, reason: "checkout row or HEAD unavailable" };
			const tip = freshMainCommit(cwd);
			const archived = preserveCheckout({
				name,
				checkoutPath: row.path,
				sourceRepo: cwd,
				archiveRoot: join(checkoutArchiveRoot(input.home), name, `${stamp.instance}-${Date.now()}`),
				now: Date.now(),
				...(tip === null ? {} : { authoritativeTip: tip }),
				...(custody.base === null ? {} : { baseCommit: custody.base }),
			});
			return { ok: archived.verified, archive_dir: archived.archiveDir, reason: archived.reason };
		},
		remove: (name, fence) => removeManagedCheckout(cwd, name, fence),
		exists: (name, instance) => managedNativePresence(listOvnfsCheckouts(cwd), name, instance),
		ownerVerdict: (stamp, now) => ownerVerdictOf(stamp, now),
	};
}
