#!/usr/bin/env bun
// omp-kit site render (spec v1): content -> page. The renderer owns layout; content
// owns slots. A slot it cannot fill is refused with a named code, never approximated.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { INSTRUMENT_CSS, renderInstrument } from '../../skills/frontend-foundations/reference/spec/v1/instruments.mjs';
import { renderVisual } from './visuals.mjs';
import { runSync } from '../../src/kitlib/run.ts';

/** Each figure gets its own instance id (hero_flow-1, hero_flow-2, ...) so a page can carry two of the
 *  same catalogue item without sharing a canvas id or a control set. Reset at the start of renderSite so
 *  the same content renders byte-identical every time. */
let figureSerial = 0;

/** One catalogue item's figure markup: its identity, the data digest, the rest state, an optional
 *  caption, the accessible equivalent list and the opt-in canvas/script layer. */
function visualFigure({ named, id, r, data, caption, instrument, diagram }) {
  const instance = `${id}-${++figureSerial}`;
  const source = createHash('sha256').update(JSON.stringify(data || {})).digest('hex').slice(0, 16);
  const equivalent = r.equivalent.rows.length
    ? `<ul class="inst-fallback">${r.equivalent.rows.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`
    : '';
  // A decorative item is charged no caption: the section's own caption already covers it.
  const cap = r.role === 'decorative' || !caption ? '' : `<figcaption>${esc(caption)}</figcaption>`;
  // An exhibit carries its opt-in script: catalogue-validated id and numeric values only. The canvas
  // is named, not aria-hidden (R41 reads any aria-hidden in an informative figure as a hidden
  // exhibit) and starts hidden: the rest state is the final-frame SVG until the script mounts.
  const controls = Array.isArray(r.controls) && r.controls.length
    ? `<div class="exhibit-controls" role="group" aria-label="${esc(r.title || named)} controls">${r.controls.map((c) => `<button type="button" data-exhibit="${esc(instance)}" data-exhibit-control="${esc(c.id)}">${esc(c.label)}</button>`).join('')}</div>`
    : '';
  const motionLayer = r.script ? `${controls}<canvas id="${esc(instance)}-canvas" width="${Number(r.width) || 560}" height="${Number(r.height) || 220}" role="img" aria-label="${esc(r.title || named)}" hidden></canvas><script>${r.script}</script>` : '';
  const instrumentAttr = instrument ? ` data-instrument="${esc(instrument)}"` : '';
  // Diagrams are fixed-width drawings (a six-node rail is 1320 units wide): under 40rem the SVG
  // shrinks to a strip whose labels print around 3.5 px, so the small-screen rule hides the strip
  // and the inst-fallback list (shown at that width) carries the content instead.
  const bodyClass = diagram ? 'fig-body fig-diagram' : 'fig-body';
  return `<figure data-visual="${esc(named)}"${instrumentAttr} data-source="${source}">
  <div class="${bodyClass}">${r.svg}</div>
  ${cap}${equivalent}${motionLayer}
</figure>`;
}

/** A published visual: content names an id@version and supplies its data; the item renders it. */
function catalogueFigure(f) {
  if (f.svg || f.html || f.raw) refuse('R35_RAW_MARKUP_IN_CONTENT', 'a figure carries raw markup instead of a catalogue item');
  const named = String(f.visual || '');
  const [id, version] = named.split('@');
  if (!id || !version) refuse('R34_VISUAL_NOT_IN_CATALOG', `figure names '${named || '(nothing)'}' instead of id@version`);
  const item = catalogV2.items.find((i) => i.id === id);
  if (!item || Number(version) !== item.version) refuse('R34b_VISUAL_VERSION_UNKNOWN', `figure names '${named}', the catalogue carries ${item ? `${id}@${item.version}` : 'no such item'}`);
  const data = f.data || {};
  // Instrument items keep the instrument renderer's own markup: it carries the .inst scope its
  // stylesheet needs, and half the instruments are not SVG (ledger, timeline rail, console, diff),
  // so taking the <svg> out of its html left an empty figure and an unstyled chart (seen 2026-12-18
  // while rendering the Beyond the Prompt page through this renderer).
  if (item.class === 'instrument') {
    const html = checkInstrument(id, data);
    const source = createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16);
    const withId = html.replace(/^<figure\b/, `<figure data-visual="${esc(named)}" data-source="${source}"`);
    return withId.replace(/\s*<\/figure>\s*$/, `\n  <figcaption>${esc(f.caption ?? '')}</figcaption>\n</figure>\n`);
  }
  const r = renderVisual(id, data);
  if (!r.ok) refuse(r.code, `figure '${named}': ${r.detail}`);
  return visualFigure({ named, id, r, data, caption: f.caption, diagram: item.class === 'diagram_set' });
}

const here = dirname(new URL(import.meta.url).pathname);
const SPEC_DIR = resolve(process.argv.includes('--spec')
  ? process.argv[process.argv.indexOf('--spec') + 1]
  : join(here, '../../skills/frontend-foundations/reference/spec/v1'));

const tokens = JSON.parse(readFileSync(join(SPEC_DIR, 'tokens.json'), 'utf8'));
const grammar = JSON.parse(readFileSync(join(SPEC_DIR, 'grammar.json'), 'utf8'));
const refusals = JSON.parse(readFileSync(join(SPEC_DIR, 'refusals.json'), 'utf8'));
const instruments = JSON.parse(readFileSync(join(SPEC_DIR, 'instruments.json'), 'utf8'));
const catalogV2 = JSON.parse(readFileSync(join(SPEC_DIR, '..', 'v2', 'catalog.json'), 'utf8'));

export class Refusal extends Error {
  constructor(code, detail) { super(`${code}: ${detail}`); this.code = code; this.detail = detail; }
}
const refuse = (code, detail) => { if (!refusals.codes.some((c) => c.code === code)) throw new Error(`undeclared refusal ${code}`); throw new Refusal(code, detail); };

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tokenValue = (path) => path.split('.').reduce((n, k) => (n && n[k] != null ? n[k] : null), tokens);

// ---------- slot validation ----------
function slotsFor(id) {
  const a = grammar.archetypes.find((x) => x.id === id);
  if (!a) refuse('R18_UNKNOWN_TOKEN', `no archetype '${id}' in spec ${grammar.spec_version}`);
  return a;
}
// Grammar slot -> content key. Only hero and compare reshape their slots; the rest match.
const SLOT_KEY = {
  hero: { h1: 'headline', accent_phrase: 'headline', cta_primary: 'ctas', instrument: 'instrument', kicker: 'kicker', caption: 'caption' },
  compare: { table: 'rows', caption: 'caption', h2: 'h2' },
};
const has = (v) => v != null && (typeof v !== 'string' || v.trim() !== '') && (!Array.isArray(v) || v.length > 0);
function requireSlots(section) {
  const a = slotsFor(section.archetype);
  const alias = SLOT_KEY[section.archetype] || {};
  const missing = a.required.filter((slot) => {
    const key = alias[slot] || slot;
    const v = key.includes('.') ? key.split('.').reduce((n, k) => (n == null ? n : n[k]), section) : section[key];
    return !has(v);
  });
  if (missing.length) refuse('R22_SECTION_NO_ARTIFACT', `section '${section.archetype}' missing ${missing.join(', ')}`);
  return a;
}
// A contract is enforced, not declared: data that cannot fill the instrument is refused here.
const CONTRACT = {
  state_machine: { test: (d) => (d.states || []).length >= 2 && (d.states || []).every((s) => s.label && s.state) && (d.events || []).length >= 1,
    reason: 'needs two or more states, each carrying a state, and at least one event' },
  timeline_rail: { test: (d) => (d.events || []).length >= 2 && (d.events || []).every((e) => String(e.date || '').trim() && e.label),
    reason: 'needs two or more events, each with a date and a label' },
  ledger: { test: (d) => (d.rows || []).length >= 2, reason: 'needs two or more rows' },
  compare_bars: { test: (d) => (d.series || []).length >= 2, reason: 'needs two or more series to compare' },
  meter: { test: (d) => typeof d.value === 'number' && typeof d.target === 'number' && d.target > 0, reason: 'needs a numeric value and a positive target' },
  xy_plot: { test: (d) => (d.points || []).length >= 2 && (d.points || []).every((x) => x.label), reason: 'needs two or more labelled points' },
  console: { test: (d) => (d.lines || []).some((l) => l.exit !== undefined && l.exit !== null), reason: 'needs at least one line carrying an exit code' },
  diff: { test: (d) => (d.before || []).length >= 1 && (d.after || []).length >= 1, reason: 'needs a before and an after' },
};
function checkInstrument(id, data) {
  const contract = instruments.instruments.find((i) => i.id === id);
  if (!contract) refuse('R18_UNKNOWN_TOKEN', `instrument '${id}' not in spec v1`);
  if (!data || !Object.keys(data).length) refuse('R16_INSTRUMENT_NO_REST_STATE', `instrument '${id}' has no data`);
  const rule = CONTRACT[id];
  if (rule && !rule.test(data)) refuse('R32_INSTRUMENT_CONTRACT', `instrument '${id}' ${rule.reason}`);
  return renderInstrument({ id, data });
}

// ---------- accent phrase ----------
/** An instrument slot: a spec-v1 instrument keeps its own contract path; a spec-v2 catalogue item
 *  (hero_flow, diagram_set, canvas_scene, plate, ...) dispatches through visuals.mjs with its
 *  accessible equivalent, so the hero can carry the live exhibit the catalogue advertises. */
function checkInstrumentSlot(slot, where) {
  if (!slot || !slot.id) refuse('R18_UNKNOWN_TOKEN', `${where} instrument has no id`);
  const named = String(slot.id);
  const at = named.indexOf('@');
  const base = at === -1 ? named : named.slice(0, at);
  const version = at === -1 ? null : named.slice(at + 1);
  if (instruments.instruments.some((i) => i.id === base)) return checkInstrument(base, slot.data);
  const item = catalogV2.items.find((i) => i.id === base);
  if (!item) refuse('R18_UNKNOWN_TOKEN', `instrument '${named}' not in spec v1`);
  if (item.status === 'blocked') refuse('R34_VISUAL_NOT_IN_CATALOG', `instrument '${named}' is ${item.status} in the catalogue`);
  if (version !== null && Number(version) !== item.version) refuse('R34b_VISUAL_VERSION_UNKNOWN', `instrument '${named}', the catalogue carries ${base}@${item.version}`);
  const data = slot.data || {};
  const r = renderVisual(base, data);
  if (!r.ok) refuse(r.code, `instrument '${named}': ${r.detail}`);
  return visualFigure({ named: `${base}@${item.version}`, id: base, r, data, instrument: base });
}

function headlineWithAccent(h) {
  if (!h || !h.text) refuse('R03_NO_ACCENT_PHRASE', 'hero.headline.text is empty');
  if (!h.accent) refuse('R03_NO_ACCENT_PHRASE', 'hero.headline.accent is empty: a display heading needs exactly one emphasised phrase');
  const parts = String(h.text).split(h.accent);
  if (parts.length !== 2) refuse('R02_TWO_ACCENT_PHRASES', `accent '${h.accent}' must appear exactly once in the headline (found ${parts.length - 1})`);
  // Keep the surrounding whitespace: trimming it produced "jobto build" on 2026-12-17.
  return `${esc(parts[0])}<em class="accent-phrase">${esc(h.accent)}</em>${esc(parts[1])}`;
}

// ---------- section renderers ----------
const receipt = (r) => (r ? `<a class="receipt" href="${esc(r.href)}">${esc(r.label || 'How we know')}</a>` : '');

const SECTION = {
  hero(s) {
    const a = requireSlots(s);
    if (!s.instrument) refuse('R15_HERO_WITHOUT_INSTRUMENT', 'hero has no instrument: the page would argue in prose');
    const ctas = (s.ctas || []).map((c) => `<a class="cta ${c.primary ? 'is-primary' : 'is-ghost'}" href="${esc(c.href)}">${esc(c.label)}</a>`).join('');
    if (!ctas) refuse('R26_CTA_BELOW_FOLD', 'hero has no call to action');
    return `<section class="hero" aria-labelledby="hero-h">
  <p class="kicker">${esc(s.kicker)}</p>
  <h1 id="hero-h">${headlineWithAccent(s.headline)}</h1>
  <p class="caption">${esc(s.caption)}</p>
  <p class="cta-row">${ctas}</p>
  ${checkInstrumentSlot(s.instrument, 'hero')}
</section>`;
  },
  opener(s) {
    requireSlots(s);
    return `<section class="opener">
  <p class="eyebrow">${esc(s.eyebrow)}</p>
  <h2>${esc(s.h2)}</h2>
  <p class="lede">${esc(s.lede)}</p>${receipt(s.receipt)}
</section>`;
  },
  claim(s) {
    requireSlots(s);
    if (!s.receipt || !s.receipt.href) refuse('R01_NO_RECEIPT', `claim '${s.h3}' has no receipt`);
    const fig = s.figure ? catalogueFigure(s.figure) : '';
    return `<section class="claim">
  <p class="kicker">${esc(s.kicker)}</p>
  <h2>${esc(s.h3)}</h2>
  <p>${esc(s.body)}</p>${fig}${receipt(s.receipt)}
</section>`;
  },
  instrument_section(s) {
    requireSlots(s);
    return `<section class="instrument-section">
  <h2>${esc(s.h2)}</h2>
  <p class="caption">${esc(s.caption)}</p>
  ${checkInstrumentSlot(s.instrument, 'instrument_section')}${receipt(s.receipt)}
</section>`;
  },
  compare(s) {
    requireSlots(s);
    const head = (s.columns || []).map((c) => `<th scope="col">${esc(c)}</th>`).join('');
    const rows = (s.rows || []).map((r) => `<tr>${r.map((c, i) => i === 0 ? `<th scope="row">${esc(c)}</th>` : `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
    if (!head || !rows) refuse('R20_TABLE_NO_SCOPE', 'compare needs columns and rows');
    return `<section class="compare">
  <h2>${esc(s.h2)}</h2>
  <div class="table-scroll" tabindex="0" role="region" aria-label="${esc(s.h2)}">
    <table><caption>${esc(s.caption)}</caption><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
  </div>${receipt(s.receipt)}
</section>`;
  },
  ledger(s) {
    requireSlots(s);
    const rows = (s.entries || []).map((e) => `<tr><td class="mono">${esc(e.id)}</td><td>${esc(e.what)}</td><td>${esc(e.verdict)}</td></tr>`).join('');
    return `<section class="ledger">
  <h2>${esc(s.h2)}</h2>
  <div class="table-scroll" tabindex="0" role="region" aria-label="${esc(s.h2)}">
    <table><caption>${esc(s.caption || s.h2)}</caption>
      <thead><tr><th scope="col">Id</th><th scope="col">What happened</th><th scope="col">Verdict</th></tr></thead>
      <tbody>${rows}</tbody></table>
  </div>${receipt(s.receipt)}
</section>`;
  },
  gallery(s) {
    requireSlots(s);
    if (!(s.figures || []).length) refuse('R22_SECTION_NO_ARTIFACT', 'gallery has no figures');
    const figs = (s.figures || []).map(catalogueFigure).join('');
    return `<section class="gallery"><h2>${esc(s.h2)}</h2><div class="fig-grid">${figs}</div></section>`;
  },
  close(s) {
    requireSlots(s);
    const links = (s.exit_links || []).map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join(' ');
    return `<section class="close">
  <h2>${esc(s.h2)}</h2>
  <p class="ask">${esc(s.ask)}</p>
  <p class="exit">${links}</p>
</section>`;
  },
};

// ---------- story gaps (GAPSTATUS1) ----------
// A story names its planned work as data: each gap is { text, bead }. The bead is the only source
// of the status word; the renderer reads `br show <id> --json` (local, no network) and emits the
// derived token, never a hand-typed one. A gap the tracker cannot resolve renders as `unproven`
// so the page check can refuse it instead of the renderer inventing a status.
const GAP_STATUS_WORDS = Object.freeze(['planned', 'being built', 'shipped']);
const BEAD_DEADLINE_S = 20;
const BEAD_MAX_OUTPUT_BYTES = 1 << 20;

/** The tracker's status word for a gap. open -> planned, in_progress -> being built, closed -> shipped. */
function gapWord(status) {
  if (status === 'open') return 'planned';
  if (status === 'in_progress') return 'being built';
  if (status === 'closed') return 'shipped';
  return null;
}

function beadDate(bead) {
  const raw = typeof bead.closed_at === 'string' ? bead.closed_at : '';
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})T/);
  return m ? m[1] : '';
}

/** The release that closed the bead: an explicit `release` field, a `release:<tag>` label, or a
 *  `release <x.y.z>` phrase in the close reason. Empty when the tracker records none. */
function closingRelease(bead) {
  if (typeof bead.release === 'string' && bead.release.trim() !== '') return bead.release.trim();
  for (const label of Array.isArray(bead.labels) ? bead.labels : []) {
    const m = String(label).match(/^release:(\S+)$/);
    if (m) return m[1];
  }
  const m = String(bead.close_reason ?? '').match(/\brelease\s+(v?\d+\.\d+\.\d+(?:[-+][\w.]+)?)/i);
  return m ? m[1] : '';
}

function closingVerifier(bead) {
  const m = String(bead.close_reason ?? '').match(/\bverified by\s+([^(),;]+)/i);
  return m ? m[1].trim() : '';
}

/** Pure derivation: a `br show <id> --json` record -> the rendered status. */
export function gapStatusFromBead(bead) {
  const word = bead && typeof bead === 'object' ? gapWord(bead.status) : null;
  if (!word) return { ok: false, reason: `bead status '${String(bead && typeof bead === 'object' ? bead.status : '')}' has no gap status word` };
  const release = word === 'shipped' ? closingRelease(bead) : '';
  const date = word === 'shipped' ? beadDate(bead) : '';
  const assignee = word === 'being built' && typeof bead.assignee === 'string' ? bead.assignee.trim() : '';
  const verifier = word === 'shipped' ? closingVerifier(bead) : '';
  let label;
  if (word === 'shipped') {
    label = release && date ? `shipped in ${release} on ${date}` : release ? `shipped in ${release}` : date ? `shipped on ${date}` : 'shipped';
    if (verifier) label += ` · verified by ${verifier}`;
  } else if (word === 'being built') {
    label = assignee ? `being built by ${assignee}` : 'being built';
  } else {
    label = 'planned';
  }
  return { ok: true, word, label, display: label, release, date, assignee, verifier };
}

/** Read one bead from the local tracker. Returns { ok: true, bead } or { ok: false, reason }. */
export function readGapBead(id, opts = {}) {
  const beadId = typeof id === 'string' ? id.trim() : '';
  if (!beadId) return { ok: false, reason: 'no bead id' };
  const run = opts.run ?? runSync;
  const env = process.env;
  const cwd = opts.cwd ?? process.cwd();
  let res;
  try {
    // BRINITPIN1: a caller-selected metadata read carries the caller's --db the same way br does.
    const dbArgs = env.BEADS_DB ? ['--db', env.BEADS_DB] : [];
    const out = run(['br', 'show', beadId, '--json', '--no-auto-import', '--no-auto-flush', ...dbArgs], { deadline_s: BEAD_DEADLINE_S, max_output_bytes: BEAD_MAX_OUTPUT_BYTES, cwd, env });
    res = out;
  } catch (e) {
    return { ok: false, reason: `br show failed: ${e && e.message ? e.message : String(e)}` };
  }
  if (!res || res.rc !== 0) return { ok: false, reason: res && res.rc === null ? 'br show timed out' : `br show ${beadId} exited ${res ? res.rc : 'no status'}` };
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(res.stdout));
  } catch {
    return { ok: false, reason: 'br show returned invalid JSON' };
  }
  const bead = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!bead || typeof bead !== 'object' || bead.id !== beadId) return { ok: false, reason: `br show returned no record for ${beadId}` };
  return { ok: true, bead };
}

const gapCache = new Map();
function readGapBeadCached(id, opts) {
  const key = `${opts.cwd ?? ''}\u0000${id}`;
  if (!gapCache.has(key)) gapCache.set(key, readGapBead(id, opts));
  return gapCache.get(key);
}

function storyGapRow(gap, opts) {
  const text = gap && typeof gap === 'object' ? esc(gap.text ?? '') : '';
  const beadId = gap && typeof gap === 'object' && typeof gap.bead === 'string' ? gap.bead.trim() : '';
  if (!beadId) {
    return `<tr data-gap-status="unproven" data-gap-release="" data-gap-date="" data-gap-verifier="">
      <td class="gap-text">${text}</td>
      <td class="gap-status">no bead named</td>
      <td class="mono"></td>
    </tr>`;
  }
  const read = readGapBeadCached(beadId, opts);
  const derived = read.ok ? gapStatusFromBead(read.bead) : { ok: false };
  if (!derived.ok) {
    return `<tr data-gap-bead="${esc(beadId)}" data-gap-status="unproven" data-gap-release="" data-gap-date="" data-gap-verifier="">
      <td class="gap-text">${text}</td>
      <td class="gap-status">tracker cannot resolve this bead</td>
      <td class="mono">${esc(beadId)}</td>
    </tr>`;
  }
  return `<tr data-gap-bead="${esc(beadId)}" data-gap-status="${esc(derived.word)}" data-gap-release="${esc(derived.release)}" data-gap-date="${esc(derived.date)}" data-gap-verifier="${esc(derived.verifier)}">
      <td class="gap-text">${text}</td>
      <td class="gap-status">${esc(derived.display)}</td>
      <td class="mono">${esc(beadId)}</td>
    </tr>`;
}

/** The story's gaps as one section, or '' when the content names none. */
function storyGapSection(content, opts) {
  const story = content.story;
  if (!story || typeof story !== 'object' || Array.isArray(story)) return '';
  const gaps = story.gaps;
  if (!Array.isArray(gaps) || gaps.length === 0) return '';
  const rows = gaps.map((g) => storyGapRow(g, opts)).join('\n');
  return `<section class="story-gaps" aria-labelledby="story-gaps-h">
  <h2 id="story-gaps-h">Planned work</h2>
  <div class="table-scroll" tabindex="0" role="region" aria-label="Planned work">
    <table><caption>Every gap names the bead that closes it; its status is read from the tracker at render.</caption>
      <thead><tr><th scope="col">Gap</th><th scope="col">Status</th><th scope="col">Bead</th></tr></thead>
      <tbody>${rows}</tbody></table>
  </div>
</section>`;
}

const GAP_CSS = `.story-gaps{padding-block:clamp(2rem,5vh,3.5rem)}
.gap-text{min-width:0}
.gap-status{white-space:nowrap;color:var(--soft)}`;

// ---------- page ----------
function renderSite(content, opts = {}) {
  figureSerial = 0;
  if (!content.site || !content.site.title) refuse('R22_SECTION_NO_ARTIFACT', 'content.site.title is required');
  if (content.site.spec && content.site.spec !== grammar.spec_version) refuse('R27_VERSION_MISMATCH', `content targets spec ${content.site.spec}, renderer is ${grammar.spec_version}`);
  const scan = JSON.stringify(content).toLowerCase();
  for (const bad of ['lorem', 'placeholder', 'example.com']) {
    if (scan.includes(bad)) refuse('R23_LOREM_OR_PLACEHOLDER', `content contains '${bad}'`);
  }
  // A scaffold carries __slot__ values until the author replaces them. The refusal must be about the
  // unfilled value itself, not a word in the scaffold's note: `site new` emits the note, and the
  // word 'placeholder' was the only thing catching an unfilled scaffold (2026-12-17).
  const unfilled = JSON.stringify(content).match(/__[a-z][a-z0-9 ]*__/i);
  if (unfilled) refuse('R23_LOREM_OR_PLACEHOLDER', `content still carries an unfilled slot '${unfilled[0]}'`);
  const gapOpts = { run: opts.run, cwd: opts.cwd ?? process.cwd() };
  gapCache.clear();
  const gaps = storyGapSection(content, gapOpts);
  const body = (content.sections || []).map((s) => {
    const fn = SECTION[s.archetype];
    if (!fn) refuse('R18_UNKNOWN_TOKEN', `unknown archetype '${s.archetype}'`);
    const html = fn(s);
    return s.id ? html.replace('<section ', `<section id="${esc(s.id)}" `) : html;
  }).join('\n');
  if (!body) refuse('R22_SECTION_NO_ARTIFACT', 'no sections');

  const rootVars = [
    ['ink', tokens.surface.ink.value], ['panel', tokens.surface.panel.value], ['raise', tokens.surface.raise.value],
    ['text', tokens.text.text.value], ['soft', tokens.text.soft.value], ['muted', tokens.text.muted.value], ['faint', tokens.text.faint.value],
    ['line', tokens.line.line_1.value],
    ['accent', tokens.accent.accent.value], ['accent-soft', tokens.accent.accent_soft.value],
    ['accent-phrase', tokens.accent.accent_phrase.value],
    ['state-verified', tokens.state.verified.value], ['state-measured', tokens.state.measured.value], ['state-refused', tokens.state.refused.value],
    ['sans', tokens.type.sans.value], ['mono', tokens.type.mono.value],
    ['ease', tokens.motion.ease.value], ['gutter', tokens.space.gutter.value], ['inset', tokens.space.inset.value],
    ['radius', tokens.radius.md.value], ['wrap', tokens.layout.wrap.value], ['measure', tokens.layout.measure.value],
  ].map(([k, v]) => `--${k}:${v}`).join(';');

  return `<!doctype html>
<html lang="${esc(content.site.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(content.site.title)}</title>
<meta name="description" content="${esc(content.site.description || '')}">
<meta name="spec-version" content="${esc(grammar.spec_version)}">
<style>
:root{${rootVars}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ink);color:var(--text);font-family:var(--sans);font-size:1rem;line-height:1.65}
h1,h2,h3{margin:0 0 .5em;font-weight:800;letter-spacing:-.02em;line-height:1.1;overflow-wrap:anywhere;hyphens:auto}
h1{font-size:clamp(2.6rem,5.12vw,4.61rem);line-height:.94}
h2{font-size:clamp(1.6rem,2.6vw,2.2rem)}
h3{font-size:1.15rem}
p{margin:0 0 1em;max-width:var(--measure);overflow-wrap:anywhere}
a{color:var(--accent)}
.kicker,.eyebrow{font-family:var(--mono);font-size:.69rem;letter-spacing:.158em;text-transform:uppercase;color:var(--faint)}
.accent-phrase{font-style:normal;background:var(--accent-phrase);-webkit-background-clip:text;background-clip:text;color:transparent}
main,header,footer{max-width:var(--wrap);margin-inline:auto;padding-inline:var(--gutter);min-width:0}
section{padding-block:clamp(2.5rem,6vh,5rem);min-width:0}
.hero{display:grid;gap:clamp(1.5rem,3vw,2.5rem);grid-template-columns:minmax(0,1fr);padding-block:clamp(2rem,5vh,4rem);min-width:0}
.cta-row{display:flex;flex-wrap:wrap;gap:.75rem;margin:0}
.cta{display:inline-block;padding:.7em 1.1em;border-radius:var(--radius);text-decoration:none;font-family:var(--mono);font-size:.8rem;letter-spacing:.04em;border:1px solid var(--line)}
.cta.is-primary{background:var(--accent);color:var(--ink);border-color:transparent}
.cta.is-ghost{color:var(--text)}
.exit{display:flex;flex-wrap:wrap;gap:.5rem 1.2rem;margin:1rem 0 0;max-width:none}
.exit a{font-family:var(--mono);font-size:.75rem;letter-spacing:.04em;text-decoration:none;border-bottom:1px solid var(--line);padding-bottom:.15em}
.exit a:hover{border-bottom-color:var(--accent)}
.ask{font-size:1.05rem;color:var(--soft)}
.caption{font-size:1.05rem;color:var(--soft);max-width:var(--measure)}
.claim,.instrument-section,.close{scroll-margin-top:2rem}
.close{padding-block-end:clamp(3rem,8vh,6rem)}
.opener{padding-block:clamp(2rem,5vh,3.5rem)}
.lede{font-size:1.2rem;line-height:1.55;color:var(--soft);max-width:var(--measure)}
.compare,.ledger,.gallery{scroll-margin-top:2rem}
.receipt{font-family:var(--mono);font-size:.72rem;letter-spacing:.06em}
.table-scroll{max-width:100%;overflow-x:auto;overscroll-behavior-x:contain}
table{width:100%;border-collapse:collapse;table-layout:fixed}
th,td{text-align:left;padding:.5em .6em;border-bottom:1px solid var(--line);overflow-wrap:anywhere;vertical-align:top}
th{font-family:var(--mono);font-size:.68rem;letter-spacing:.1em;text-transform:uppercase;color:var(--faint);font-weight:500}
caption{font-family:var(--mono);font-size:.68rem;letter-spacing:.1em;text-transform:uppercase;color:var(--faint);text-align:left;padding-bottom:.5em}
.mono{font-family:var(--mono);white-space:nowrap}
.fig-grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))}
figure{margin:0}
figcaption{font-family:var(--mono);font-size:.7rem;color:var(--faint)}
footer{padding-block:2rem;color:var(--faint);font-family:var(--mono);font-size:.72rem}
${INSTRUMENT_CSS}
.fig-body{max-width:100%;overflow-x:auto}
.fig-body svg,figure canvas{max-width:100%;height:auto;display:block}
.exhibit-controls{display:flex;gap:.5rem;margin:0 0 .75rem}
.exhibit-controls button{font-family:var(--mono);font-size:.72rem;padding:.35em .7em;border:1px solid var(--line);background:var(--panel);color:var(--text);border-radius:var(--radius);cursor:pointer}
.exhibit-controls button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.fig-body .node-label,.fig-body .edge-label,.fig-body .plate-label,.fig-body .item-label,.fig-body .item-value,.fig-body .exhibit-question,.fig-body .plate-subject-label,.fig-body .frame-trace,.fig-body .delta-label{fill:var(--text);font-family:var(--mono);font-size:.68rem}
.fig-body .edge-label,.fig-body .item-value{fill:var(--muted)}
.fig-body .frame-trace{fill:var(--faint);font-size:.6rem}
.fig-body .exhibit-question{fill:var(--text);font-size:.8rem}
.fig-body rect,.fig-body circle{fill:var(--panel);stroke:var(--line);stroke-width:1}
.fig-body rect.state-verified{fill:var(--state-verified)}
.fig-body rect.state-measured{fill:var(--state-measured)}
.fig-body rect.state-pending{fill:var(--panel)}
.fig-body rect.state-refused{fill:var(--state-refused)}
.fig-body .exhibit-bar{fill:var(--accent-soft)}
.fig-body .edge,.fig-body .row-rule,.fig-body .plate-leader,.fig-body .delta-axis{stroke:var(--line);stroke-width:1.2}
.fig-body .plate-dot{fill:var(--accent)}
.fig-body .plate-subject{fill:var(--panel)}
.fig-body .delta-label{fill:var(--accent)}
@media (max-width:40rem){.fig-diagram{display:none}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.001ms!important;transition-duration:.001ms!important}}
${gaps ? GAP_CSS + '\n' : ''}</style>
</head>
<body>
<header><p class="kicker">${esc(content.site.mast || '')}</p></header>
<main>
${body}${gaps ? '\n' + gaps : ''}
</main>
<footer>Built from spec ${esc(grammar.spec_version)}; every value resolves to a token.</footer>
</body>
</html>`;
}

// ---------- CLI ----------
if (import.meta.main) {
  const [, , inFile, outFile] = process.argv;
  if (!inFile || !outFile) {
    console.error('usage: render.mjs <content.json> <out.html> [--spec DIR]');
    process.exit(2);
  }
  const content = JSON.parse(readFileSync(inFile, 'utf8'));
  try {
    const html = renderSite(content);
    writeFileSync(outFile, html);
    console.log(JSON.stringify({ ok: true, out: outFile, bytes: Buffer.byteLength(html), spec: grammar.spec_version }));
  } catch (e) {
    if (e instanceof Refusal) {
      console.log(JSON.stringify({ ok: false, refused: e.code, detail: e.detail }));
      process.exit(3);
    }
    throw e;
  }
}

export { renderSite, GAP_STATUS_WORDS };
