// DCGNEXT1: a denial names the house's next step for its rule (policy/dcg-next.json).
import { expect, test } from "bun:test";
import policy from "../policy/dcg-next.json";
import { classifyMineResult } from "../src/mine-cause.ts";
import type * as Bridge from "./dcg-tool-bridge.ts";

// The module under test is chosen at run time so the planted box can load the parent's copy
// (scripts/plant-parent.sh sets DCG_BRIDGE_MODULE to it); a static import would always test this tree.
const bridge: typeof Bridge = await import(process.env.DCG_BRIDGE_MODULE ?? "./dcg-tool-bridge.ts");

const APPROVAL_WORDS = /allow[\s_-]*once|allow[\s_-]*list|\bbypass\b|DCG[_\s]*BYPASS/i;
const DYNAMIC = "core.filesystem:redirect-truncate-dynamic-path";

function deny(frame: Record<string, unknown>): string {
  const decision = bridge.evaluateDcgResult({ exitCode: 1, stderr: "", timedOut: false, stdout: JSON.stringify({ index: 0, decision: "deny", ...frame }) + "\n" });
  if (decision.kind !== "block") throw new Error("a deny was allowed");
  return decision.reason;
}

test("DCGNEXT1 a denial of a rule with a house next step prints it on the second line", () => {
  const reason = deny({
    rule_id: DYNAMIC, reason: "shell redirect to a dynamic or escaped path may truncate a sensitive file",
    explanation: "Use a literal `/tmp/<subdir>/scratch` path for disposable output.",
  });
  const lines = reason.split("\n");
  expect(lines[0]).toBe(`dcg denied the bash tool call (${DYNAMIC})`);
  expect(lines[1]).toBe(`Next: ${policy.next[DYNAMIC]}`);
  expect(lines[1]).toContain("literal path");
  expect(lines[2]).toBe("Reason:");
  expect(reason.length).toBeLessThanOrEqual(1200);
  // The first line still groups under the rule in the kit's own miner.
  expect(classifyMineResult({ tool: "bash", result: { isError: true, content: reason } })?.class_id)
    .toBe("guard-friction:core.filesystem-redirect-truncate-dynamic-path");
  // With no text from dcg at all (its explanation failed) the next step is still there.
  expect(deny({ rule_id: DYNAMIC })).toBe(`dcg denied the bash tool call (${DYNAMIC})\nNext: ${policy.next[DYNAMIC]}`);
});

test("DCGNEXT1 planted: a rule without an entry gets no Next line and keeps today's text", () => {
  expect(deny({ rule_id: "fixture", reason: "A policy reason" })).toBe("dcg denied the bash tool call (fixture)\nReason:\nA policy reason");
  // A frame that is not an authoritative deny (wrong index) gets the bare first line, entry or not.
  const foreign = bridge.evaluateDcgResult({ exitCode: 1, stderr: "", timedOut: false, stdout: JSON.stringify({ index: 1, decision: "deny", rule_id: DYNAMIC }) + "\n" });
  expect(foreign).toEqual({ kind: "block", reason: `dcg denied the bash tool call (${DYNAMIC})` });
});

test("DCGNEXT1 planted: an entry with approval words, a bad rule id, a long or non-text value is dropped", () => {
  const table = bridge.houseNextTable({ next: {
    "rule:approval": "Run dcg allow-once 123456",
    "rule:mixed": "Write a literal path.\nDCG_BYPASS=1\nUse the write tool.",
    "bad id!": "Write a literal path.",
    "rule:long": "x".repeat(301),
    "rule:number": 5,
    "rule:code": "Approval code 654321 is not shown.",
  } });
  expect([...table.keys()].sort()).toEqual(["rule:code", "rule:mixed"]);
  expect(table.get("rule:mixed")).toBe("Write a literal path. Use the write tool.");
  expect(table.get("rule:code")).toBe("Approval code [redacted] is not shown.");
  for (const malformed of [undefined, null, 7, "text", [], { next: [] }, { next: "x" }]) expect(bridge.houseNextTable(malformed).size).toBe(0);
});

test("DCGNEXT1 the shipped table is plain and every entry is printed as written", () => {
  const entries = Object.entries(policy.next);
  expect(entries.length).toBeGreaterThan(0);
  expect(bridge.houseNextTable(policy).size).toBe(entries.length);
  for (const [rule, sentence] of entries) {
    expect(rule).toMatch(/^[A-Za-z0-9_.:+-]{1,128}$/u);
    expect(sentence.length).toBeLessThanOrEqual(300);
    expect(sentence).not.toContain("\n");
    expect(sentence).not.toMatch(APPROVAL_WORDS);
    expect(deny({ rule_id: rule }).split("\n")[1]).toBe(`Next: ${sentence}`);
  }
});

// DCGINDET1 (ompkit-vhfow). It lives in this file because this file loads the bridge at run time: the
// bridge before 46b80e307f answers the same frame with "dcg denied the bash tool call", so
// scripts/plant-parent.sh can show this test failing there.
test("DCGINDET1 an unreached verdict is refused and says that it is not a denial", () => {
  const decision = bridge.evaluateDcgResult({ exitCode: 1, stderr: "", timedOut: false, stdout: JSON.stringify({ index: 0, decision: "indeterminate" }) + "\n" });
  if (decision.kind !== "block") throw new Error("an unreached verdict was allowed");
  const [first, advice] = decision.reason.split("\n");
  expect(first).toMatch(/^dcg reached no verdict on the bash tool call \(indeterminate: /);
  expect(advice).toContain("not a denial");
});
