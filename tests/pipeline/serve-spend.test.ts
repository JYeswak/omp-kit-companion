/** Spend pacing (J-2026-12-04-25): one usage read per tick gates how many beads start. */
import { expect, test } from "bun:test";
import { makeHarness } from "./harness.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

const FAR = 4102444800000;
const HOUR_MS = 3600 * 1000;

function usageJson(u: number, resetsAt: number): string {
	return JSON.stringify({
		generatedAt: 0,
		reports: [{ provider: "test-prov", limits: [{ window: { resetsAt }, amount: { usedFraction: u } }] }],
	});
}

function serveFlags(h: { repo: string; resultDir: string }): Record<string, string | true> {
	return {
		"--repo": h.repo,
		"--result-dir": h.resultDir,
		"--board-channel": "testchan",
		"--once": true,
		"--max-concurrent": "1",
	};
}

interface Spend {
	usedFraction: number | null;
	resetsAt: number | null;
	line: number;
	concurrency: number;
	reason: string;
}

test("spend 0.50 runs at full concurrency", async () => {
	const h = await makeHarness();
	h.mkBead("kit-p1");
	h.setReady(["kit-p1"]);
	const out = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: usageJson(0.5, FAR) });
	expect(out.code).toBe(0);
	const beads = out.data["beads"] as { bead: string; state: string }[];
	expect(beads.length).toBe(1);
	expect(beads[0]?.state).toBe("CLOSED");
	const spend = out.data["spend"] as Spend;
	expect(spend.usedFraction).toBe(0.5);
	expect(spend.line).toBe(0.9);
	expect(spend.concurrency).toBe(1);
	expect(spend.reason).toBe("under-line");
}, fixtureDeadlineS(180) * 1000);

test("spend 0.92 starts nothing when the reset is far", async () => {
	const h = await makeHarness();
	h.mkBead("kit-p2");
	h.setReady(["kit-p2"]);
	const out = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: usageJson(0.92, FAR) });
	expect(out.code).toBe(0);
	expect(out.data["beads"]).toEqual([]);
	const spend = out.data["spend"] as Spend;
	expect(spend.usedFraction).toBe(0.92);
	expect(spend.concurrency).toBe(0);
	expect(spend.reason).toBe("over-line");
}, fixtureDeadlineS(180) * 1000);

test("spend 0.92 within 24h of reset runs released with the line unmoved", async () => {
	const h = await makeHarness();
	h.mkBead("kit-p3");
	h.setReady(["kit-p3"]);
	const out = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: usageJson(0.92, Date.now() + 10 * HOUR_MS) });
	expect(out.code).toBe(0);
	const beads = out.data["beads"] as { bead: string; state: string }[];
	expect(beads.length).toBe(1);
	expect(beads[0]?.state).toBe("CLOSED");
	const spend = out.data["spend"] as Spend;
	expect(spend.line).toBe(0.9);
	expect(spend.concurrency).toBe(1);
	expect(spend.reason).toBe("released");
}, fixtureDeadlineS(180) * 1000);

test("spend 0.98 within 24h of reset still runs: release is no meter, not a ceiling", async () => {
	const h = await makeHarness();
	h.mkBead("kit-p4");
	h.setReady(["kit-p4"]);
	const out = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: usageJson(0.98, Date.now() + 10 * HOUR_MS) });
	expect(out.code).toBe(0);
	const beads = out.data["beads"] as { bead: string; state: string }[];
	expect(beads.length).toBe(1);
	expect(beads[0]?.state).toBe("CLOSED");
	const spend = out.data["spend"] as Spend;
	expect(spend.usedFraction).toBe(0.98);
	expect(spend.line).toBe(0.9);
	expect(spend.concurrency).toBe(1);
	expect(spend.reason).toBe("released");
}, fixtureDeadlineS(180) * 1000);

test("a past reset never releases: spend 0.92 with resetsAt behind starts nothing", async () => {
	const h = await makeHarness();
	h.mkBead("kit-p7");
	h.setReady(["kit-p7"]);
	const out = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: usageJson(0.92, Date.now() - HOUR_MS) });
	expect(out.code).toBe(0);
	expect(out.data["beads"]).toEqual([]);
	const spend = out.data["spend"] as Spend;
	expect(spend.usedFraction).toBe(0.92);
	expect(spend.concurrency).toBe(0);
	expect(spend.reason).toBe("over-line");
}, fixtureDeadlineS(180) * 1000);

test("a usage drop since the last tick resumes at full speed", async () => {
	const h = await makeHarness();
	h.mkBead("kit-p5");
	h.setReady(["kit-p5"]);
	const paused = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: usageJson(0.95, FAR) });
	expect(paused.code).toBe(0);
	expect(paused.data["beads"]).toEqual([]);
	const resumed = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: usageJson(0.05, FAR) });
	expect(resumed.code).toBe(0);
	const beads = resumed.data["beads"] as { bead: string; state: string }[];
	expect(beads.length).toBe(1);
	expect(beads[0]?.state).toBe("CLOSED");
	const spend = resumed.data["spend"] as Spend;
	expect(spend.reason).toBe("reset");
	expect(spend.concurrency).toBe(1);
}, fixtureDeadlineS(180) * 1000);

test("unreadable usage starts nothing and records UNKNOWN", async () => {
	const h = await makeHarness();
	h.mkBead("kit-p6");
	h.setReady(["kit-p6"]);
	const out = await h.run("serve", serveFlags(h), { OMP_USAGE_JSON: "not json" });
	expect(out.code).toBe(0);
	expect(out.data["beads"]).toEqual([]);
	const spend = out.data["spend"] as Spend;
	expect(spend.usedFraction).toBeNull();
	expect(spend.concurrency).toBe(0);
	expect(spend.reason).toBe("UNKNOWN");
}, fixtureDeadlineS(180) * 1000);
