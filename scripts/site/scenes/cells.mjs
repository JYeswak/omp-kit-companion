/**
 * Port of agent-flywheel.com/presentation/scene.js (2026-12-03 build) for the `cells` scene — the shared
 * reservation board: a 8x5 grid of file cells, three lines of dots per file (360), six agents holding
 * dashed reservations that move on the schedule from logic.js (reservations(512)), each agent's 8 dots
 * walking its reservation perimeter (360-408) and 12 message dots flying between agents (408-420).
 *
 * Constants cite the source line. draw(al) returns the call list the original issues (strokeRect for
 * each cell and each reservation, fillText for each agent's name).
 *
 * License: derived from agentic_coding_flywheel_setup (apps/web/public/presentation/scene.js),
 * Copyright (c) 2026 Jeffrey Emanuel, MIT License with OpenAI/Anthropic Rider. The full license,
 * which applies to this file, is ./LICENSE in this directory.
 */
import { TAU, N, SEED, seeds } from './hex.mjs';
import { COL } from './colors.mjs';

export const NAMES = ['orange dog', 'yellow bird', 'green lake', 'blue castle', 'red fox', 'silver pine'];

function smooth(x) {
  x = x < 0 ? 0 : x > 1 ? 1 : x;
  return x * x * (3 - 2 * x);
}

function cellRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** logic.js:167-190 reservations(steps) verbatim: six non-touching reservations per step, seeded per step. */
export function reservations(steps) {
  const seq = [];
  function far(a, b) {
    return Math.max(Math.abs((a % 8) - (b % 8)), Math.abs(((a / 8) | 0) - ((b / 8) | 0))) >= 2;
  }
  const start = [0, 3, 6, 32, 35, 38];
  for (let m = 0; m < steps; m++) {
    const r = cellRng(977 + m * 31);
    const row = [];
    const prev = m ? seq[m - 1] : null;
    for (let b = 0; b < 6; b++) {
      let c = -1;
      for (let tries = 0; prev && tries < 400 && c < 0; tries++) {
        const cand = (r() * 40) | 0;
        let ok = cand !== prev[b];
        let k;
        for (k = 0; k < row.length && ok; k++) ok = far(cand, row[k]);
        for (k = 0; k < 6 && ok; k++) if (k !== b) ok = far(cand, prev[k]);
        if (ok && tries < 200) {
          ok = Math.abs((cand % 8) - (prev[b] % 8)) + Math.abs(((cand / 8) | 0) - ((prev[b] / 8) | 0)) <= 3;
        }
        if (ok) c = cand;
      }
      row.push(c < 0 ? (prev ? prev[b] : start[b]) : c);
    }
    seq.push(row);
  }
  return seq;
}

export function createCells({ seed = SEED, w, h, u = 14, colors = COL }) {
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

  // scene.js:192-198 cells state
  const cells = {
    cols: 8,
    rows: 5,
    P: 4.2,
    names: NAMES,
    seq: [],
    ag: [],
    held: new Int8Array(40),
    gw: 1,
    gh: 1,
    g: 1,
  };
  // scene.js:199-206 cellAt: lazily fill the reservation schedule.
  function cellAt(a, n) {
    if (!cells.seq.length) cells.seq = reservations(512);
    return cells.seq[n % cells.seq.length][a];
  }

  // scene.js:207-221 cells.prep(R) verbatim: grid metrics, held cells reset, agent walks.
  function prep() {
    const gw = R.w / cells.cols;
    const gh = R.h / cells.rows;
    const g = gw * 0.12;
    cells.gw = gw;
    cells.gh = gh;
    cells.g = g;
    for (let k = 0; k < 40; k++) cells.held[k] = -1;
    for (let a = 0; a < 6; a++) {
      const lt = time / cells.P + a / 6 + 2;
      const n = Math.floor(lt);
      const f = lt - n;
      const c0 = cellAt(a, n % 512);
      const c1 = cellAt(a, (n + 1) % 512);
      const e = f < 0.8 ? 0 : smooth((f - 0.8) / 0.2);
      const x0 = (c0 % 8) * gw;
      const y0 = ((c0 / 8) | 0) * gh;
      const x1 = (c1 % 8) * gw;
      const y1 = ((c1 / 8) | 0) * gh;
      cells.ag[a] = { x: x0 + (x1 - x0) * e, y: y0 + (y1 - y0) * e, moving: f >= 0.8 };
      if (f < 0.8) cells.held[c0] = a;
    }
  }

  // scene.js:222-263 cells.target(i) verbatim.
  function target(i) {
    const gw = cells.gw;
    const gh = cells.gh;
    const g = cells.g;
    if (i < 360) {
      const cell = (i / 9) | 0;
      const q = i % 9;
      const ln = q < 4 ? 0 : q < 6 ? 1 : 2;
      const idx = q < 4 ? q : q < 6 ? q - 4 : q - 6;
      const x0 = (cell % 8) * gw + g / 2 + gw * 0.16;
      const y0 = ((cell / 8) | 0) * gh + g / 2 + gh * 0.26;
      const held = cells.held[cell] >= 0;
      o.x = x0 + (ln === 1 ? gw * 0.1 : 0) + idx * gw * 0.15 + (held ? Math.sin(time * 7 + i) * 0.7 : 0);
      o.y = y0 + ln * gh * 0.2;
      o.a = held ? 0.95 : 0.38;
      o.s = (held ? 1.5 : 1.2) * px1;
      o.k = 0;
    } else if (i < 408) {
      const j = i - 360;
      const a = (j / 8) | 0;
      const A0 = cells.ag[a];
      const w = gw - g;
      const h = gh - g;
      const L = 2 * (w + h);
      const s = (((j % 8) / 8 + time * 0.09) % 1) * L;
      const bx = A0.x + g / 2;
      const by = A0.y + g / 2;
      if (s < w) {
        o.x = bx + s;
        o.y = by;
      } else if (s < w + h) {
        o.x = bx + w;
        o.y = by + s - w;
      } else if (s < 2 * w + h) {
        o.x = bx + w - (s - w - h);
        o.y = by + h;
      } else {
        o.x = bx;
        o.y = by + h - (s - 2 * w - h);
      }
      o.a = 1;
      o.s = 1.7 * px1;
      o.k = 1;
    } else {
      // a message in flight from one agent to another
      const j = i - 408;
      const per = 2.8;
      const lt = time / per + j * 0.37;
      const cyc = Math.floor(lt);
      const f = lt - cyc;
      const from = (j + cyc * 5) % 6;
      const to = (from + 1 + ((j + cyc) % 5)) % 6;
      const p = smooth(f / 0.55);
      const F = cells.ag[from];
      const T = cells.ag[to];
      o.x = F.x + gw / 2 + (T.x - F.x) * p;
      o.y = F.y + gh / 2 + (T.y - F.y) * p - Math.sin(p * Math.PI) * gh * 0.35;
      o.a = f < 0.55 ? Math.sin(p * Math.PI) : 0;
      o.s = 1.5 * px1;
      o.k = 1;
    }
  }

  /** scene.js:406-430 step verbatim for cells. */
  function step(dt) {
    time += dt;
    const K = 42;
    const C = 11.5;
    prep();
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

  /** scene.js:264-290 cells.draw(R, al) as the original canvas call list. */
  function draw(al = 1) {
    const gw = cells.gw;
    const gh = cells.gh;
    const g = cells.g;
    const calls = [];
    for (let k = 0; k < 40; k++) {
      calls.push({
        k: 'strokeRect',
        x: R.x + (k % 8) * gw + g / 2,
        y: R.y + ((k / 8) | 0) * gh + g / 2,
        w: gw - g,
        h: gh - g,
        strokeStyle: col.frame,
        alpha: al * 0.7,
        width: 1,
        dash: [],
      });
    }
    const font = `500 ${(0.76 * u).toFixed(1)}px "IBM Plex Mono", ui-monospace, monospace`;
    for (let a = 0; a < cells.ag.length; a++) {
      const A0 = cells.ag[a];
      const x = R.x + A0.x + g / 2 - 3;
      const y = R.y + A0.y + g / 2 - 3;
      calls.push({ k: 'strokeRect', x, y, w: gw - g + 6, h: gh - g + 6, strokeStyle: col.accent, alpha: al, width: 1.5, dash: [u * 0.45, u * 0.3] });
      calls.push({ k: 'fillText', text: cells.names[a], x, y: y - 2, fillStyle: col.ink, alpha: al * (A0.moving ? 0.5 : 1), font, textAlign: 'start', textBaseline: 'bottom' });
    }
    return calls;
  }

  /** scene.js:466-484 renderStatic: one still drawing at t=4.2 (the reservation schedule at that instant). */
  function still() {
    time = 4.2;
    prep();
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
    draw,
    still,
    state: { X, Y, A, SZ, KD, ex, ey, evx, evy, SVX, SVY, cells },
    get time() {
      return time;
    },
  };
}
