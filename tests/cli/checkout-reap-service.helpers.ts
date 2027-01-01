// Fixtures and controls for OVNFS-REAPER1 (ompkit-4ssfue.3), kept beside checkout-reap.test.ts
// so the test file stays inside the 800-line module cap while its two acceptance boxes stay there.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import type * as CheckoutReap from "../../src/checkout-reap.ts";
import { copyHostile, makeDirsWritable, ownedTmp } from "../../src/kitlib/tmp.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import * as reapService from "../../src/checkout-reap-service.ts";
import type { ReapServiceInput } from "../../src/checkout-reap-service.ts";
import type { PreservedManifest } from "../../src/checkout-reap-schema.ts";
import type { PreserveCheckoutResult } from "../../src/checkout-preservation.ts";
import type { AllocatedSize, CheckoutDiffInput, OwnerState, RemoveFence } from "../../src/checkout-reap.ts";
import { verifyPreservedArchive } from "../../src/checkout-preservation.ts";
import { RELEASE_SERVICE_ASSETS } from "../../src/release-assets.ts";
import { checkShippedInstallerReferences, isShippedInstaller } from "../../scripts/package-release.ts";

// CHECKOUT_REAP_MODULE lets scripts/plant-parent.sh run these tests against the parent commit's reaper.
const reap = (await import(process.env.CHECKOUT_REAP_MODULE ?? "../../src/checkout-reap.ts")) as typeof CheckoutReap;
type Row = CheckoutReap.CheckoutListRow;
const DAY = 86_400_000;

const REAP_NOW = Date.parse("2026-12-06T00:00:00Z");
const UNLANDED_OID = "b".repeat(40);
const REPO_ROOT = dirname(dirname(import.meta.dir));
const GIT_STAMP = "1796515200 +0000";

type ReapFx = { root: string; home: string; xdg: string; statePath: string; archiveRoot: string; source: string; names: string[]; rows: Row[]; mainTip: string };
type CheckoutPlanRow = CheckoutReap.CheckoutPlanRow;

/** Writes one git object straight into .git/objects; fixtures stay fast on state-dense volumes. */
function writeGitObject(gitDir: string, type: "blob" | "tree" | "commit", body: Buffer): string {
	const full = Buffer.concat([Buffer.from(`${type} ${body.length}\0`, "utf8"), body]);
	const oid = createHash("sha1").update(full).digest("hex");
	const dir = join(gitDir, "objects", oid.slice(0, 2));
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, oid.slice(2)), deflateSync(full), { mode: 0o600 });
	return oid;
}

/** A valid version-2 index for the one tracked README.md, so `git diff <commit>` and `ls-files` read it as clean. */
function writeGitIndex(gitDir: string, blobOid: string, size: number): void {
	const path = Buffer.from("README.md", "utf8");
	const entry = Buffer.alloc(62 + path.length + 1);
	const stamp = Math.floor(REAP_NOW / 1000);
	entry.writeUInt32BE(stamp, 8);
	entry.writeUInt32BE(0o100644, 24);
	entry.writeUInt32BE(size, 36);
	Buffer.from(blobOid, "hex").copy(entry, 40);
	entry.writeUInt16BE(path.length, 60);
	path.copy(entry, 62);
	entry[62 + path.length] = 0;
	const pad = (8 - ((62 + path.length + 1) % 8)) % 8;
	const body = Buffer.concat([Buffer.from("DIRC"), Buffer.alloc(8), entry, Buffer.alloc(pad)]);
	body.writeUInt32BE(2, 4);
	body.writeUInt32BE(1, 8);
	writeFileSync(join(gitDir, "index"), Buffer.concat([body, createHash("sha1").update(body).digest()]));
}

/** A one-file repository on main, with origin/main pointing at the same commit. Returns the main commit oid. */
function writeGitRepo(repo: string, content: string): string {
	const gitDir = join(repo, ".git");
	const blob = writeGitObject(gitDir, "blob", Buffer.from(content, "utf8"));
	writeGitIndex(gitDir, blob, Buffer.byteLength(content, "utf8"));
	const tree = writeGitObject(gitDir, "tree", Buffer.from(`100644 README.md\0${Buffer.from(blob, "hex").toString("binary")}`, "binary"));
	const commit = writeGitObject(gitDir, "commit", Buffer.from(`tree ${tree}\nauthor reap-test <reap-test@example.com> ${GIT_STAMP}\ncommitter reap-test <reap-test@example.com> ${GIT_STAMP}\n\nfixture init\n`, "utf8"));
	mkdirSync(join(gitDir, "refs", "heads"), { recursive: true, mode: 0o700 });
	mkdirSync(join(gitDir, "refs", "remotes", "origin"), { recursive: true, mode: 0o700 });
	writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
	writeFileSync(join(gitDir, "refs", "heads", "main"), `${commit}\n`);
	writeFileSync(join(gitDir, "refs", "remotes", "origin", "main"), `${commit}\n`);
	writeFileSync(join(gitDir, "config"), "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = false\n");
	writeFileSync(join(repo, "README.md"), content);
	return commit;
}

/** A branch commit off main left only in the checkout HEAD and refs/heads/main (origin/main unchanged). */
function writeUnlandedCommit(repo: string, content: string): string {
	const gitDir = join(repo, ".git");
	const parent = readFileSync(join(gitDir, "refs", "remotes", "origin", "main"), "utf8").trim();
	const blob = writeGitObject(gitDir, "blob", Buffer.from(content, "utf8"));
	const tree = writeGitObject(gitDir, "tree", Buffer.from(`100644 README.md\0${Buffer.from(blob, "hex").toString("binary")}`, "binary"));
	const commit = writeGitObject(gitDir, "commit", Buffer.from(`tree ${tree}\nparent ${parent}\nauthor reap-test <reap-test@example.com> ${GIT_STAMP}\ncommitter reap-test <reap-test@example.com> ${GIT_STAMP}\n\nown work not on main\n`, "utf8"));
	writeGitIndex(gitDir, blob, Buffer.byteLength(content, "utf8"));
	writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
	writeFileSync(join(gitDir, "refs", "heads", "main"), `${commit}\n`);
	writeFileSync(join(repo, "README.md"), content);
	return commit;
}

export function reapFixture(names: string[]): ReapFx {
	const root = ownedTmp("reap-service", { root: join(REPO_ROOT, "var", "agent-tmp"), bead: "ompkit-4ssfue.3" }).path;
	const home = join(root, "home");
	const xdg = join(home, ".local", "state");
	const source = join(root, "project");
	const archiveRoot = join(root, "archive");
	for (const dir of [home, xdg, source, archiveRoot]) mkdirSync(dir, { recursive: true, mode: 0o700 });
	const mainTip = writeGitRepo(source, "fixture\n");
	const rows: Row[] = names.map((name) => {
		const path = join(root, "checkouts", name);
		mkdirSync(path, { recursive: true, mode: 0o700 });
		writeGitRepo(path, "fixture\n");
		return { name, id: `native-${name}`, path, source, dirty: false,
			created: new Date(REAP_NOW - 20 * DAY).toISOString(), touched: new Date(REAP_NOW - 8 * DAY).toISOString(), session: null };
	});
	return { root, home, xdg, statePath: reapService.reapStatePath(home, xdg), archiveRoot, source, names, rows, mainTip };
}

/** A schema-1 owner stamp for one fixture row: created when the row was created, expired by default. */
type OwnerStampFixture = reapService.ReaperOwnerStamp & Record<string, unknown>;

export function ownerStamp(fx: ReapFx, name: string, index: number, overrides: Partial<OwnerStampFixture> = {}): OwnerStampFixture {
	const created = REAP_NOW - 20 * DAY;
	const stamp = {
		schema_version: 1 as const,
		instance: `00000000-0000-4000-8000-0000000000${String(index).padStart(2, "0")}`,
		name, source: fx.source, base: null, seat: "seat-a", session: "s-fixture", pid: 424242,
		process_start: "seed-start", bead: `ompkit-reap.${index}`, purpose: "build",
		created_at: new Date(created).toISOString(),
		expires_at: new Date(created + 60_000).toISOString(),
		expected_end: new Date(created + 60_000).toISOString(),
	};
	return { ...stamp, ...overrides };
}

function preservedResult(archiveDir: string, oids: string[], patchBytes = 128): PreserveCheckoutResult {
	const manifest = {
		schema: 1, kind: "checkout-preservation", instance: "fixture", checkoutPath: archiveDir, source: "/fixture",
		archivedAt: new Date(REAP_NOW).toISOString(), base: { commit: null, entries: [] }, worktree: { entries: [] },
		patch: { file: "checkout.patch", sha256: "0".repeat(64), bytes: patchBytes }, privateData: [], index: null,
		roots: { captured: [], reachable: [], unlanded: oids }, anchor: null, bundle: null, emptyWorktree: false,
		payload: [{ path: "checkout.patch", type: "file", sha256: "0".repeat(64), bytes: patchBytes, target: null }],
		complete: true,
	} as unknown as PreservedManifest;
	return { verified: true, reason: "archive-verified", archiveDir, manifest, emptyWorktree: false, offsite: false, patchBytes };
}

type ReapRunOptions = {
	stamps?: reapService.ReaperOwnerStamp[];
	size?: (name: string) => AllocatedSize;
	probe?: (row: Row) => OwnerState;
	pidAlive?: (pid: number) => boolean;
	preserve?: (row: CheckoutPlanRow) => PreserveCheckoutResult;
	remove?: (name: string, fence: RemoveFence) => boolean;
	readback?: (name: string, instance: string) => "present" | "absent" | "unknown" | boolean;
	batchSize?: number;
	budgetBytes?: number | null;
	budgetMs?: number;
	nowFn?: () => number;
	alarm?: (message: string) => void;
	idleDays?: number;
	diff?: (name: string) => CheckoutDiffInput;
	lastWriteMs?: (row: Row) => number | null;
	realPreserve?: boolean;
	baseCommit?: (row: CheckoutPlanRow) => string | undefined;
};

export function runReap(fx: ReapFx, names: string[], options: ReapRunOptions = {}) {
	const removed: { name: string; fence: RemoveFence }[] = [];
	const alarms: string[] = [];
	const rows = names.map((name) => fx.rows.find((row) => row.name === name)!);
	const input: ReapServiceInput = {
		home: fx.home, xdgStateHome: fx.xdg, statePath: fx.statePath, now: REAP_NOW,
		nowFn: options.nowFn ?? (() => REAP_NOW),
		idleDays: options.idleDays ?? 7, batchSize: options.batchSize ?? 100, reserveMs: 0,
		...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
		...(options.budgetBytes === undefined ? {} : { budgetBytes: options.budgetBytes }),
		module: reap as unknown as ReapServiceInput["module"],
		list: () => ({ rows }),
		diff: options.diff ?? (() => ({ available: true, empty: true })),
		lastWriteMs: options.lastWriteMs ? (row) => options.lastWriteMs!(row) : () => REAP_NOW - 8 * DAY,
		archiveRoot: fx.archiveRoot, tmpRoot: fx.root, freeBytes: () => 10 ** 12,
		size: (path) => options.size ? options.size(path.split("/").pop()!) : { bytes: 100, measured: true },
		ownerState: () => "none",
		probe: options.probe ?? (() => "none"),
		pidAlive: options.pidAlive ?? (() => false),
		stamps: { stamps: options.stamps ?? [], invalid: [] },
		...(options.realPreserve ? {} : { preserve: options.preserve ?? ((row) => preservedResult(join(fx.archiveRoot, row.name), [UNLANDED_OID])) }),
		...(options.realPreserve && options.baseCommit ? { baseCommit: options.baseCommit } : {}),
		remove: (name: string, fence: RemoveFence) => { removed.push({ name, fence }); return options.remove ? options.remove(name, fence) : true; },
		readback: options.readback ?? ((name: string) => removed.some((call) => call.name === name) ? "absent" : "present"),
		installedServices: 1,
		alarm: (message) => { alarms.push(message); options.alarm?.(message); },
	};
	const result = reapService.runCheckoutReapService(input);
	return { result, removed, alarms };
}

export function leaseControl(): boolean {
	const fx = reapFixture(["lease-live", "lease-expired"]);
	const live = ownerStamp(fx, "lease-live", 1, { expires_at: new Date(REAP_NOW + 3_600_000).toISOString() });
	const expired = ownerStamp(fx, "lease-expired", 2);
	const run = runReap(fx, fx.names, { stamps: [live, expired] });
	const r = run.result;
	if (!r.ok || r.receipt === null) return false;
	if (r.receipt.removed.join(",") !== "lease-expired") return false;
	if (!r.receipt.kept.some((k) => k.name === "lease-live" && k.reason === "lease-live")) return false;
	const call = run.removed.find((c) => c.name === "lease-expired");
	return call !== undefined && call.fence.id === "native-lease-expired" && call.fence.touched !== null;
}

export function ownerLiveControl(): boolean {
	const fx = reapFixture(["stamp-live", "stamp-dead"]);
	const live = ownerStamp(fx, "stamp-live", 1, { pid: 111111 });
	const dead = ownerStamp(fx, "stamp-dead", 2, { pid: 222222 });
	const run = runReap(fx, fx.names, { stamps: [live, dead], pidAlive: (pid) => pid === 111111 });
	const r = run.result;
	return r.ok && r.receipt !== null && r.receipt.removed.join(",") === "stamp-dead"
		&& r.receipt.kept.some((k) => k.name === "stamp-live" && k.reason === "owner-live")
		&& !run.removed.some((c) => c.name === "stamp-live");
}

export function fingerprintControl(): boolean {
	const fx = reapFixture(["reused-name", "other-source", "same-row"]);
	const reused = ownerStamp(fx, "reused-name", 1, { created_at: new Date(REAP_NOW - 19 * DAY).toISOString(),
		expires_at: new Date(REAP_NOW - 19 * DAY + 60_000).toISOString(), expected_end: new Date(REAP_NOW - 19 * DAY + 60_000).toISOString() });
	const other = ownerStamp(fx, "other-source", 2, { source: join(fx.root, "different-project") });
	const same = ownerStamp(fx, "same-row", 3);
	const run = runReap(fx, fx.names, { stamps: [reused, other, same] });
	const r = run.result;
	if (!r.ok || r.receipt === null) return false;
	return r.receipt.removed.join(",") === "same-row"
		&& r.receipt.kept.some((k) => k.name === "reused-name" && k.reason === "fingerprint-changed")
		&& r.receipt.kept.some((k) => k.name === "other-source" && k.reason === "owner-mismatch")
		&& run.removed.every((c) => c.name === "same-row" && c.fence.id === "native-same-row");
}

export function enxioControl(): boolean {
	const fx = reapFixture(["exited-pid", "retry-ok", "live-enxio", "after-live"]);
	const stamps = [
		ownerStamp(fx, "exited-pid", 1),
		ownerStamp(fx, "retry-ok", 2),
		ownerStamp(fx, "live-enxio", 3),
		ownerStamp(fx, "after-live", 4),
	];
	let retryCalls = 0;
	const enxio = (pid: number) => Object.assign(new Error("cwd probe: ENXIO"), { code: "ENXIO", pid });
	const probe = (row: Row): OwnerState => {
		if (row.name === "exited-pid") throw enxio(300001);
		if (row.name === "retry-ok") { retryCalls += 1; if (retryCalls === 1) throw enxio(300002); return "none"; }
		if (row.name === "live-enxio") throw enxio(300003);
		return "none";
	};
	const run = runReap(fx, fx.names, { stamps, probe, pidAlive: (pid) => pid === 300002 || pid === 300003 });
	const r = run.result;
	if (!r.ok || r.receipt === null) return false;
	if ([...r.receipt.removed].sort().join(",") !== "after-live,exited-pid,retry-ok") return false;
	if (!r.receipt.kept.some((k) => k.name === "live-enxio" && k.reason === "cwd-enxio-live")) return false;
	return retryCalls === 2 && r.receipt.row_errors.length === 0 && !run.removed.some((c) => c.name === "live-enxio");
}

export function isolationControl(): boolean {
	const fx = reapFixture(["broken-preserve", "probe-error", "good-one", "good-two"]);
	const preserve = (row: CheckoutPlanRow) => {
		if (row.name === "broken-preserve") throw Object.assign(new Error("no space"), { code: "ENOSPC" });
		return preservedResult(join(fx.archiveRoot, row.name), [UNLANDED_OID]);
	};
	const probe = (row: Row): OwnerState => {
		if (row.name === "probe-error") throw Object.assign(new Error("permission"), { code: "EACCES" });
		return "none";
	};
	const run = runReap(fx, fx.names, { preserve, probe });
	const r = run.result;
	if (!r.ok || r.receipt === null) return false;
	if ([...r.receipt.removed].sort().join(",") !== "good-one,good-two") return false;
	if (!r.receipt.kept.some((k) => k.name === "broken-preserve" && k.reason === "preserve-error:ENOSPC")) return false;
	return r.receipt.row_errors.some((k) => k.name === "probe-error" && k.reason === "probe-error:EACCES")
		&& r.receipt.pending.includes("probe-error");
}

export function unmeasuredControl(): boolean {
	const fx = reapFixture(["measured", "unmeasured"]);
	const run = runReap(fx, fx.names, { size: (name) => name === "measured" ? { bytes: 4096, measured: true } : { bytes: null, measured: false } });
	const r = run.result;
	return r.ok && r.receipt !== null && r.receipt.measured_bytes === 4096 && r.receipt.unmeasured_rows === 1
		&& [...r.receipt.removed].sort().join(",") === "measured,unmeasured";
}

export function budgetControl(): boolean {
	const fx = reapFixture(["too-big"]);
	const run = runReap(fx, fx.names, { budgetBytes: 50, size: () => ({ bytes: 100, measured: true }) });
	const r = run.result;
	return r.exitCode === 3 && r.receipt !== null && r.receipt.stopped === "budget" && r.receipt.exit_code === 3
		&& r.receipt.removed.length === 0 && run.alarms.length === 1 && run.removed.length === 0
		&& r.receipt.pending.includes("too-big") && r.receipt.cursor === null;
}

export function deadlineControl(): boolean {
	const fx = reapFixture(["late-row"]);
	let clock = REAP_NOW;
	const run = runReap(fx, fx.names, { budgetMs: 1, nowFn: () => (clock += 1000) });
	const r = run.result;
	return r.exitCode === 3 && r.receipt !== null && r.receipt.stopped === "deadline" && r.receipt.exit_code === 3
		&& r.receipt.removed.length === 0 && run.alarms.length === 1 && run.removed.length === 0
		&& r.receipt.pending.includes("late-row");
}

export function cursorControl(): boolean {
	const fx = reapFixture(["row-a", "row-b", "row-c"]);
	const first = runReap(fx, fx.names, { batchSize: 1 });
	const r1 = first.result;
	if (r1.receipt === null || r1.receipt.removed.join(",") !== "row-a" || r1.receipt.stopped !== "batch") return false;
	if (r1.receipt.cursor !== "row-a" || r1.receipt.pending.join(",") !== "row-b,row-c") return false;
	const saved = JSON.parse(readFileSync(fx.statePath, "utf8")) as { last_completed: string | null; completed: string[]; receipt: unknown };
	if (saved.last_completed !== "row-a" || saved.completed.join(",") !== "row-a" || saved.receipt === null) return false;
	const second = runReap(fx, fx.names, { batchSize: 5 });
	const r2 = second.result;
	if (r2.receipt === null || r2.receipt.removed.join(",") !== "row-b,row-c") return false;
	if (second.removed.some((c) => c.name === "row-a")) return false;
	return r2.receipt.completed.join(",") === "row-a,row-b,row-c" && r2.receipt.pending.length === 0
		&& r2.receipt.cursor === "row-c" && r2.receipt.stopped === "none";
}

export function receiptControl(): boolean {
	const fx = reapFixture(["schema-row"]);
	const run = runReap(fx, fx.names, { stamps: [ownerStamp(fx, "schema-row", 1)] });
	const receipt = run.result.receipt;
	if (receipt === null) return false;
	if (reapService.validateReapReceipt(receipt).length !== 0) return false;
	const required = [...reapService.REAP_RECEIPT_JSON_SCHEMA.required].sort();
	if (JSON.stringify(Object.keys(receipt).sort()) !== JSON.stringify(required)) return false;
	if (receipt.schema_version !== 1 || receipt.kind !== "checkout-reap-run") return false;
	if (receipt.scan_scope.batch_size !== 100 || receipt.scan_scope.idle_days !== 7) return false;
	if (receipt.installed_services !== 1) return false;
	if (receipt.preserved_oids.join(",") !== UNLANDED_OID) return false;
	if (receipt.archive_bytes !== 256) return false;
	if (receipt.completed.join(",") !== "schema-row" || receipt.cursor !== "schema-row") return false;
	if (typeof receipt.duration_ms !== "number" || receipt.duration_ms < 0) return false;
	for (const bad of [
		{ ...receipt, schema_version: 2 },
		{ ...receipt, kind: "other" },
		{ ...receipt, unmeasured_rows: "0" },
		{ ...receipt, preserved_oids: ["zz"] },
		{ ...receipt, stopped: "none", exit_code: 3 },
		{ ...receipt, cursor: "Bad Name!" },
		{ ...receipt, extra: true },
		{ ...receipt, scan_scope: { ...receipt.scan_scope, idle_days: 2 } },
		{ ...receipt, scan_scope: { ...receipt.scan_scope, scope: "snapshots" } },
		{ ...receipt, scan_scope: { ...receipt.scan_scope, deferred: receipt.scan_scope.checkouts + 1 } },
		{ ...receipt, kept: [{ name: "bad-path", reason: "rm-failed", errno: "not-an-errno" }] },
		{ ...receipt, own_work_list: "none" },
		{ ...receipt, own_work_list: [{ name: "bad", reason: "own-work-list" }] },
		{ ...receipt, own_work_list: [{ ...receipt.own_work_list[0]!, reason: "other" }] },
		{ ...receipt, own_work_list: [{ ...receipt.own_work_list[0]!, name: "not-kept" }] },
		{ ...receipt, own_work_list: [{ ...receipt.own_work_list[0]!, owner_pid: 1 }] },
	]) if (reapService.validateReapReceipt(bad).length === 0) return false;
	return true;
}

export function payloadControl(): boolean {
	for (const path of RELEASE_SERVICE_ASSETS) if (!existsSync(join(REPO_ROOT, path))) return false;
	if (!RELEASE_SERVICE_ASSETS.includes("scripts/install-ovnfs-reaper.sh")) return false;
	if (!RELEASE_SERVICE_ASSETS.includes("packaging/macos/ai.zeststream.ovnfs-reaper.plist")) return false;
	if (!isShippedInstaller("scripts/install-ovnfs-reaper.sh")) return false;
	const closure = checkShippedInstallerReferences(REPO_ROOT, RELEASE_SERVICE_ASSETS.filter(isShippedInstaller));
	if (closure.length !== 0) return false;
	const releaseSource = readFileSync(join(REPO_ROOT, "scripts", "package-release.ts"), "utf8");
	if (!releaseSource.includes("RELEASE_SERVICE_ASSETS")) return false;
	const template = readFileSync(join(REPO_ROOT, "packaging", "macos", "ai.zeststream.ovnfs-reaper.plist"), "utf8");
	if (reapService.reaperPlistRefusal(template) !== null) return false;
	if (reapService.reaperPlistRefusal(template.replace("<string>--batch-size</string>", "<string>--other</string>")) !== "REAPER_SCOPE_CHECKOUT") return false;
	if (reapService.reaperPlistRefusal(template.replace("<string>reap</string>", "<string>scratch</string>")) !== "REAPER_SCOPE_SCRATCH") return false;
	if (reapService.reaperArgvRefusal(reapService.REAPER_SCOPE_ARGV) !== null) return false;
	if (reapService.reaperArgvRefusal(["scratch", "plan"]) !== "REAPER_SCOPE_SCRATCH") return false;
	const plan = reapService.planReaperInstall({ home: "/fixture/home", xdgStateHome: "/fixture/home/.local/state",
		kitBin: "/opt/omp-kit/bin/omp-kit", workspace: "/fixture/workspace" });
	if (plan.label !== "ai.zeststream.ovnfs-reaper") return false;
	if (plan.plistPath.startsWith(`${plan.workspace}/`)) return false;
	if (plan.argv.join(" ") !== "checkouts reap --apply --yes --batch-size 100") return false;
	if (reapService.reaperArgvRefusal(plan.argv) !== null) return false;
	const scan = reapService.reaperLabelScan(["ai.zeststream.ovnfs-reaper", "com.omp-kit.scratch-reaper", "com.omp-kit.omp-watch"]);
	if (scan.duplicates.length !== 0 || scan.ours.length !== 1 || scan.scratchKept.length !== 2) return false;
	const dupe = reapService.reaperLabelScan(["ai.zeststream.ovnfs-reaper", "com.omp-kit.ovnfs-reaper"]);
	return dupe.duplicates.join(",") === "com.omp-kit.ovnfs-reaper";
}

/**
 * Chief 32305 RED CASE: an automatic run removes only empty or on-main checkouts older than 72 h.
 * A dirty 100 h checkout and a 100 h checkout with own commits survive, are listed in own_work_list
 * and kept as own-work-list with no archive; an empty on-main 100 h checkout is removed with a
 * verified archive; a 50 h empty row is kept as recent.
 */
export function ownWorkControl(): boolean {
	const fx = reapFixture(["dirty-old", "own-commit-old", "empty-onmain-old", "empty-young"]);
	const byName = new Map(fx.rows.map((row) => [row.name, row]));
	for (const row of fx.rows) {
		const ageMs = (row.name === "empty-young" ? 50 : 100) * 3_600_000;
		row.touched = new Date(REAP_NOW - ageMs).toISOString();
		row.dirty = row.name === "dirty-old";
	}
	writeFileSync(join(byName.get("dirty-old")!.path, "README.md"), "dirty uncommitted work\n");
	const own = byName.get("own-commit-old")!;
	writeUnlandedCommit(own.path, "own committed work not on main\n");
	const mainTip = fx.mainTip;
	const lastWriteMs = (row: Row): number => REAP_NOW - (row.name === "empty-young" ? 50 : 100) * 3_600_000;
	const run = runReap(fx, fx.names, {
		idleDays: 3,
		realPreserve: true,
		baseCommit: (row) => row.name === "empty-onmain-old" ? mainTip : undefined,
		diff: (name) => name === "dirty-old" ? { available: true, empty: false, paths: ["README.md"] } : { available: true, empty: true },
		lastWriteMs,
	});
	const r = run.result;
	if (!r.ok || r.receipt === null) return false;
	if (r.receipt.removed.join(",") !== "empty-onmain-old") return false;
	if (run.removed.some((call) => call.name !== "empty-onmain-old")) return false;
	if (r.receipt.archives.length !== 1 || !existsSync(r.receipt.archives[0]!)) return false;
	if (verifyPreservedArchive(r.receipt.archives[0]!).verified !== true) return false;
	if (r.receipt.kept.some((k) => k.name === "empty-onmain-old")) return false;
	if (r.receipt.removed.includes("empty-young")) return false;
	if (r.receipt.candidates.includes("empty-young")) return false;
	if (r.receipt.own_work_list.some((row) => row.name === "empty-young")) return false;
	const listed = r.receipt.own_work_list;
	if (listed.map((row) => row.name).sort().join(",") !== "dirty-old,own-commit-old") return false;
	for (const row of listed) {
		if (row.reason !== "own-work-list" || row.age_hours < 99 || row.age_hours > 101) return false;
		if (!r.receipt.kept.some((k) => k.name === row.name && k.reason === "own-work-list")) return false;
		if (r.receipt.removed.includes(row.name) || r.receipt.archives.some((dir) => dir.includes(row.name))) return false;
	}
	const dirty = listed.find((row) => row.name === "dirty-old");
	const committed = listed.find((row) => row.name === "own-commit-old");
	if (dirty === undefined || dirty.diff_paths !== 1 || dirty.lines_not_on_main !== 2) return false;
	if (committed === undefined || committed.diff_paths !== null || committed.lines_not_on_main !== 2) return false;
	return r.receipt.preserved_oids.length === 0 && r.receipt.own_work_list.length === 2 && r.receipt.archives.length === 1;
}

/** The 72 h floor holds in the service (idleDays 1 clamps to 3) and the CLI refuses --idle-days below 3. */
export function idleFloorControl(): boolean {
	const fx = reapFixture(["old-empty", "young-empty"]);
	for (const row of fx.rows) row.touched = new Date(REAP_NOW - (row.name === "old-empty" ? 100 : 50) * 3_600_000).toISOString();
	const run = runReap(fx, fx.names, { idleDays: 1, lastWriteMs: (row) => REAP_NOW - (row.name === "old-empty" ? 100 : 50) * 3_600_000 });
	const r = run.result;
	if (!r.ok || r.receipt === null) return false;
	if (r.receipt.scan_scope.idle_days !== reapService.REAP_IDLE_DAYS_FLOOR) return false;
	if (r.receipt.removed.join(",") !== "old-empty") return false;
	if (r.receipt.removed.includes("young-empty") || r.receipt.candidates.includes("young-empty")) return false;
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = fx.home;
	env.XDG_STATE_HOME = fx.xdg;
	const cli = join(REPO_ROOT, "src", "cli.ts");
	for (const argv of [["checkouts", "plan", "--idle-days", "2", "--json"], ["checkouts", "reap", "--idle-days", "1", "--apply", "--yes", "--json"]]) {
		const refused = runFixture(["bun", cli, ...argv], { cwd: REPO_ROOT, env, floor_s: fixtureDeadlineS(30) });
		const text = `${new TextDecoder().decode(refused.stdout)}${new TextDecoder().decode(refused.stderr)}`;
		if (refused.rc !== 2 || !text.includes("CHECKOUTS_IDLE_BELOW_FLOOR")) return false;
	}
	return run.removed.length === 1 && run.removed[0]!.name === "old-empty";
}

export type InstallerMutation = "none" | "missing-template" | "missing-asset" | "failed-bootstrap" | "duplicate-service" | "name-reuse" | "changed-bytes";

export function reaperInstaller(mutation: InstallerMutation = "none"): boolean {
	const root = ownedTmp("reaper-install", { root: join(REPO_ROOT, "var", "agent-tmp"), bead: "ompkit-4ssfue.3" }).path;
	const home = join(root, "home");
	const xdg = join(home, ".local", "state");
	const workspace = join(root, "workspace");
	const rollback = join(root, "rollback");
	const fakeBin = join(root, "fake-bin");
	const launchLog = join(root, "launchctl.log");
	const launchDir = join(home, "Library", "LaunchAgents");
	for (const dir of [home, launchDir, workspace, rollback, fakeBin]) mkdirSync(dir, { recursive: true, mode: 0o700 });
	const launchctl = join(fakeBin, "launchctl");
	writeFileSync(launchctl, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$LAUNCHCTL_LOG\"\n"
		+ "if [ -n \"${LAUNCHCTL_FAIL_ON:-}\" ]; then case \"$*\" in *\"$LAUNCHCTL_FAIL_ON\"*) exit 1 ;; esac; fi\nexit 0\n", { mode: 0o700 });
	chmodSync(launchctl, 0o700);
	const scratchPlist = join(launchDir, "com.omp-kit.scratch-reaper.plist");
	const scratchBody = "<plist><dict><key>Label</key><string>com.omp-kit.scratch-reaper</string></dict></plist>\n";
	writeFileSync(scratchPlist, scratchBody);
	let installer = join(REPO_ROOT, "scripts", "install-ovnfs-reaper.sh");
	if (mutation === "missing-template") {
		const assets = join(root, "assets");
		mkdirSync(join(assets, "scripts"), { recursive: true, mode: 0o700 });
		installer = join(assets, "scripts", "install-ovnfs-reaper.sh");
		writeFileSync(installer, readFileSync(join(REPO_ROOT, "scripts", "install-ovnfs-reaper.sh")), { mode: 0o700 });
	}
	const ourPlist = join(launchDir, "ai.zeststream.ovnfs-reaper.plist");
	const priorPlist = "<plist><dict><key>Label</key><string>ai.zeststream.ovnfs-reaper</string><key>Prior</key><true/></dict></plist>\n";
	writeFileSync(ourPlist, priorPlist);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = home;
	env.XDG_STATE_HOME = xdg;
	env.OMP_KIT_BIN = mutation === "missing-asset" ? "/nonexistent/omp-kit" : "/usr/bin/true";
	env.LAUNCHCTL_LOG = launchLog;
	env.LAUNCHCTL_FAIL_ON = mutation === "failed-bootstrap" ? "bootstrap" : "";
	env.PATH = `${fakeBin}:${env.PATH ?? "/usr/bin:/bin"}`;
	const sh = (argv: string[]) => runFixture(["sh", installer, ...argv], { cwd: root, env, floor_s: fixtureDeadlineS(20) });
	const stderr = (result: RunResult) => new TextDecoder().decode(result.stderr);
	const provision = sh(["provision", "--workspace", workspace, "--rollback", rollback]);
	const stage = sh(["stage", "--workspace", workspace, "--rollback", rollback]);
	const cutoverArgs = ["cutover", "--workspace", workspace, "--rollback", rollback];
	if (mutation === "missing-template" || mutation === "missing-asset") {
		const code = mutation === "missing-template" ? "MISSING_TEMPLATE" : "MISSING_ASSET";
		return provision.rc !== 0 && stderr(provision).includes(code)
			&& !existsSync(join(rollback, "rendered.plist")) && readFileSync(ourPlist, "utf8") === priorPlist;
	}
	if (provision.rc !== 0 || stage.rc !== 0) return false;
	const stageRecord = join(rollback, "reaper-stage.json");
	const scratchRecord = readFileSync(join(rollback, "scratch-jobs.json"), "utf8");
	if (!scratchRecord.includes("scratch com.omp-kit.scratch-reaper")) return false;
	if (mutation === "duplicate-service") {
		writeFileSync(join(launchDir, "com.omp-kit.ovnfs-reaper.plist"),
			"<plist><dict><key>Label</key><string>com.omp-kit.ovnfs-reaper</string></dict></plist>\n");
	}
	if (mutation === "name-reuse") {
		writeFileSync(ourPlist, "<plist><dict><key>Label</key><string>com.other.job</string></dict></plist>\n");
	}
	if (mutation === "changed-bytes") {
		const staged = join(rollback, "rendered.plist");
		writeFileSync(staged, `${readFileSync(staged, "utf8")}<!-- tampered -->\n`);
	}
	const cutover = sh(cutoverArgs);
	if (mutation !== "none") {
		const expected: Record<Exclude<InstallerMutation, "none">, string> = {
			"missing-template": "MISSING_TEMPLATE", "missing-asset": "MISSING_ASSET", "failed-bootstrap": "BOOTSTRAP_FAILED",
			"duplicate-service": "DUPLICATE_SERVICE", "name-reuse": "NAME_REUSED", "changed-bytes": "REAPER_STAGE_MISMATCH",
		};
		if (cutover.rc === 0 || !stderr(cutover).includes(expected[mutation])) return false;
		if (mutation === "failed-bootstrap") {
			if (readFileSync(ourPlist, "utf8") !== priorPlist) return false;
		} else if (mutation === "name-reuse" || mutation === "duplicate-service") {
			if (readFileSync(scratchPlist, "utf8") !== scratchBody) return false;
		} else if (readFileSync(ourPlist, "utf8") !== priorPlist) return false;
		if (!existsSync(join(rollback, "rendered.plist")) || !existsSync(stageRecord)) return false;
		return readFileSync(scratchPlist, "utf8") === scratchBody;
	}
	if (cutover.rc !== 0) return false;
	const installed = readFileSync(ourPlist, "utf8");
	if (reapService.reaperPlistRefusal(installed) !== null) return false;
	if (!installed.includes("<string>checkouts</string>") || !installed.includes("<string>reap</string>")) return false;
	if (!installed.includes("<string>--batch-size</string>") || !installed.includes("<string>100</string>")) return false;
	if (ourPlist.startsWith(`${workspace}/`)) return false;
	if (readFileSync(scratchPlist, "utf8") !== scratchBody) return false;
	const calls = existsSync(launchLog) ? readFileSync(launchLog, "utf8") : "";
	if (!calls.includes("bootstrap") || calls.includes("scratch-reaper")) return false;
	const rollbackRun = sh(["rollback", "--workspace", workspace, "--rollback", rollback]);
	if (rollbackRun.rc !== 0) return false;
	return readFileSync(ourPlist, "utf8") === priorPlist && readFileSync(scratchPlist, "utf8") === scratchBody;
}

/** Installed checkout-scope receipt: candidates are real, deferred never equals the listed count. */
export function checkoutScopeControl(): boolean {
	const fx = reapFixture(["scope-row"]);
	const run = runReap(fx, fx.names);
	const r = run.result;
	if (!r.ok || r.receipt === null) return false;
	if (reapService.reaperArgvRefusal([...reapService.REAPER_SCOPE_ARGV]) !== null) return false;
	if (r.receipt.scan_scope.scope !== "checkouts") return false;
	if (r.receipt.scan_scope.checkouts !== 1 || r.receipt.candidates.length === 0) return false;
	if (r.receipt.scan_scope.deferred === r.receipt.scan_scope.checkouts) return false;
	if (r.receipt.scan_scope.deferred !== r.receipt.pending.length) return false;
	return r.receipt.removed.join(",") === "scope-row" && reapService.validateReapReceipt(r.receipt).length === 0;
}

/** One 0o555 checkout refuses removal with its path/errno while its neighbour is still removed.
 * The read-only fixture lives only under a native ownedTmp root (never the ovnfs checkout), and every
 * exit path makes it writable again before cleanup so a failed or killed run cannot park an ovnfs delete. */
export function removeFailureControl(): boolean {
	const fx = reapFixture(["ro-checkout", "ok-checkout"]);
	const roOwned = ownedTmp("reap-ro", { bead: "ompkit-se3q1" });
	const roDeep = join(roOwned.path, "ro-checkout", "ro", "deep");
	let result = false;
	try {
		if (copyHostile(roOwned.path)) return false;
		const parsed = reap.parseRemoveFailure(`io: checkout ro-checkout: unlinkat ${roDeep}: permission denied\n`);
		if (parsed.path !== roDeep || parsed.errno !== "EACCES") return false;
		mkdirSync(roDeep, { recursive: true, mode: 0o700 });
		writeFileSync(join(roDeep, "leaf"), "x\n");
		chmodSync(roDeep, 0o555);
		chmodSync(dirname(roDeep), 0o555);
		const run = runReap(fx, fx.names, {
			remove: (name) => name === "ro-checkout" ? { ok: false, path: roDeep, errno: "EACCES" } : true,
		});
		const r = run.result;
		if (!r.ok || r.receipt === null) return false;
		if (r.receipt.removed.join(",") !== "ok-checkout") return false;
		const refused = r.receipt.kept.find((row) => row.name === "ro-checkout");
		if (refused === undefined || refused.reason !== "rm-failed") return false;
		if (refused.errno !== "EACCES" || refused.path !== roDeep) return false;
		if (!r.receipt.refusals.some((row) => row.name === "ro-checkout" && row.errno === "EACCES" && row.path === roDeep)) return false;
		result = reapService.validateReapReceipt(r.receipt).length === 0;
	} finally {
		makeDirsWritable(roOwned.path);
		roOwned.cleanup();
		result = result && !existsSync(roOwned.path);
	}
	return result;
}

export function generationFenceControl(): boolean {
	const fx = reapFixture(["no-generation"]);
	const row = fx.rows.find((candidate) => candidate.name === "no-generation")!;
	row.touched = null;
	const run = runReap(fx, fx.names);
	const r = run.result;
	if (run.removed.length !== 0 || r.receipt === null || !r.ok) return false;
	return row.id === "native-no-generation"
		&& r.receipt.removed.length === 0
		&& r.receipt.kept.some((k) => k.name === "no-generation" && k.reason === "native-generation-missing")
		&& r.receipt.completed.length === 0 && r.receipt.cursor === null;
}

export function readbackFenceControl(): boolean {
	const fx = reapFixture(["row-a", "row-b"]);
	const first = runReap(fx, fx.names, { batchSize: 1 });
	if (first.result.receipt === null || first.result.receipt.removed.join(",") !== "row-a" || first.result.receipt.cursor !== "row-a") return false;
	const second = runReap(fx, fx.names, { batchSize: 1, readback: (name) => name === "row-b" ? "present" : "absent" });
	const r2 = second.result;
	if (r2.receipt === null || r2.receipt.removed.length !== 0) return false;
	if (!r2.receipt.kept.some((k) => k.name === "row-b" && k.reason === "removal-unverified")) return false;
	if (r2.receipt.cursor !== "row-a" || r2.receipt.completed.join(",") !== "row-a") return false;
	const saved = JSON.parse(readFileSync(fx.statePath, "utf8")) as { last_completed: string | null; completed: string[] };
	if (saved.last_completed !== "row-a" || saved.completed.join(",") !== "row-a") return false;

	const unknownFx = reapFixture(["unknown-readback"]);
	const unknown = runReap(unknownFx, unknownFx.names, { readback: () => "unknown" });
	const ru = unknown.result;
	if (ru.receipt === null || ru.receipt.removed.length !== 0) return false;
	if (!ru.receipt.kept.some((k) => k.name === "unknown-readback" && k.reason === "removal-readback-unknown")) return false;
	if (ru.receipt.completed.length !== 0 || ru.receipt.cursor !== null) return false;

	const goneFx = reapFixture(["gone-row"]);
	const gone = runReap(goneFx, goneFx.names);
	return gone.result.ok && gone.result.receipt !== null && gone.result.receipt.removed.join(",") === "gone-row"
		&& gone.result.receipt.cursor === "gone-row";
}

export const REAPER_CONTROLS: [string, () => boolean][] = [
	["checkout-scope", checkoutScopeControl],
	["reaper-generation-fence", generationFenceControl],
	["reaper-readback-fence", readbackFenceControl],
	["remove-failure", removeFailureControl],
	["lease/identity", leaseControl],
	["owner-live", ownerLiveControl],
	["fingerprint", fingerprintControl],
	["enxio", enxioControl],
	["row-isolation", isolationControl],
	["unmeasured", unmeasuredControl],
	["budget", budgetControl],
	["deadline", deadlineControl],
	["cursor", cursorControl],
	["own-work-gate", ownWorkControl],
	["idle-floor", idleFloorControl],
	["receipt", receiptControl],
	["payload", payloadControl],
	["installer", () => reaperInstaller("none")],
];
