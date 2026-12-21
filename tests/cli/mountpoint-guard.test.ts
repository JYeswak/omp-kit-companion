import { afterAll, expect, test } from "bun:test";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import type { ArchiveResult } from "../../src/checkout-reap.ts";
import { requireMountpoint } from "../../src/kitlib/mountpoint.ts";
import type { LedgerRetentionReport } from "../../src/ledger-retain.ts";
import { ownedTmp, ownedTmpRoot } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, mutableFixtureRoot, runFixture } from "./fixture-process.ts";

const repo = join(import.meta.dir, "..", "..");
// plant-parent supplies the original writer so the identical assertions exercise that behavior.
const writer = process.env.CHECKOUT_REAP_MODULE ?? join(repo, "src", "checkout-reap.ts");
const patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n one\n+two\n";
const decode = new TextDecoder();

function writeArchive(root: string, mount: string | undefined, dest: string, sourceHead: string): ArchiveResult {
	const source = join(root, "source");
	const result = runFixture([process.execPath, "--no-env-file", "-e", `
		const [writer, source, sourceHead, dest, tmpRoot] = process.argv.slice(1);
		const { archiveCheckout } = await import(writer);
		console.log(JSON.stringify(archiveCheckout({ name: "fixture", checkoutPath: source, sourceRepo: source,
			sourceHead, destDir: dest, tmpRoot, patchText: ${JSON.stringify(patch)} })));
	`, writer, source, sourceHead, dest, root], {
		cwd: root, env: { ...process.env, OMP_KIT_ARCHIVE_MOUNT: mount, GIT_CEILING_DIRECTORIES: root },
	});
	expect(result.rc, decode.decode(result.stderr)).toBe(0);
	return JSON.parse(decode.decode(result.stdout)) as ArchiveResult;
}

interface ControlMount { root: string; cleanup?: () => void }

function imageControlMount(): ControlMount | string {
	const hdiutil = "/usr/bin/hdiutil";
	if (!existsSync(hdiutil)) return `${hdiutil} is unavailable`;
	// A recursive exit cleanup must never cross the mount. Detach before cleaning this owned tree.
	const fixture = ownedTmp("mountpoint-image", {
		root: mutableFixtureRoot(join(repo, "var", "agent-tmp")), autoCleanup: false,
	});
	const image = join(fixture.path, "control.dmg");
	const mount = join(fixture.path, "mnt");
	const parentDevice = statSync(fixture.path).dev;
	let removed = false;
	let handedOff = false;
	const hdi = (verb: string, ...args: string[]): string | undefined => {
		try {
			const result = runFixture([hdiutil, verb, ...args], { cwd: fixture.path });
			if (result.rc !== 0) return `hdiutil ${verb} rc=${result.rc}: ${JSON.stringify(decode.decode(result.stderr).trim())}`;
		} catch (error) {
			return `hdiutil ${verb}: ${error instanceof Error ? error.message : String(error)}`;
		}
	};
	const isAttached = () => {
		const entry = statSync(mount, { throwIfNoEntry: false });
		return entry !== undefined && entry.dev !== parentDevice;
	};
	const cleanup = () => {
		if (removed) return;
		if (isAttached()) {
			const detach = hdi("detach", mount);
			if (isAttached()) {
				const force = hdi("detach", "-force", mount);
				if (isAttached()) throw new Error(`cannot detach owned fixture ${mount}: ${force ?? detach ?? "still mounted"}`);
			}
		}
		fixture.cleanup();
		removed = true;
	};

	try {
		mkdirSync(mount);
		const reason = hdi("create", "-size", "2m", "-fs", "APFS", "-volname", "ompkit-mountpoint-ctl", image)
			?? hdi("attach", "-nobrowse", "-noverify", "-mountpoint", mount, image);
		if (reason !== undefined) return reason;
		const stat = runFixture(["/usr/bin/stat", "-f", "%d", mount, fixture.path], { cwd: fixture.path });
		const [device, parent] = decode.decode(stat.stdout).trim().split("\n");
		if (stat.rc !== 0 || !device || !parent || device === parent || !isAttached())
			return `image device not distinct (${device ?? "?"} vs ${parent ?? "?"}): ${JSON.stringify(decode.decode(stat.stderr).trim())}`;
		accessSync(mount, constants.W_OK | constants.X_OK);
		handedOff = true;
		return { root: mount, cleanup };
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	} finally {
		if (!handedOff) cleanup();
	}
}

function controlMount(): ControlMount | string {
	const image = process.platform === "darwin" ? imageControlMount() : "disk-image control requires macOS";
	if (typeof image !== "string") return image;
	// Only the runner's own TMPDIR may be used as the fallback; never search host volumes.
	try {
		const root = realpathSync(ownedTmpRoot());
		if (root !== dirname(root) && statSync(root).dev !== statSync(dirname(root)).dev) {
			accessSync(root, constants.W_OK | constants.X_OK);
			return { root };
		}
	} catch (error) {
		return `${image}; TMPDIR probe failed: ${error instanceof Error ? error.message : String(error)}`;
	}
	return `${image}; no writable volume mount at test runner TMPDIR`;
}

const control = controlMount();
if (typeof control !== "string" && control.cleanup !== undefined) {
	const cleanup = control.cleanup;
	// A filter may omit the control test after the image has been prepared.
	afterAll(cleanup);
	process.once("exit", () => {
		try { cleanup(); } catch (error) { console.error(error); }
	});
}

test.skipIf(typeof control === "string")(`control-mounted: ${typeof control === "string" ? control : "archive is written and verified inside the owned fixture"}`, () => {
	if (typeof control === "string") throw new Error(control);
	try {
		const fixture = ownedTmp("mountpoint-control", { root: control.root });
		try {
			const source = join(fixture.path, "source");
			mkdirSync(source);
			const git = (...args: string[]) => {
				const result = runFixture(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
					"-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], {
					cwd: source, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
						GIT_CEILING_DIRECTORIES: fixture.path },
				});
				expect(result.rc, decode.decode(result.stderr)).toBe(0);
				return decode.decode(result.stdout).trim();
			};
			git("init", "-q");
			writeFileSync(join(source, "a.txt"), "one\n");
			git("add", "a.txt");
			git("commit", "-qm", "seed");
			const dest = join(fixture.path, "archive");
			const archived = writeArchive(fixture.path, control.root, dest, git("rev-parse", "HEAD"));
			expect(archived.verified, archived.reason).toBe(true);
			expect(readFileSync(join(dest, "checkout.patch"), "utf8")).toBe(patch);
		} finally {
			fixture.cleanup();
		}
	} finally {
		control.cleanup?.();
	}
}, fixtureDeadlineS(40) * 1000);

for (const shape of ["existing-directory", "missing-path"] as const) {
	test(`planted-unmounted-${shape}: archive refusal leaves the writer's destination untouched`, () => {
		const root = mutableFixtureRoot(join(repo, "var", "agent-tmp"));
		const fixture = ownedTmp("mountpoint-plain", { root });
		try {
			const mount = join(fixture.path, "unmounted-volume");
			if (shape === "existing-directory") mkdirSync(mount);
			const before = readdirSync(fixture.path);
			const dest = join(mount, "archive");
			const archived = writeArchive(fixture.path, mount, dest, "HEAD");
			expect(existsSync(dest), "archive writer must not create the destination").toBe(false);
			expect(archived.reason).toContain(`REFUSED: ${mount}: not a mountpoint`);
			expect(archived.reason).toContain("writes could land on the containing filesystem");
			expect(archived.verified).toBe(false);
			expect(readdirSync(fixture.path)).toEqual(before);
			if (shape === "existing-directory") expect(readdirSync(mount)).toEqual([]);
			else expect(existsSync(mount)).toBe(false);
		} finally {
			fixture.cleanup();
		}
	}, fixtureDeadlineS(15) * 1000);
}

function retainLedgers(root: string, state: string, mount?: string): LedgerRetentionReport {
	// Select the original retention module when plant-parent replays this fixture.
	const module = process.env.LEDGER_RETAIN_MODULE ?? join(repo, "src", "ledger-retain.ts");
	const result = runFixture([process.execPath, "--no-env-file", "-e", `
		const [module, state] = process.argv.slice(1);
		const { retainStateLedgers } = await import(module);
		console.log(JSON.stringify(await retainStateLedgers(state, {
			maxBytes: 1, keepRows: 1, nowMs: 10_000, maxAgeMs: 2_000, timestamp: "19700101T000010Z",
		})));
	`, module, state], { cwd: root, env: { ...process.env, OMP_KIT_ARCHIVE_MOUNT: mount } });
	expect(result.rc, decode.decode(result.stderr)).toBe(0);
	return JSON.parse(decode.decode(result.stdout)) as LedgerRetentionReport;
}

const ledgerRows = '{"row":1}\n{"row":2}\n';

test("planted-ledger-archive: preserve both ledger and receipt on an unmounted archive root", () => {
	const root = mutableFixtureRoot(join(repo, "var", "agent-tmp"));
	const fixture = ownedTmp("mountpoint-ledger", { root });
	try {
		const state = join(fixture.path, "unmounted-volume");
		mkdirSync(state, { mode: 0o700 });
		const ledger = join(state, "gate-events.jsonl");
		const receipt = join(state, "claude-save-archive-fixture.json");
		writeFileSync(ledger, ledgerRows);
		writeFileSync(receipt, "{}\n");
		utimesSync(ledger, 1, 1);
		utimesSync(receipt, 1, 1);
		const report = retainLedgers(fixture.path, state, state);
		expect(existsSync(receipt), "refused archival must keep the original receipt").toBe(true);
		expect(readFileSync(ledger, "utf8"), "refused rotation must preserve archived rows in the live ledger").toBe(ledgerRows);
		expect(readFileSync(receipt, "utf8")).toBe("{}\n");
		expect(readdirSync(state).sort()).toEqual(["claude-save-archive-fixture.json", "gate-events.jsonl"]);
		expect(report.errors.join("\n")).toContain(`REFUSED: ${state}: not a mountpoint`);
		expect(report.rotated).toEqual([]);
		expect(report.receiptsArchived).toEqual([]);

		const missing = join(fixture.path, "missing-volume");
		const scratchRoot = join(fixture.path, "scratch");
		mkdirSync(scratchRoot);
		const cli = runFixture([process.execPath, "--no-env-file", join(repo, "src", "cli.ts"), "scratch", "apply", "--apply", "--yes", "--json"], {
			cwd: fixture.path,
			env: { ...process.env, HOME: fixture.path, TMPDIR: scratchRoot, XDG_STATE_HOME: missing,
				XDG_CONFIG_HOME: join(fixture.path, "config"), OMP_KIT_ARCHIVE_MOUNT: missing,
				OMP_KIT_SCRATCH_ROOTS: scratchRoot, OMP_KIT_OMP_SRC_FETCH: "0",
				OMP_KIT_FLEET_WATCH_CONFIG: join(fixture.path, "absent.json") },
		});
		expect(existsSync(missing), "manual scratch apply must not create state or locks on the containing filesystem").toBe(false);
		expect(cli.rc).toBe(2);
		expect(JSON.parse(decode.decode(cli.stdout)).errors).toEqual([expect.objectContaining({
			code: "ARCHIVE_MOUNT_REFUSED", message: expect.stringContaining(missing),
		})]);
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test("planted-archive-file-symlink: checkout writers and orphan reuse refuse symlinked payloads", () => {
	const root = mutableFixtureRoot(join(repo, "var", "agent-tmp"));
	const fixture = ownedTmp("mountpoint-file-link", { root });
	try {
		const protectedFile = join(fixture.path, "protected");
		writeFileSync(protectedFile, "untouched\n");
		for (const name of ["checkout.patch", "manifest.json"]) {
			const dest = join(fixture.path, name);
			mkdirSync(dest);
			const link = join(dest, name);
			symlinkSync(protectedFile, link);
			const archived = writeArchive(fixture.path, undefined, dest, "HEAD");
			expect(readFileSync(protectedFile, "utf8"), `${name} must not overwrite the symlink target`).toBe("untouched\n");
			expect(archived.verified).toBe(false);
			expect(archived.reason).toContain(`refusing archive symlink ${link}`);
			expect(readdirSync(dest)).toEqual([name]);
		}

		const state = join(fixture.path, "state");
		mkdirSync(state, { mode: 0o700 });
		const ledger = join(state, "gate-events.jsonl");
		writeFileSync(ledger, ledgerRows);
		utimesSync(ledger, 1, 1);
		const orphan = join(fixture.path, "outside-state.gz");
		const compressed = gzipSync('{"row":1}\n');
		writeFileSync(orphan, compressed);
		const archivePath = join(state, "gate-events.jsonl.19700101T000010Z.gz");
		symlinkSync(orphan, archivePath);
		const retained = retainLedgers(fixture.path, state);
		expect(readFileSync(ledger, "utf8"), "a symlinked orphan cannot authorize live ledger truncation").toBe(ledgerRows);
		expect(readFileSync(orphan)).toEqual(compressed);
		expect(retained.errors.join("\n")).toContain(`refusing archive symlink ${archivePath}`);
		expect(retained.rotated).toEqual([]);
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

function probeArchiveVolume(root: string, dest: string, expectedMount?: string): string | null {
	// plant-parent may supply the old guard; the probe never tries a write even if that guard permits it.
	const result = runFixture([process.execPath, "--no-env-file", "-e", `
		const { requireArchiveVolume } = await import(process.argv[1]);
		try { requireArchiveVolume(process.argv[2]); console.log("null"); }
		catch (error) { console.log(JSON.stringify(error.message)); }
	`, process.env.MOUNTPOINT_GUARD_MODULE ?? join(repo, "src", "kitlib", "mountpoint.ts"), dest], {
		cwd: root, env: { ...process.env, OMP_KIT_ARCHIVE_MOUNT: expectedMount },
	});
	expect(result.rc, decode.decode(result.stderr)).toBe(0);
	return JSON.parse(decode.decode(result.stdout)) as string | null;
}

test.skipIf(!existsSync("/dev") || statSync("/dev").dev === statSync("/").dev)("configured archive mount refuses a symlink leading to another device (requires separate /dev)", () => {
	const root = mutableFixtureRoot(join(repo, "var", "agent-tmp"));
	const fixture = ownedTmp("mountpoint-alias", { root });
	try {
		const alias = join(fixture.path, "alias");
		symlinkSync("/dev", alias);
		// Probe only; do not try a write through the link, even against the old guard.
		expect(probeArchiveVolume(fixture.path, join(alias, "no-archive-payload"), "/")).toContain("resolves outside");
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test.skipIf(process.platform !== "darwin")("macOS volume prefix is recognized regardless of case", () => {
	const root = mutableFixtureRoot(join(repo, "var", "agent-tmp"));
	const fixture = ownedTmp("mountpoint-case", { root });
	try {
		const dest = `/vOlUmEs/not-a-mounted-fixture-volume-${process.pid}/archive`;
		expect(probeArchiveVolume(fixture.path, dest)).toContain("not a mountpoint");
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

test.skipIf(process.platform !== "linux" || !existsSync("/proc/self"))("procfs is not archival storage", () => {
	expect(() => requireMountpoint("/proc")).toThrow("procfs is not an archive volume");
});
