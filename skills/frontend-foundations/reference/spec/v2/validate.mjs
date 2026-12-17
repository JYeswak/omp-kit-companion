#!/usr/bin/env bun
// Validates spec v2: every catalogue item carries the full contract a check rule can enforce,
// every advertised explanation item clears its tier's density floor, every named refusal exists.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const here = dirname(new URL(import.meta.url).pathname);
const load = (rel) => JSON.parse(readFileSync(join(here, rel), 'utf8'));
const catalog = load('catalog.json');
const v1Refusals = load('../v1/refusals.json');

// Codes the plan names (R34-R47) that ship with the gate work, plus the v1 set.
const PLANNED = [
  'R34_VISUAL_NOT_IN_CATALOG', 'R34b_VISUAL_VERSION_UNKNOWN', 'R35_RAW_MARKUP_IN_CONTENT',
  'R35_SECTION_VISUAL_UNDECLARED', 'R36_FILLER_VISUAL', 'R37_TRIVIAL_ENCODING', 'R38_PURE_LOOP',
  'R39_RASTER_NOT_ADMITTED', 'R40_EQUIVALENT_MISMATCH', 'R41_ROLE_ARIA_MISMATCH',
  'R42_DUPLICATE_VISUAL_DATA', 'R43_REVIEW_RECEIPT_MISSING_OR_STALE', 'R44_OUTPUT_DRIFTED',
  'R44b_VISUAL_SUBTREE_DRIFTED', 'R45_MEDIA_NOT_ADMITTED', 'R46_JS_BUDGET_EXCEEDED',
];
const known = new Set([...v1Refusals.codes.map((c) => c.code), ...PLANNED]);

const REQUIRED = ['id', 'version', 'class', 'tier', 'status', 'role', 'what_it_shows', 'data', 'rest', 'motion', 'a11y', 'density', 'refusals', 'planted_negative'];
const STATUS = new Set(['advertised', 'supported', 'blocked', 'deprecated']);
const ROLE = new Set(['informative', 'decorative']);

const errors = [];
const stats = { items: 0, advertised: 0, classes: {}, blocked: 0 };
const tierBy = catalog.tiers ?? {};

for (const it of catalog.items) {
  stats.items++;
  const name = it.id ?? '(no id)';
  for (const f of REQUIRED) {
    if (it[f] === undefined || it[f] === null || it[f] === '') errors.push(`${name}: missing ${f}`);
  }
  if (it.version !== 1 && it.version !== 2) errors.push(`${name}: version must be 1 or 2, got ${it.version}`);
  if (!STATUS.has(it.status)) errors.push(`${name}: unknown status ${it.status}`);
  if (!ROLE.has(it.role)) errors.push(`${name}: unknown role ${it.role}`);
  if (!tierBy[it.tier]) errors.push(`${name}: tier ${it.tier} is not declared in tiers`);
  if (!Array.isArray(it.refusals) || it.refusals.length === 0) errors.push(`${name}: names no refusal`);
  for (const r of it.refusals ?? []) if (!known.has(r)) errors.push(`${name}: unknown refusal ${r}`);

  // An advertised item must be renderable and checkable: a blocked item may lack density, but an
  // advertised explanation item must clear the tier floor.
  if (it.status === 'advertised') {
    stats.advertised++;
    if (tierBy[it.tier]?.density && it.tier === 'explanation') {
      const d = it.density ?? {};
      const floor = tierBy[it.tier].density;
      if (!(d.min_primitives >= floor.min_primitives)) errors.push(`${name}: under the tier density floor (primitives ${d.min_primitives} < ${floor.min_primitives})`);
      if (!(d.min_labels_when_text >= floor.min_labels_when_text)) errors.push(`${name}: under the tier density floor (labels ${d.min_labels_when_text} < ${floor.min_labels_when_text})`);
    }
    if (it.role === 'informative' && it.a11y?.hidden === true) errors.push(`${name}: informative item is aria-hidden`);
    if (it.role === 'decorative' && it.a11y?.hidden !== true) errors.push(`${name}: decorative item is exposed to AT`);
  }
  if (it.status === 'blocked') {
    stats.blocked++;
    if (!it.blocked_reason) errors.push(`${name}: blocked without a blocked_reason`);
  }
  stats.classes[it.class] = (stats.classes[it.class] ?? 0) + 1;
  const dup = catalog.items.filter((x) => x.id === it.id).length;
  if (dup > 1) errors.push(`${name}: duplicate id`);
}

// The caption contract is shared; every item exports it through catalog.caption_contract.
if (!catalog.caption_contract?.slots?.length) errors.push('catalog has no caption_contract slots');
if (!catalog.reference_set?.artifact) errors.push('catalog names no reference_set artifact');

console.log(JSON.stringify({ ok: errors.length === 0, stats, errors }, null, 1));
process.exit(errors.length ? 1 : 0);
