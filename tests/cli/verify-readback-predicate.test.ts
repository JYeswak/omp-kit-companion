import { afterAll, beforeAll, expect, test } from "bun:test";
import { fakeBr, installFixtureIdentity, repo, restoreFixtureIdentity } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// The planted box swaps the parent's src/verify.ts in through VERIFY_MODULE (scripts/plant-parent.sh).
const { LIVE_READBACK_LABEL, expectedOf, judge, liveReadback } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts");

beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const ok = JSON.stringify({ success: true, data: { overall: "OK", members: ["a"] } });
const degraded = JSON.stringify({ success: true, data: { overall: "DEGRADED", missing: ["40-omp-kit-fresh-gate"] } });

test("READBACKPRED1 the expected clause keeps a dotted field path and a dotted version whole", () => {
	expect(expectedOf("`omp-kit doctor --scope hooks --json` -> data.overall OK")).toBe("data.overall OK");
	expect(expectedOf("`omp-kit --version` -> 0.2.167")).toBe("0.2.167");
	// A dot that ends a sentence still ends the clause.
	expect(expectedOf("`x` -> data.overall OK. Then read it back.")).toBe("data.overall OK");
	expect(expectedOf("`x` -> OK.")).toBe("OK");
});

test("READBACKPRED1 data.overall=OK passes; DEGRADED, a missing field and unrelated data fail", () => {
	expect(judge("data.overall OK", 0, ok).pass).toBe(true);
	expect(judge("data.overall = OK", 0, `doctor note\n${ok}`).pass).toBe(true);
	const bad = judge("data.overall OK", 0, degraded);
	expect(bad.pass).toBe(false);
	expect(bad.detail).toContain("DEGRADED");
	expect(judge("data.overall OK", 0, JSON.stringify({ success: true, data: { status: "OK" } })).pass).toBe(false);
	expect(judge("data.overall OK", 0, JSON.stringify({ data: { overall: "OKAY" } })).pass).toBe(false);
	expect(judge("data.overall OK", 0, JSON.stringify({ data: { overall: { nested: "OK" } } })).pass).toBe(false);
	// "OK" elsewhere in the envelope never satisfies the named field.
	expect(judge("data.overall OK", 0, JSON.stringify({ note: "data.overall OK is not claimed", data: { overall: "DEGRADED" } })).pass).toBe(false);
	// A failed command never passes a field predicate.
	expect(judge("data.overall OK", 1, ok).pass).toBe(false);
});

test("READBACKPRED1 an expected version 0.2.167 does not match output 0.2.171", () => {
	expect(judge("0.2.167", 0, "omp-kit 0.2.171\n").pass).toBe(false);
	expect(judge("0.2.167", 0, "omp-kit 0.2.167\n").pass).toBe(true);
});

test("READBACKPRED1 a long near-miss clause is judged in linear time", () => {
	const started = Date.now();
	const clause = `a${".b".repeat(20000)} x`;
	expect(judge(clause, 0, ok).pass).toBe(false);
	expect(expectedOf(`\`x\` -> ${clause}`)).toBe(clause);
	expect(Date.now() - started).toBeLessThan(2000);
});

const readbackBead = (acceptance: string) => ({ id: "kit-pred", status: "open", assignee: "ReadbackAuthor", updated_at: "2026-01-01T00:00:00Z",
	labels: [LIVE_READBACK_LABEL], acceptance_criteria: acceptance, dependencies: [{ id: "kit-source", dependency_type: "related" }] });
const sourceBead = { id: "kit-source", status: "closed", assignee: "Author", labels: [], acceptance_criteria: "" };
const acceptance = (script: string) => `- [ ] [a] [live] \`sh scripts/${script}\` -> data.overall OK`;

test("READBACKPRED1 liveReadback neither ticks nor closes a degraded doctor read; the OK control closes", async () => {
	const { dir } = await repo("readbackpred", { "doctor-degraded.sh": `#!/bin/sh\nprintf '%s\\n' '${degraded}'\n`, "doctor-ok.sh": `#!/bin/sh\nprintf '%s\\n' '${ok}'\n` });
	const bad = fakeBr(readbackBead(acceptance("doctor-degraded.sh")), { liveTracker: true, extraBeads: [sourceBead], comments: [] });
	const failed = await liveReadback({ bead: "kit-pred", repo: dir, trackerRepo: bad.trackerRepo, actor: "Peer", env: bad.env, lesson: "degraded fixture" });
	expect(failed.replays.map((r: { pass: boolean | null }) => r.pass), failed.log).toEqual([false]);
	expect(failed.code).not.toBe("CLOSED");
	expect(bad.state().status).not.toBe("closed");
	expect(bad.acts().some(act => act.includes("close"))).toBe(false);

	const good = fakeBr(readbackBead(acceptance("doctor-ok.sh")), { liveTracker: true, extraBeads: [sourceBead], comments: [] });
	const closed = await liveReadback({ bead: "kit-pred", repo: dir, trackerRepo: good.trackerRepo, actor: "Peer", env: good.env, lesson: "ok fixture" });
	expect(closed.code, closed.log).toBe("CLOSED");
	expect(closed.replays.map((r: { pass: boolean | null }) => r.pass)).toEqual([true]);
	expect(good.state().status).toBe("closed");
}, fixtureDeadlineS(60) * 1000);
