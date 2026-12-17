#!/usr/bin/env bun
// Planted negatives for the instrument contracts: every instrument fed data that cannot fill it
// must be refused by name, and the good fixture must still render.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderSite, Refusal } from './render.mjs';

const here = dirname(new URL(import.meta.url).pathname);
const good = JSON.parse(readFileSync(join(here, 'fixtures/content.btp.json'), 'utf8'));

const bad = {
  state_machine: { states: [{ label: 'Only', state: 'verified' }], events: [] },
  timeline_rail: { events: [{ date: '', label: 'no date' }] },
  ledger: { rows: [{ id: 'one', claim: 'a', evidence: 'b', verdict: 'verified' }] },
  compare_bars: { series: [{ label: 'one', value: 1 }] },
  meter: { value: 'n/a', target: 0 },
  xy_plot: { points: [{ x: 1, y: 1 }] },
  console: { lines: [{ kind: 'out', text: 'no exit code anywhere' }] },
  diff: { before: [], after: [] },
};

const rows = [];
let failed = 0;
try { renderSite(structuredClone(good)); rows.push('PASS  control renders'); }
catch (e) { rows.push(`FAIL  control refused: ${e.message}`); failed++; }

for (const [id, data] of Object.entries(bad)) {
  const content = structuredClone(good);
  content.sections[0].instrument = { id, data };
  let refused = null;
  try { renderSite(content); } catch (e) { refused = e instanceof Refusal ? e.code : 'THREW'; }
  if (refused === 'R32_INSTRUMENT_CONTRACT') rows.push(`FIRED ${id}`);
  else { rows.push(`MISS  ${id} -> ${refused}`); failed++; }
}

for (const r of rows) console.log(r);
console.log(JSON.stringify({ ok: failed === 0, contracts: Object.keys(bad).length }));
process.exit(failed ? 1 : 0);
