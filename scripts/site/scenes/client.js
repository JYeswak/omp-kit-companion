/**
 * Browser client for the five flywheel presentation scenes (scripted, reduced-motion aware).
 * Bundled to client.iife.js by bun build; mounted on the figure's canvas by the bootstrap the renderer emits.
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

const MAKERS = { scene_hex: createHexField, scene_field: createField, scene_wheel: createWheel, scene_cells: createCells, scene_orbit: createOrbit };

function applyGrad(ctx, box, stops) {
  const g = ctx.createRadialGradient(box[0], box[1], box[2], box[3], box[4], box[5]);
  for (const [at, color] of stops) g.addColorStop(at, color);
  return g;
}

function pathOps(ctx, ops) {
  ctx.beginPath();
  for (const op of ops) {
    if (op[0] === 'm') ctx.moveTo(op[1], op[2]);
    else if (op[0] === 'l') ctx.lineTo(op[1], op[2]);
    else if (op[0] === 'a') ctx.arc(op[1], op[2], op[3], op[4], op[5]);
    else if (op[0] === 'z') ctx.closePath();
  }
}

function paintCalls(ctx, calls) {
  for (const c of calls) {
    if (c.k === 'fill') {
      ctx.globalAlpha = c.alpha;
      ctx.fillStyle = c.fillStyle && c.fillStyle.k === 'grad' ? applyGrad(ctx, c.fillStyle.box, c.fillStyle.stops) : c.fillStyle;
      pathOps(ctx, c.ops);
      ctx.fill();
    } else if (c.k === 'stroke') {
      ctx.globalAlpha = c.alpha;
      ctx.strokeStyle = c.strokeStyle;
      ctx.lineWidth = c.width ?? 1;
      ctx.setLineDash(c.dash ?? []);
      pathOps(ctx, c.ops);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (c.k === 'strokeRect') {
      ctx.globalAlpha = c.alpha;
      ctx.strokeStyle = c.strokeStyle;
      ctx.lineWidth = c.width ?? 1;
      ctx.setLineDash(c.dash ?? []);
      ctx.strokeRect(c.x, c.y, c.w, c.h);
      ctx.setLineDash([]);
    } else if (c.k === 'fillText') {
      ctx.globalAlpha = c.alpha;
      ctx.fillStyle = c.fillStyle;
      if (c.font) ctx.font = c.font;
      ctx.textAlign = c.textAlign ?? 'start';
      ctx.textBaseline = c.textBaseline ?? 'alphabetic';
      ctx.fillText(c.text, c.x, c.y);
    }
  }
  ctx.setLineDash([]);
}

function dotPass(ctx, s, colors) {
  for (let i = 0; i < 420; i++) {
    if (s.KD[i] !== 1 || s.A[i] < 0.05) continue;
    ctx.globalAlpha = (s.A[i] > 1 ? 1 : s.A[i]) * 0.15;
    ctx.fillStyle = colors.accent;
    ctx.beginPath();
    ctx.arc(s.X[i], s.Y[i], s.SZ[i] * 3.4, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let k = 0; k < 2; k++) {
    ctx.fillStyle = k ? colors.accent : colors.ink;
    for (let i = 0; i < 420; i++) {
      if (s.KD[i] !== k || s.A[i] < 0.012) continue;
      ctx.globalAlpha = s.A[i] > 1 ? 1 : s.A[i];
      ctx.beginPath();
      ctx.arc(s.X[i], s.Y[i], s.SZ[i], 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

export function mount(canvas, id, w, h, u, colors) {
  const make = MAKERS[id];
  if (!make || !canvas || !canvas.getContext) return false;
  const fig = canvas.closest && canvas.closest('figure');
  if (fig) {
    const rb = fig.querySelector('.fig-body');
    if (rb) rb.style.display = 'none';
  }
  const ctx = canvas.getContext('2d');
  const port = make({ w, h, u, colors });
  const draw = () => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    paintCalls(ctx, port.draw(1));
    dotPass(ctx, port.state, colors);
  };
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) {
    port.still();
    draw();
    return true;
  }
  let last = 0;
  let raf = 0;
  const frame = (now) => {
    raf = 0;
    const t = now / 1000;
    let dt = last ? t - last : 0.016;
    last = t;
    if (dt > 0.05) dt = 0.05;
    if (dt <= 0) dt = 0.001;
    port.step(dt);
    draw();
    if (!document.hidden) raf = requestAnimationFrame(frame);
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !raf) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  });
  raf = requestAnimationFrame(frame);
  return true;
}

window.__ompSceneMount = mount;
