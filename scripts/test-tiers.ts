#!/usr/bin/env bun
// TESTTIERS1 (ompkit-88zln): the checked-in tier table and the gate's tier selection.
//
// The suite is one flat list, so the local gate pays for the heaviest files on every change. This module owns the
// measured table (scripts/test-tiers.json, regenerated from a main-role verdict record, never edited by hand) and
// the selection rule:
//
//   tier0  measured <= 10 s at HEAD      -> the local gate runs it on every change
//   tier1  measured > 10 s and <= 120 s  -> queued for the remote batch, named, never silently deferred
//   tier2  measured > 120 s              -> queued for the release batch, named
//
// A changed file runs locally regardless of its tier (its own change is what must be true before a commit). A file
// in no tier is a `check` failure: every declared file belongs to exactly one tier, so no file can be silently
// unrun. `select` still runs an unassigned selected file locally and names it, because coverage moved, not shrank.
//
// CLI:
//   bun scripts/test-tiers.ts check --declared FILE
//   bun scripts/test-tiers.ts regenerate --verdict verdict.json --out scripts/test-tiers.json
//   bun scripts/test-tiers.ts select --files FILE [--changed FILE] [--out FILE]
//
// `--files` and `--declared` name files that hold one repo-relative path per line (blank lines ignored).

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const TIER0_MAX_MS = 10_000;
export const TIER1_MAX_MS = 120_000;

export type Tier = "tier0" | "tier1" | "tier2";

export interface TierEntry {
  elapsed_s: number;
  measured_at: string;
  tier: Tier;
}

export interface TierTable {
  declared: string[];
  files: Record<string, TierEntry>;
  generated_at: string;
  schema: 1;
  source: { recorded_at: string; tree: string };
}

export function tierForElapsed(ms: number): Tier {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new Error(`test-tiers: elapsed must be a finite non-negative number, got ${ms}`);
  }
  if (ms <= TIER0_MAX_MS) {
    return "tier0";
  }
  return ms <= TIER1_MAX_MS ? "tier1" : "tier2";
}

export function parseTable(value: unknown): TierTable {
  const table = value as TierTable;
  if (!table || table.schema !== 1 || !table.files || !Array.isArray(table.declared)) {
    throw new Error("test-tiers: table must carry schema 1, a files map and a declared list");
  }
  const seen = new Set<string>();
  for (const path of table.declared) {
    if (seen.has(path)) {
      throw new Error(`test-tiers: ${path} is listed twice in declared`);
    }
    seen.add(path);
    const entry = table.files[path];
    if (!entry) {
      throw new Error(`test-tiers: declared file ${path} has no tier assignment`);
    }
    if (entry.tier !== "tier0" && entry.tier !== "tier1" && entry.tier !== "tier2") {
      throw new Error(`test-tiers: ${path} carries an unknown tier ${String(entry.tier)}`);
    }
  }
  for (const path of Object.keys(table.files)) {
    if (!seen.has(path)) {
      throw new Error(`test-tiers: ${path} has a tier but is not declared`);
    }
  }
  return table;
}

export function loadTable(path: string): TierTable {
  return parseTable(JSON.parse(readFileSync(path, "utf8")));
}

export interface AssignmentProblems {
  extra: string[];
  missing: string[];
}

// Every declared file must be assigned exactly one tier. `declared` is the suite's own file list; the table must
// cover it exactly, so a newly added suite fails the check until the table is regenerated.
export function checkAssignments(declared: string[], table: TierTable): AssignmentProblems {
  const wanted = new Set(declared);
  const assigned = new Set(Object.keys(table.files));
  const missing = [...wanted].filter((path) => !assigned.has(path)).sort();
  const extra = [...assigned].filter((path) => !wanted.has(path)).sort();
  return { extra, missing };
}

export interface Selection {
  // Ran locally: tier0 files, plus every changed file regardless of tier.
  local: string[];
  // Queued by tier, named so the reader sees where coverage moved.
  heavy: string[];
  remote: string[];
  // Selected but absent from the table: run locally and named, never silently dropped.
  unassigned: string[];
}

export function selectForLocal(selected: string[], changed: string[], table: TierTable): Selection {
  const changedSet = new Set(changed);
  const selection: Selection = { local: [], heavy: [], remote: [], unassigned: [] };
  for (const path of [...new Set(selected)].sort()) {
    const entry = table.files[path];
    if (!entry) {
      selection.local.push(path);
      selection.unassigned.push(path);
      continue;
    }
    if (entry.tier === "tier0" || changedSet.has(path)) {
      selection.local.push(path);
    } else if (entry.tier === "tier1") {
      selection.remote.push(path);
    } else {
      selection.heavy.push(path);
    }
  }
  return selection;
}

function readPaths(path: string): string[] {
  const body = readFileSync(path, "utf8");
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function takeFlag(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

function regenerate(verdictPath: string): TierTable {
  const verdict = JSON.parse(readFileSync(verdictPath, "utf8")) as {
    evidence?: { files?: { elapsed_ms?: number; path?: string }[] };
    recorded_at?: string;
    tree?: string;
  };
  const rows = verdict.evidence?.files ?? [];
  const files: Record<string, TierEntry> = {};
  const recordedAt = verdict.recorded_at ?? "";
  for (const row of rows) {
    if (!row.path) {
      continue;
    }
    const elapsed = Number(row.elapsed_ms ?? 0);
    files[row.path] = { elapsed_s: Math.round(elapsed) / 1000, measured_at: recordedAt, tier: tierForElapsed(elapsed) };
  }
  const declared = Object.keys(files).sort();
  if (declared.length === 0) {
    throw new Error("test-tiers: the verdict record carries no evidence.files rows");
  }
  return {
    declared,
    files,
    generated_at: new Date().toISOString(),
    schema: 1,
    source: { recorded_at: recordedAt, tree: verdict.tree ?? "" },
  };
}

function main(argv: string[]): number {
  const action = argv[0];
  if (action === "check") {
    const declaredPath = takeFlag(argv, "--declared");
    if (!declaredPath) {
      throw new Error("test-tiers: check needs --declared FILE");
    }
    const table = loadTable(resolve(takeFlag(argv, "--table") ?? "scripts/test-tiers.json"));
    const problems = checkAssignments(readPaths(declaredPath), table);
    if (problems.missing.length > 0 || problems.extra.length > 0) {
      for (const path of problems.missing) {
        console.error(`test-tiers: MISSING_TIER ${path}`);
      }
      for (const path of problems.extra) {
        console.error(`test-tiers: UNDECLARED_TIER ${path}`);
      }
      return 1;
    }
    console.log(`test-tiers: ok ${table.declared.length} declared file(s) hold exactly one tier`);
    return 0;
  }
  if (action === "regenerate") {
    const verdictPath = takeFlag(argv, "--verdict");
    const outPath = takeFlag(argv, "--out");
    if (!verdictPath || !outPath) {
      throw new Error("test-tiers: regenerate needs --verdict FILE and --out FILE");
    }
    const table = regenerate(verdictPath);
    writeFileSync(outPath, `${JSON.stringify(table, null, 2)}\n`);
    console.log(`test-tiers: wrote ${table.declared.length} file(s) to ${outPath}`);
    return 0;
  }
  if (action === "select") {
    const filesPath = takeFlag(argv, "--files");
    if (!filesPath) {
      throw new Error("test-tiers: select needs --files FILE");
    }
    const changedPath = takeFlag(argv, "--changed");
    const table = loadTable(resolve(takeFlag(argv, "--table") ?? "scripts/test-tiers.json"));
    const selection = selectForLocal(
      readPaths(filesPath),
      changedPath ? readPaths(changedPath) : [],
      table,
    );
    for (const path of selection.unassigned) {
      console.error(`TIER-GATE: unassigned ${path} (run locally; regenerate the table)`);
    }
    if (selection.remote.length > 0) {
      console.error(`TIER-GATE: remote batch ${selection.remote.length} file(s)`);
    }
    for (const path of selection.heavy) {
      console.error(`heavy: queued for the release batch ${path}`);
    }
    const outPath = takeFlag(argv, "--out");
    if (outPath) {
      writeFileSync(outPath, selection.local.map((path) => `${path}\n`).join(""));
    }
    const heavyPath = takeFlag(argv, "--out-heavy");
    if (heavyPath) {
      writeFileSync(heavyPath, selection.heavy.map((path) => `${path}\n`).join(""));
    }
    console.log(JSON.stringify(selection));
    return 0;
  }
  throw new Error(`test-tiers: unknown action ${String(action)} (check|regenerate|select)`);
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
