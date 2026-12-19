#!/usr/bin/env bun
// omp-kit site check (spec v1). Every rule from refusals.json that can be proven from
// markup is proven here; the rules that need a browser are listed as TIER_B and run by
// `check --browser` where Playwright is present, or reported UNVERIFIED (never PASS).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { GAP_TOKENS, GAP_WORDS, deriveGapStatus, readBeadRecords } from './render.mjs';
import { checkCredits, loadJsmIndex } from '../../skills/frontend-foundations/scripts/credits.mjs';

const here = dirname(new URL(import.meta.url).pathname);
const SPEC_DIR = resolve(process.argv.includes('--spec')
  ? process.argv[process.argv.indexOf('--spec') + 1]
  : join(here, '../../skills/frontend-foundations/reference/spec/v1'));
const tokens = JSON.parse(readFileSync(join(SPEC_DIR, 'tokens.json'), 'utf8'));

// ---------- colour maths (CIEDE2000) ----------
const hex = (h) => {
  const s = h.trim().replace('#', '');
  const f = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) / 255);
};
const lab = (rgb) => {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = rgb.map(lin);
  let x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  let y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 1.0;
  let z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  [x, y, z] = [f(x), f(y), f(z)];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const de00 = (h1, h2) => {
  const [L1, a1, b1] = lab(hex(h1)), [L2, a2, b2] = lab(hex(h2));
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = a1 * (1 + G), a2p = a2 * (1 + G);
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const deg = (r) => (r * 180) / Math.PI, rad = (d) => (d * Math.PI) / 180;
  let h1p = deg(Math.atan2(b1, a1p)) % 360; if (h1p < 0) h1p += 360;
  let h2p = deg(Math.atan2(b2, a2p)) % 360; if (h2p < 0) h2p += 360;
  const dL = L2 - L1, dC = C2p - C1p;
  let dh = h2p - h1p;
  if (Math.abs(dh) > 180) dh -= Math.sign(dh) * 360;
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dh) / 2);
  const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
  let hb = (h1p + h2p) / 2;
  if (Math.abs(h1p - h2p) > 180) hb += 180;
  const T = 1 - 0.17 * Math.cos(rad(hb - 30)) + 0.24 * Math.cos(rad(2 * hb)) + 0.32 * Math.cos(rad(3 * hb + 6)) - 0.2 * Math.cos(rad(4 * hb - 63));
  const SL = 1 + (0.015 * (Lb - 50) ** 2) / Math.sqrt(20 + (Lb - 50) ** 2);
  const SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * T;
  const RT = -2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7)) * Math.sin(rad(60 * Math.exp(-(((hb - 275) / 25) ** 2))));
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
};

// ---------- helpers ----------
const strip = (html) => html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
const sections = (html) => [...html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/g)].map((m) => m[0]);
const styleBlock = (html) => (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

const checks = [];
const add = (code, fn) => checks.push({ code, fn });

// ---------- token-level ----------
// These three read the registry, so they take the token set as an argument; runChecks defaults it to the
// spec loaded above, and the planted-negative suite passes a mutated copy instead.
add('R04_ACCENT_HUE_AS_STATE', (html, tk) => {
  const states = ['verified', 'measured', 'refused'].map((k) => [k, tk.state[k].value]);
  const accents = [tk.accent.accent.value, tk.accent.accent_soft.value];
  const bad = states.filter(([, v]) => accents.some((a) => a.toLowerCase() === v.toLowerCase()));
  return { ok: bad.length === 0, detail: bad.map(([k, v]) => `${k}=${v} is the accent`) };
});
add('R05_STATE_TEXT_COLLISION', (html, tk) => {
  const texts = Object.entries(tk.text).map(([k, v]) => [k, v.value]);
  const bad = [];
  for (const s of ['verified', 'measured', 'refused']) {
    for (const [k, v] of texts) {
      const d = de00(tk.state[s].value, v);
      if (d < 10) bad.push(`${s} vs text.${k} dE00=${d.toFixed(1)}`);
    }
  }
  return { ok: bad.length === 0, detail: bad };
});
add('R06_STATE_LINK_COLLISION', (html, tk) => {
  const link = tk.accent.accent.value;
  const bad = ['verified', 'measured', 'refused'].filter((s) => tk.state[s].value.toLowerCase() === link.toLowerCase());
  return { ok: bad.length === 0, detail: bad.map((s) => `${s} equals the link colour`) };
});

add('R33_RAW_CSS_VALUE', (html) => {
  // The token layer is the only source of colour and type. A value is token-owned when every colour it
  // names comes through var(--...); anything left after stripping those is a literal the registry does
  // not own - the "template beside hand-written CSS" anti-pattern.
  const style = styleBlock(html);
  const colourProps = ['color', 'background', 'background-color', 'border-color', 'fill', 'stroke'];
  const stripVars = (v) => {
    let out = v;
    let i;
    while ((i = out.indexOf('var(--')) !== -1) {
      let depth = 0;
      let j = i + 3;
      for (; j < out.length; j++) {
        if (out[j] === '(') depth++;
        else if (out[j] === ')') { depth--; if (depth === 0) break; }
      }
      out = out.slice(0, i) + out.slice(j + 1);
    }
    return out;
  };
  const literal = /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|red|blue|green|gray|grey|orange|purple)\b/i;
  const bad = [];
  for (const decl of style.matchAll(/([a-z-]+)\s*:\s*([^;}]+)/g)) {
    const prop = decl[1].toLowerCase();
    const value = decl[2].trim();
    if (colourProps.includes(prop)) {
      const rest = stripVars(value);
      if (literal.test(rest)) bad.push(`${prop}:${value.slice(0, 24)}`);
    } else if (prop === 'font-family') {
      if (!/^var\(--[a-z0-9-]+\)$/i.test(value) && !/^(inherit|initial|unset)$/i.test(value)) bad.push(`font-family:${value.slice(0, 24)}`);
    }
  }
  return { ok: bad.length === 0, detail: bad.slice(0, 4) };
});

// ---------- markup ----------
// ---------- markup ----------
add('R02_TWO_ACCENT_PHRASES', (html) => {
  const n = (html.match(/class="accent-phrase"/g) || []).length;
  return { ok: n === 1, detail: `${n} accent phrases` };
});
add('R03_NO_ACCENT_PHRASE', (html) => {
  const h1 = (html.match(/<h1[^>]*>[\s\S]*?<\/h1>/) || [])[0] || '';
  return { ok: /class="accent-phrase"/.test(h1), detail: 'h1 without an accent phrase' };
});
add('R01_NO_RECEIPT', (html) => {
  const bad = sections(html).filter((s) => /class="claim"/.test(s) && !/class="receipt"/.test(s));
  return { ok: bad.length === 0, detail: `${bad.length} claims without a receipt` };
});
add('R24_CLAIM_UNRESOLVED', (html) => {
  const have = ids(html);
  const missing = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]).filter((id) => id && id !== 'top' && !have.has(id));
  return { ok: missing.length === 0, detail: [...new Set(missing)] };
});
add('R25_HEADING_SKIP', (html) => {
  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
  const h1 = levels.filter((l) => l === 1).length;
  let skip = null;
  for (let i = 1; i < levels.length; i++) if (levels[i] - levels[i - 1] > 1) skip = `h${levels[i - 1]} → h${levels[i]}`;
  return { ok: h1 === 1 && !skip, detail: [h1 !== 1 ? `${h1} h1 elements` : null, skip].filter(Boolean) };
});
add('R19_RAW_LITERAL', (html) => {
  const body = strip(html);
  const inline = [...body.matchAll(/style="([^"]*)"/g)].map((m) => m[1]).filter((s) => /#[0-9a-fA-F]{3,8}\b/.test(s) || /font-family\s*:(?!\s*var\()/.test(s));
  return { ok: inline.length === 0, detail: inline.slice(0, 3) };
});
add('R09_REMOTE_ASSET', (html) => {
  // The rule's condition is "any remote font, image, script or stylesheet origin": what the page LOADS.
  // That is a src attribute, a <link> href, or a css url(). A plain <a href> is a citation the reader may
  // follow, and the old scan refused every one of them, so a page that cited its source could not pass
  // (2026-12-18). The planted negatives cover a remote stylesheet link and a remote image src.
  const hits = [
    ...[...html.matchAll(/\bsrc\s*=\s*"(https?:\/\/[^"]+)"/gi)].map((m) => m[1]),
    ...[...html.matchAll(/<link\b[^>]*\bhref\s*=\s*"(https?:\/\/[^"]+)"/gi)].map((m) => m[1]),
    ...[...html.matchAll(/url\(\s*["']?(https?:\/\/[^)"']+)/gi)].map((m) => m[1]),
  ];
  return { ok: hits.length === 0, detail: hits.slice(0, 3) };
});
add('R08_RASTER_IN_FOLD', (html) => {
  const first = sections(html)[0] || '';
  const bad = /<img\b[^>]*src="[^"]+\.(png|jpe?g|webp|gif|avif)"/i.test(first);
  return { ok: !bad, detail: bad ? 'raster image in the hero' : '' };
});
add('R15_HERO_WITHOUT_INSTRUMENT', (html) => {
  const hero = sections(html).find((s) => /class="hero"/.test(s)) || '';
  const ok = /data-instrument="/.test(hero);
  return { ok, detail: ok ? '' : 'hero has no instrument' };
});
add('R16_INSTRUMENT_NO_REST_STATE', (html) => {
  const figs = [...html.matchAll(/<figure[^>]*data-instrument="([a-z_]+)"[\s\S]*?<\/figure>/g)];
  const bad = figs.filter(([body]) => !/inst-fallback|<pre|<table|<ol/.test(body)).map(([, id]) => id);
  return { ok: bad.length === 0, detail: bad };
});
add('R22_SECTION_NO_ARTIFACT', (html) => {
  // The hazard is read-read-read rhythm: more than two consecutive prose-only sections.
  const isProse = (s) => !/class="close"/.test(s) && !/data-instrument=|class="table-scroll"|<figure|<pre|class="ledger"|class="fig-grid"/.test(s);
  let run = 0, worst = 0;
  for (const s of sections(html)) { run = isProse(s) ? run + 1 : 0; worst = Math.max(worst, run); }
  return { ok: worst <= 2, detail: `${worst} consecutive prose-only sections` };
});
add('R26_CTA_BELOW_FOLD', (html) => {
  const hero = sections(html).find((s) => /class="hero"/.test(s)) || '';
  return { ok: /class="cta is-primary"/.test(hero), detail: 'no primary CTA in the hero' };
});
add('R20_TABLE_NO_SCOPE', (html) => {
  const ths = [...html.matchAll(/<th\b[^>]*>/g)].map((m) => m[0]);
  const bad = ths.filter((t) => !/\bscope=/.test(t));
  return { ok: bad.length === 0, detail: `${bad.length} th without scope` };
});
add('R21_TABLE_NO_SCROLLER', (html) => {
  // Instrument fallbacks wrap their own cells at narrow widths; page tables need a scroller.
  const body = html.replace(/<figure[^>]*data-instrument="[a-z_]+"[\s\S]*?<\/figure>/g, '');
  const tables = (body.match(/<table\b/g) || []).length;
  const wraps = (body.match(/class="table-scroll"/g) || []).length;
  return { ok: tables <= wraps, detail: `${tables} tables, ${wraps} scroll wrappers` };
});
add('R11_SCROLL_REGION_UNFOCUSABLE', (html) => {
  const regions = [...html.matchAll(/<div class="(?:table-scroll|inst-ledger-wrap)"[^>]*>/g)].map((m) => m[0]);
  const bad = regions.filter((r) => !/tabindex=/.test(r));
  return { ok: bad.length === 0, detail: `${bad.length} scroll regions without tabindex` };
});
add('R10_NESTED_SCROLLER', (html) => {
  // One scrolling ancestor per object: a section may not hold two scrollers.
  const bad = sections(html).filter((s) => (s.match(/class="(?:table-scroll|inst-ledger-wrap)"/g) || []).length > 1);
  return { ok: bad.length === 0, detail: `${bad.length} sections with more than one scroller` };
});
add('R07_UNDECLARED_FACE', (html) => {
  const css = styleBlock(html);
  const decls = [...css.matchAll(/font-family\s*:\s*([^;}]+)/g)].map((m) => m[1].trim());
  const bad = decls.filter((d) => !/^var\(--(?:c-)?(?:sans|mono)\)/.test(d) && !/^(inherit|monospace|ui-monospace)$/.test(d));
  return { ok: bad.length === 0, detail: bad.slice(0, 3) };
});
add('R31_INSTRUMENT_UNSOURCED', (html) => {
  // An instrument whose rows mostly say "not recorded" is an empty artifact dressed as evidence.
  const figs = [...html.matchAll(/<figure[^>]*data-instrument="([a-z_]+)"[\s\S]*?<\/figure>/g)];
  const bad = [];
  for (const [, id] of figs) {
    const body = html.slice(html.indexOf(`data-instrument="${id}"`));
    const fig = body.slice(0, body.indexOf('</figure>'));
    const rows = (fig.match(/<tr\b/g) || []).length;
    const missing = (fig.match(/not recorded/gi) || []).length;
    if (rows >= 2 && missing * 2 >= rows) bad.push(`${id}: ${missing}/${rows} rows unsourced`);
  }
  return { ok: bad.length === 0, detail: bad };
});
add('R29_CLASS_WITHOUT_RULE', (html) => {
  const body = strip(html);
  const css = styleBlock(html);
  const used = new Set();
  for (const m of body.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (c) used.add(c);
  const escape = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bad = [...used].filter((c) => !new RegExp('\\.' + escape(c) + '(?![\\w-])').test(css));
  return { ok: bad.length === 0, detail: bad };
});
add('R23_LOREM_OR_PLACEHOLDER', (html) => {
  const t = html.toLowerCase();
  const bad = ['lorem', 'ipsum', 'placeholder', 'example.com'].filter((w) => t.includes(w));
  const unfilled = html.match(/__[a-z][a-z0-9 ]*__/i);
  if (unfilled) bad.push(`unfilled slot ${unfilled[0]}`);
  return { ok: bad.length === 0, detail: bad };
});
add('R27_VERSION_MISMATCH', (html) => {
  const m = html.match(/name="spec-version" content="([^"]+)"/);
  return { ok: !!m && m[1] === tokens.spec_version, detail: m ? m[1] : 'no spec-version meta' };
});

// ---------- story gaps (GAPSTATUS1) ----------
// A gap's status is derived from the tracker, never typed: the page carries a bead id and a
// token from the fixed vocabulary, and the label must be the one the record produces.
const GAP_OPEN = /<(li|div|article|p|span)\b([^>]*)>/gi;
const gapClasses = (attrs) => {
  const m = attrs.match(/\bclass="([^"]*)"/i);
  return m ? m[1].split(/\s+/).filter(Boolean) : [];
};

/** Every element that claims to be a gap, with its attributes and its bounded inner markup. */
export function gapBlocks(html) {
  const blocks = [];
  for (const m of html.matchAll(GAP_OPEN)) {
    const attrs = m[2] ?? '';
    if (!gapClasses(attrs).includes('gap') && !/\bdata-gap-(?:bead|status|release|date)=/.test(attrs)) continue;
    const start = m.index + m[0].length;
    const close = new RegExp(`</${m[1]}\\s*>`, 'gi');
    close.lastIndex = start;
    const end = close.exec(html);
    blocks.push({ tag: m[1], attrs, body: end ? html.slice(start, end.index) : '' });
  }
  return blocks;
}

const gapAttr = (attrs, name) => {
  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return m ? m[1].trim() : '';
};

/** The gap's visible status label: the first `.gap-status` paragraph, tags stripped. */
function gapLabel(body) {
  const m = body.match(/<p\b[^>]*class="[^"]*\bgap-status\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  if (!m) return '';
  return m[1]
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const GAP_WORD_TEST = {
  planned: (label) => label === GAP_WORDS.planned,
  'being-built': (label) => /^being built\b/.test(label),
  shipped: (label) => /^shipped\b/.test(label),
};

/** The rendered status must be the one the bead record produces. Every gap also names a bead and
 *  uses the fixed vocabulary; the site check runs these rows with a tracker reader bound. */
export function checkGapStatus(html, readBead) {
  const findings = [];
  for (const b of gapBlocks(html)) {
    const bead = gapAttr(b.attrs, 'data-gap-bead');
    const token = gapAttr(b.attrs, 'data-gap-status');
    const label = gapLabel(b.body);
    if (!bead) {
      findings.push({ code: 'GAP_NO_BEAD', detail: label || '(no label)' });
      continue;
    }
    const record = typeof readBead === 'function' ? readBead(bead) : null;
    const expected = deriveGapStatus(record);
    if (!GAP_TOKENS.includes(token)) {
      if (!expected || expected.token === 'unknown') findings.push({ code: 'GAP_BEAD_UNREADABLE', detail: `${bead}: the tracker returned no usable record` });
      else findings.push({ code: 'GAP_STATUS_WORD', detail: `${token || '(none)'}: ${label || '(no label)'}` });
      continue;
    }
    if (!GAP_WORD_TEST[token](label)) {
      findings.push({ code: 'GAP_STATUS_WORD', detail: `${token}: ${label || '(no label)'}` });
      continue;
    }
    if (!expected || expected.token === 'unknown') {
      findings.push({ code: 'GAP_BEAD_UNREADABLE', detail: `${bead}: the tracker returned no usable record` });
      continue;
    }
    if (expected.token !== token || expected.label !== label) {
      findings.push({ code: 'GAP_STATUS_DRIFT', detail: `${bead}: page says '${token}: ${label}', the tracker says '${expected.token}: ${expected.label}'` });
    }
  }
  return { ok: findings.length === 0, findings };
}

// --- the v2 visual gates (R34, R34b, R41, R42) ---------------------------------------------
// Every rendered graphic must come from a catalogue item, and the page must say which one. The
// catalogue is read once; without it these rules report UNVERIFIED-boxed failures rather than pass.
const CATALOG = (() => {
  try {
    const dir = dirname(new URL(import.meta.url).pathname);
    return JSON.parse(readFileSync(join(dir, '..', '..', 'skills', 'frontend-foundations', 'reference', 'spec', 'v2', 'catalog.json'), 'utf8'));
  } catch { return null; }
})();
const ITEM = new Map((CATALOG?.items ?? []).map((i) => [i.id, i]));
const VISUAL_TAG = /<(svg|canvas|img|video|iframe|object|embed)\b/gi;
// An opening tag whose attribute values may contain '>': quoted runs are consumed first.
const FIGURE_OPEN = /<figure\b((?:"[^"]*"|'[^']*'|[^>])*)>/gi;
const FIGURE_BLOCK = new RegExp(FIGURE_OPEN.source + '([\\s\\S]*?)<\\/figure\\s*>', 'gi');

/** Every figure opening tag (nested ones included), and the page with every figure block removed. */
function figureBlocks(html) {
  const openTags = [...html.matchAll(FIGURE_OPEN)].map((m) => {
    const attrs = m[1] ?? '';
    const named = [...attrs.matchAll(/data-(?:visual|instrument)="([^"]*)"/gi)].map((x) => x[1]);
    return { attrs, named };
  });
  // For role checks, each opening tag owns the text up to the next closing tag.
  const bodies = [...html.matchAll(new RegExp(FIGURE_OPEN.source + '([\\s\\S]*?)<\\/figure\\s*>', 'gi'))].map((m) => ({ attrs: m[1] ?? '', body: m[2] ?? '' }));
  const remainder = html.replace(FIGURE_BLOCK, ' ');
  const loose = [...remainder.matchAll(VISUAL_TAG)].map((m) => m[1].toLowerCase());
  return { openTags, bodies, loose };
}

/** Every figure as its own bounded block, plus the page with the figures removed (so a visual that
 *  sits after </figure> is not attributed to the figure before it). Case-insensitive: HTML tags are. */

add('R34_VISUAL_NOT_IN_CATALOG', (html) => {
  const { bodies, loose } = figureBlocks(html);
  const bad = loose.map((t) => `${t} outside any figure`);
  for (const b of bodies) {
    const tags = [...b.body.matchAll(VISUAL_TAG)].map((m) => m[1].toLowerCase());
    const named = [...b.attrs.matchAll(/data-(?:visual|instrument)="([^"]*)"/gi)];
    if (tags.length && named.length === 0) bad.push(`${tags[0]} in a figure that names no catalogue item`);
  }
  return { ok: bad.length === 0, detail: bad };
});

/** id or id@N, nothing else: a third @ segment or a non-numeric version is unknown. */
const parseNamed = (v) => {
  const m = String(v).match(/^([^@]+)(?:@(\d+))?$/);
  return m ? { id: m[1], version: m[2] === undefined ? null : Number(m[2]) } : null;
};

add('R34b_VISUAL_VERSION_UNKNOWN', (html) => {
  const { openTags } = figureBlocks(html);
  const unknown = [];
  for (const b of openTags) {
    for (const v of b.named) {
      const p = parseNamed(v);
      if (!p) { unknown.push(v); continue; }
      const item = ITEM.get(p.id);
      if (!item) { unknown.push(v); continue; }
      if (p.version !== null && p.version !== item.version) unknown.push(v);
    }
  }
  return { ok: unknown.length === 0, detail: [...new Set(unknown)] };
});

add('R41_ROLE_ARIA_MISMATCH', (html) => {
  const { bodies } = figureBlocks(html);
  const wrong = [];
  for (const b of bodies) {
    const namedIds = [...b.attrs.matchAll(/data-(?:visual|instrument)="([^"]*)"/gi)].map((x) => x[1]);
    for (const v of namedIds) {
      const p = parseNamed(v);
      const item = p ? ITEM.get(p.id) : null;
      if (!item) continue;
      // A figure can carry a decorative canvas beside its named rest drawing: the scene renderer
      // emits the still SVG (role=img + aria-label) and the animation canvas (aria-hidden, since it
      // repeats the still). Judge the visual elements: hidden from AT when every drawing is
      // aria-hidden, named when one carries an aria-label. Reading the whole figure block as hidden
      // made every canvas_scene figure fail its own renderer's output (2026-12-18).
      const els = [...b.body.matchAll(/<(svg|canvas|img)\b[^>]*>/gi)].map((m) => m[0]);
      const hidden = els.length ? els.every((t) => /aria-hidden="true"/i.test(t)) : /aria-hidden="true"/i.test(b.body);
      const hasName = /aria-label="[^"]+"/i.test(b.body);
      if (item.role === 'decorative' && !hidden) wrong.push(`${v}: decorative but exposed`);
      if (item.role === 'informative' && hidden) wrong.push(`${v}: informative but aria-hidden`);
      if (item.role === 'informative' && !hasName) wrong.push(`${v}: informative with no accessible name`);
    }
  }
  return { ok: wrong.length === 0, detail: wrong };
});

add('R42_DUPLICATE_VISUAL_DATA', (html) => {
  const { openTags } = figureBlocks(html);
  const sources = [];
  for (const b of openTags) for (const m of b.attrs.matchAll(/data-source="([^"]*)"/gi)) sources.push(m[1]);
  const seen = new Map();
  const dup = [];
  for (const s of sources) {
    if (seen.has(s)) dup.push(s);
    seen.set(s, true);
  }
  return { ok: dup.length === 0, detail: dup };
});

export const TIER_B = ['R12_OVERFLOW_AT_200', 'R13_CONTROL_OVERRIDES_TYPE', 'R14_FOLD_UNMEASURED', 'R17_NO_REDUCED_MOTION'];

const declaredFaces = [tokens.type.sans.value, tokens.type.mono.value].map((v) => v.split(',')[0].replace(/["']/g, '').trim());

/** Adds the browser tier. Absent Playwright reports UNVERIFIED, which is never a pass. */
export async function withBrowserTier(file, res) {
  let tierB;
  try {
    const { measureTierB } = await import('./tierb.mjs');
    tierB = await measureTierB(file, declaredFaces);
  } catch (e) {
    const reason = String(e && e.message ? e.message : e);
    const unverified = TIER_B.map((code) => ({ code, ok: false, unverified: true, detail: reason === 'PLAYWRIGHT_ABSENT' ? 'UNVERIFIED: playwright is not installed here' : `UNVERIFIED: ${reason}` }));
    return { ...res, ok: false, unverified: unverified.length, failed: [...res.failed, ...unverified], results: [...res.results, ...unverified] };
  }
  const failed = tierB.filter((r) => !r.ok);
  const results = [...res.results, ...tierB];
  return { ok: res.failed.length === 0 && failed.length === 0, passed: results.filter((r) => r.ok).length, total: results.length, failed: [...res.failed, ...failed], results };
}

/**
 * The credit rules (CREDIT1): a story's install items name their author, source and license, a
 * JSM-library skill names Jeffrey Emanuel's paid service, and the rendered page shows the same
 * credit next to every install line. Run beside the markup rules; `story` is the parsed story data,
 * `page` the rendered bytes (null when only the data is checked).
 */
export function runCreditChecks(story, { jsm = loadJsmIndex(), page = null } = {}) {
  if (!story) return { ok: true, results: [], failed: [] };
  const { findings } = checkCredits(story, { jsm, page });
  const results = findings.map((f) => ({ code: f.code, ok: false, detail: `${f.path}: ${f.detail}` }));
  return { ok: results.length === 0, results, failed: results };
}

export function runChecks(html, tk = tokens, opts = {}) {
  const results = checks.map(({ code, fn }) => {
    try { const r = fn(html, tk); return { code, ok: !!r.ok, detail: r.detail }; }
    catch (e) { return { code, ok: false, detail: `threw: ${e.message}` }; }
  });
  // The gap rules need bead records; without a reader they are not counted rather than passed blindly.
  if (typeof opts.readBead === 'function') {
    const gap = checkGapStatus(html, opts.readBead);
    for (const code of ['GAP_NO_BEAD', 'GAP_STATUS_WORD', 'GAP_BEAD_UNREADABLE', 'GAP_STATUS_DRIFT']) {
      const hits = gap.findings.filter((f) => f.code === code);
      results.push({ code, ok: hits.length === 0, detail: hits.map((f) => f.detail) });
    }
  }
  // Credit findings append to the markup results, so `site check` reports one list and one verdict.
  results.push(...runCreditChecks(opts.story ?? null, { jsm: opts.jsm ?? loadJsmIndex(), page: opts.page ?? html }).results);
  const failed = results.filter((r) => !r.ok);
  return { ok: failed.length === 0, passed: results.length - failed.length, total: results.length, failed, results };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const skip = new Set(['--story', '--jsm-index', '--spec']);
  const file = args.find((a, i) => !a.startsWith('--') && !skip.has(args[i - 1]));
  const storyPath = flag('--story');
  if (!file && !storyPath) { console.error('usage: check.mjs <page.html> [--story story.json] [--jsm-index file] [--browser]'); process.exit(2); }
  const html = file ? readFileSync(file, 'utf8') : '';
  const story = storyPath ? JSON.parse(readFileSync(storyPath, 'utf8')) : null;
  const jsmIndex = flag('--jsm-index');
  // With no page, only the credit rules apply: the markup rules measure bytes that do not exist yet.
  const jsm = jsmIndex ? loadJsmIndex(jsmIndex) : loadJsmIndex();
  const ids = file ? [...new Set(gapBlocks(html).map((b) => gapAttr(b.attrs, 'data-gap-bead')).filter(Boolean))] : [];
  const records = await readBeadRecords(ids);
  const readBead = (id) => (records.has(id) ? records.get(id) : null);
  let res = file
    ? runChecks(html, tokens, { readBead, story, jsm, page: html })
    : (() => { const credit = runCreditChecks(story, { jsm, page: null }); return { ...credit, passed: 0, total: credit.results.length }; })();
  if (file && args.includes('--browser')) res = await withBrowserTier(file, res);
  console.log(JSON.stringify(res, null, 1));
  const unverified = res.failed.some((f) => f.unverified);
  process.exit(res.ok ? 0 : unverified ? 2 : 1);
}
