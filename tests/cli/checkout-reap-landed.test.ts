import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { CheckoutDiffInput, CheckoutListRow, RemoveFence } from "../../src/checkout-reap.ts";
import { landedContentOnMain, landedPlanRow } from "../../src/checkout-reap-landed.ts";
import type { LandedContentOptions, LandedGitRunner } from "../../src/checkout-reap-landed.ts";
import type { PreserveCheckoutResult } from "../../src/checkout-preservation.ts";
import { verifyPreservedArchive } from "../../src/checkout-preservation.ts";
import * as reapService from "../../src/checkout-reap-service.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const DAY = 86_400_000;
const REPO_ROOT = dirname(dirname(import.meta.dir));
const MAIN_FILES: Record<string, string> = {
	"README.md": "main content\n",
	"shared.txt": "shared content\n",
	".gitignore": ".beads\nnode_modules/\nvar/\nvideos/\nunknown/\n",
};

type Fx = { root: string; source: string; mainOid: string; archiveRoot: string; home: string; xdg: string };

function gitEnv(root: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.GIT_AUTHOR_NAME = "landed-test";
	env.GIT_AUTHOR_EMAIL = "landed@example.com";
	env.GIT_COMMITTER_NAME = "landed-test";
	env.GIT_COMMITTER_EMAIL = "landed@example.com";
	env.GIT_AUTHOR_DATE = "2026-12-01T00:00:00Z";
	env.GIT_COMMITTER_DATE = "2026-12-01T00:00:00Z";
	env.GIT_CEILING_DIRECTORIES = root;
	env.GIT_CONFIG_NOSYSTEM = "1";
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

function gitIn(root: string, cwd: string, args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: gitEnv(root), floor_s: fixtureDeadlineS(30) });
	const text = new TextDecoder().decode(result.stderr);
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${text}`);
	return new TextDecoder().decode(result.stdout).trim();
}

function writeFiles(dir: string, files: Record<string, string>): void {
	for (const [rel, body] of Object.entries(files)) {
		const full = join(dir, rel);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, body);
	}
}

function newRoot(label: string): string {
	return ownedTmp(label, { root: join(REPO_ROOT, "var", "agent-tmp"), bead: "ompkit-4ssfue.8" }).path;
}

function makeSource(root: string, files: Record<string, string> = {}, branch = "main"): { source: string; mainOid: string } {
	const source = join(root, "source");
	mkdirSync(source, { recursive: true });
	gitIn(root, root, ["init", "-q", "-b", branch, source]);
	writeFiles(source, { ...MAIN_FILES, ...files });
	gitIn(root, source, ["add", "-A"]);
	gitIn(root, source, ["commit", "--no-verify", "-q", "-m", "main"]);
	const mainOid = gitIn(root, source, ["rev-parse", "HEAD"]);
	return { source, mainOid };
}

function fxRoot(label: string, files: Record<string, string> = {}): Fx {
	const root = newRoot(label);
	const { source, mainOid } = makeSource(root, files);
	const home = join(root, "home");
	const xdg = join(home, ".local", "state");
	const archiveRoot = join(root, "archive");
	for (const dir of [home, xdg, archiveRoot]) mkdirSync(dir, { recursive: true });
	return { root, source, mainOid, archiveRoot, home, xdg };
}

function cloneCheckout(fx: Fx, name: string): string {
	const checkout = join(fx.root, "checkouts", name);
	mkdirSync(dirname(checkout), { recursive: true });
	gitIn(fx.root, fx.root, ["clone", "-q", fx.source, checkout]);
	return checkout;
}

/** Clone then add a commit; callers choose its tree and set the worktree to the bytes under test. */
function ownCommitCheckout(fx: Fx, name: string, files: Record<string, string> = { "README.md": "own squashed copy\n" }): string {
	const checkout = cloneCheckout(fx, name);
	writeFiles(checkout, files);
	gitIn(fx.root, checkout, ["add", "-A"]);
	gitIn(fx.root, checkout, ["commit", "--no-verify", "-q", "-m", "own work"]);
	return checkout;
}

/** Clone then add an own commit with no tree change: tip equals main content but is not an ancestor of main. */
function landedOwnCheckout(fx: Fx, name: string): string {
	const checkout = cloneCheckout(fx, name);
	gitIn(fx.root, checkout, ["commit", "--allow-empty", "--no-verify", "-q", "-m", "same work, own commit"]);
	return checkout;
}

function rowFor(fx: Fx, name: string, checkout: string): CheckoutListRow {
	return {
		name, path: checkout, source: fx.source, dirty: true,
		created: new Date(NOW - 20 * DAY).toISOString(), touched: new Date(NOW - 8 * DAY).toISOString(), session: null,
	};
}

function verifiedResult(archiveDir: string): PreserveCheckoutResult {
	return { verified: true, reason: "archive-verified", archiveDir, manifest: null, emptyWorktree: false, offsite: false, patchBytes: 0 };
}

type ReapOptions = {
	diff?: (name: string) => CheckoutDiffInput;
	preserve?: (row: { name: string; path: string }) => PreserveCheckoutResult;
	landedOptions?: LandedContentOptions;
	alarm?: (message: string) => void;
	resolveMainTip?: (row: CheckoutListRow) => string | null;
	linesNotOnMain?: (row: CheckoutListRow) => number | null;
};

function runReap(fx: Fx, rows: CheckoutListRow[], options: ReapOptions = {}) {
	const removed: { name: string; fence: RemoveFence }[] = [];
	const input: Parameters<typeof reapService.runCheckoutReapService>[0] = {
		home: fx.home, xdgStateHome: fx.xdg, statePath: join(fx.home, "reap.json"), now: NOW, nowFn: () => NOW,
		idleDays: 7, batchSize: 100, reserveMs: 0,
		archiveRoot: fx.archiveRoot, tmpRoot: fx.root, freeBytes: () => 10 ** 12,
		size: () => ({ bytes: 100, measured: true }),
		list: () => ({ rows }),
		diff: options.diff ?? (() => ({ available: true, empty: false, paths: ["README.md"] })),
		lastWriteMs: () => NOW - 8 * DAY,
		ownerState: () => "none",
		probe: () => "none",
		pidAlive: () => false,
		stamps: { stamps: [], invalid: 0 },
		baseCommit: () => fx.mainOid,
		remove: (name, fence) => { removed.push({ name, fence }); return true; },
		installedServices: 1,
		alarm: options.alarm ?? (() => {}),
		...(options.landedOptions === undefined ? {} : { landedOptions: options.landedOptions }),
		...(options.preserve === undefined ? {} : { preserve: (row) => options.preserve!(row) }),
		...(options.resolveMainTip === undefined ? {} : { resolveMainTip: options.resolveMainTip }),
		...(options.linesNotOnMain === undefined ? {} : { linesNotOnMain: options.linesNotOnMain }),
	};
	return { result: reapService.runCheckoutReapService(input), removed };
}

test("landed content green: dirty checkout byte-identical to main is archived and removed", () => {
	const fx = fxRoot("reap-landed-green");
	const checkout = landedOwnCheckout(fx, "green-equal");
	const row = rowFor(fx, "green-equal", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(true);
	expect(direct.reason).toBe("landed");

	const { result, removed } = runReap(fx, [row]);
	expect(result.ok).toBe(true);
	expect(result.receipt?.removed).toEqual(["green-equal"]);
	expect(result.receipt?.own_work_list).toEqual([]);
	expect(result.receipt?.archives).toHaveLength(1);
	expect(existsSync(result.receipt!.archives[0]!)).toBe(true);
	expect(verifyPreservedArchive(result.receipt!.archives[0]!).verified).toBe(true);
	expect(removed.map((call) => call.name)).toEqual(["green-equal"]);
}, fixtureDeadlineS(180) * 1000);

test("plant 1 tracked one-byte-different is kept and listed as own work, never removed", () => {
	const fx = fxRoot("reap-landed-tracked");
	const checkout = ownCommitCheckout(fx, "byte-diff");
	writeFileSync(join(checkout, "README.md"), "main contenX\n");
	const row = rowFor(fx, "byte-diff", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(false);
	expect(direct.reason).toBe("tracked:bytes-differ");

	const { result, removed } = runReap(fx, [row]);
	expect(result.receipt?.removed).toEqual([]);
	expect(result.receipt?.own_work_list.map((entry) => entry.name)).toEqual(["byte-diff"]);
	expect(result.receipt?.kept).toContainEqual({ name: "byte-diff", reason: "own-work-list" });
	expect(result.receipt?.refusals).toContainEqual({ name: "byte-diff", reason: "tracked:bytes-differ" });
	expect(removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("plant 2 untracked file is hard keep and reported with size and onMain flag", () => {
	const fx = fxRoot("reap-landed-untracked");
	const checkout = ownCommitCheckout(fx, "untracked");
	writeFileSync(join(checkout, "README.md"), MAIN_FILES["README.md"]!);
	writeFileSync(join(checkout, "notes.txt"), "private untracked note\n");
	writeFileSync(join(checkout, "shared.txt"), "different bytes\n");
	// shared.txt is tracked in this checkout; untracked is only notes.txt.
	const row = rowFor(fx, "untracked", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(false);
	expect(direct.reason).toBe("untracked-present");
	expect(direct.untracked).toEqual([{ path: "notes.txt", size: Buffer.byteLength("private untracked note\n"), onMain: false }]);
	const plan = landedPlanRow(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid }, false);
	expect(plan.removable).toBe(false);
	expect(plan.untracked).toEqual(direct.untracked);

	const { result, removed } = runReap(fx, [row], {
		diff: () => ({ available: true, empty: false, paths: ["README.md"] }),
		preserve: (target) => verifiedResult(join(fx.archiveRoot, target.name)),
	});
	expect(result.receipt?.removed).toEqual([]);
	expect(result.receipt?.own_work_list.map((entry) => entry.name)).toEqual(["untracked"]);
	expect(result.receipt?.refusals).toContainEqual({ name: "untracked", reason: "untracked-present" });
	expect(removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("plant 3 unresolvable fresh main tip is kept", () => {
	const root = newRoot("reap-landed-notip");
	const { source } = makeSource(root, {}, "trunk");
	const home = join(root, "home");
	const xdg = join(home, ".local", "state");
	const archiveRoot = join(root, "archive");
	for (const dir of [home, xdg, archiveRoot]) mkdirSync(dir, { recursive: true });
	const fx: Fx = { root, source, mainOid: "", archiveRoot, home, xdg };
	const checkout = cloneCheckout(fx, "no-main-tip");
	writeFileSync(join(checkout, "README.md"), "main content\n");
	const row = rowFor(fx, "no-main-tip", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: null });
	expect(direct.landed).toBe(false);
	expect(direct.reason).toBe("main-tip-unavailable");

	const { result, removed } = runReap(fx, [row]);
	expect(result.receipt?.removed).toEqual([]);
	expect(result.receipt?.own_work_list.map((entry) => entry.name)).toEqual(["no-main-tip"]);
	expect(result.receipt?.refusals).toContainEqual({ name: "no-main-tip", reason: "main-tip-unavailable" });
	expect(removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("ignored allowlist: generated cache is archived and removed; private ignored trees stay", () => {
	const fx = fxRoot("reap-landed-ignored");
	const allowed = landedOwnCheckout(fx, "node-modules");
	writeFiles(allowed, { "node_modules/pkg/index.js": "module.exports = 1;\n" });
	const allowedRow = rowFor(fx, "node-modules", allowed);
	const directAllowed = landedContentOnMain(allowedRow, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(directAllowed.landed).toBe(true);
	expect(directAllowed.ignored).toEqual([{ path: "node_modules/pkg/index.js", disposition: "archived" }]);

	const { result, removed } = runReap(fx, [allowedRow]);
	expect(result.receipt?.removed).toEqual(["node-modules"]);
	expect(result.receipt?.archives).toHaveLength(1);
	const verified = verifyPreservedArchive(result.receipt!.archives[0]!);
	expect(verified.verified).toBe(true);
	expect(verified.manifest?.privateData.some((entry) => entry.path === "node_modules/pkg/index.js")).toBe(true);
	expect(removed.map((call) => call.name)).toEqual(["node-modules"]);

	const privateCases: [string, string][] = [
		["var-private", "var/private.bin"],
		["beads-private", ".beads/beads.db"],
		["videos-private", "videos/clip.bin"],
		["unknown-private", "unknown/payload.txt"],
	];
	const rows: CheckoutListRow[] = [];
	for (const [name, rel] of privateCases) {
		const checkout = ownCommitCheckout(fx, name);
		writeFileSync(join(checkout, "README.md"), MAIN_FILES["README.md"]!);
		writeFiles(checkout, { [rel]: "private payload\n" });
		const row = rowFor(fx, name, checkout);
		const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
		expect(direct.landed).toBe(false);
		expect(["ignored-not-allowlisted", "beads-tree-present"]).toContain(direct.reason);
		expect(direct.ignored).toContainEqual({ path: rel, disposition: "keep" });
		rows.push(row);
	}
	const keptRun = runReap(fx, rows);
	expect(keptRun.result.receipt?.removed).toEqual([]);
	expect(keptRun.removed).toEqual([]);
	for (const [name] of privateCases) {
		expect(keptRun.result.receipt?.own_work_list.map((entry) => entry.name)).toContain(name);
		expect(keptRun.result.receipt?.refusals.some((entry) => entry.name === name
			&& (entry.reason === "ignored-not-allowlisted" || entry.reason === "beads-tree-present"))).toBe(true);
	}
}, fixtureDeadlineS(180) * 1000);

test(".beads symlink is skipped and removable; real .beads tree stays", () => {
	const fx = fxRoot("reap-landed-beads");
	const shared = join(fx.root, "shared-beads");
	mkdirSync(shared, { recursive: true });
	writeFileSync(join(shared, "beads.db"), "shared tracker\n");
	const linked = landedOwnCheckout(fx, "beads-link");
	symlinkSync(shared, join(linked, ".beads"), "dir");
	const linkedRow = rowFor(fx, "beads-link", linked);
	const direct = landedContentOnMain(linkedRow, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(true);
	expect(direct.ignored).toEqual([]);

	const { result, removed } = runReap(fx, [linkedRow]);
	expect(result.receipt?.removed).toEqual(["beads-link"]);
	expect(result.receipt?.archives).toHaveLength(1);
	expect(verifyPreservedArchive(result.receipt!.archives[0]!).verified).toBe(true);
	expect(removed.map((call) => call.name)).toEqual(["beads-link"]);

	const real = ownCommitCheckout(fx, "beads-real");
	writeFileSync(join(real, "README.md"), MAIN_FILES["README.md"]!);
	writeFiles(real, { ".beads/beads.db": "real local tracker\n" });
	const realRow = rowFor(fx, "beads-real", real);
	const directReal = landedContentOnMain(realRow, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(directReal.landed).toBe(false);
	const realRun = runReap(fx, [realRow]);
	expect(realRun.result.receipt?.removed).toEqual([]);
	expect(realRun.result.receipt?.own_work_list.map((entry) => entry.name)).toEqual(["beads-real"]);
	expect(realRun.removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("lock files: empty unlocked is archived+removed, non-empty and live-held stay", async () => {
	const fx = fxRoot("reap-landed-locks");
	const emptyLock = landedOwnCheckout(fx, "empty-lock");
	writeFiles(emptyLock, { ".beads/.br-db-openers-1234.lock": "" });
	const emptyRow = rowFor(fx, "empty-lock", emptyLock);
	const directEmpty = landedContentOnMain(emptyRow, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(directEmpty.landed).toBe(true);
	expect(directEmpty.ignored).toEqual([{ path: ".beads/.br-db-openers-1234.lock", disposition: "archived" }]);

	const { result, removed } = runReap(fx, [emptyRow]);
	expect(result.receipt?.removed).toEqual(["empty-lock"]);
	expect(result.receipt?.archives).toHaveLength(1);
	const verified = verifyPreservedArchive(result.receipt!.archives[0]!);
	expect(verified.verified).toBe(true);
	expect(verified.manifest?.privateData.some((entry) => entry.path === ".beads/.br-db-openers-1234.lock")).toBe(true);
	expect(removed.map((call) => call.name)).toEqual(["empty-lock"]);

	const nonEmpty = ownCommitCheckout(fx, "nonempty-lock");
	writeFileSync(join(nonEmpty, "README.md"), MAIN_FILES["README.md"]!);
	writeFiles(nonEmpty, { ".beads/.br-db-openers-9999.lock": "not empty\n" });
	const nonEmptyRow = rowFor(fx, "nonempty-lock", nonEmpty);
	const directNonEmpty = landedContentOnMain(nonEmptyRow, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(directNonEmpty.landed).toBe(false);
	expect(directNonEmpty.ignored).toEqual([{ path: ".beads/.br-db-openers-9999.lock", disposition: "keep" }]);
	const nonEmptyRun = runReap(fx, [nonEmptyRow]);
	expect(nonEmptyRun.result.receipt?.removed).toEqual([]);
	expect(nonEmptyRun.removed).toEqual([]);

	const held = ownCommitCheckout(fx, "held-lock");
	writeFileSync(join(held, "README.md"), MAIN_FILES["README.md"]!);
	writeFiles(held, { ".beads/.br-db-openers-5678.lock": "" });
	const heldLock = join(held, ".beads", ".br-db-openers-5678.lock");
	const holder = run(["flock", heldLock, "sleep", "10"], { cwd: fx.root, deadline_s: fixtureDeadlineS(15), max_output_bytes: 1024 });
	const quote = ["flock", "-n", heldLock, "true"];
	const sleeper = new Int32Array(new SharedArrayBuffer(4));
	let sawHeld = false;
	for (let i = 0; i < 200; i++) {
		const probe = runFixture(quote, { cwd: fx.root, env: gitEnv(fx.root), floor_s: fixtureDeadlineS(10) });
		if (probe.rc !== 0) { sawHeld = true; break; }
		Atomics.wait(sleeper, 0, 0, 25);
	}
	expect(sawHeld).toBe(true);
	const heldRow = rowFor(fx, "held-lock", held);
	const heldRun = runReap(fx, [heldRow]);
	expect(heldRun.result.receipt?.removed).toEqual([]);
	expect(heldRun.result.receipt?.own_work_list.map((entry) => entry.name)).toEqual(["held-lock"]);
	expect(heldRun.result.receipt?.refusals).toContainEqual({ name: "held-lock", reason: "ignored-not-allowlisted" });
	expect(heldRun.removed).toEqual([]);
	await holder;
}, fixtureDeadlineS(180) * 1000);

function fxExecutableRoot(label: string): Fx {
	const root = newRoot(label);
	const { source } = makeSource(root, { "run.sh": "#!/bin/sh\necho run\n" });
	chmodSync(join(source, "run.sh"), 0o755);
	gitIn(root, source, ["add", "-A"]);
	gitIn(root, source, ["commit", "--no-verify", "-q", "-m", "main executable"]);
	const mainOid = gitIn(root, source, ["rev-parse", "HEAD"]);
	const home = join(root, "home");
	const xdg = join(home, ".local", "state");
	const archiveRoot = join(root, "archive");
	for (const dir of [home, xdg, archiveRoot]) mkdirSync(dir, { recursive: true });
	return { root, source, mainOid, archiveRoot, home, xdg };
}

test("plant mode 1 main non-exec vs worktree executable is not landed", () => {
	const fx = fxRoot("reap-landed-mode-plus", { "run.sh": "#!/bin/sh\necho run\n" });
	const checkout = cloneCheckout(fx, "mode-plus");
	chmodSync(join(checkout, "run.sh"), 0o755);
	const row = rowFor(fx, "mode-plus", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["run.sh"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(false);
	expect(direct.reason).toBe("tracked:mode-differs");
	const { result, removed } = runReap(fx, [row]);
	expect(result.receipt?.removed).toEqual([]);
	expect(result.receipt?.refusals).toContainEqual({ name: "mode-plus", reason: "tracked:mode-differs" });
	expect(removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("plant mode 2 main executable vs worktree non-exec is not landed", () => {
	const fx = fxExecutableRoot("reap-landed-mode-minus");
	const checkout = cloneCheckout(fx, "mode-minus");
	chmodSync(join(checkout, "run.sh"), 0o644);
	const row = rowFor(fx, "mode-minus", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["run.sh"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(false);
	expect(direct.reason).toBe("tracked:mode-differs");
	const { result, removed } = runReap(fx, [row]);
	expect(result.receipt?.removed).toEqual([]);
	expect(result.receipt?.refusals).toContainEqual({ name: "mode-minus", reason: "tracked:mode-differs" });
	expect(removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("control main executable and worktree executable is landed", () => {
	const fx = fxExecutableRoot("reap-landed-mode-control");
	const checkout = cloneCheckout(fx, "mode-control");
	const row = rowFor(fx, "mode-control", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["run.sh"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(true);
	expect(direct.reason).toBe("landed");
}, fixtureDeadlineS(180) * 1000);

test("diverged local refs/heads/main does not override origin/main tip", () => {
	const fx = fxRoot("reap-landed-tip", { "run.sh": "#!/bin/sh\necho run\n" });
	const checkout = cloneCheckout(fx, "tip-diverged");
	writeFileSync(join(checkout, "README.md"), "local main only\n");
	gitIn(fx.root, checkout, ["add", "-A"]);
	gitIn(fx.root, checkout, ["commit", "--no-verify", "-q", "-m", "local main diverges"]);
	const localTip = gitIn(fx.root, checkout, ["rev-parse", "refs/heads/main"]);
	expect(localTip).not.toBe(fx.mainOid);
	const row = rowFor(fx, "tip-diverged", checkout);
	expect(reapService.resolveMainTip(row)).toBe(fx.mainOid);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: reapService.resolveMainTip(row) });
	expect(direct.landed).toBe(false);
	expect(direct.reason).toBe("tracked:bytes-differ");
}, fixtureDeadlineS(180) * 1000);

test("archive readback failure on an allowlisted ignored path keeps the row", () => {
	const fx = fxRoot("reap-landed-readback");
	const checkout = landedOwnCheckout(fx, "readback-fail");
	writeFiles(checkout, { "node_modules/pkg/index.js": "module.exports = 1;\n" });
	const row = rowFor(fx, "readback-fail", checkout);
	const { result, removed } = runReap(fx, [row], {
		preserve: (target) => ({ ...verifiedResult(join(fx.archiveRoot, target.name)), verified: false, reason: "private-hash-mismatch" }),
	});
	expect(result.receipt?.removed).toEqual([]);
	expect(result.receipt?.kept).toContainEqual({ name: "readback-fail", reason: "private-hash-mismatch" });
	expect(removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("ignored scan timeout or error keeps the row with ignored-scan-unknown", () => {
	const fx = fxRoot("reap-landed-scantimeout");
	const checkout = ownCommitCheckout(fx, "scan-timeout");
	writeFileSync(join(checkout, "README.md"), MAIN_FILES["README.md"]!);
	const row = rowFor(fx, "scan-timeout", checkout);
	const fake = (overrides: Partial<RunResult>): RunResult => ({
		rc: 1, timed_out: false, killed: false, stdout: new Uint8Array(), stderr: new Uint8Array(), truncated: false,
		elapsed_s: 1, total_truncated: false, captured_bytes: 0, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null,
		...overrides,
	});
	const realRunner: LandedGitRunner = (cwd, args, _options) =>
		runFixture(["git", "-C", cwd, ...args], { cwd, env: gitEnv(fx.root), floor_s: fixtureDeadlineS(20) });
	const timeoutRunner: LandedGitRunner = (cwd, args, options) =>
		args.includes("--ignored") ? fake({ rc: null, timed_out: true, killed: true }) : realRunner(cwd, args, options);
	const errorRunner: LandedGitRunner = (cwd, args, options) =>
		args.includes("--ignored") ? fake({ rc: 2, stderr: new TextEncoder().encode("fatal: index unreadable\n") }) : realRunner(cwd, args, options);
	for (const runGit of [timeoutRunner, errorRunner]) {
		const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid, runGit });
		expect(direct.landed).toBe(false);
		expect(direct.reason).toBe("ignored-scan-unknown");
		const plan = landedPlanRow(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid, runGit }, false);
		expect(plan.removable).toBe(false);
		expect(plan.landed_reason).toBe("ignored-scan-unknown");
		const { result, removed } = runReap(fx, [row], { landedOptions: { mainTip: fx.mainOid, runGit } });
		expect(result.receipt?.removed).toEqual([]);
		expect(result.receipt?.own_work_list.map((entry) => entry.name)).toEqual(["scan-timeout"]);
		expect(result.receipt?.refusals).toContainEqual({ name: "scan-timeout", reason: "ignored-scan-unknown" });
		expect(removed).toEqual([]);
	}
}, fixtureDeadlineS(180) * 1000);

test("reflog-only commit is allowed and its archive bundle carries and verifies it", () => {
	const fx = fxRoot("reap-landed-reflog");
	const checkout = cloneCheckout(fx, "reflog-only");
	writeFileSync(join(checkout, "README.md"), "reflog only\n");
	gitIn(fx.root, checkout, ["add", "-A"]);
	gitIn(fx.root, checkout, ["commit", "--no-verify", "-q", "-m", "reflog only"]);
	const reflogOid = gitIn(fx.root, checkout, ["rev-parse", "HEAD"]);
	gitIn(fx.root, checkout, ["reset", "--hard", "-q", fx.mainOid]);
	expect(gitIn(fx.root, checkout, ["rev-parse", "HEAD"])).toBe(fx.mainOid);
	const row = rowFor(fx, "reflog-only", checkout);
	const direct = landedContentOnMain(row, { available: true, empty: false, paths: ["README.md"] }, { mainTip: fx.mainOid });
	expect(direct.landed).toBe(true);
	const { result, removed } = runReap(fx, [row]);
	expect(result.ok).toBe(true);
	expect(result.exitCode).toBe(0);
	expect(result.receipt?.removed).toEqual(["reflog-only"]);
	expect(result.receipt?.preserved_oids).toContain(reflogOid);
	expect(result.receipt?.archives).toHaveLength(1);
	const archive = result.receipt!.archives[0]!;
	const verified = verifyPreservedArchive(archive);
	expect(verified.verified).toBe(true);
	expect(verified.manifest?.bundle?.roots).toContain(reflogOid);
	expect(verified.manifest?.roots.captured.find((root) => root.oid === reflogOid)?.kind).toContain("reflog");
	const heads = gitIn(fx.root, archive, ["bundle", "list-heads", "commits.bundle"]);
	expect(heads).toContain(reflogOid);
	expect(removed.map((call) => call.name)).toEqual(["reflog-only"]);
}, fixtureDeadlineS(180) * 1000);

test("1300 own-work rows land in both kept and refusals without a failed run state", () => {
	const fx = fxRoot("reap-landed-1300");
	const checkout = cloneCheckout(fx, "staged-many");
	const fake = (stdout: string): RunResult => ({
		rc: 0, timed_out: false, killed: false, stdout: new TextEncoder().encode(stdout), stderr: new Uint8Array(),
		truncated: false, elapsed_s: 0, total_truncated: false, captured_bytes: stdout.length, streamed_bytes: stdout.length,
		stream_dropped_bytes: 0, sink_error: null,
	});
	const treeOid = "1".repeat(40);
	const runGit: LandedGitRunner = (_cwd, args) => {
		if (args[0] === "ls-tree") return fake(`100644 blob ${"2".repeat(40)}\tREADME.md\0`);
		if (args[0] === "rev-parse") return fake(`${treeOid}\0`);
		if (args[0] === "diff" && args.includes("--cached")) return fake("staged.txt\0");
		return fake("");
	};
	const rows: CheckoutListRow[] = [];
	for (let i = 0; i < 1300; i += 1) rows.push(rowFor(fx, `own-${String(i).padStart(4, "0")}`, checkout));
	const alarms: string[] = [];
	const { result, removed } = runReap(fx, rows, {
		diff: () => ({ available: true, empty: false, paths: [] }),
		landedOptions: { mainTip: fx.mainOid, runGit },
		resolveMainTip: () => fx.mainOid,
		linesNotOnMain: () => 0,
		alarm: (message) => alarms.push(message),
	});
	expect(result.ok).toBe(true);
	expect(result.exitCode).toBe(0);
	expect(result.code).toBe("OK");
	expect(alarms).toEqual([]);
	const receipt = result.receipt;
	expect(receipt?.stopped).toBe("none");
	expect(receipt?.exit_code).toBe(0);
	expect(receipt?.removed).toEqual([]);
	expect(receipt?.completed).toEqual([]);
	expect(receipt?.pending).toEqual([]);
	expect(receipt?.kept).toHaveLength(1300);
	expect(receipt?.kept.every((row) => row.reason === "own-work-list")).toBe(true);
	expect(receipt?.refusals).toHaveLength(1300);
	expect(receipt?.refusals.every((row) => row.reason === "staged-changes-present")).toBe(true);
	expect(receipt?.own_work_list).toHaveLength(1300);
	expect(receipt?.kept.every((row) => receipt.refusals.some((refusal) => refusal.name === row.name))).toBe(true);
	expect(removed).toEqual([]);
}, fixtureDeadlineS(180) * 1000);
