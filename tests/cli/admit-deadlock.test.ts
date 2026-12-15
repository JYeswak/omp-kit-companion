// ADMITDEADLOCK1 (ompkit-dtykh): below the disk floor the gate refused even the fixes that free space.
//
// Three routes, and each one is asserted here rather than described: a storage-labelled change that touches
// only reclaim paths is admitted for its own export bytes; a change outside that list keeps the refusal and is
// told which routes would be accepted; above the floor nothing changes at all.

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const DEADLINE_MS = fixtureDeadlineS(120) * 1_000;

/** Call the shipped decision with a JSON payload on stdin-free argv, as ac_phase.py does. */
function decision(labels: string[], changed: string[], exportBytes = 1_400_000_000) {
	const payload = JSON.stringify({ labels, changed, export_bytes: exportBytes });
	const result = runSync(["python3", "-I", "-B", "-c", `
import json, runpy, sys
mod = runpy.run_path("scripts/disk_admission.py")
print(json.dumps(mod["reclaim_decision"](*json.loads(sys.argv[1]).values())))
`, payload], { cwd: ROOT, deadline_s: fixtureDeadlineS(60) });
	return { rc: result.rc, out: new TextDecoder().decode(result.stdout).trim(),
		err: new TextDecoder().decode(result.stderr).trim() };
}

describe("ADMITDEADLOCK1", () => {
	test("reclaim-admit: a storage bead touching only reclaim paths is admitted for its own bytes", () => {
		const { rc, out, err } = decision(["storage"], ["scripts/writewatch.py", "src/heavy.ts"], 1_400_000_000);
		expect(err).toBe("");
		expect(rc).toBe(0);
		const doc = JSON.parse(out);
		expect(doc.admitted).toBe(true);
		expect(doc.route).toBe("reclaim");
		expect(doc.bytes).toBe(1_400_000_000);
		expect(doc.line).toContain("reclaim admission");
	}, DEADLINE_MS);

	test("reclaim-admit: a storage bead that also touches outside the list is still refused, and names the path", () => {
		const { out } = decision(["storage"], ["scripts/writewatch.py", "src/land.ts"]);
		const doc = JSON.parse(out);
		expect(doc.admitted).toBe(false);
		expect(doc.outside).toEqual(["src/land.ts"]);
		expect(doc.line).toContain("outside the reclaim list");
	}, DEADLINE_MS);

	test("remote-route: a non-storage change below the floor is refused with both accepted routes named", () => {
		const { out } = decision([], ["src/land.ts"]);
		const doc = JSON.parse(out);
		expect(doc.admitted).toBe(false);
		expect(doc.line).toContain("DISK_ADMISSION_REFUSED");
		expect(doc.line).toContain("storage");
		// The remote suite is not an escape: it packs a local archive through this same rule.
		expect(doc.line).toContain("NOT an escape");
		expect(doc.line).toContain("full-suite-remote.py");
		expect(doc.line).toContain("OMP_KIT_DISK_FLOOR_PCT");
	}, DEADLINE_MS);

	test("above-floor: nothing in the decision can admit a change the floor already admits", () => {
		// The decision is only consulted on a refusal, so an admitted volume never reaches it. The control is
		// that a change with no storage label is never admitted by this path, whatever the byte figure.
		const { out } = decision([], ["scripts/writewatch.py"], 0);
		const doc = JSON.parse(out);
		expect(doc.admitted).toBe(false);
	}, DEADLINE_MS);

	test("the refusal line the gate prints is the one the decision returns", () => {
		const { out } = decision([], ["src/land.ts"]);
		const doc = JSON.parse(out);
		expect(doc.line.startsWith("DISK_ADMISSION_REFUSED:")).toBe(true);
	}, DEADLINE_MS);
});
