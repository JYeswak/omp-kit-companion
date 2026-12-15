import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { configure, entry, fixture, forgeHealthyStatfs, heavyEnv, invoke, seedJob, waitForFile, waitForLedgerState } from "./heavy-fixtures.ts";
import { hostPreflight } from "./release-local-fixture.ts";

const root = join(import.meta.dir, "..", "..");
afterAll(cleanupAllOwnedTmp);

async function heldRelease(wait: number) {
	const work = fixture();
	configure(work, { slots: 1 });
	const jobs = await seedJob(work, { id: "holder", state: "running" });
	const bin = join(work, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
	// A cut that exits admission reaches fetch. Nothing later (including signing) is reachable.
	writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh\nexec "${process.execPath}" --preload "${forgeHealthyStatfs}" "${entry}" "$@"\n`, { mode: 0o700 });
	const task = runFixtureAsync(["bash", hostPreflight(work), "--dry-run", "--version", "9.9.9"], {
		cwd: root,
		env: heavyEnv(work, { RELEASE_TEST_BIN: bin, TMPDIR: work, OMP_KIT_HEAVY_FAKE_LOAD1: "100", OMP_KIT_HEAVY_MAX_WAIT_S: String(wait) }),
		floor_s: 60,
		label: "release cutter priority and bounded wait",
	});
	try {
		if (wait > 0) await waitForLedgerState(work, "queued", 8_000);
	} finally {
		if (wait > 0) rmSync(join(jobs, "holder.json"));
		// Always drain the owned subprocess, including when the expected queue row never appears.
		await task;
	}
	const result = await task;
	return { rc: result.rc, timeout: result.timed_out, stderr: new TextDecoder().decode(result.stderr) };
}

test.skipIf(process.platform !== "darwin")("RELPRIORITY1 release cutter waits for capacity at load 100 and then reaches fetch", async () => {
	const result = await heldRelease(60);
	expect(result).toMatchObject({ rc: 4, timeout: false });
	expect(result.stderr).toContain("git fetch origin main failed");
}, fixtureDeadlineS(70) * 1_000);

test.skipIf(process.platform !== "darwin")("RELPRIORITY1 holds its sole slot through a cutter child and releases it on cancel", async () => {
	const work = fixture(), bin = join(work, "bin");
	configure(work, { slots: 1 });
	mkdirSync(bin);
	const fetched = join(work, "fetched"), nested = join(work, "nested"), canceled = join(work, "canceled"), release = join(work, "fixture-end");
	const candidate = join(bin, "omp-kit");
	writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
	writeFileSync(candidate, `#!/bin/sh\nexec "${process.execPath}" --preload "${forgeHealthyStatfs}" "${entry}" "$@"\n`, { mode: 0o700 });
	// Pause transport after a real nested heavy child attempts to borrow its cutter parent's slot.
	writeFileSync(join(bin, "git"), `#!/bin/sh
[ "$3" = fetch ] || exit 1
trap ': > "${canceled}"; exit 143' TERM
"${candidate}" heavy --disk-observer statfs --no-wait -- /usr/bin/touch "${nested}"
: > "${fetched}"
while [ ! -e "${release}" ]; do sleep 0.1; done
exit 1
`, { mode: 0o700 });
	const child = Bun.spawn(["bash", hostPreflight(work), "--dry-run", "--version", "9.9.9"], {
		cwd: root, env: heavyEnv(work, { RELEASE_TEST_BIN: bin, TMPDIR: work, OMP_KIT_HEAVY_FAKE_LOAD1: "100", OMP_KIT_HEAVY_SLOT: "" }),
		stdin: "ignore", stdout: "ignore", stderr: "inherit",
	});
	try {
		await waitForFile(fetched, 10_000);
		const competitor = await invoke(work, ["heavy", "--no-wait", "--", "/usr/bin/true"]);
		expect(competitor.code, competitor.stderr).toBe(75);
		expect(competitor.stderr).toContain("heavy-work slot");
		await waitForFile(nested, 1_000);
		child.kill("SIGTERM");
		expect(await child.exited).toBe(143);
		await waitForFile(canceled, 3_000);
		await waitForLedgerState(work, "empty", 3_000);
		const after = await invoke(work, ["heavy", "--no-wait", "--", "/usr/bin/true"]);
		expect(after.code, after.stderr).toBe(0);
	} finally {
		writeFileSync(release, "");
		child.kill("SIGTERM");
		await child.exited;
	}
}, fixtureDeadlineS(30) * 1_000);

test.skipIf(process.platform !== "darwin")("RELPRIORITY1 release cutter with zero wait refuses a held slot before fetch", async () => {
	const result = await heldRelease(0);
	expect(result).toMatchObject({ rc: 75, timeout: false });
	expect(result.stderr).toContain("RESOURCE_DEFERRED");
	expect(result.stderr).toContain("heavy-work slot");
	expect(result.stderr).not.toContain("git fetch origin main failed");
}, fixtureDeadlineS(30) * 1_000);
