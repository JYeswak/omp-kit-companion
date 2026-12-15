import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { configure, entry, fixture, forgeHealthyStatfs, heavyEnv, seedJob, waitForLedgerState } from "./heavy-fixtures.ts";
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

test.skipIf(process.platform !== "darwin")("RELPRIORITY1 release cutter with zero wait refuses a held slot before fetch", async () => {
	const result = await heldRelease(0);
	expect(result).toMatchObject({ rc: 4, timeout: false });
	expect(result.stderr).toContain("release heavy admission could not start within 0s");
	expect(result.stderr).toContain("heavy-work slot");
	expect(result.stderr).not.toContain("git fetch origin main failed");
}, fixtureDeadlineS(30) * 1_000);
