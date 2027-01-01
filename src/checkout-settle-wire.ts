import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { buildOwnerStamp, checkoutOwnerRoot, writeOwnerStamp } from "./checkout-owners.ts";
import { captureCustody, freshMainCommit, managedNativePresence, productionSettleDeps } from "./checkout-settle-broker.ts";
import {
	ownerVerdictOf, readOwnerStamp, settleCheckout, settleStampedName,
	type CheckoutOwnerStamp, type OwnWorkEntry, type SettleCustody, type SettleDeps, type SettleOutcome, type SettleResult,
} from "./checkout-settle.ts";
import { incarnationSync, normalizeStart } from "./kitlib/proc.ts";
import { runSync } from "./kitlib/run.ts";
import { isValidDiffPath, listOvnfsCheckouts, pathMatchesLanded } from "./ovnfs-checkouts.ts";

type CheckoutEntry = { name: string; role?: string };
type PipelineStamp = CheckoutOwnerStamp & { ovnfs_instance?: unknown; run?: unknown; ticket?: unknown; role?: unknown };

const OVNFS_DEADLINE_S = 5;
const GIT_DEADLINE_S = 10;
const MAX_OUTPUT = 1024 * 1024;

function envValue(env: Record<string, string | undefined> | undefined, key: string): string | undefined {
	const value = env?.[key] ?? process.env[key];
	return value !== undefined && value !== "" ? value : undefined;
}

function envText(env: Record<string, string | undefined> | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env ?? process.env)) if (value !== undefined) out[key] = value;
	return out;
}

function ovnfsBin(env: Record<string, string | undefined> | undefined): string {
	return envValue(env, "PIPELINE_OVNFS") ?? "ovnfs";
}

function ownerRootFor(env: Record<string, string | undefined> | undefined): string {
	const home = envValue(env, "HOME") ?? process.env.HOME ?? "";
	return checkoutOwnerRoot({ home, xdgStateHome: envValue(env, "XDG_STATE_HOME") });
}

function depsFor(repo: string, env: Record<string, string | undefined> | undefined, injected: SettleDeps | undefined): SettleDeps {
	if (injected !== undefined) return injected;
	return productionSettleDeps({ cwd: repo, home: env?.HOME ?? process.env.HOME ?? "", xdgStateHome: env?.XDG_STATE_HOME });
}

function pipelinePurpose(role: string): "build" | "repro" | "reanchor" | "land" | "review" | "verify" {
	switch (role) {
		case "builder":
		case "build":
			return "build";
		case "parent":
			return "repro";
		case "pr":
			return "land";
		case "recovery":
			return "reanchor";
		case "review":
			return "review";
		default:
			return "verify";
	}
}

/** Stamp a pipeline-owned checkout at creation: run, ticket, role, owner pid/start and the native checkout id. */
export function stampPipelineCheckout(input: {
	name: string;
	path: string;
	repo: string;
	env?: Record<string, string | undefined>;
	run: string;
	ticket: string;
	role: string;
	seat: string;
	base?: string | null;
	ovnfsId: string;
}): { ok: true } | { ok: false; message: string } {
	try {
		const root = ownerRootFor(input.env);
		const pid = process.pid;
		const start = incarnationSync(pid)?.start ?? "";
		const base = typeof input.base === "string" && /^[0-9a-f]{4,64}$/i.test(input.base) ? input.base : null;
		const stamp = buildOwnerStamp({
			instance: randomUUID(), name: input.name, source: resolve(input.repo), base,
			seat: input.seat, session: null, pid, process_start: start,
			bead: input.ticket, purpose: pipelinePurpose(input.role), nowMs: Date.now(), leaseMs: 8 * 3_600_000,
		});
		writeOwnerStamp(root, Object.assign({}, stamp, { run: input.run, ticket: input.ticket, role: input.role, checkout_path: input.path, ovnfs_instance: input.ovnfsId }));
		return { ok: true };
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message.slice(0, 200) : "stamp write failed" };
	}
}

type ListRow = { name: string; id: string; path: string; touched: string | null; source?: string; dirty?: boolean; created?: string | null; session?: string | null };

function parseListedRow(stdout: string, name: string): { row: ListRow | null; unavailable?: string } {
	try {
		const parsed = JSON.parse(stdout) as { checkouts?: unknown };
		if (!Array.isArray(parsed?.checkouts)) return { row: null, unavailable: "unparseable checkout listing" };
		const entries = parsed.checkouts;
		if (entries.some((entry) => entry === null || typeof entry !== "object" || Array.isArray(entry)
			|| typeof (entry as { name?: unknown }).name !== "string" || (entry as { name: string }).name !== name)) {
			return { row: null, unavailable: "checkout listing is malformed or names a different checkout" };
		}
		if (entries.length === 0) return { row: null };
		if (entries.length !== 1) return { row: null, unavailable: "checkout row is ambiguous or missing path/id" };
		const match = entries[0] as Record<string, unknown>;
		if (typeof match.path !== "string" || !match.path.startsWith("/") || typeof match.id !== "string" || match.id === "") return { row: null, unavailable: "checkout row is ambiguous or missing path/id" };
		return {
			row: {
				name, id: match.id, path: match.path,
				touched: typeof match.touched === "string" ? match.touched : null,
				source: typeof match.source === "string" ? match.source : undefined,
				dirty: typeof match.dirty === "boolean" ? match.dirty : undefined,
				created: typeof match.created === "string" ? match.created : null,
				session: typeof match.session === "string" ? match.session : null,
			},
		};
	} catch {
		return { row: null, unavailable: "unparseable checkout listing" };
	}
}

function listCheckoutRow(repo: string, name: string, env: Record<string, string | undefined> | undefined): { row: ListRow | null; unavailable?: string } {
	const done = runSync([ovnfsBin(env), "ls", name, "--json"], { cwd: repo, env: envText(env), deadline_s: OVNFS_DEADLINE_S, max_output_bytes: MAX_OUTPUT });
	if (done.timed_out || done.killed || done.truncated) return { row: null, unavailable: "checkout listing timed out" };
	if (done.rc !== 0) return { row: null, unavailable: `checkout listing failed (rc ${String(done.rc)})` };
	return parseListedRow(new TextDecoder().decode(done.stdout), name);
}

function currentSelfStart(): string | null {
	try {
		const incarnation = incarnationSync(process.pid);
		return incarnation === null ? null : normalizeStart(incarnation.start);
	} catch {
		return null;
	}
}

function pipelineRefusal(code: string, message: string, name: string, instance?: string): SettleOutcome {
	return { ok: false, code, message, name, ...(instance === undefined ? {} : { instance }), removed: false, archived: false, archive_dir: null, custody: null, own_work_list: [] };
}

type SnapshotRecoveryProof = { originalId: string; recoveryPath: string };
type ParentOverlayProof = { candidate: string; includes: (path: string) => boolean };

export type ListedSnapshot = { ok: true; tree: string } | { ok: false; detail: string };

export function decodeListedSnapshot(
	ls: { rc: number; stdout: string; stderr: string },
	target: string | null,
	id: string,
	want: { checkout?: string; tree?: string; dependent?: string },
): ListedSnapshot {
	const scope = target ?? "daemon inventory";
	if (ls.rc !== 0) return { ok: false, detail: `ovnfs ${scope} read failed (rc ${String(ls.rc)}): ${ls.stderr.slice(0, 120)}` };
	let parsed: unknown;
	try {
		parsed = JSON.parse(ls.stdout);
	} catch (error) {
		return { ok: false, detail: `ovnfs ${scope} read was not JSON: ${error instanceof Error ? error.message : String(error)}` };
	}
	if (parsed === null || typeof parsed !== "object" || !("snapshots" in parsed) || !Array.isArray(parsed.snapshots)) {
		return { ok: false, detail: `ovnfs ${scope} read had no snapshots list` };
	}
	const rows: unknown[] = parsed.snapshots;
	const row = rows.find((entry): entry is Record<string, unknown> =>
		entry !== null && typeof entry === "object" && "id" in entry && entry.id === id);
	if (row === undefined) return { ok: false, detail: `snapshot ${id} is not listed in ${scope}` };
	const tree = typeof row.tree === "string" ? row.tree.trim() : "";
	if (tree === "") return { ok: false, detail: `snapshot ${id} has no sealed tree` };
	if (want.checkout !== undefined && row.checkout !== want.checkout) {
		const owner = typeof row.checkout === "string" ? row.checkout : "an unknown checkout";
		return { ok: false, detail: `snapshot ${id} belongs to ${owner}, not ${want.checkout}` };
	}
	if (want.tree !== undefined && tree !== want.tree) {
		return { ok: false, detail: `snapshot ${id} tree ${tree.slice(0, 12)} does not match sealed tree ${want.tree.slice(0, 12)}` };
	}
	if (want.dependent !== undefined && (!Array.isArray(row.dependent_checkouts) || !row.dependent_checkouts.includes(want.dependent))) {
		return { ok: false, detail: `snapshot ${id} does not list recovery checkout ${want.dependent}` };
	}
	return { ok: true, tree };
}

function snapshotPathImage(root: string, path: string): string | null {
	if (!isValidDiffPath(path)) return null;
	const full = resolve(root, path);
	try {
		const parent = realpathSync(dirname(full));
		const boundRoot = realpathSync(root);
		if (parent !== boundRoot && !parent.startsWith(`${boundRoot}${sep}`)) return null;
	} catch { return null; }
	try {
		const stat = lstatSync(full);
		if (!stat.isFile()) return null;
		const hash = runSync(["git", "hash-object", "--no-filters", "--", full], { cwd: root, deadline_s: GIT_DEADLINE_S, max_output_bytes: 1024 });
		if (hash.rc !== 0 || hash.timed_out || hash.killed || hash.truncated) return null;
		return `${stat.mode & 0o777}:${new TextDecoder().decode(hash.stdout).trim()}`;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : null;
	}
}

function pipelineSettleDeps(input: {
	repo: string;
	env?: Record<string, string | undefined>;
	stamp: PipelineStamp;
	ovnfsId: string;
	run: string;
	retainedHead?: string;
	parentOverlay?: ParentOverlayProof;
	snapshot?: SnapshotRecoveryProof;
}): SettleDeps {
	const selfStart = currentSelfStart();
	let cached: { row: ListRow | null; unavailable?: string } | null = null;
	const readRow = (fresh: boolean): { row: ListRow | null; unavailable?: string } => {
		if (!fresh && cached !== null) return cached;
		cached = listCheckoutRow(input.repo, input.stamp.name, input.env);
		const row = cached.row;
		if (row !== null && (row.id !== input.ovnfsId || row.path !== input.stamp.checkout_path ||
			row.source !== resolve(input.repo))) {
			cached = { row: null, unavailable: "different native checkout instance or source" };
		}
		return cached;
	};
	return {
		ownerRoot: ownerRootFor(input.env),
		readStamp: () => input.stamp,
		list: () => {
			const read = readRow(false);
			if (read.unavailable !== undefined) return { unavailable: read.unavailable };
			if (read.row === null) return { rows: [] };
			const row = read.row;
			return { rows: [{ name: row.name, id: row.id, path: row.path, source: row.source ?? resolve(input.repo), dirty: row.dirty ?? false, created: row.created ?? null, touched: row.touched, session: row.session ?? null }] };
		},
		exists: (name, instance) => {
			if (instance !== undefined && instance !== null && instance !== input.ovnfsId) return "unknown";
			const listed = listOvnfsCheckouts(input.repo, [], { executable: ovnfsBin(input.env), env: envText(input.env) });
			return managedNativePresence(listed, name, instance ?? input.ovnfsId);
		},
		captureCustody: (): SettleCustody => {
			const read = readRow(false);
			if (read.unavailable !== undefined || read.row === null) return { known: false, clean: false,
				diff_paths: [], untracked: [], ignored: [], staged: [], unlanded: [], head: null, base: null,
				reachable: null, unknown_reason: "exact checkout missing or unconfirmed" };
			const checkoutPath = read.row.path;
			const custody = captureCustody({
				cwd: input.repo, name: input.stamp.name, freshMain: freshMainCommit(input.repo),
				pipeline: { path: checkoutPath, retainedHead: input.retainedHead, transport: { executable: ovnfsBin(input.env), env: envText(input.env) } },
			});
			if (!custody.known || custody.clean || custody.ignored.length || custody.staged.length ||
				custody.unlanded.length || custody.reachable !== true) return custody;
			if (input.parentOverlay !== undefined) {
				// Only discard driver-overlaid tests whose exact bytes and mode are
				// independently recoverable from the pinned candidate, never outputs.
				const overlay = input.parentOverlay;
				if ([...custody.diff_paths, ...custody.untracked].every(path =>
					overlay.includes(path) && pathMatchesLanded(input.repo, checkoutPath, path, overlay.candidate) === true)) {
					return { ...custody, clean: true };
				}
			}
			if (input.snapshot === undefined) return custody;
			// A sealed snapshot by itself says nothing about excluded local/cache classes.
			// The recovered checkout must independently contain the same source bytes/modes.
			for (const path of new Set([...custody.diff_paths, ...custody.untracked])) {
				const original = snapshotPathImage(read.row.path, path);
				if (original === null || original !== snapshotPathImage(input.snapshot.recoveryPath, path)) return custody;
			}
			return { ...custody, clean: true };
		},
		remove: (name, fence) => {
			const { row } = readRow(true);
			if (name !== input.stamp.name || !fence.instance || fence.instance !== input.ovnfsId || !fence.touched || row?.id !== fence.instance || row.touched !== fence.touched) return false;
			const args = [ovnfsBin(input.env), "rm", name, "--if-id", input.ovnfsId, "--if-touched", fence.touched];
			if (input.snapshot !== undefined) args.push("--sticky-snapshots");
			const done = runSync(args, { cwd: input.repo, env: envText(input.env), deadline_s: OVNFS_DEADLINE_S, max_output_bytes: MAX_OUTPUT });
			return done.rc === 0 && !done.timed_out && !done.killed && !done.truncated;
		},
		ownerVerdict: (stamp, now) => {
			const ownStart = typeof stamp.process_start === "string" ? normalizeStart(stamp.process_start) : "";
			if (stamp.pid === process.pid && selfStart !== null && ownStart === selfStart && stamp.run === input.run) return "dead";
			return ownerVerdictOf(stamp, now);
		},
	};
}

function settlePipelineStamped(input: {
	name: string;
	repo: string;
	env?: Record<string, string | undefined>;
	deps?: SettleDeps;
	run?: string;
	ticket?: string;
	role?: string;
	retainedRef?: string;
	pinHead?: boolean;
	recover?: { id: string; path: string; base: string; seat: string };
	parentOverlay?: ParentOverlayProof;
	snapshot?: SnapshotRecoveryProof;
	result: SettleResult;
}): SettleOutcome | null {
	if (input.deps !== undefined) {
		return settleStampedName({ name: input.name, result: input.result, deps: input.deps });
	}
	const root = ownerRootFor(input.env);
	let stamp: PipelineStamp | null = readOwnerStamp(root, input.name);
	if (input.recover !== undefined) {
		const recovery = input.recover;
		const { row } = listCheckoutRow(input.repo, input.name, input.env);
		if (row?.id !== recovery.id || row.path !== recovery.path || row.source !== resolve(input.repo) || !row.touched) {
			return pipelineRefusal("CHECKOUT_STATE_UNREADABLE", "recovered instance, source or touched time is unconfirmed", input.name);
		}
		if (stamp === null && input.run && input.ticket && input.role && /^[0-9a-f]{40,64}$/.test(recovery.base)) {
			// A timed-out new command may never have returned its creation stamp.
			// Bind its random run-scoped name, exact source and expected base before
			// passing it to the same exhaustive custody and native CAS as normal cleanup.
			const head = runSync(["git", "-C", row.path, "rev-parse", "--verify", "HEAD^{commit}"], {
				deadline_s: GIT_DEADLINE_S, max_output_bytes: 1024,
			});
			if (head.rc !== 0 || head.timed_out || head.killed || head.truncated ||
				new TextDecoder().decode(head.stdout).trim() !== recovery.base) {
				return pipelineRefusal("PIPELINE_STAMP_INCOMPLETE", "recovered checkout does not match the expected exact base", input.name);
			}
			stampPipelineCheckout({
				name: input.name, path: row.path, repo: input.repo, env: input.env,
				run: input.run, ticket: input.ticket, role: input.role, seat: recovery.seat,
				base: recovery.base, ovnfsId: recovery.id,
			});
			stamp = readOwnerStamp(root, input.name);
		}
		if (stamp !== null && (stamp.ovnfs_instance !== recovery.id || stamp.checkout_path !== recovery.path)) {
			return pipelineRefusal("OWNER_STAMP_MISMATCH", "recovered checkout does not match its recorded incarnation", input.name, stamp.instance);
		}
	}
	if (stamp === null) return null;
	if (stamp.name !== input.name) return pipelineRefusal("OWNER_STAMP_MISMATCH", `owner stamp resolves ${stamp.name}, not ${input.name}`, input.name, stamp.instance);
	if (input.role !== undefined && stamp.role !== input.role) return pipelineRefusal("PIPELINE_STAMP_ROLE_MISMATCH", `owner stamp role is ${JSON.stringify(stamp.role)}, not ${JSON.stringify(input.role)}`, input.name, stamp.instance);
	if (input.ticket !== undefined && stamp.ticket !== input.ticket) return pipelineRefusal("PIPELINE_STAMP_TICKET_MISMATCH", `owner stamp ticket is ${JSON.stringify(stamp.ticket)}, not ${JSON.stringify(input.ticket)}`, input.name, stamp.instance);
	if (!input.run || stamp.run !== input.run || stamp.source !== resolve(input.repo)) {
		return pipelineRefusal("PIPELINE_STAMP_RUN_MISMATCH", "owner stamp names a different source or run; checkout retained", input.name, stamp.instance);
	}
	if (typeof stamp.ovnfs_instance !== "string" || stamp.ovnfs_instance === "" || typeof stamp.checkout_path !== "string") return pipelineRefusal("PIPELINE_STAMP_INCOMPLETE", "owner stamp has no native checkout instance id/path", input.name, stamp.instance);
	let retainedHead = typeof stamp.base === "string" ? stamp.base : undefined;
	if (input.snapshot !== undefined && input.snapshot.originalId !== stamp.ovnfs_instance) {
		return pipelineRefusal("SNAPSHOT_INSTANCE_MISMATCH", "snapshot names another checkout instance", input.name, stamp.instance);
	}
	if (input.pinHead && input.ticket && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.ticket)) {
		const { row } = listCheckoutRow(input.repo, input.name, input.env);
		if (row?.id === stamp.ovnfs_instance && row.path === stamp.checkout_path && row.source === resolve(input.repo)) {
			const opts = { cwd: input.repo, env: envText(input.env), deadline_s: GIT_DEADLINE_S, max_output_bytes: MAX_OUTPUT };
			const head = runSync(["git", "-C", row.path, "rev-parse", "--verify", "HEAD^{commit}"], opts);
			const sha = new TextDecoder().decode(head.stdout).trim();
			if (head.rc === 0 && !head.timed_out && !head.killed && !head.truncated && /^[0-9a-f]{40,64}$/.test(sha)) {
				const ref = `refs/omp-kit/pipeline/${input.ticket}/keep-${input.name}/${sha}`;
				const fetch = runSync(["git", "fetch", "--no-tags", "--quiet", row.path, `${sha}:${ref}`], opts);
				if (fetch.rc === 0 && !fetch.timed_out && !fetch.killed && !fetch.truncated) {
					const pinned = runSync(["git", "rev-parse", "--verify", `${ref}^{commit}`], opts);
					if (pinned.rc === 0 && !pinned.timed_out && !pinned.killed && !pinned.truncated &&
						new TextDecoder().decode(pinned.stdout).trim() === sha) retainedHead = sha;
				}
			}
		}
	}
	if (input.retainedRef !== undefined && input.ticket &&
		input.retainedRef === `refs/omp-kit/pipeline/${input.ticket}/attempt${input.run.split("#").at(-1)}`) {
		const ref = runSync(["git", "-C", input.repo, "rev-parse", "--verify", `${input.retainedRef}^{commit}`], { deadline_s: GIT_DEADLINE_S, max_output_bytes: 1024 });
		if (ref.rc === 0 && !ref.timed_out && !ref.killed && !ref.truncated) retainedHead = new TextDecoder().decode(ref.stdout).trim();
	}
	let parentOverlay: ParentOverlayProof | undefined;
	if (input.role === "parent" && input.parentOverlay !== undefined && input.ticket &&
		/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.ticket) && /^[0-9a-f]{40,64}$/.test(input.parentOverlay.candidate)) {
		const sha = input.parentOverlay.candidate;
		const ref = `refs/omp-kit/pipeline/${input.ticket}/parent-overlay/${sha}`;
		const opts = { cwd: input.repo, env: envText(input.env), deadline_s: GIT_DEADLINE_S, max_output_bytes: 1024 };
		const pin = runSync(["git", "--no-replace-objects", "update-ref", ref, `${sha}^{commit}`], opts);
		if (pin.rc === 0 && !pin.timed_out && !pin.killed && !pin.truncated) {
			const read = runSync(["git", "--no-replace-objects", "rev-parse", "--verify", `${ref}^{commit}`], opts);
			if (read.rc === 0 && !read.timed_out && !read.killed && !read.truncated &&
				new TextDecoder().decode(read.stdout).trim() === sha) parentOverlay = input.parentOverlay;
		}
	}
	const deps = pipelineSettleDeps({ repo: input.repo, env: input.env, stamp, ovnfsId: stamp.ovnfs_instance,
		run: input.run, retainedHead, parentOverlay, snapshot: input.snapshot });
	return settleCheckout({ name: input.name, instance: stamp.instance, result: input.result, deps });
}

/**
 * EXITCLEAN1 pipeline disposal: settle every replay checkout through owner stamps and verified
 * custody. An unstamped/legacy checkout is retained, never removed by a name-only raw call.
 */
export function settlePipelineReplayCheckouts(input: {
	checkouts: readonly CheckoutEntry[];
	repo: string;
	env?: Record<string, string | undefined>;
	deps?: SettleDeps;
	run?: string;
	ticket?: string;
	onEvent?: (message: string) => void;
}): { kept: CheckoutEntry[]; remaining: number; ownWorkList: OwnWorkEntry[] } {
	const kept: CheckoutEntry[] = [];
	let remaining = 0;
	const ownWorkList: OwnWorkEntry[] = [];
	for (const entry of input.checkouts) {
		if (entry.role !== "replay") { kept.push(entry); continue; }
		const settled = settlePipelineStamped({ name: entry.name, repo: input.repo, env: input.env, deps: input.deps, run: input.run, ticket: input.ticket, role: entry.role, result: "abandoned" });
		if (settled === null) {
			kept.push(entry);
			remaining += 1;
			input.onEvent?.(`replay checkout ${entry.name} kept for custody release: no owner stamp; raw removal refused`);
			continue;
		}
		if (!settled.ok || !settled.removed) {
			kept.push(entry);
			remaining += 1;
			ownWorkList.push(...settled.own_work_list);
			input.onEvent?.(`replay checkout ${entry.name} kept for custody release (${settled.code}): ${settled.own_work_list.length} own-work-list entry(ies)`);
			continue;
		}
		input.onEvent?.(`settled replay checkout ${entry.name} of the old candidate (${settled.code})`);
	}
	return { kept, remaining, ownWorkList };
}

type PipelineRemoval = Omit<Parameters<typeof settlePipelineStamped>[0], "result">;

/** Settle one named pipeline checkout; null means no owner stamp, so the caller retains it. */
export async function settlePipelineCheckout(input: PipelineRemoval): Promise<SettleOutcome | null> {
	return settlePipelineStamped({ ...input, result: "abandoned" });
}

/** A `ChildRun`-shaped result for a pipeline removal line: only a verified settlement reports rc 0. */
export async function settlePipelineRemoval(input: PipelineRemoval): Promise<{ rc: number; stderr: string }> {
	const settled = await settlePipelineCheckout(input);
	if (settled === null) return { rc: 1, stderr: "no owner stamp; checkout retained" };
	if (settled.ok && settled.removed) return { rc: 0, stderr: "" };
	return { rc: 1, stderr: settled.ok ? settled.code : settled.message };
}

/** Same-turn land settlement by exact stamped instance. */
export function settleLandCheckout(input: { repo: string; name: string; env?: Record<string, string | undefined>; deps?: SettleDeps }): SettleOutcome | null {
	const deps = depsFor(input.repo, input.env, input.deps);
	return settleStampedName({ name: input.name, result: "landed", deps });
}
