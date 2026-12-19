import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import type * as PlanningCloseModule from "../../src/planning-close.ts";

// Runtime-selected on purpose: scripts/plant-parent.sh points CLOSE_MODULE at the
// parent commit (absent: this module is new), so a static import would hide the
// regression. The type import above is erased and never loads the module.
const modPath = process.env.CLOSE_MODULE ?? "../../src/planning-close.ts";
let mod: typeof PlanningCloseModule;
try {
  mod = (await import(modPath)) as typeof PlanningCloseModule;
} catch (error) {
  expect(false, `planning close module missing at ${modPath}: parent has no verb`).toBe(true);
  throw error;
}

expect(typeof (mod as Record<string, unknown>).closeVerdict, "parent has no planning close verb").toBe("function");
expect(typeof (mod as Record<string, unknown>).runPlanningRoundClose, "parent has no planning close verb").toBe("function");
expect(typeof (mod as Record<string, unknown>).runPlanningRoundBeads, "parent has no planning close verb").toBe("function");

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");

/** A plan of `count` distinct lines, with `changed` of them replaced, giving `2*changed/count` diff ratio. */
function planText(count: number, changed: number, word: string): string {
  const lines: string[] = [];
  for (let index = 0; index < count; index += 1) {
    lines.push(index < changed ? `${word} line ${index}: rewritten during the round` : `stable line ${index}: untouched plan text`);
  }
  return `${lines.join("\n")}\n`;
}

function workDir(name: string): string {
  const dir = join(scratchRoot, `planning-close-${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function fiveLines(topic: string): string {
  return [
    `GOAL: keep ${topic} working`,
    "NATIVE: checked br list --json and bun --version",
    "EXISTING: planning-round.ts and bead-pipeline.ts",
    `DECISION: EXTEND planning-close because ${topic} needs the stop rule in code`,
    `BEST: a fresh reviewer would rewrite ${topic} in place`,
    "",
    "WHAT: rewrite the bead body while keeping the contract",
  ].join("\n");
}

test("control: one 30%-change round prints CONTINUE, not STOP", () => {
  const prior = planText(20, 0, "first");
  const next = planText(20, 3, "second");
  const change = mod.roundChange(prior, next);
  expect(change.ratio).toBeGreaterThan(0.25);
  expect(change.ratio).toBeLessThan(0.35);
  expect(change.quiet).toBe(false);
  const verdict = mod.closeVerdict([prior, next]);
  expect(verdict.verdict).toBe("CONTINUE");
  expect(verdict.quiet_rounds).toBe(0);
});

test("control: a single quiet round is CONTINUE; STOP needs exactly two consecutive quiet rounds", () => {
  const base = planText(100, 0, "base");
  const quietOne = planText(100, 1, "quiet-one");
  const quietTwo = planText(100, 2, "quiet-two");

  expect(mod.lineChangeRatio(base, quietOne)).toBeLessThan(mod.QUIET_CHANGE_RATIO);
  const afterOne = mod.closeVerdict([base, quietOne]);
  expect(afterOne.verdict).toBe("CONTINUE");
  expect(afterOne.quiet_rounds).toBe(1);

  const afterTwo = mod.closeVerdict([base, quietOne, quietTwo]);
  expect(afterTwo.verdict).toBe("STOP");
  expect(afterTwo.quiet_rounds).toBe(2);

  // A late noisy round resets the run, so convergence is never claimed early.
  const noisy = planText(100, 15, "noisy");
  expect(mod.closeVerdict([base, quietOne, quietTwo, noisy]).verdict).toBe("CONTINUE");
});

test("wording-only rounds count as quiet even when every line's words change", () => {
  const prior = ["- GOAL: keep the plan small", "- WHAT: rewrite the beads"].join("\n");
  const next = ["- GOAL: keep the plan tight", "- WHAT: polish the beads"].join("\n");
  expect(mod.lineChangeRatio(prior, next)).toBeGreaterThan(mod.QUIET_CHANGE_RATIO);
  expect(mod.isWordingOnlyChange(prior, next)).toBe(true);
  expect(mod.isWordingOnlyChange(prior, `${prior}\n- WHAT: extra line`)).toBe(false);
  expect(mod.closeVerdict([prior, next, prior.replace("small", "lean")]).verdict).toBe("STOP");
});

test("beadRows accepts the real br list object shape and an unwrapped array", () => {
  const rows = [
    { id: "demo.1", parent: "demo", description: "GOAL: x" },
    { id: "other.1", parent: "other", description: "" },
  ];
  expect(mod.beadRows({ issues: rows }).map((bead) => bead.id)).toEqual(["demo.1", "other.1"]);
  expect(mod.beadRows(rows).map((bead) => bead.id)).toEqual(["demo.1", "other.1"]);
  expect(mod.beadRows(null)).toEqual([]);
  expect(mod.beadRows({ issues: "not an array" })).toEqual([]);
});

test("runPlanningRoundClose reads the snapshots under --out and never stops on one round", () => {
  const dir = workDir("out");
  try {
    const base = planText(20, 0, "first");
    const thirty = planText(20, 3, "second");
    const quietOne = planText(100, 0, "base");
    const quietTwo = planText(100, 1, "quiet");
    const rows = [
      { round: 1, plan: base },
      { round: 2, plan: thirty },
    ];
    writeFileSync(join(dir, "rounds.jsonl"), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
    expect(mod.readRoundSnapshots(dir).map((snapshot) => snapshot.round)).toEqual([1, 2]);

    const thirtyResult = mod.runPlanningRoundClose({ outDir: dir, rounds: 2 });
    expect(thirtyResult.code).toBe(0);
    expect((thirtyResult.data as Record<string, unknown>)["verdict"]).toBe("CONTINUE");

    writeFileSync(join(dir, "rounds.jsonl"), [
      { round: 1, plan: quietOne },
      { round: 2, plan: quietTwo },
      { round: 3, plan: planText(100, 2, "quiet-two") },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
    // --close N counts comparisons: N=2 needs three snapshots, and two quiet comparisons are STOP.
    const stopResult = mod.runPlanningRoundClose({ outDir: dir, rounds: 2 });
    expect((stopResult.data as Record<string, unknown>)["verdict"]).toBe("STOP");
    expect((stopResult.data as Record<string, unknown>)["quiet_rounds"]).toBe(2);
    const shortWindow = mod.runPlanningRoundClose({ outDir: dir, rounds: 3 });
    expect((shortWindow.data as Record<string, unknown>)["verdict"]).toBe("CONTINUE");

    // A single quiet round never prints STOP: the run needs two in a row.
    const single = mod.runPlanningRoundClose({ outDir: dir, rounds: 2 }, { readSnapshots: () => [{ round: 1, plan: quietOne }, { round: 2, plan: quietTwo }] });
    expect((single.data as Record<string, unknown>)["verdict"]).toBe("CONTINUE");
    expect((single.data as Record<string, unknown>)["quiet_rounds"]).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runPlanningRoundClose refuses a round count below two and a missing out directory", () => {
  const dir = workDir("refuse");
  try {
    expect(mod.runPlanningRoundClose({ outDir: dir, rounds: 1 }).errors?.[0]?.code).toBe("INVALID_FLAG");
    expect(mod.runPlanningRoundClose({ outDir: join(dir, "absent"), rounds: 2 }).errors?.[0]?.code).toBe("ROUNDS_UNREADABLE");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("control: --beads EPIC polishes in place and leaves the bead count unchanged", async () => {
  const beads = [
    { id: "demo.1", parent: "demo", description: fiveLines("the first bead") },
    { id: "demo.2", parent: "demo", description: fiveLines("the second bead") },
  ];
  const updates: { id: string; text: string }[] = [];
  let rewrites = 0;
  const deps: PlanningCloseModule.PlanningBeadsDeps = {
    promptText: () => "POLISH PROMPT",
    listBeads: async () => beads,
    rewrite: async (bead) => {
      rewrites += 1;
      return bead.description.replace("keep", "hold");
    },
    updateBead: async (id, text) => {
      updates.push({ id, text });
    },
    recallCount: async () => beads.length,
  };
  const result = await mod.runPlanningRoundBeads({ epic: "demo" }, deps);
  expect(result.code).toBe(0);
  const data = result.data as Record<string, unknown>;
  expect(data["beads"]).toBe(2);
  expect(data["updated"]).toEqual(["demo.1", "demo.2"]);
  expect(rewrites).toBe(2);
  expect(updates.length).toBe(2);
  expect(updates.every((entry) => entry.text.includes("GOAL:"))).toBe(true);
});

test("control: a rewrite that drops one of the five lines is refused before any bead is written", async () => {
  const bead = { id: "demo.1", parent: "demo", description: fiveLines("the only bead") };
  const updates: string[] = [];
  const deps: PlanningCloseModule.PlanningBeadsDeps = {
    promptText: () => "POLISH PROMPT",
    listBeads: async () => [bead],
    rewrite: async (target) => target.description
      .split("\n")
      .filter((line) => !line.startsWith("DECISION:"))
      .join("\n"),
    updateBead: async (id) => {
      updates.push(id);
    },
    recallCount: async () => 1,
  };
  expect(mod.beadFiveLines(bead.description).missing).toEqual([]);
  expect(mod.droppedFiveLines(bead.description, "GOAL: x\nWHAT: y")).toEqual(["NATIVE", "EXISTING", "DECISION", "BEST"]);

  const result = await mod.runPlanningRoundBeads({ epic: "demo" }, deps);
  expect(result.code).toBe(2);
  expect(result.errors?.[0]?.code).toBe("FIVE_LINES_DROPPED");
  expect(updates).toEqual([]);
  const data = result.data as Record<string, unknown>;
  expect(data["beads"]).toBe(1);
  expect(data["updated"]).toEqual([]);
});

test("runPlanningRoundBeads only reads the epic's beads and refuses an epic with none", async () => {
  const result = await mod.runPlanningRoundBeads({ epic: "empty" }, { listBeads: async () => [], promptText: () => "p" });
  expect(result.code).toBe(3);
  expect(result.errors?.[0]?.code).toBe("EPIC_HAS_NO_BEADS");
});

test("the real producer shape works: metadata-only rows plus round_<n>.md snapshots", () => {
  const dir = workDir("producer");
  try {
    const rows = [
      { round: 1, lab: "anthropic", model: "m", fresh: true, findings: 7, plan_sha256_before: "a" },
      { round: 2, lab: "anthropic", model: "m", fresh: true, findings: 3, plan_sha256_before: "b" },
      { round: 3, lab: "anthropic", model: "m", fresh: true, findings: 1, plan_sha256_before: "c" },
    ];
    writeFileSync(join(dir, "rounds.jsonl"), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
    writeFileSync(join(dir, "round_1.md"), planText(100, 0, "base"), "utf8");
    writeFileSync(join(dir, "round_2.md"), planText(100, 1, "quiet"), "utf8");
    writeFileSync(join(dir, "round_3.md"), planText(100, 2, "quiet-two"), "utf8");
    expect(mod.readRoundSnapshots(dir).map((snapshot) => snapshot.round)).toEqual([1, 2, 3]);
    const result = mod.runPlanningRoundClose({ outDir: dir, rounds: 2 });
    expect((result.data as Record<string, unknown>)["verdict"]).toBe("STOP");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unverifiable post-write count is UNKNOWN, never OK or count unchanged", async () => {
  const bead = { id: "demo.1", parent: "demo", description: fiveLines("count check") };
  const result = await mod.runPlanningRoundBeads({ epic: "demo" }, {
    promptText: () => "POLISH",
    listBeads: async () => [bead],
    rewrite: async (target) => target.description.replace("keep", "hold"),
    updateBead: async () => {},
    recallCount: async () => {
      throw new Error("tracker read failed");
    },
  });
  expect(result.code).not.toBe(0);
  expect((result.data as Record<string, unknown>)["overall"]).toBe("UNKNOWN");
  expect(result.errors?.[0]?.code).toBe("COUNT_VERIFICATION_UNKNOWN");
});

test("the CLI accepts --beads EPIC without --out and only close demands --out", async () => {
  const dir = workDir("cli");
  try {
    const cli = resolve(repoRoot, "src", "cli.ts");
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, TMPDIR: dir, LC_ALL: "C", GIT_CEILING_DIRECTORIES: dir };
    const noOut = await runFixtureAsync(["bun", cli, "planning", "round", "--beads", "demo", "--json"], {
      cwd: dir, env, floor_s: 20, label: "planning-close-beads",
    });
    const output = new TextDecoder().decode(noOut.stdout) + new TextDecoder().decode(noOut.stderr);
    expect(output).not.toContain("--out requires");
    expect(output).toContain("TRACKER_READ_UNAVAILABLE");

    const closeNoOut = await runFixtureAsync(["bun", cli, "planning", "round", "--close", "2", "--json"], {
      cwd: dir, env, floor_s: 20, label: "planning-close-close",
    });
    const closeOutput = new TextDecoder().decode(closeNoOut.stdout) + new TextDecoder().decode(closeNoOut.stderr);
    expect(closeOutput).toContain("--close requires --out");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, fixtureDeadlineS(60) * 1000);

test("planning-close owns the CLI mode handler, flags and mode schemas so cli.ts and commands.ts stay at their line caps", () => {
  expect(typeof mod.planningRoundModesCommand).toBe("function");
  expect(typeof mod.writeRoundSnapshot).toBe("function");
  expect(mod.PLANNING_CLOSE_FLAGS.map((flag) => flag.name)).toEqual(["--close", "--beads"]);
  const modes: unknown = mod.planningRoundModesData;
  expect(typeof modes === "object" && modes !== null && "anyOf" in modes && Array.isArray(modes.anyOf)).toBe(true);

  const context = { cwd: repoRoot, kitRoot: repoRoot };
  expect(mod.planningRoundModesCommand({ flags: new Map() }, context)).toBeNull();
  const noOut = mod.planningRoundModesCommand({ flags: new Map([["--close", "2"]]) }, context);
  expect(noOut === null || noOut instanceof Promise).toBe(false);
  if (noOut === null || noOut instanceof Promise) throw new Error("expected a --close refusal");
  expect(noOut.errors?.[0]?.code).toBe("INVALID_FLAG");
  expect(noOut.errors?.[0]?.message).toContain("--out");

  const dir = workDir("snapshot");
  try {
    writeFileSync(join(dir, "PLAN.md"), "# Plan\n\nline\n", "utf8");
    mod.writeRoundSnapshot({ code: 0, data: { round: 2 }, verification: "PERFORMED" }, "PLAN.md", dir, dir);
    expect(readFileSync(join(dir, "round_2.md"), "utf8")).toBe("# Plan\n\nline\n");
    // A failed round leaves no snapshot behind.
    mod.writeRoundSnapshot({ code: 1, data: { round: 3 }, verification: "PERFORMED" }, "PLAN.md", dir, dir);
    expect(() => readFileSync(join(dir, "round_3.md"), "utf8")).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planted: the rounds file is read as written, never guessed from a missing snapshot", () => {
  const dir = workDir("rows");
  try {
    writeFileSync(join(dir, "rounds.jsonl"), [
      JSON.stringify({ round: 1, plan: "a\nb\n" }),
      JSON.stringify({ round: 2, findings: 3 }),
    ].join("\n") + "\n", "utf8");
    const snapshots = mod.readRoundSnapshots(dir);
    expect(snapshots.map((snapshot) => snapshot.round)).toEqual([1]);
    expect(readFileSync(join(dir, "rounds.jsonl"), "utf8")).toContain('"findings":3');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
