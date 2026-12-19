/**
 * Renderer for the flywheel scene catalogue items (class canvas_scene): a static rest-state SVG built
 * from the port's own draw call list and dot state, an accessible list, and the animation script
 * (scenes/client.iife.js + a mount call). The rest state is the original's renderStatic frame (t = 4.2).
 *
 * License: derived from agentic_coding_flywheel_setup (apps/web/public/presentation/scene.js),
 * Copyright (c) 2026 Jeffrey Emanuel, MIT License with OpenAI/Anthropic Rider. The full license,
 * which applies to this file, is ./LICENSE in this directory.
 */
import { createHexField } from './hex.mjs';
import { createField } from './field.mjs';
import { createWheel } from './wheel.mjs';
import { createCells } from './cells.mjs';
import { createOrbit } from './orbit.mjs';
import { COL } from './colors.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCENES = {
  scene_field: { make: createField, what: '420 points resting on the drafting grid' },
  scene_wheel: { make: createWheel, what: 'the flywheel rim turning, scale marks fixed' },
  scene_hex: { make: createHexField, what: 'a crowded labor pool around six scarce nodes' },
  scene_cells: { make: createCells, what: 'six agents holding reservations on a shared grid' },
  scene_orbit: { make: createOrbit, what: 'streams narrowed at gates; what survives lands in the middle' },
};

const HERE = dirname(fileURLToPath(import.meta.url));
const CLIENT = readFileSync(join(HERE, 'client.iife.js'), 'utf8');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n2 = (v) => String(Math.round(Number(v) * 100) / 100);

function opsToPath(ops) {
  let d = '';
  for (const op of ops) {
    if (op[0] === 'm') d += `M${n2(op[1])} ${n2(op[2])}`;
    else if (op[0] === 'l') d += `L${n2(op[1])} ${n2(op[2])}`;
    else if (op[0] === 'a') {
      const [, cx, cy, r, a0, a1] = op;
      const x0 = cx + Math.cos(a0) * r;
      const y0 = cy + Math.sin(a0) * r;
      const x1 = cx + Math.cos(a1) * r;
      const y1 = cy + Math.sin(a1) * r;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      d += `M${n2(x0)} ${n2(y0)}A${n2(r)} ${n2(r)} 0 ${large} 1 ${n2(x1)} ${n2(y1)}`;
    } else if (op[0] === 'z') d += 'Z';
  }
  return d;
}

const isFullCircle = (ops) => ops.length === 1 && ops[0][0] === 'a' && Math.abs(ops[0][5] - ops[0][4] - Math.PI * 2) < 1e-6;

function svgFromCalls(calls) {
  const defs = [];
  const out = [];
  let gid = 0;
  for (const c of calls) {
    if (c.k === 'fill') {
      if (c.fillStyle && c.fillStyle.k === 'grad') {
        const b = c.fillStyle.box;
        const id = `sg${gid++}`;
        const stops = c.fillStyle.stops.map(([at, col]) => `<stop offset="${at}" stop-color="${col}"/>`).join('');
        defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n2(b[3])}" cy="${n2(b[4])}" r="${n2(b[5])}">${stops}</radialGradient>`);
        if (isFullCircle(c.ops)) {
          const a = c.ops[0];
          out.push(`<circle cx="${n2(a[1])}" cy="${n2(a[2])}" r="${n2(a[3])}" fill="url(#${id})" opacity="${n2(c.alpha)}"/>`);
        } else {
          out.push(`<path d="${opsToPath(c.ops)}" fill="url(#${id})" opacity="${n2(c.alpha)}"/>`);
        }
      } else if (isFullCircle(c.ops)) {
        const a = c.ops[0];
        out.push(`<circle cx="${n2(a[1])}" cy="${n2(a[2])}" r="${n2(a[3])}" fill="${c.fillStyle}" opacity="${n2(c.alpha)}"/>`);
      } else {
        out.push(`<path d="${opsToPath(c.ops)}" fill="${c.fillStyle}" opacity="${n2(c.alpha)}"/>`);
      }
    } else if (c.k === 'stroke') {
      const dash = c.dash && c.dash.length ? ` stroke-dasharray="${c.dash.map(n2).join(' ')}"` : '';
      if (isFullCircle(c.ops)) {
        const a = c.ops[0];
        out.push(`<circle cx="${n2(a[1])}" cy="${n2(a[2])}" r="${n2(a[3])}" fill="none" stroke="${c.strokeStyle}" stroke-width="${n2(c.width ?? 1)}" opacity="${n2(c.alpha)}"${dash}/>`);
      } else {
        out.push(`<path d="${opsToPath(c.ops)}" fill="none" stroke="${c.strokeStyle}" stroke-width="${n2(c.width ?? 1)}" opacity="${n2(c.alpha)}"${dash}/>`);
      }
    } else if (c.k === 'strokeRect') {
      const dash = c.dash && c.dash.length ? ` stroke-dasharray="${c.dash.map(n2).join(' ')}"` : '';
      out.push(`<rect x="${n2(c.x)}" y="${n2(c.y)}" width="${n2(c.w)}" height="${n2(c.h)}" fill="none" stroke="${c.strokeStyle}" stroke-width="${n2(c.width ?? 1)}" opacity="${n2(c.alpha)}"${dash}/>`);
    } else if (c.k === 'fillText') {
      const m = /([0-9.]+)px/.exec(c.font ?? '');
      const size = m ? m[1] : '11';
      const anchor = c.textAlign === 'center' ? 'middle' : c.textAlign === 'end' ? 'end' : 'start';
      const baseline = c.textBaseline === 'bottom' ? 'text-after-edge' : c.textBaseline === 'top' ? 'text-before-edge' : 'auto';
      out.push(`<text x="${n2(c.x)}" y="${n2(c.y)}" fill="${c.fillStyle}" opacity="${n2(c.alpha)}" font-family="ui-monospace, Menlo, monospace" font-size="${size}" text-anchor="${anchor}" dominant-baseline="${baseline}">${esc(c.text)}</text>`);
    }
  }
  return { defs, out };
}

function dotsSvg(s, colors) {
  const col = colors;
  const out = [];
  for (let i = 0; i < 420; i++) {
    if (s.KD[i] !== 1 || s.A[i] < 0.05) continue;
    out.push(`<circle cx="${n2(s.X[i])}" cy="${n2(s.Y[i])}" r="${n2(s.SZ[i] * 3.4)}" fill="${col.accent}" opacity="${n2(Math.min(s.A[i], 1) * 0.15)}"/>`);
  }
  for (let k = 0; k < 2; k++) {
    for (let i = 0; i < 420; i++) {
      if (s.KD[i] !== k || s.A[i] < 0.012) continue;
      out.push(`<circle cx="${n2(s.X[i])}" cy="${n2(s.Y[i])}" r="${n2(s.SZ[i])}" fill="${k ? col.accent : col.ink}" opacity="${n2(Math.min(s.A[i], 1))}"/>`);
    }
  }
  return out;
}

export function renderScene(id, data) {
  const spec = SCENES[id];
  if (!spec) return { ok: false, code: 'R34_VISUAL_NOT_IN_CATALOG', detail: `scene item '${id}' not in the catalogue` };
  const w = 640;
  const h = 360;
  const u = 14;
  const col = { ...COL, ...(data.theme ?? {}) };
  const port = spec.make({ w, h, u, colors: col });
  port.still();
  const calls = port.draw(1);
  const { defs, out } = svgFromCalls(calls);
  const dots = dotsSvg(port.state, col);
  const body = out.join('') + dots.join('');
  const defsXml = defs.length ? `<defs>${defs.join('')}</defs>` : '';
  const title = data.title ?? id;
  const svg = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(title)}">${defsXml}${body}</svg>`;
  const prims = (body.match(/<(?:circle|rect|path|line|text|polyline|polygon)\b/g) ?? []).length;
  const labels = Array.isArray(data.labels) ? data.labels.length : 0;
  const rows = Array.isArray(data.equivalent)
    ? data.equivalent.map(String)
    : Array.isArray(data.labels)
      ? data.labels.map((l) => String(l))
      : [
          `${spec.what}, shown at rest: ${prims} marks from the same 420-point field.`,
          `Live view: ${data.caption ?? title}`,
        ];
  // Find this figure's own canvas from the running script tag, falling back to the standalone id: a page
  // can hold two of the same scene, and the page layer names each canvas with its own instance id.
  const script = `${CLIENT}\n;(function(){var sc=document.currentScript,host=sc&&sc.closest?sc.closest('figure'):null,c=(host&&host.querySelector('canvas'))||document.getElementById(${JSON.stringify(`${id}-canvas`)});window.__ompSceneMount(c, ${JSON.stringify(id)}, ${w}, ${h}, ${u}, ${JSON.stringify(col)});})();`;
  if (script.length > 65536) return { ok: false, code: 'R46_JS_BUDGET_EXCEEDED', detail: `scene script ${script.length} > 65536` };
  return {
    ok: true,
    id,
    width: w,
    height: h,
    svg,
    equivalent: { kind: 'list', rows, count: rows.length },
    labels,
    primitives: prims,
    js_bytes: script.length,
    js_budget_bytes: 65536,
    title,
    script,
  };
}
