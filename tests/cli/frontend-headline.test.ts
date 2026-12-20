// HEADLINECHECK1 (ompkit-headlinecheck1-x0f32): the shipped Beyond the Prompt
// headline checker ported into the kit frontend gate as the `headline` check.
// scripts/plant-parent.sh sets HEADLINE_MODULE to the parent copy of headline.mjs.
// The original HEADLINECHECK1 parent has no module; the HEADLINEQUAD1 parent
// has the lazy regex and fails the timing assertion. Keep missing-module
// failures inside test assertions rather than failing during test loading.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const mod = await import(
  process.env.HEADLINE_MODULE ?? "../../skills/frontend-foundations/scripts/headline.mjs"
).catch(() => null);
import { checkFrontend } from "../../skills/frontend-foundations/scripts/check.mjs";

const REF = resolve(import.meta.dir, "../../skills/frontend-foundations/references/foundations.md");

const ANECDOTE = "The button looked ready. My iPad said otherwise.";
const INTERROGATIVE = "What makes a build ready to ship?";
const GOOD_JOURNEY = "The work got easy. The proof became the work.";
const GOOD_TECH = "Ready means someone else can check it.";

function headlineMod() {
  if (mod === null) throw new Error("headline module failed to load");
  return mod as {
    headlineOf: (html: string) => string;
    checkHeadline: (text: string) => string[];
    checkHeadlines: (buildAbs: string, doc: unknown) => string[];
  };
}

const beat = (n: number) => ({
  finding: `finding ${n}: the verified share rose from 3% to 75%`,
  evidence: `PLAN_btp.md field score, value ${n}`,
  turningPoint: `the owner said "story before pixels"`,
  cost: "two weeks of building the wrong hero",
  visual: "a stepper across July to December that changes the verified share",
});
function foundationsDoc(headlinePage: string, extra: Record<string, unknown> = {}) {
  const foundations: Record<string, unknown> = {};
  for (let n = 0; n <= 29; n++) {
    foundations[`F${n}`] = {
      choice: "default",
      verifier: { argv: [process.execPath, "-e", "process.exit(0)"], timeoutMs: Math.ceil(fixtureDeadlineS(10) * 1000) },
    };
  }
  return {
    buildDir: "dist",
    questionsNotAsked: [{ question: "What would the owner ask that F0-F29 do not?", answer: "not relevant: headline fixture" }],
    story: {
      thesis: "Who checked the work went from a guess to 75% of changes.",
      beats: [beat(1), beat(2), beat(3)],
    },
    foundations,
    ...extra,
  };
}

async function runGate(headlinePage: string, extra: Record<string, unknown> = {}): Promise<{ status: number; err: string; out: string }> {
  const dir = ownedTmp("frontend-headline").path;
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "dist", "index.html"), `<!doctype html><title>gate</title><main><h1>${headlinePage}</h1></main>`);
  writeFileSync(join(dir, "frontend.foundations.json"), JSON.stringify(foundationsDoc(headlinePage, extra)));
  const out: string[] = [];
  const err: string[] = [];
  const run = async () => ({ rc: 0, stdout: new Uint8Array(), stderr: new Uint8Array(), timed_out: false, truncated: false, killed: false });
  const flags = new Map<string, string>([["--in", "frontend.foundations.json"], ["--foundations", REF]]);
  const status = await checkFrontend(flags, { cwd: dir, reference: REF, run, out: (t: string) => out.push(t), err: (t: string) => err.push(t) });
  return { status, err: err.join("\n"), out: out.join("\n") };
}

test(
  "HEADLINECHECK1 rejected",
  () => {
    const { checkHeadline } = headlineMod();
    expect(checkHeadline(ANECDOTE).some((w) => w.includes("device"))).toBe(true);
    expect(checkHeadline(INTERROGATIVE).some((w) => w.includes("question"))).toBe(true);
    expect(checkHeadline(GOOD_JOURNEY)).toEqual([]);
    expect(checkHeadline(GOOD_TECH)).toEqual([]);
  },
  fixtureDeadlineS(30) * 1000
);

test(
  "HEADLINECHECK1 boundaries",
  () => {
    const { checkHeadline, headlineOf } = headlineMod();
    // Two <h1> elements are refused, naming the count.
    expect(() => headlineOf(`<h1>${ANECDOTE}</h1><h1>second</h1>`)).toThrow("2 <h1>");
    // A one-word label is refused on length.
    expect(checkHeadline("Ready.").some((w) => w.includes("length"))).toBe(true);
    // The over-long line is refused on length (62 chars doubled to 124).
    const overlong = "Making it was easy and proving it was ready took the year. ".repeat(2);
    expect(overlong.length).toBeGreaterThan(110);
    expect(checkHeadline(overlong).some((w) => w.includes("length"))).toBe(true);
    // A weak verb alone is refused on the verb of consequence.
    expect(checkHeadline("The build seemed fine").some((w) => w.includes("verb of consequence"))).toBe(true);
    // A device or vendor name is refused even beside strong verbs and a turn.
    expect(
      checkHeadline("Chrome shipped the proof and earned the launch").some((w) => w.includes("device or vendor"))
    ).toBe(true);
    // The turn rule carries weight: without a clause break or colon this is a
    // single phrase even though every other predicate passes.
    expect(checkHeadline("The proof shipped the work earned it").some((w) => w.includes("single phrase"))).toBe(true);
    // WEAK_ONLY is reachable only here: built and made are in VERB, and both
    // are filtered, so no verb of consequence remains.
    expect(checkHeadline("The team built it and made it").some((w) => w.includes("verb of consequence"))).toBe(true);
    // Timed near miss, ported from selftest_headline.py: 200 KB of <h1 with no
    // closing tag must return inside the 1 s budget; headroom is budget minus
    // the measured elapsed time.
    const NEAR_MISS_BUDGET_MS = 1000;
    const near = "<h1" + " a".repeat(100_000) + ">" + "<h1" + " b".repeat(100_000);
    const started = performance.now();
    expect(() => headlineOf(near)).toThrow("0 <h1>");
    const elapsedMs = performance.now() - started;
    const headroomMs = NEAR_MISS_BUDGET_MS - elapsedMs;
    expect(headroomMs).toBeGreaterThan(0);
  },
  fixtureDeadlineS(30) * 1000
);

function assertQuadraticBudget() {
  expect(mod).not.toBeNull();
  const { checkHeadline, headlineOf } = headlineMod();
  const pages = ["<h1>".repeat(40_000), "<h1".repeat(60_000)];
  const timings = pages.map((html) => {
    const started = performance.now();
    expect(() => headlineOf(html)).toThrow("0 <h1>");
    return performance.now() - started;
  });
  // Measure both shapes before asserting so a regression reports both costs.
  expect(Math.max(...timings), `160 KB and 180 KB scans (ms): ${timings.map((ms) => ms.toFixed(2)).join(", ")}`)
    .toBeLessThan(250);

  const html = '<!-- İ --><H1 id="hero">\nReady means someone <em>else</em> can check it.&#32;</H1>';
  const headline = headlineOf(html);
  expect(headline).toBe(GOOD_TECH);
  expect(checkHeadline(headline)).toEqual([]);
  expect(checkHeadline(INTERROGATIVE)).toEqual([
    "is a question; state the claim the page proves",
    "is a single phrase; a headline needs a turn (two clauses or a colon)",
  ]);
}

test("HEADLINECHECK1 quadratic control", assertQuadraticBudget, fixtureDeadlineS(60) * 1000);
test("HEADLINECHECK1 quadratic planted", assertQuadraticBudget, fixtureDeadlineS(60) * 1000);

test(
  "HEADLINECHECK1 gate",
  async () => {
    const interrogative = await runGate(INTERROGATIVE);
    expect(interrogative.status).toBe(1);
    expect(interrogative.err).toContain("headline: index.html:");
    expect(interrogative.err).toContain("is a question");
    const replacement = await runGate(GOOD_TECH);
    expect(replacement.status).toBe(0);
    const noReason = await runGate(INTERROGATIVE, { headline: { exempt: [{ page: "index.html" }] } });
    expect(noReason.status).toBe(1);
    expect(noReason.err).toContain("headline: index.html:");
    expect(noReason.err).toContain("exempt without a reason");
    const reasoned = await runGate(INTERROGATIVE, {
      headline: { exempt: [{ page: "index.html", reason: "archive mirror of the 2026 page, not a story page" }] },
    });
    expect(reasoned.status).toBe(0);
  },
  fixtureDeadlineS(60) * 1000
);

test(
  "HEADLINECHECK1 planted",
  () => {
    // At the parent headline.mjs does not exist, so mod is null and the
    // rejected interrogative is not refused: this assertion reddens there.
    expect(((mod as { checkHeadline?: (t: string) => string[] } | null)?.checkHeadline?.(INTERROGATIVE) ?? []).length > 0).toBe(true);
  },
  fixtureDeadlineS(30) * 1000
);
