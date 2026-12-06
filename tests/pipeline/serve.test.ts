/** Serve: code dispatcher picks admissible beads, respects the cap, lists needs_spec, posts only for BLOCKED. */
import { expect, test } from "bun:test";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness } from "./harness.ts";

test("serve once runs admissible beads, lists needs_spec, posts nothing on success", async () => {
	const h = await makeHarness();
	h.mkBead("kit-s1", { paths: null });
	h.mkBead("kit-s2", { boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0"] });
	h.setReady(["kit-s1", "kit-s2"]);
	const out = await h.run("serve", {
		"--repo": h.repo,
		"--result-dir": h.resultDir,
		"--board-channel": "testchan",
		"--once": true,
		"--max-concurrent": "1",
	});
	expect(out.code).toBe(0);
	const data = out.data;
	expect(data["source"]).toBe("br ready");
	const beads = data["beads"] as { bead: string; state: string }[];
	expect(beads.map((b) => b.bead)).toEqual(["kit-s1"]);
	expect(beads[0]?.state).toBe("CLOSED");
	const needs = data["needs_spec"] as { bead: string; reason: string }[];
	expect(needs.length).toBe(1);
	expect(needs[0]?.bead).toBe("kit-s2");
	// Serve itself spawns only the spend probe: every other omp call carries a role agent label.
	for (const line of h.calls("omp")) expect(line).toMatch(/--agent-name TestSeat-(builder|reviewer|verifier)|^omp usage --json --provider /);
	// Success needs no reader: no Board posts.
	expect(h.calls("vb").length).toBe(0);
}, fixtureDeadlineS(180) * 1000);

test("serve posts to the Board only for a BLOCKED fixture", async () => {
	const h = await makeHarness();
	h.mkBead("kit-s3");
	h.setReady(["kit-s3"]);
	const tick = (): Promise<{ code: number; data: Record<string, unknown> }> => h.run("serve", {
		"--repo": h.repo,
		"--result-dir": h.resultDir,
		"--board-channel": "testchan",
		"--once": true,
	}, { KIT_LAND_RC: "1", KIT_LAND_TEXT: "RED MAIN andon: main-role FAIL", PIPELINE_DEFER_MAX_TICKS: "1" });
	// A red main is a wait first: listed as deferred, nothing posted.
	const waiting = await tick();
	expect(waiting.code).toBe(0);
	expect((waiting.data["beads"] as { state: string }[])[0]?.state).toBe("DEFERRED:land-red-main");
	expect((waiting.data["deferred"] as { bead: string; code: string }[]).map((row) => `${row.bead}:${row.code}`)).toEqual(["kit-s3:land-red-main"]);
	expect(h.calls("vb").length).toBe(0);
	// Past the tick limit it is BLOCKED and posts once.
	const out = await tick();
	expect(out.code).toBe(0);
	const beads = out.data["beads"] as { bead: string; state: string }[];
	expect(beads[0]?.state).toBe("BLOCKED:land-red-main");
	const posts = h.calls("vb");
	expect(posts.length).toBe(1);
	expect(posts[0]).toMatch(/TestLead/);
	expect(posts[0]).toMatch(/kit-s3/);
}, fixtureDeadlineS(180) * 1000);
