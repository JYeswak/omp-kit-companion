/**
 * Port of agent-flywheel.com/presentation/scene.js (2026-12-03 build) for the `field` scene — the drafting
 * grid the deck rests on (used by 23 of the 29 sheets): 420 points snapped to 5u intersections, a slow
 * amplitude wave, and an optional sweep that lights a moving band of points as the deck pans.
 *
 * Constants cite the source line. The engine (seeds, Float32 storage, semi-implicit Euler, alpha/size
 * lerp) is the same as hex.mjs and the copy in the original is verbatim.
 *
 * License: derived from agentic_coding_flywheel_setup (apps/web/public/presentation/scene.js),
 * Copyright (c) 2026 Jeffrey Emanuel, MIT License with OpenAI/Anthropic Rider. The full license,
 * which applies to this file, is ./LICENSE in this directory.
 */
import { TAU, N, SEED, seeds } from './hex.mjs';

export function createField({ seed = SEED, w, h, u = 14, colors = COL }) {
  const col = colors;
  const { r1 } = seeds(seed);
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
  let panF = 0; // scene.js:406: deck scroll fraction; 0 when the deck does not scroll (parity harness)
  const sweep = { on: false, x: 0, dir: 1 }; // scene.js:33
  const field = { sp: 70, cols: 1, rows: 1, n: 1 }; // scene.js:53

  // scene.js:54-66 field.prep(R, dt) verbatim: choose the grid spacing that fits N points, then move the sweep.
  function prep(dt) {
    let sp = u * 5;
    let cols;
    let rows;
    do {
      cols = Math.floor(w / 2 / sp) * 2 + 5;
      rows = Math.floor(h / 2 / sp) * 2 + 1;
      if (cols * rows > N) sp *= 1.2;
    } while (cols * rows > N);
    field.sp = sp;
    field.cols = cols;
    field.rows = rows;
    field.n = Math.max(1, cols * rows);
    if (sweep.on) {
      sweep.x -= (sweep.dir * (w + u * 30)) / 0.75 * dt;
      if (sweep.x < -u * 16 || sweep.x > w + u * 16) sweep.on = false;
    }
  }

  // scene.js:67-82 field.target(i) verbatim, including the operation order.
  function target(i) {
    const j = i % field.n;
    const c = j % field.cols;
    const r = (j / field.cols) | 0;
    o.x = w / 2 + (c - (field.cols - 1) / 2) * field.sp - panF * 2 * field.sp;
    o.y = h / 2 + (r - (field.rows - 1) / 2) * field.sp;
    let al = 0;
    if (i < field.n) {
      al = 0.065 + 0.03 * Math.sin((time * 0.5 - (o.x + o.y * 1.4) / (u * 20)));
      if (sweep.on) {
        const d = (o.x - sweep.x) / (u * 8);
        al += 0.55 * Math.exp(-d * d);
      }
    }
    o.a = al;
    o.s = 1.2 * px1;
    o.k = 0;
  }

  /** scene.js:406-430 step: time advances first, then the springs integrate toward the targets. */
  function step(dt) {
    time += dt;
    const K = 42;
    const C = 11.5;
    prep(dt);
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

  /** scene.js:516-518: set(slide, dir) on an already-initialised field starts a sweep from the edge. */
  function startSweep(dir) {
    if (!inited || !dir) return false;
    sweep.on = true;
    sweep.dir = dir;
    sweep.x = dir > 0 ? w + u * 12 : -u * 12;
    return true;
  }

  /** scene.js:466-484 renderStatic: one still drawing at t=4.2, no sweep, no pointer. */
  function still() {
    time = 4.2;
    sweep.on = false;
    prep(0);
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

  /** field.draw is a no-op in the original (scene.js:82); the grid is the static layer. */
  function draw() {
    return [];
  }

  return {
    step,
    still,
    draw,
    startSweep,
    state: { X, Y, A, SZ, KD, ex, ey, evx, evy, SVX, SVY, sweep, field },
    get time() {
      return time;
    },
  };
}
