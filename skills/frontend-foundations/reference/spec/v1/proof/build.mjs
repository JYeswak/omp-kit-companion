import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { INSTRUMENT_CSS, renderInstrument } from '../instruments.mjs';

const here = dirname(new URL(import.meta.url).pathname);

// Real record from the December change, not lorem. One value per slot.
const data = {
  state_machine: {
    aria: 'The December change moving through six stations',
    caption: 'Events recorded for the December change',
    states: [
      { label: 'Admit', state: 'verified' },
      { label: 'Build', state: 'verified' },
      { label: 'Review', state: 'refused', verdict: 'rework' },
      { label: 'Land', state: 'measured' },
      { label: 'Verify', state: 'verified' },
      { label: 'Close', state: 'verified' },
    ],
    events: [
      { from: 'review', to: 'build', label: 'rework round 1', verdict: 'refused' },
      { from: 'build', to: 'land', label: 'second approval on 7e171878e114', verdict: 'verified' },
      { from: 'land', to: 'verify', label: 'independent verifier replays acceptance', verdict: 'measured' },
      { from: 'verify', to: 'close', label: 'green at exact revision', verdict: 'verified' },
    ],
  },
  timeline_rail: {
    events: [
      { date: '2026-03', label: 'First client system goes live', state: 'verified' },
      { date: '2026-06', label: 'Conveyor replaces hand-landed changes', state: 'measured' },
      { date: '2026-09', label: 'A page ships with a false claim', state: 'refused' },
      { date: '2026-12', label: 'Three non-author passes on one digest', state: 'verified' },
    ],
  },
  ledger: {
    caption: 'Claims with their evidence',
    rows: [
      { id: 'C1', claim: 'Copy gate passes on seven routes', evidence: 'regression gate, rc 0', verdict: 'verified' },
      { id: 'C2', claim: 'Fourteen Lighthouse records meet budget', evidence: 'audit at f7694cb4', verdict: 'verified' },
      { id: 'C3', claim: 'The verifier series covers twelve months', evidence: 'sealed table shows 11', verdict: 'refused' },
      { id: 'C4', claim: 'The hero carries a live instrument', evidence: 'awaiting build', verdict: 'measured' },
    ],
    totals: { passed: 2, failed: 1, unresolved: 1 },
  },
  compare_bars: {
    caption: 'Open words per route',
    unit: ' words',
    series: [
      { label: 'Journey', value: 1063, state: 'verified' },
      { label: 'Technical', value: 3671, state: 'verified' },
      { label: 'OMP Kit', value: 444, state: 'none' },
      { label: 'Conveyor', value: 256, state: 'none' },
    ],
  },
  meter: { value: 100, target: 100, unit: '', label: 'Lighthouse, four categories' },
  xy_plot: {
    caption: 'LCP across fourteen records',
    fit: null,
    points: [
      { label: '1440 desk', x: 1, y: 242, state: 'verified' },
      { label: '1440 under hood', x: 2, y: 388, state: 'verified' },
      { label: '768', x: 3, y: 610, state: 'verified' },
      { label: '390', x: 4, y: 902, state: 'verified' },
      { label: '320', x: 5, y: 1448, state: 'measured' },
    ],
  },
  console: {
    aria: 'Negative test refused the planted claim',
    lines: [
      { kind: 'in', text: 'python3 test_evidence.py --plant monthly-series-12' },
      { kind: 'out', text: 'planted edition: verifier series claims 12 months' },
      { kind: 'out', text: 'sealed table: 11 months with a verifier record' },
      { kind: 'err', text: 'REFUSED: claim exceeds the record', exit: 1 },
      { kind: 'note', text: 'the gate exits nonzero on the planted edition and zero otherwise' },
    ],
  },
  diff: {
    before: ['- The verifier series covers all twelve months.'],
    after: ['+ Closes naming a verifier over 11 of 12 months.', '+ January is absent from the table, not measured as zero.'],
  },
};

const tokens = {
  surface: '#0f0f1a', raise: '#0b0b14', line: 'rgba(206,214,255,.14)', text: '#eceefb',
  soft: '#c9cde4', muted: '#9ba1be', faint: '#8187a4', accent: '#5cc8ff',
  'state-verified': '#5fd38d', 'state-measured': '#ffd27a', 'state-refused': '#ff8f70',
};

const rootVars = Object.entries(tokens).map(([k, v]) => `--${k}:${v}`).join(';');
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Instrument library — spec v1 proof</title>
<style>
:root{${rootVars};--radius:1.25rem}
body{background:#05050b;color:var(--text);font-family:Inter,ui-sans-serif,system-ui,sans-serif;margin:0;padding:clamp(1rem,4vw,3rem)}
h1{font-size:clamp(1.6rem,3vw,2.2rem);margin:0 0 .4rem}
p.lede{color:var(--muted);max-width:46rem;margin:0 0 2rem}
.grid{display:grid;gap:2rem}
h2{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--faint);margin:0 0 .5rem}
${INSTRUMENT_CSS}
</style></head>
<body>
<h1>Instrument library, spec v1</h1>
<p class="lede">Eight data contracts rendered from one record. No JavaScript, no remote asset, no raster image. The rest state is these bytes.</p>
${['state_machine','timeline_rail','ledger','compare_bars','meter','xy_plot','console','diff']
  .map((id) => `<section><h2>${id}</h2>${renderInstrument({ id, data: data[id] })}</section>`).join('\n')}
</body></html>`;

writeFileSync(join(here, 'instruments.html'), html);
console.log(JSON.stringify({ wrote: join(here, 'instruments.html'), bytes: Buffer.byteLength(html), instruments: 8 }));
