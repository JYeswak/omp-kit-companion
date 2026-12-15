// Affected-test source dependencies: src/scratch.ts, src/cli.ts
// SCRATCHMOUNTADMIT1 (ompkit-774u.9.32): `scratch new` refuses a root on a proven macOS ovnfs COW mount whose rename has no
// exclusive mode (RENAME_EXCL ENOTSUP), because a dir made there can never be retired and strands its release marker. The refusal
// comes before any directory, capability, ledger row or stdout path exists; a physical root allocates and retires as before.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as ScratchModule from "../../src/scratch.ts";
import type { LivenessDeps, ScratchCreateDeps, ScratchMountIdentity, ScratchRunner } from "../../src/scratch.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Runtime-selected so the planted box can load the parent commit's module (no admission check) against this same file.
const scratchModule = (await import(process.env.SCRATCH_MODULE ?? "../../src/scratch.ts")) as typeof ScratchModule;

const cleanup: string[] = [];
const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
const savedStateHome = process.env.XDG_STATE_HOME;
afterEach(() => {
	for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
	if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
	else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
	if (savedStateHome === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = savedStateHome;
});

const clearRun: ScratchRunner = () => ({ code: 1, stdout: "", stderr: "" });
const live: LivenessDeps = { signalAlive: () => true, psVisible: () => true, processStart: () => "Mon Oct 20 06:00:00 2026",
	probe: (owner) => ({ state: "live", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: owner.start, stat: "S", signal0: null, reason: "planted" } }) };
const deps = (allocationMountProbe: NonNullable<ScratchCreateDeps["allocationMountProbe"]>): ScratchCreateDeps =>
	({ liveness: live, run: clearRun, now: Date.parse("2026-12-06T00:00:00.000Z"), callerSeat: () => ({ agent: null, sessions: [], main: null }), allocationMountProbe });

function fixture(): { repo: string; root: string; home: string; ledger: string } {
	const repo = ownedTmp("mountadmit-repo", { autoCleanup: false }).path;
	const home = ownedTmp("mountadmit-home", { autoCleanup: false }).path;
	cleanup.push(repo, home);
	// Fixtures live in the OS temp dir (a physical volume), never inside an ovnfs checkout, so retirement is judged on a mount that supports it.
	// A real repository, so git finds this fixture as its own top even when the suite runs inside an ovnfs checkout.
	expect(runSync(["git", "init", "-q", repo], { cwd: home, deadline_s: fixtureDeadlineS(30) }).rc).toBe(0);
	const root = join(repo, "var", "agent-tmp");
	mkdirSync(root, { recursive: true });
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	// STATEROOTMODE1 (ompkit-4vn15): pin the lock's state root to a private directory this fixture
	// owns. Left to the environment, a runner image whose ~/.local/state is group-readable made the
	// release refuse with users-lock-refused:PERMISSIVE_MODE and this file red on Ubuntu while green
	// on a Mac whose state dir the kit had created 0700. The production refusal is deliberate and
	// stays; what must not be deliberate is the result of this test depending on the host's modes.
	const state = join(home, "state");
	mkdirSync(state, { recursive: true, mode: 0o700 });
	process.env.XDG_STATE_HOME = state;
	return { repo, root, home, ledger: join(home, "scratch-budgets.json") };
}

const OVNFS_COW: ScratchMountIdentity = { kind: "ovnfs", mount: "/fixture/checkouts", exclusiveRename: false };
const PHYSICAL: ScratchMountIdentity = { kind: "other", mount: "/", exclusiveRename: true };

test("SCRATCHMOUNTADMIT1 a root on a proven ovnfs mount without exclusive rename is refused before any directory, ledger row or capability exists", () => {
	const f = fixture();
	const seen: string[] = [];
	const refused = scratchModule.createScratch("admit", f.repo, deps((path) => { seen.push(path); return OVNFS_COW; }), { bin: "throwaway" }, false, f.ledger);
	const { ok, dir, exportLine, reason, remedy } = refused;
	expect({ ok, dir: dir === "" ? "" : "allocated", exportLine: exportLine === "" ? "" : "issued", reason, remedy })
		.toMatchObject({ ok: false, dir: "", exportLine: "", reason: "scratch-root-unsupported-mount",
			remedy: { kind: "physical-canonical-repo", mount: "/fixture/checkouts" } });
	expect(refused.capability).toBeUndefined();
	expect(refused.detail).toContain("physical canonical repository");
	// The probe judged the scratch root itself, and nothing durable was made under it or beside the ledger.
	expect(seen).toEqual([f.root]);
	expect(readdirSync(f.root)).toEqual([]);
	expect(existsSync(f.ledger)).toBe(false);

	if (process.platform === "darwin") {
		const bin = join(f.home, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "mount"), '#!/bin/sh\nprintf "%s" "$MOUNT_FIXTURE"\n', { mode: 0o755 });
		const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
		const mount = realpathSync(f.repo);
		const env = {
			...process.env,
			HOME: f.home,
			XDG_STATE_HOME: join(f.home, "state"),
			XDG_CONFIG_HOME: join(f.home, "config"),
			PATH: `${bin}:${process.env.PATH ?? ""}`,
			MOUNT_FIXTURE: mountText(ovnfsSocket, mount),
		};
		const decoder = new TextDecoder();
		for (const output of ["--print-dir", "--json"]) {
			const attempt = runSync([process.execPath, cli, "scratch", "new", "--label", "admit", output],
				{ cwd: f.repo, env, deadline_s: fixtureDeadlineS(10) });
			expect(attempt.rc).toBe(2);
			if (output === "--print-dir") {
				expect(attempt.stdout.length).toBe(0);
				expect(decoder.decode(attempt.stderr)).toContain("scratch-root-unsupported-mount");
			} else {
				const result = JSON.parse(decoder.decode(attempt.stdout));
				expect(result).toMatchObject({
					ok: false,
					data: { remedy: { kind: "physical-canonical-repo", repo: null, mount } },
					errors: [{ code: "SCRATCH_NEW_UNSUPPORTED_MOUNT" }],
				});
				expect("dir" in result.data || "capability" in result.data).toBe(false);
			}
		}
		expect(readdirSync(f.root)).toEqual([]);
	}
});

test("SCRATCHMOUNTADMIT1 a matched physical root creates its scratch and retires that exact dir", () => {
	const f = fixture();
	const made = scratchModule.createScratch("admit", f.repo, deps(() => PHYSICAL), { bin: "throwaway" }, false, f.ledger);
	expect({ ok: made.ok, reason: made.reason }).toEqual({ ok: true, reason: "created" });
	expect(made.dir.startsWith(`${f.root}/`)).toBe(true);
	expect(typeof made.capability).toBe("string");
	expect(readdirSync(f.root)).toEqual([made.dir.slice(f.root.length + 1)]);
	const released = scratchModule.releaseScratch(made.dir, f.home, deps(() => PHYSICAL), { bin: "throwaway", now: true });
	expect(released).toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(made.dir)).toBe(false);
});

const darwin = process.platform === "darwin";
const ovnfsSocket = "</fixture/ovnfs/nfs.sock>:/";
const mountText = (source: string, mount: string, nfs = !source.startsWith("/dev/")) => `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n${source} on ${mount} (${nfs ? "nfs, nodev, nosuid, noatime, nobrowse" : "apfs, local"}, mounted by test)\n`;
const runMount = (stdout: string): ScratchRunner => (args) => args[0] === "mount" ? { code: 0, stdout, stderr: "" } : { code: 1, stdout: "", stderr: "" };

test.skipIf(!darwin)("the default mount probe proves ovnfs only from the NFS source socket of the mount covering the root", () => {
	const f = fixture();
	const real = realpathSync(f.repo);
	const target = join(f.root, "x");
	const ovnfs = scratchModule.defaultMountProbe(runMount(mountText(ovnfsSocket, real)));
	expect(ovnfs(target)).toEqual({ kind: "ovnfs", mount: real, exclusiveRename: false });
	// Another filesystem or NFS server is not the measured ovnfs setup, even if its source looks similar.
	expect(scratchModule.defaultMountProbe(runMount(mountText(ovnfsSocket, real, false)))(target)).toEqual({ kind: "other", mount: real, exclusiveRename: true });
	expect(scratchModule.defaultMountProbe(runMount(mountText("OrbStack:/OrbStack", real)))(target)).toEqual({ kind: "other", mount: real, exclusiveRename: true });
	expect(scratchModule.defaultMountProbe(runMount(mountText("/dev/disk3s5", real)))(target)).toEqual({ kind: "other", mount: real, exclusiveRename: true });
	// An ovnfs mount elsewhere does not cover this root; an unreadable mount table is unknown.
	expect(scratchModule.defaultMountProbe(runMount(mountText(ovnfsSocket, "/nowhere/else")))(target)).toEqual({ kind: "other", mount: "/", exclusiveRename: true });
	expect(scratchModule.defaultMountProbe(() => ({ code: 1, stdout: "", stderr: "" }))(target)).toBeNull();
});
