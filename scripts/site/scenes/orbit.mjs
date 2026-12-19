/**
 * Port of agent-flywheel.com/presentation/scene.js (2026-12-03 build) for the `orbit` scene — the loop
 * sheet: 340 stream points orbit the ring and pass three gates (three quarters of them drop out at each),
 * the survivors fall into a 10x8 pile of up to 80 kept dots in the centre, and the loop speeds up as the
 * pile grows. Static layer: halo, two arcs per gate, a dashed arc, four gate ticks, the pile box and the
 * "N kept" label.
 *
 * Constants cite the source line. State: phase 0.1, pile 0, kept 0, speed 0.055, vis[80].
 *
 * License: derived from agentic_coding_flywheel_setup (apps/web/public/presentation/scene.js),
 * Copyright (c) 2026 Jeffrey Emanuel, MIT License with OpenAI/Anthropic Rider. The full license,
 * which applies to this file, is ./LICENSE in this directory.
 */
import { TAU, N, SEED, seeds } from './hex.mjs';
import { COL } from './colors.mjs';

function smooth(x) {
  x = x < 0 ? 0 : x > 1 ? 1 : x;
  return x * x * (3 - 2 * x);
}

export function createOrbit({ seed = SEED, w, h, u = 14, colors = COL }) {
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
  // scene.js:267-270 orbit state
  const orbit = { phase: 0.1, pile: 0, kept: 0, speed: 0.055, vis: new Uint8Array(80) };

  /** scene.js:266 enter(): a fresh pass starts with an empty pile. */
  function enter() {
    orbit.pile = 0;
    orbit.kept = 0;
    for (let i = 0; i < 80; i++) orbit.vis[i] = 0;
  }

  /** scene.js:267-272 prep(R, dt): speed follows the pile; the phase and the kept count advance. */
  function prep(dt) {
    orbit.speed = 0.055 * (1 + 0.9 * Math.min(1, orbit.pile / 80));
    orbit.phase += orbit.speed * dt;
    orbit.kept += dt * 340 * 0.1 * orbit.speed;
    orbit.pile = Math.min(80, orbit.kept);
  }

  /** scene.js:273-312 orbit.target(i, R) verbatim, including the vis[j] jump for a newly kept dot. */
  function target(i) {
    const S = Math.min(R.w, R.h);
    const cx = R.w / 2;
    const cy = R.h / 2;
    const Rl = 0.3 * S;
    if (i >= 340) {
      const j = i - 340;
      const d = S * 0.026;
      o.x = cx + ((j % 10) - 4.5) * d;
      o.y = cy + (3.5 - ((j / 10) | 0)) * d;
      const show = j < Math.floor(orbit.pile);
      if (show && !orbit.vis[j]) {
        orbit.vis[j] = 1;
        if (inited) {
          ex[i] = cx + Math.cos(0.75 * Math.PI) * Rl - o.x;
          ey[i] = cy + Math.sin(0.75 * Math.PI) * Rl - o.y;
          evx[i] = 0;
          evy[i] = 0;
        }
      }
      o.a = show ? 1 : 0;
      o.s = 1.7 * px1;
      o.k = 1;
      return;
    }
    const p = (orbit.phase + r2[i]) % 1;
    const sv = r1[i];
    const lat = r3[i] * 2 - 1;
    const sg = lat >= 0 ? 1 : -1;
    const ang = -0.75 * Math.PI + p * TAU;
    let rr = Rl;
    let al = 0.85;
    let k = 0;
    let sz = 1.3;
    let f;
    if (p < 0.25) {
      rr = Rl + lat * 0.085 * S * smooth(p / 0.07);
      al = 0.85 * Math.min(1, p / 0.02);
    } else if (p < 0.5) {
      if (sv < 0.3) {
        rr = Rl + lat * S * (0.085 - 0.05 * smooth((p - 0.25) / 0.05));
      } else {
        f = (p - 0.25) / 0.07;
        rr = Rl + lat * 0.085 * S + sg * f * 0.07 * S;
        al = 0.85 * Math.max(0, 1 - f);
      }
    } else if (p < 0.75) {
      if (sv < 0.1) {
        rr = Rl + lat * S * (0.035 - 0.027 * smooth((p - 0.5) / 0.05));
        k = 1;
        sz = 1.7;
        al = 1;
      } else if (sv < 0.3) {
        f = (p - 0.5) / 0.07;
        rr = Rl + lat * 0.035 * S + sg * f * 0.07 * S;
        al = 0.85 * Math.max(0, 1 - f);
      } else {
        al = 0;
      }
    } else if (sv < 0.1 && p < 0.9) {
      f = smooth((p - 0.75) / 0.15);
      const sx = cx + Math.cos(0.75 * Math.PI) * Rl;
      const sy = cy + Math.sin(0.75 * Math.PI) * Rl;
      o.x = sx + (cx - sx) * f;
      o.y = sy + (cy - sy) * f;
      o.a = 1 - f * f;
      o.s = 1.7 * px1;
      o.k = 1;
      return;
    } else {
      al = 0;
    }
    o.x = cx + Math.cos(ang) * rr;
    o.y = cy + Math.sin(ang) * rr;
    o.a = al;
    o.s = sz * px1;
    o.k = k;
  }

  /** scene.js:406-430 step verbatim for orbit. */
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

  /** scene.js:313-343 orbit.draw(R, al) as the original canvas call list. */
  function draw(al = 1) {
    const S = Math.min(R.w, R.h);
    const cx = R.x + R.w / 2;
    const cy = R.y + R.h / 2;
    const Rl = 0.3 * S;
    const calls = [];
    {
      const hr = S * 0.5;
      calls.push({ k: 'fill', ops: [['a', cx, cy, hr, 0, TAU]], fillStyle: { k: 'grad', box: [cx, cy, hr * 0.08, cx, cy, hr], stops: [[0, col.halo], [1, col.halo0]] }, alpha: al });
    }
    const wv = [0.085, 0.035, 0.008];
    const pad = u * 0.45;
    for (let i = 0; i < 3; i++) {
      const a = -0.75 * Math.PI + (i * TAU) / 4;
      calls.push({ k: 'stroke', ops: [['a', cx, cy, Rl + wv[i] * S + pad, a, a + TAU / 4]], strokeStyle: col.dim, alpha: al * 0.6, width: 1, dash: [] });
      calls.push({ k: 'stroke', ops: [['a', cx, cy, Rl - wv[i] * S - pad, a, a + TAU / 4]], strokeStyle: col.dim, alpha: al * 0.6, width: 1, dash: [] });
    }
    calls.push({ k: 'stroke', ops: [['a', cx, cy, Rl, 0.75 * Math.PI, 1.25 * Math.PI]], strokeStyle: col.dim, alpha: al * 0.6, width: 1, dash: [u * 0.35, u * 0.45] });
    for (let i = 0; i < 4; i++) {
      const a = -0.75 * Math.PI + (i * TAU) / 4;
      calls.push({
        k: 'stroke',
        ops: [
          ['m', cx + Math.cos(a) * (Rl - 0.105 * S), cy + Math.sin(a) * (Rl - 0.105 * S)],
          ['l', cx + Math.cos(a) * (Rl + 0.105 * S), cy + Math.sin(a) * (Rl + 0.105 * S)],
        ],
        strokeStyle: col.ink,
        alpha: al,
        width: 1.5,
        dash: [],
      });
    }
    const d = S * 0.026;
    const bw = d * 10.7;
    const bh = d * 8.7;
    calls.push({ k: 'strokeRect', x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh, strokeStyle: col.accent, alpha: al, width: 1, dash: [] });
    calls.push({
      k: 'fillText',
      text: `${Math.floor(orbit.kept)} kept`,
      x: cx,
      y: cy + bh / 2 + u * 0.45,
      fillStyle: col.dim,
      alpha: al,
      font: `500 ${(0.78 * u).toFixed(1)}px "IBM Plex Mono", ui-monospace, monospace`,
      textAlign: 'center',
      textBaseline: 'top',
    });
    return calls;
  }

  /** scene.js:466-484 renderStatic: one still drawing at t=4.2 with a 52-dot pile and phase 0.37. */
  function still() {
    time = 4.2;
    orbit.pile = 52;
    orbit.kept = 52;
    orbit.phase = 0.37;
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

  return {
    step,
    enter,
    still,
    draw,
    state: { X, Y, A, SZ, KD, ex, ey, evx, evy, SVX, SVY, orbit },
    get time() {
      return time;
    },
  };
}
