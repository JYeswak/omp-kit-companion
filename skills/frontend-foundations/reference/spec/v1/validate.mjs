#!/usr/bin/env bun
// Validates spec v1 against its own rule: no unsourced token, no unmatched refusal,
// no archetype without required slots, no instrument without a rest state.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const here = dirname(new URL(import.meta.url).pathname);
const load = (f) => JSON.parse(readFileSync(join(here, f), 'utf8'));
const tokens = load('tokens.json');
const grammar = load('grammar.json');
const refusals = load('refusals.json');
const instruments = load('instruments.json');

const errors = [];
const stats = { tokens: 0, refused_tokens: 0, codes: 0, archetypes: 0, instruments: 0 };

// --- tokens: every leaf must carry a source ---
const walkTok = (node, path) => {
  if (node && typeof node === 'object' && 'value' in node) {
    stats.tokens++;
    if (!node.source || !node.source.site || !node.source.evidence) {
      errors.push(`token ${path} has no source`);
    }
    return;
  }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) walkTok(v, path + '.' + k);
  }
};
for (const [k, v] of Object.entries(tokens)) {
  if (['spec_version', 'derived_from', 'rule'].includes(k)) continue;
  walkTok(v, k);
}

// --- state vs accent vs text collisions (R04/R05/R06 statutory) ---
const surface = Object.fromEntries(Object.entries(tokens.state || {}).filter(([k]) => k !== 'note').map(([k, v]) => [k, v.value.toLowerCase()]));
const accentVals = [tokens.accent.accent.value, tokens.accent.accent_soft.value].map((v) => v.toLowerCase());
const textVals = Object.values(tokens.text).map((v) => v.value.toLowerCase());
for (const [name, val] of Object.entries(surface)) {
  if (accentVals.includes(val)) errors.push(`R04_ACCENT_HUE_AS_STATE: state.${name} equals accent ${val}`);
  if (textVals.includes(val)) errors.push(`R05_STATE_TEXT_COLLISION: state.${name} equals text ${val}`);
}
stats.refused_tokens = Object.keys(surface).length;

// --- refusals ---
const codes = new Set();
for (const c of refusals.codes) {
  stats.codes++;
  if (codes.has(c.code)) errors.push(`duplicate code ${c.code}`);
  codes.add(c.code);
  for (const f of ['condition', 'hazard', 'approver', 'planted_negative']) {
    if (!c[f]) errors.push(`${c.code} missing ${f}`);
  }
}
if (refusals.codes.length < 20) errors.push(`only ${refusals.codes.length} refusal codes, need >= 20`);

// --- grammar ---
for (const a of grammar.archetypes) {
  stats.archetypes++;
  if (!a.required || !a.required.length) errors.push(`archetype ${a.id} has no required slots`);
  for (const r of a.refusals || []) if (!codes.has(r)) errors.push(`archetype ${a.id} names unknown refusal ${r}`);
  if (!a.refusals || !a.refusals.length) errors.push(`archetype ${a.id} names no refusal`);
}
if (grammar.archetypes.length !== 8) errors.push(`expected 8 archetypes, got ${grammar.archetypes.length}`);

// --- instruments ---
for (const i of instruments.instruments) {
  stats.instruments++;
  for (const f of ['data', 'rest', 'motion', 'a11y']) if (!i[f]) errors.push(`instrument ${i.id} missing ${f}`);
  if (!i.size || !i.size.min_h) errors.push(`instrument ${i.id} has no minimum height`);
}
if (instruments.instruments.length !== 8) errors.push(`expected 8 instruments, got ${instruments.instruments.length}`);

// --- the library must implement exactly the declared contracts ---
const impl = readFileSync(join(here, 'instruments.mjs'), 'utf8');
for (const i of instruments.instruments) {
  const m = impl.match(new RegExp(`data-instrument="${i.id}"[^>]*--min-h:(\\d+)px`));
  if (!m) errors.push(`instrument ${i.id} missing from instruments.mjs or has no --min-h`);
  else if (Number(m[1]) !== i.size.min_h) errors.push(`instrument ${i.id} min_h declared ${i.size.min_h} but implemented ${m[1]}`);
  const reg = impl.match(/const RENDERERS = \{([^}]*)\}/);
  if (!reg || !new RegExp(`(^|[,{\\s])${i.id}\\s*[,:}]`).test(reg[1])) errors.push(`instrument ${i.id} has no renderer in RENDERERS`);
}

console.log(JSON.stringify({ ok: errors.length === 0, stats, errors }, null, 1));
process.exit(errors.length ? 1 : 0);
