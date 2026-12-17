#!/usr/bin/env bun
// Planted negatives for the browser tier. Each mutation must fire its rule under the real
// browser, not just in the static pass.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderSite } from './render.mjs';
import { measureTierB } from './tierb.mjs';

const here = dirname(new URL(import.meta.url).pathname);
// Rendered from the checked-in fixture into an owned scratch dir, so the suite runs anywhere.
const good = renderSite(JSON.parse(readFileSync(join(here, 'fixtures/content.btp.json'), 'utf8')));
const outDir = join(here, '../../var/agent-tmp/site-selftest');
mkdirSync(outDir, { recursive: true });
const faces = ['Inter', 'JetBrains Mono'];

const MUTATIONS = [
  ['R12_OVERFLOW_AT_200', (h) => h.replace('</style>', '.hero h1{min-width:420px}</style>')],
  ['R13_CONTROL_OVERRIDES_TYPE', (h) => h.replace('</style>', '.caption{font-family:Arial,sans-serif}</style>')],
  ['R14_FOLD_UNMEASURED', (h) => h.replace('</style>', '.hero{min-height:2200px}</style>')],
  ['R30_DEAD_SCROLL', (h) => h.replace('</body>', '<div class="inst-fallback"><table style="position:absolute;top:0">' + '<tr><td>x</td></tr>'.repeat(400) + '</table></div></body>')],
  ['R17_NO_REDUCED_MOTION', (h) => h.replace(/@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\}/, '')],
];

const rows = [];
let bad = 0;
for (const [code, mutate] of MUTATIONS) {
  const html = mutate(good);
  if (html === good) { rows.push(`${code}: MUTATION DID NOT APPLY`); bad++; continue; }
  const file = join(outDir, code + '.html');
  writeFileSync(file, html);
  let res;
  try { res = await measureTierB(file, faces); }
  catch (e) {
    if (String(e && e.message) === 'PLAYWRIGHT_ABSENT') { console.log('SKIP tierb duplicates: playwright is not installed here'); process.exit(0); }
    throw e;
  }
  const hit = res.some((r) => r.code === code && !r.ok);
  if (!hit) bad++;
  rows.push(`${hit ? 'FIRED ' : 'MISSED'} ${code}  ${JSON.stringify(res.find((r) => r.code === code)?.detail)}`);
}
const controlPath = join(outDir, 'control.html');
writeFileSync(controlPath, good);
let control;
try { control = await measureTierB(controlPath, faces); }
catch (e) {
  if (String(e && e.message) === 'PLAYWRIGHT_ABSENT') {
    console.log('SKIP tierb duplicates: playwright is not installed here');
    process.exit(0);
  }
  throw e;
}
const controlOk = control.every((r) => r.ok);
if (!controlOk) bad++;
rows.unshift(`${controlOk ? 'PASS  ' : 'FAIL  '} CONTROL tier B ${control.filter((r) => r.ok).length}/${control.length}`);
for (const r of rows) console.log(r);
console.log(JSON.stringify({ ok: bad === 0, mutations: MUTATIONS.length }));
process.exit(bad ? 1 : 0);
