/**
 * Port of agent-flywheel.com/presentation/scene.js (2026-12-03 build) for the `hex` scene — the scarcity
 * sheet: 300 labor-pool dots orbiting the centre, 84 dots (6 x 14) orbiting six nodes on a hexagon, and
 * 36 dots streaming outward along the six node rays.
 *
 * Recreated to the dot: the mulberry32 generator, the Float32Array storage, the expression order and the
 * spring integrator are copied from the source so a trace matches the original dot for dot. Every constant
 * below cites the line of the original it came from.
 *
 * Engine contract (scene.js): N = 420 points; seeds r1, r2, r3 drawn per point from FW.rng(20261203)
 * (logic.js:7). Each frame: time += dt; targets from the scene; spring k = 42 * (0.55 + 0.9 * r1[i]),
 * damping C = 11.5, semi-implicit Euler on Float32 arrays; alpha/size lerp f = min(1, dt * 7).
 *
 * License: derived from agentic_coding_flywheel_setup (apps/web/public/presentation/scene.js),
 * Copyright (c) 2026 Jeffrey Emanuel, MIT License with OpenAI/Anthropic Rider. The full license,
 * which applies to this file, is ./LICENSE in this directory.
 */
import { COL } from './colors.mjs';

export const TAU = Math.PI * 2;
export const N = 420;
export const SEED = 20261203;

/** logic.js:7 mulberry32 — the exact generator the scenes are seeded from. */
export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** scene.js:25-28: r1[i] = r(); r2[i] = r(); r3[i] = r(); for each of the 420 points, into Float32Arrays. */
export function seeds(seed = SEED) {
  const r = rng(seed);
  const r1 = new Float32Array(N);
  const r2 = new Float32Array(N);
  const r3 = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    r1[i] = r();
    r2[i] = r();
    r3[i] = r();
  }
  return { r1, r2, r3 };
}

/**
 * The hex scene (scene.js:133-193), engine step and state. `u` is the deck's --u unit (14 px); px1 is
 * scene.js:374 Math.max(0.85, u / 14). R is the stage rect {x, y, w, h} (rectOf, scene.js:345).
 */
export function createHexField({ seed = SEED, w, h, u = 14, colors = COL }) {
  const col = colors;
  const { r1, r2, r3 } = seeds(seed);
  const ex = new Float32Array(N);
  const ey = new Float32Array(N);
  const evx = new Float32Array(N);
  const evy = new Float32Array(N);
  const X = new Float32Array(N);
  const Y = new Float32Array(N);
  const SVX = new Float32Array(N);
  const SVY = new Float32Array(N);
  const A = new Float32Array(N);
  const SZ = new Float32Array(N);
  const KD = new Uint8Array(N);
  const px1 = Math.max(0.85, u / 14);
  const R = { x: 0, y: 0, w, h };
  const o = { x: 0, y: 0, a: 0, s: 1, k: 0 };
  let time = 0;
  let inited = false;

  // scene.js:136-158 hex.target(i, R) verbatim, including the operation order.
  function target(i) {
    const S = Math.min(R.w, R.h);
    const cx = R.w / 2;
    const cy = R.h / 2;
    if (i < 300) {
      const rr = (0.105 + 0.085 * Math.sqrt(r1[i])) * S;
      const ang = r2[i] * TAU + time * (0.08 + 0.2 * r3[i]);
      o.x = cx + Math.cos(ang) * rr;
      o.y = cy + Math.sin(ang) * rr;
      o.a = 0.3 + 0.5 * r3[i];
      o.s = (0.9 + 0.9 * r1[i]) * px1;
      o.k = 0;
    } else if (i < 384) {
      const j = i - 300;
      const node = (j / 14) | 0;
      const na = -Math.PI / 2 + (node * TAU) / 6;
      const ang = ((j % 14) / 14) * TAU - time * 0.45;
      o.x = cx + Math.cos(na) * 0.29 * S + Math.cos(ang) * 0.04 * S;
      o.y = cy + Math.sin(na) * 0.29 * S + Math.sin(ang) * 0.04 * S;
      o.a = 0.95;
      o.s = 1.6 * px1;
      o.k = 1;
    } else {
      const j = i - 384;
      const node = j % 6;
      const na = -Math.PI / 2 + (node * TAU) / 6;
      const ph = (time * 0.2 + ((j / 6) | 0) / 6 + node * 0.13) % 1;
      const rr = (0.2 + ph * 0.032) * S;
      o.x = cx + Math.cos(na) * rr;
      o.y = cy + Math.sin(na) * rr;
      o.a = Math.sin(ph * Math.PI) * 0.9;
      o.s = 1.3 * px1;
      o.k = 0;
    }
  }

  /** One engine frame (scene.js:394-430 step, scene.js:433-443 frame): time advances first, then the springs. */
  function step(dt) {
    time += dt;
    const K = 42;
    const C = 11.5;
    for (let i = 0; i < N; i++) {
      target(i);
      if (!inited) {
        ex[i] = 0;
        ey[i] = 0;
        evx[i] = 0;
        evy[i] = 0;
        A[i] = o.a;
        SZ[i] = o.s;
        X[i] = R.x + o.x;
        Y[i] = R.y + o.y;
      }
      const k = K * (0.55 + 0.9 * r1[i]);
      const ax = -k * ex[i] - C * evx[i];
      const ay = -k * ey[i] - C * evy[i];
      evx[i] += ax * dt;
      evy[i] += ay * dt;
      ex[i] += evx[i] * dt;
      ey[i] += evy[i] * dt;
      const x = R.x + o.x + ex[i];
      const y = R.y + o.y + ey[i];
      SVX[i] = (x - X[i]) / dt;
      SVY[i] = (y - Y[i]) / dt;
      X[i] = x;
      Y[i] = y;
      const f = Math.min(1, dt * 7);
      A[i] += (o.a - A[i]) * f;
      SZ[i] += (o.s - SZ[i]) * f;
      KD[i] = o.k;
    }
    inited = true;
  }

  /** scene.js:160-191 hex.draw(R, al) as the canvas call list the original issues (paint order kept). */
  function draw(al = 1) {
    const S = Math.min(R.w, R.h);
    const cx = R.x + R.w / 2;
    const cy = R.y + R.h / 2;
    const calls = [];
    {
      const hr = S * 0.5;
      calls.push({ k: 'fill', ops: [['a', cx, cy, hr, 0, TAU]], fillStyle: { k: 'grad', box: [cx, cy, hr * 0.08, cx, cy, hr], stops: [[0, col.halo], [1, col.halo0]] }, alpha: al });
    }
    calls.push({ k: 'stroke', ops: [['a', cx, cy, S * 0.2, 0, TAU]], strokeStyle: col.dim, alpha: al * 0.6, width: 1, dash: [] });
    const hexOps = [];
    for (let i = 0; i <= 6; i++) {
      const a = -Math.PI / 2 + (i * TAU) / 6;
      const x = cx + Math.cos(a) * S * 0.29;
      const y = cy + Math.sin(a) * S * 0.29;
      hexOps.push([i ? 'l' : 'm', x, y]);
    }
    calls.push({ k: 'stroke', ops: hexOps, strokeStyle: col.dim, alpha: al * 0.6, width: 1, dash: [u * 0.4, u * 0.4] });
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (i * TAU) / 6;
      const x = cx + Math.cos(a) * S * 0.29;
      const y = cy + Math.sin(a) * S * 0.29;
      calls.push({ k: 'fill', ops: [['a', x, y, S * 0.058, 0, TAU]], fillStyle: col.paper, alpha: al });
      calls.push({ k: 'stroke', ops: [['a', x, y, S * 0.058, 0, TAU]], strokeStyle: col.accent, alpha: al * 0.9, width: 1, dash: [] });
    }
    return calls;
  }

  /** scene.js:466-484 renderStatic: one still drawing at t=4.2. */
  function still() {
    time = 4.2;
    for (let i = 0; i < N; i++) {
      target(i);
      ex[i] = 0;
      ey[i] = 0;
      evx[i] = 0;
      evy[i] = 0;
      X[i] = R.x + o.x;
      Y[i] = R.y + o.y;
      A[i] = o.a;
      SZ[i] = o.s;
      KD[i] = o.k;
    }
    inited = true;
  }

  return { step, draw, still, state: { X, Y, A, SZ, KD, ex, ey, evx, evy, SVX, SVY }, get time() { return time; } };
}
