import { expect, test } from "bun:test";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

function writeArchive(root: string, mount: string, dest: string, sourceHead: string): ArchiveResult {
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

// Only the test runner's own TMPDIR may supply a writable mount. Never scan or write to host volumes.
function controlMount(): string | undefined {
	try {
		const root = realpathSync(ownedTmpRoot());
		if (root === dirname(root) || statSync(root).dev === statSync(dirname(root)).dev) return;
		accessSync(root, constants.W_OK | constants.X_OK);
		return root;
	} catch {
		return undefined;
	}
}

const mounted = controlMount();
const skipped = "no writable volume mount at test runner TMPDIR";
test.skipIf(!mounted)(`control-mounted: ${mounted ? "archive is written and verified inside the owned fixture" : skipped}`, () => {
	const fixture = ownedTmp("mountpoint-control", { root: mounted });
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
		const archived = writeArchive(fixture.path, mounted!, dest, git("rev-parse", "HEAD"));
		expect(archived.verified, archived.reason).toBe(true);
		expect(readFileSync(join(dest, "checkout.patch"), "utf8")).toBe(patch);
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);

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

test("planted-ledger-archive: preserve both ledger and receipt on an unmounted archive root", () => {
	const root = mutableFixtureRoot(join(repo, "var", "agent-tmp"));
	const fixture = ownedTmp("mountpoint-ledger", { root });
	try {
		const state = join(fixture.path, "unmounted-volume");
		mkdirSync(state);
		const ledger = join(state, "gate-events.jsonl");
		const receipt = join(state, "claude-save-archive-fixture.json");
		const rows = '{"row":1}\n{"row":2}\n';
		writeFileSync(ledger, rows);
		writeFileSync(receipt, "{}\n");
		utimesSync(ledger, 1, 1);
		utimesSync(receipt, 1, 1);
		// Select the original retention module when plant-parent replays this fixture.
		const module = process.env.LEDGER_RETAIN_MODULE ?? join(repo, "src", "ledger-retain.ts");
		const result = runFixture([process.execPath, "--no-env-file", "-e", `
			const [module, state] = process.argv.slice(1);
			const { retainStateLedgers } = await import(module);
			console.log(JSON.stringify(await retainStateLedgers(state, { maxBytes: 1, keepRows: 1, nowMs: 10_000, maxAgeMs: 2_000 })));
		`, module, state], { cwd: fixture.path, env: { ...process.env, OMP_KIT_ARCHIVE_MOUNT: state } });
		expect(result.rc, decode.decode(result.stderr)).toBe(0);
		const report = JSON.parse(decode.decode(result.stdout)) as LedgerRetentionReport;
		expect(existsSync(receipt), "refused archival must keep the original receipt").toBe(true);
		expect(readFileSync(ledger, "utf8"), "refused rotation must preserve archived rows in the live ledger").toBe(rows);
		expect(readFileSync(receipt, "utf8")).toBe("{}\n");
		expect(readdirSync(state).sort()).toEqual(["claude-save-archive-fixture.json", "gate-events.jsonl"]);
		expect(report.errors.join("\n")).toContain(`REFUSED: ${state}: not a mountpoint`);
		expect(report.rotated).toEqual([]);
		expect(report.receiptsArchived).toEqual([]);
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
