import { afterAll, expect, test } from "bun:test";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { configure, fixture, invoke } from "./heavy-fixtures.ts";

afterAll(cleanupAllOwnedTmp);

test.concurrent("RELEASELANE1: a due cut on the release lane admits under the planted killer load", async () => {
	// ompkit-1i33x: autocut started 0.2.209 twice with a main-role PASS on the tree and both cuts died in the
	// preflight probe: `deferred: LOAD1 98.26 exceeds 80.00 (32 cores x 2.5) (--no-wait)` and `LOAD1 155.30 ...`.
	// Admission is load-independent since ompkit-x9msas.40 (ordinary work admits at any load, pinned by
	// RELPRIORITY1), so the release lane must admit at those exact killer loads; release-local.sh probes with
	// `--lane release` and tolerates a LOAD1 deferral from an older installed binary, while any other refusal
	// still stops the cut.
	const root = fixture();
	configure(root, { slots: 1 });
	for (const load1 of ["98.26", "155.30"]) {
		const release = await invoke(root, ["heavy", "--lane", "release", "--no-wait", "--label", "release-preflight", "--", "printf", "admitted"], { OMP_KIT_HEAVY_FAKE_LOAD1: load1 });
		expect(release.code, release.stderr).toBe(0);
		expect(release.stdout).toBe("admitted");
	}
}, fixtureDeadlineS(30) * 1000);
