#!/usr/bin/env bun
// Planted-negative suite for check.mjs. Each mutation is one defect the 2026-12-16 work
// found by hand; the corresponding code must fire, and the unmutated page must pass.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { renderSite } from './render.mjs';
import { runChecks } from './check.mjs';

const here = dirname(new URL(import.meta.url).pathname);
// The control page is rendered from the checked-in fixture, so the suite runs anywhere.
const good = renderSite(JSON.parse(readFileSync(join(here, 'fixtures/content.btp.json'), 'utf8')));

const MUTATIONS = [
  ['R02_TWO_ACCENT_PHRASES', (h) => h.replace('</h1>', ' <span class="accent-phrase">again</span></h1>')],
  ['R03_NO_ACCENT_PHRASE', (h) => h.replace(/<em class="accent-phrase">[^<]*<\/em>/, '')],
  ['R01_NO_RECEIPT', (h) => h.replace(/<section id="refusal"[\s\S]*?<\/section>/, (s) => s.replace(/<a class="receipt"[^>]*>[\s\S]*?<\/a>/, ''))],
  ['R24_CLAIM_UNRESOLVED', (h) => h.replace('href="#ledger"', 'href="#nowhere"')],
  ['R25_HEADING_SKIP', (h) => h.replace(/<h2>What actually took the year<\/h2>/, '<h4>What actually took the year</h4>')],
  ['R19_RAW_LITERAL', (h) => h.replace('<body>', '<body><p style="color:#ff0000">raw</p>')],
  ['R09_REMOTE_ASSET', (h) => h.replace('</head>', '<link rel="stylesheet" href="https://fonts.example-cdn.test/x.css"></head>')],
  ['R09_REMOTE_ASSET', (h) => h.replace('</body>', '<img src="https://cdn.example-cdn.test/pixel.png" alt=""></body>')],
  ['R08_RASTER_IN_FOLD', (h) => h.replace(/<section id="top"/, '<section id="top"><img src="hero.png" alt="">')],
  ['R15_HERO_WITHOUT_INSTRUMENT', (h) => h.replace(/<figure class="inst" data-instrument="state_machine"[\s\S]*?<\/figure>/, '')],
  ['R16_INSTRUMENT_NO_REST_STATE', (h) => h.replace(/<div class="inst-fallback">[\s\S]*?<\/div>/, '')],
  ['R22_SECTION_NO_ARTIFACT', (h) => h
    .replace(/<section id="gate"[\s\S]*?<\/section>/, '<section id="gate"><h2>Gate</h2><p>prose only</p></section>')
    .replace(/<section id="gates"[\s\S]*?<\/section>/, '<section id="gates"><h2>Compare</h2><p>prose only</p></section>')],
  ['R26_CTA_BELOW_FOLD', (h) => h.replace('class="cta is-primary"', 'class="cta"')],
  ['R20_TABLE_NO_SCOPE', (h) => h.replace('<th scope="col">Gate</th>', '<th>Gate</th>')],
  ['R21_TABLE_NO_SCROLLER', (h) => h.replace(/<div class="table-scroll"[^>]*>([\s\S]*?)<\/div>/, '$1')],
  ['R11_SCROLL_REGION_UNFOCUSABLE', (h) => h.replace(/tabindex="0"/, '')],
  ['R10_NESTED_SCROLLER', (h) => h.replace('<div class="table-scroll" tabindex="0" role="region" aria-label="What each gate costs and catches">', '<div class="table-scroll" tabindex="0"><div class="table-scroll" tabindex="0">').replace('</section>', '</div></section>')],
  ['R07_UNDECLARED_FACE', (h) => h.replace('</style>', '.x{font-family:Arial,sans-serif}</style>')],
  ['R31_INSTRUMENT_UNSOURCED', (h) => h.replace(/<tbody>[\s\S]*?<\/tbody>/, '<tbody>' + '<tr><td>A</td><td>not recorded in the brief</td><td>x</td></tr>'.repeat(4) + '</tbody>')],
  ['R29_CLASS_WITHOUT_RULE', (h) => h.replace('<body>', '<body><span class="mystery">x</span>')],
  ['R23_LOREM_OR_PLACEHOLDER', (h) => h.replace('What actually took the year', 'Lorem ipsum dolor')],
  ['R27_VERSION_MISMATCH', (h) => h.replace('name="spec-version" content="v1"', 'name="spec-version" content="v0"')],
  ['R33_RAW_CSS_VALUE', (h) => h.replace('</style>', '.handmade{color:#123456}</style>').replace('<body>', '<body><div class="handmade">raw</div>')],
  // The v2 visual gates (R34, R34b, R41, R42): each mutation is the defect the rule exists for.
  ['R34_VISUAL_NOT_IN_CATALOG', (h) => h.replace('<figure class="inst" data-instrument="state_machine"', '<figure class="inst"')],
  ['R34b_VISUAL_VERSION_UNKNOWN', (h) => h.replace('data-instrument="state_machine"', 'data-instrument="ghost_item"')],
  ['R41_ROLE_ARIA_MISMATCH', (h) => h.replace('<svg class="inst-svg', '<svg aria-hidden="true" class="inst-svg')],
  ['R42_DUPLICATE_VISUAL_DATA', (h) => h.replace('</body>', '<figure data-visual="arch_map@1" data-source="dup"><div class="fig-body"><svg viewBox="0 0 10 10" role="img" aria-label="dup a"><rect width="10" height="10"/></svg></div></figure><figure data-visual="arch_map@1" data-source="dup"><div class="fig-body"><svg viewBox="0 0 10 10" role="img" aria-label="dup b"><rect width="10" height="10"/></svg></div></figure></body>')],
  // The review's edge cases: a visual after </figure> must not inherit the last figure's identity,
  // an uppercase tag is still a tag, and a named version must match the catalogue.
  ['R34_VISUAL_NOT_IN_CATALOG', (h) => h.replace('</body>', '</figure><svg aria-label="after" viewBox="0 0 10 10"><rect width="10" height="10"/></svg></body>')],
  ['R34_VISUAL_NOT_IN_CATALOG', (h) => h.replace('</body>', '</figure><SVG viewBox="0 0 10 10"><rect width="10" height="10"/></SVG></body>')],
  ['R34b_VISUAL_VERSION_UNKNOWN', (h) => h.replace('data-instrument="state_machine"', 'data-instrument="state_machine@99"')],
];

// Token-level negatives: R04, R05 and R06 read the token registry, not the page, so their mutation
// is a copy of the spec with one colour changed. Before this, the three rules that caught the
// 2026-12-16 colour failures (accent used as a state, state text at dE 1.5, state equal to the
// link) had no planted negative at all - the exact gap this suite exists to close.
const SPEC_DIR = join(here, '../../skills/frontend-foundations/reference/spec/v1');
const TOKEN_MUTATIONS = [
  ['R04_ACCENT_HUE_AS_STATE', (t) => { t.state.verified.value = t.accent.accent.value; }],
  ['R05_STATE_TEXT_COLLISION', (t) => { t.state.verified.value = t.text.text.value; }],
  ['R06_STATE_LINK_COLLISION', (t) => { t.state.measured.value = t.accent.accent.value; }],
];
const tokenRows = [];
let tokenBad = 0;
for (const [code, mutate] of TOKEN_MUTATIONS) {
  const tokens = JSON.parse(readFileSync(join(SPEC_DIR, 'tokens.json'), 'utf8'));
  mutate(tokens);
  const res = runChecks(good, tokens);
  const hit = res.failed.some((f) => f.code === code);
  if (!hit) tokenBad++;
  tokenRows.push({ mutation: code, expected: code, fired: hit ? 'FIRED' : 'MISSED: ' + res.failed.map((f) => f.code).join(',') });
}

const base = runChecks(good);
const rows = [{ mutation: 'CONTROL (unmutated)', expected: '—', fired: base.ok ? 'PASS' : 'FAIL: ' + base.failed.map((f) => f.code) }];
let bad = base.ok ? 0 : 1;

for (const [code, mutate] of MUTATIONS) {
  const html = mutate(good);
  if (html === good) { rows.push({ mutation: code, expected: code, fired: 'MUTATION DID NOT APPLY' }); bad++; continue; }
  const res = runChecks(html);
  const hit = res.failed.some((f) => f.code === code);
  // a mutation must fire its own code and not be silently tolerated
  if (!hit) bad++;
  rows.push({ mutation: code, expected: code, fired: hit ? 'FIRED' : 'MISSED: ' + res.failed.map((f) => f.code).join(',') });
}

for (const r of [...rows, ...tokenRows]) console.log(`${r.fired.startsWith('FIRED') || r.fired === 'PASS' ? 'ok  ' : 'FAIL'}  ${r.mutation.padEnd(34)} ${r.fired}`);
console.log(JSON.stringify({ ok: bad + tokenBad === 0, mutations: MUTATIONS.length + TOKEN_MUTATIONS.length, page_mutations: MUTATIONS.length, token_mutations: TOKEN_MUTATIONS.length, base_passed: `${base.passed}/${base.total}` }));
process.exit(bad + tokenBad ? 1 : 0);
