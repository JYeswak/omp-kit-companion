/**
 * Port of agent-flywheel.com/presentation/scene.js (2026-12-03 build) for the `wheel` scene — the flywheel
 * sheet: rim dots, scale marks, six spoke dot-lines and a hub, all turning at omega (boosted by pushes),
 * over a static drafting layer (axis lines, four rings, six spokes, direction arc and arrow).
 *
 * Constants cite the source line. `draw(al)` returns the same call list the original issues to the
 * canvas (fills, strokes, dash state), so the parity harness can compare every operation.
 *
 * License: derived from agentic_coding_flywheel_setup (apps/web/public/presentation/scene.js),
 * Copyright (c) 2026 Jeffrey Emanuel, MIT License with OpenAI/Anthropic Rider. The full license,
 * which applies to this file, is ./LICENSE in this directory.
 */
import { TAU, N, SEED, seeds } from './hex.mjs';
import { COL } from './colors.mjs';

export { COL };

export function createWheel({ seed = SEED, w, h, u = 14, omegaBase = 0.35, colors = COL }) {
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
  let wheelAngle = 0;
  let omega = omegaBase;
  let boost = 0;

  // scene.js:84-102 wheel.target(i, R) verbatim, including the operation order and defaults.
  function target(i) {
    const S = Math.min(R.w, R.h);
    const cx = R.w / 2;
    const cy = R.h / 2;
    const th = wheelAngle;
    let r;
    let ang;
    let al = 0.9;
    let sz = 1.5;
    let k = 0;
    let j;
    if (i < 148) {
      r = 0.4 * S;
      ang = (i / 148) * TAU + th;
      if (i % 37 === 0) {
        k = 1;
        sz = 3.4;
        al = 1;
      }
    } else if (i < 258) {
      r = 0.345 * S;
      ang = ((i - 148) / 110) * TAU + th;
      al = 0.7;
      sz = 1.25;
    } else if (i < 366) {
      j = i - 258;
      ang = (((j / 18) | 0) / 6) * TAU + th;
      r = (0.105 + ((j % 18) / 17) * 0.215) * S;
      al = 0.8;
      sz = 1.3;
    } else if (i < 396) {
      r = 0.07 * S;
      ang = ((i - 366) / 30) * TAU + th;
      sz = 1.2;
    } else {
      r = 0.455 * S;
      ang = ((i - 396) / 24) * TAU - Math.PI / 2;
      al = 0.5;
      sz = 1.1;
    }
    o.x = cx + Math.cos(ang) * r;
    o.y = cy + Math.sin(ang) * r;
    o.a = al;
    o.s = sz * px1;
    o.k = k;
  }

  /** scene.js:406-430 step: time, then the wheel clock/boost, then the springs. */
  function step(dt) {
    time += dt;
    boost *= Math.exp(-dt / 10);
    omega += (omegaBase + boost - omega) * Math.min(1, dt * 1.4);
    wheelAngle = (wheelAngle + omega * dt) % TAU;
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

  /** scene.js:513-516 push(): a click on the deck adds energy, up to 8.5 rad/s. */
  function push() {
    boost = Math.min(8.5, boost + 0.9);
  }

  /** scene.js:104-134 wheel.draw(R, al) as the canvas call list the original issues. */
  function draw(al = 1) {
    const S = Math.min(R.w, R.h);
    const cx = R.x + R.w / 2;
    const cy = R.y + R.h / 2;
    const calls = [];
    // halo(cx, cy, S*0.58, al)
    {
      const hr = S * 0.58;
      calls.push({ k: 'fill', ops: [['a', cx, cy, hr, 0, TAU]], fillStyle: { k: 'grad', box: [cx, cy, hr * 0.08, cx, cy, hr], stops: [[0, col.halo], [1, col.halo0]] }, alpha: al });
    }
    // center lines: the drafting convention for an axis of rotation
    const centreDash = [u * 1.2, u * 0.35, u * 0.2, u * 0.35];
    calls.push({ k: 'stroke', ops: [['m', cx - S * 0.5, cy], ['l', cx + S * 0.5, cy]], strokeStyle: col.dim, alpha: al * 0.55, width: 1, dash: centreDash });
    calls.push({ k: 'stroke', ops: [['m', cx, cy - S * 0.5], ['l', cx, cy + S * 0.5]], strokeStyle: col.dim, alpha: al * 0.55, width: 1, dash: centreDash });
    for (const rr of [0.418, 0.327, 0.095, 0.03]) {
      calls.push({ k: 'stroke', ops: [['a', cx, cy, S * rr, 0, TAU]], strokeStyle: col.ink, alpha: al * 0.8, width: 1, dash: [] });
    }
    for (let i = 0; i < 6; i++) {
      const a = wheelAngle + (i * TAU) / 6;
      calls.push({
        k: 'stroke',
        ops: [['m', cx + Math.cos(a) * S * 0.095, cy + Math.sin(a) * S * 0.095], ['l', cx + Math.cos(a) * S * 0.327, cy + Math.sin(a) * S * 0.327]],
        strokeStyle: col.ink,
        alpha: al * 0.4,
        width: 1,
        dash: [],
      });
    }
    // direction of rotation
    const a0 = -1.25;
    const a1 = -0.62;
    const rr = S * 0.49;
    const tx = cx + Math.cos(a1) * rr;
    const ty = cy + Math.sin(a1) * rr;
    const hh = u * 0.75;
    calls.push({ k: 'stroke', ops: [['a', cx, cy, rr, a0, a1]], strokeStyle: col.accent, alpha: al, width: 1.5, dash: [] });
    const dx = -Math.sin(a1);
    const dy = Math.cos(a1);
    calls.push({
      k: 'fill',
      ops: [
        ['m', tx + dx * hh * 0.55, ty + dy * hh * 0.55],
        ['l', tx - dx * hh * 0.6 + dy * hh * 0.42, ty - dy * hh * 0.6 - dx * hh * 0.42],
        ['l', tx - dx * hh * 0.6 - dy * hh * 0.42, ty - dy * hh * 0.6 + dx * hh * 0.42],
        ['z'],
      ],
      fillStyle: col.accent,
      alpha: al,
    });
    return calls;
  }

  /** scene.js:466-484 renderStatic: one still drawing at t=4.2 with wheelAngle 0.3 and omega = base. */
  function still() {
    time = 4.2;
    wheelAngle = 0.3;
    omega = omegaBase;
    boost = 0;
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

  return {
    step,
    push,
    draw,
    still,
    state: { X, Y, A, SZ, KD, ex, ey, evx, evy, SVX, SVY },
    get time() {
      return time;
    },
    get wheel() {
      return { wheelAngle, omega, boost };
    },
  };
}
