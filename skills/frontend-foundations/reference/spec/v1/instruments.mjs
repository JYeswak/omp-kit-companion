// Instrument library, spec v1. Pure functions: data -> markup. No runtime JS required,
// so the rest state and the no-JS state are the same bytes. Motion is CSS only and
// disabled wholesale by prefers-reduced-motion.

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (n, max) => Math.max(0, Math.min(100, max > 0 ? (n / max) * 100 : 0));

const STATE_CLASS = { verified: 'is-verified', measured: 'is-measured', refused: 'is-refused', none: 'is-none' };
const chip = (state) => `<span class="inst-chip ${STATE_CLASS[state] || 'is-none'}">${esc(state || 'none')}</span>`;

export const INSTRUMENT_CSS = String.raw`
.inst{--c-surface:var(--surface,#0f0f1a);--c-raise:var(--raise,#0b0b14);--c-line:var(--line,rgba(206,214,255,.14));--c-text:var(--text,#eceefb);--c-soft:var(--soft,#c9cde4);--c-muted:var(--muted,#9ba1be);--c-faint:var(--faint,#8187a4);--c-accent:var(--accent,#5cc8ff);--c-verified:var(--state-verified,#5fd38d);--c-measured:var(--state-measured,#ffd27a);--c-refused:var(--state-refused,#ff8f70);--c-mono:var(--mono,"JetBrains Mono",ui-monospace,Menlo,monospace);--c-sans:var(--sans,"Inter",ui-sans-serif,system-ui,sans-serif);--c-ease:var(--ease,cubic-bezier(.19,1,.22,1));--c-radius:var(--radius,1.25rem);background:var(--c-surface);color:var(--c-text);border:1px solid var(--c-line);border-radius:var(--c-radius);padding:clamp(1rem,2.2vw,1.6rem);font-family:var(--c-sans);position:relative;min-height:var(--min-h,0)}
.inst *{box-sizing:border-box}
.inst-svg{display:block;width:100%;height:auto;overflow:hidden;min-height:var(--min-h,120px)}
.inst text{font-family:var(--c-mono);font-size:11px;fill:var(--c-muted);letter-spacing:.06em}
.inst .t-label{fill:var(--c-text);font-size:11.5px;letter-spacing:.02em}
.inst .t-val{fill:var(--c-soft)}
.inst .rail{stroke:var(--c-line);stroke-width:1.5}
.inst .node{fill:var(--c-raise);stroke:var(--c-line);stroke-width:1.5}
.inst .node.is-verified{stroke:var(--c-verified)}
.inst .node.is-measured{stroke:var(--c-measured)}
.inst .node.is-refused{stroke:var(--c-refused)}
.inst .dot{fill:var(--c-accent)}
.inst .bar{fill:var(--c-accent);transform-origin:left center;transform:scaleX(1)}
.inst .bar.is-verified{fill:var(--c-verified)}
.inst .bar.is-measured{fill:var(--c-measured)}
.inst .bar.is-refused{fill:var(--c-refused)}
.inst-chip{display:inline-block;font-family:var(--c-mono);font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;padding:.22em .5em;border-radius:4px;border:1px solid currentColor;line-height:1.2}
.inst-chip.is-verified{color:var(--c-verified)}.inst-chip.is-measured{color:var(--c-measured)}.inst-chip.is-refused{color:var(--c-refused)}.inst-chip.is-none{color:var(--c-faint)}
.inst-ledger-wrap{max-width:100%;overflow-x:auto;overscroll-behavior-x:contain}
.inst-ledger{width:100%;border-collapse:collapse;font-size:.86rem;table-layout:fixed}
.inst-ledger th,.inst-ledger td{text-align:left;padding:.5em .6em;border-bottom:1px solid var(--c-line);vertical-align:top;overflow-wrap:anywhere}
.inst-ledger th{font-family:var(--c-mono);font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--c-faint);font-weight:500}
.inst-ledger td:first-child{font-family:var(--c-mono);color:var(--c-muted);white-space:nowrap}
.inst-totals{font-family:var(--c-mono);font-size:11px;letter-spacing:.08em;color:var(--c-faint);margin:.8rem 0 0}
.inst-console{font-family:var(--c-mono);font-size:.8rem;line-height:1.7;background:var(--c-raise);border:1px solid var(--c-line);border-radius:.6rem;padding:.9rem 1rem;overflow:auto;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.inst-console .in{color:var(--c-accent)}.inst-console .err{color:var(--c-refused)}.inst-console .note{color:var(--c-faint)}.inst-console .out{color:var(--c-soft)}
.inst-diff{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:.8rem}
.inst-diff ol{margin:0;padding:0;list-style:none;font-family:var(--c-mono);font-size:.78rem;line-height:1.65;border:1px solid var(--c-line);border-radius:.5rem;overflow:hidden}
.inst-diff li{padding:.1em .6em;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--c-soft)}
.inst-diff li.add{background:color-mix(in srgb,var(--c-verified) 12%,transparent)}
.inst-diff li.del{background:color-mix(in srgb,var(--c-refused) 12%,transparent);text-decoration:line-through;text-decoration-color:var(--c-refused)}
.inst-rail{list-style:none;margin:0;padding:0;border-left:1px solid var(--c-line)}
.inst-rail li{position:relative;padding:.35rem 0 .95rem 1.1rem}
.inst-rail li::before{content:"";position:absolute;left:-4.5px;top:.75em;width:8px;height:8px;border-radius:50%;background:var(--c-raise);border:1.5px solid var(--c-line)}
.inst-rail li.is-verified::before{border-color:var(--c-verified)}
.inst-rail li.is-measured::before{border-color:var(--c-measured)}
.inst-rail li.is-refused::before{border-color:var(--c-refused)}
.inst-rail .when{font-family:var(--c-mono);font-size:10.5px;letter-spacing:.1em;color:var(--c-faint);text-transform:uppercase}
.inst-rail .what{color:var(--c-soft);font-size:.88rem;overflow-wrap:anywhere}
.inst-rail .when{overflow-wrap:anywhere}
.inst-fallback{overflow-wrap:anywhere}
.inst-fig{display:block}
.inst-fallback{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.inst-fallback table{width:100%;border-collapse:collapse;table-layout:fixed}
.inst-use{display:block;width:100%}
.inst-fallback caption{font-family:var(--c-mono);font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--c-faint);text-align:left;padding-bottom:.5em}
.inst-fallback th,.inst-fallback td{text-align:left;padding:.4em .5em;border-bottom:1px solid var(--c-line);font-size:.78rem;overflow-wrap:anywhere}
.inst-fallback th{font-family:var(--c-mono);font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--c-faint);font-weight:500}
@media (max-width:40rem){
  .inst-graphic{display:none}
  .inst-fallback{position:static;width:100%;height:auto;overflow:visible;clip-path:none;white-space:normal}
  .inst-svg{min-height:0}
}
@keyframes inst-sweep{from{transform:translateX(-6%)}to{transform:translateX(0)}}
@keyframes inst-pulse{0%{opacity:.25}50%{opacity:1}100%{opacity:.25}}
@keyframes inst-grow{from{transform:scaleX(.02)}to{transform:scaleX(1)}}
@keyframes inst-settle{from{transform:rotate(-140deg)}to{transform:rotate(var(--needle,0deg))}}
@keyframes inst-draw{from{stroke-dashoffset:var(--len,1200)}to{stroke-dashoffset:0}}
.inst .anim-grow{animation:inst-grow .9s var(--c-ease) both}
.inst .anim-settle{animation:inst-settle 1.1s var(--c-ease) both}
.inst .anim-pulse{animation:inst-pulse 2.4s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.inst *{animation-name:none!important;animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;animation-play-state:paused!important;transition:none!important}}
@media (max-width:40rem){.inst-diff{grid-template-columns:minmax(0,1fr)}}
`;

/* ---------- 1. state machine ---------- */
function stateMachine(d) {
  const states = d.states || [];
  const w = 720, gap = w / Math.max(states.length, 1), y = 64, r = 15;
  const nodes = states.map((s, i) => {
    const x = gap * i + gap / 2;
    const cls = STATE_CLASS[s.state] || 'is-none';
    return `<g>
      <circle class="node ${cls} ${i === states.length - 1 ? 'anim-pulse' : ''}" cx="${x}" cy="${y}" r="${r}"/>
      <text x="${x}" y="${y + 4}" text-anchor="middle" class="t-val">${i + 1}</text>
      <text x="${x}" y="${y + r + 20}" text-anchor="middle" class="t-label">${esc(s.label)}</text>
      <text x="${x}" y="${y + r + 36}" text-anchor="middle">${esc(s.state || '')}</text>
    </g>`;
  }).join('');
  const edges = states.slice(1).map((s, i) => {
    const x1 = gap * i + gap / 2 + r + 4, x2 = gap * (i + 1) + gap / 2 - r - 4;
    const measured = s.verdict === 'rework';
    return `<line class="rail" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" style="stroke:${measured ? 'var(--c-refused)' : 'var(--c-line)'}"/>
      <text x="${(x1 + x2) / 2}" y="${y - 8}" text-anchor="middle" style="fill:${measured ? 'var(--c-refused)' : 'var(--c-faint)'}">${esc(s.verdict || '')}</text>`;
  }).join('');
  const events = (d.events || []).map((e) => `<tr><td>${esc(e.from)} → ${esc(e.to)}</td><td>${esc(e.label)}</td><td>${chip(e.verdict)}</td></tr>`).join('');
  return `<figure class="inst" data-instrument="state_machine" style="--min-h:140px">
    <svg class="inst-svg inst-graphic" viewBox="0 0 ${w} ${y + r + 52}" role="img" aria-label="${esc(d.aria || 'State machine')}">${edges}${nodes}</svg>
    <div class="inst-fallback"><table aria-hidden="false"><caption>${esc(d.caption || 'Events')}</caption>
      <thead><tr><th scope="col">Transition</th><th scope="col">Event</th><th scope="col">Verdict</th></tr></thead>
      <tbody>${events}</tbody></table></div></figure>`;
}

/* ---------- 2. timeline rail ---------- */
function timelineRail(d) {
  const items = (d.events || []).map((e) => `<li class="${STATE_CLASS[e.state] || 'is-none'}">
    <span class="when">${esc(e.date)}</span>
    <div class="what">${esc(e.label)}</div></li>`).join('');
  return `<figure class="inst" data-instrument="timeline_rail" style="--min-h:220px">
    <ol class="inst-rail" aria-label="${esc(d.aria || 'Timeline')}">${items}</ol></figure>`;
}

/* ---------- 3. ledger ---------- */
function ledger(d) {
  const rows = (d.rows || []).map((r) => `<tr><td>${esc(r.id)}</td><td>${esc(r.claim)}</td><td>${esc(r.evidence)}</td><td>${chip(r.verdict)}</td></tr>`).join('');
  const t = d.totals || {};
  return `<figure class="inst" data-instrument="ledger" style="--min-h:240px">
    <div class="inst-ledger-wrap" tabindex="0" role="region" aria-label="${esc(d.caption || 'Ledger table')}">
    <table class="inst-ledger"><caption>${esc(d.caption || 'Ledger')}</caption>
      <thead><tr><th scope="col">Id</th><th scope="col">Claim</th><th scope="col">Evidence</th><th scope="col">Verdict</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="inst-totals">${esc(t.passed)} passed · ${esc(t.failed)} failed · ${esc(t.unresolved)} unresolved</p>
    </figure>`;
}

/* ---------- 4. comparison bars ---------- */
function compareBars(d) {
  const series = d.series || [];
  const max = d.max || Math.max(...series.map((s) => s.value), 1);
  const rowH = 56, w = 720, barX = 0, barMax = w - 110;
  // The v2 catalogue declares what the shape carries: ratio|delta|log. A log declaration is honored here, or a
  // 180 beside a 112,557 draws as a 0.16% sliver the eye cannot read and the printed number disagrees with the
  // picture. Log bars are log(v+1) over log(max+1); zero stays empty. The printed value is exact in both.
  const log = d.what_it_shows === 'log';
  const share = (v) => (log ? (v > 0 ? Math.log(v + 1) / Math.log(max + 1) : 0) : pct(v, max) / 100);
  const bars = series.map((s, i) => {
    const y = i * rowH;
    const width = share(s.value) * barMax;
    const cls = STATE_CLASS[s.state] || 'is-none';
    return `<text x="0" y="${y + 12}" class="t-label">${esc(s.label)}</text>
      <text x="${w}" y="${y + 12}" text-anchor="end" class="t-val">${esc(s.value)}${esc(d.unit || '')}</text>
      <rect class="bar ${cls} anim-grow" x="${barX}" y="${y + 22}" width="${width}" height="12" rx="3" style="animation-delay:${i * 90}ms"/>`;
  }).join('');
  const rows = series.map((s) => `<tr><td>${esc(s.label)}</td><td>${esc(s.value)}${esc(d.unit || '')}</td><td>${chip(s.state)}</td></tr>`).join('');
  const aria = `${d.aria || 'Comparison'}${log ? ' — log scale: bar length follows order of magnitude, the printed value is exact' : ''}`;
  return `<figure class="inst" data-instrument="compare_bars" style="--min-h:160px">
    <svg class="inst-svg inst-graphic" viewBox="0 0 ${w} ${series.length * rowH}" role="img" aria-label="${esc(aria)}">${bars}</svg>
    <div class="inst-fallback"><table><caption>${esc(d.caption || 'Values')}</caption><thead><tr><th scope="col">Series</th><th scope="col">Value</th><th scope="col">State</th></tr></thead><tbody>${rows}</tbody></table></div></figure>`;
}

/* ---------- 5. meter ---------- */
function meter(d) {
  const value = Number(d.value) || 0, target = Number(d.target) || 100;
  const ratio = Math.max(0, Math.min(1, value / target));
  const angle = -120 + ratio * 240;
  const cx = 160, cy = 140, r = 92;
  const arc = (a1, a2) => {
    const rad = (a) => (a * Math.PI) / 180;
    const x1 = cx + r * Math.cos(rad(a1)), y1 = cy + r * Math.sin(rad(a1));
    const x2 = cx + r * Math.cos(rad(a2)), y2 = cy + r * Math.sin(rad(a2));
    return `M ${x1} ${y1} A ${r} ${r} 0 ${a2 - a1 > 180 ? 1 : 0} 1 ${x2} ${y2}`;
  };
  return `<figure class="inst" data-instrument="meter" style="--min-h:200px">
    <svg class="inst-svg inst-graphic" viewBox="0 0 320 270" style="max-width:320px;margin:0 auto" role="meter" aria-valuemin="0" aria-valuemax="${target}" aria-valuenow="${value}" aria-label="${esc(d.label)}">
      <path d="${arc(120, 420)}" fill="none" stroke="var(--c-line)" stroke-width="10" stroke-linecap="round"/>
      <path d="${arc(120, 120 + ratio * 240)}" fill="none" stroke="var(--c-accent)" stroke-width="10" stroke-linecap="round"/>
      <g class="anim-settle" style="--needle:${angle}deg;transform-origin:${cx}px ${cy}px">
        <line x1="${cx}" y1="${cy}" x2="${cx + 74}" y2="${cy}" stroke="var(--c-text)" stroke-width="2.5" stroke-linecap="round"/>
      </g>
      <circle cx="${cx}" cy="${cy}" r="5" fill="var(--c-text)"/>
      <text x="${cx}" y="30" text-anchor="middle" class="t-label" style="font-size:26px">${value}${esc(d.unit || '')}</text>
      <text x="${cx}" y="250" text-anchor="middle">${esc(d.label)}</text>
      <text x="${cx}" y="266" text-anchor="middle">target ${target}${esc(d.unit || '')}</text>
    </svg>
    <p class="inst-fallback">${esc(d.label)}: ${value}${esc(d.unit || '')} of a target ${target}${esc(d.unit || '')}.</p>
    </figure>`;
}

/* ---------- 6. xy plot ---------- */
function xyPlot(d) {
  const pts = d.points || [];
  const w = 720, h = 320, pad = 44;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const xmin = Math.min(...xs), xmax = Math.max(...xs), ymin = Math.min(...ys), ymax = Math.max(...ys);
  const sx = (x) => pad + ((x - xmin) / (xmax - xmin || 1)) * (w - pad * 2);
  const sy = (y) => h - pad - ((y - ymin) / (ymax - ymin || 1)) * (h - pad * 2);
  const dots = pts.map((p) => `<circle class="dot ${STATE_CLASS[p.state] || ''}" cx="${sx(p.x)}" cy="${sy(p.y)}" r="4.5"><title>${esc(p.label || '')}: ${p.x}, ${p.y}</title></circle>`).join('');
  let fit = '';
  if (d.fit === 'linear' && pts.length > 1) {
    const n = pts.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    const slope = pts.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0) / (pts.reduce((a, p) => a + (p.x - mx) ** 2, 0) || 1);
    const b0 = my - slope * mx;
    fit = `<line x1="${sx(xmin)}" y1="${sy(slope * xmin + b0)}" x2="${sx(xmax)}" y2="${sy(slope * xmax + b0)}" stroke="var(--c-accent)" stroke-width="1.5" stroke-dasharray="5 5" opacity=".8"/>`;
  }
  const ticks = [0, 0.5, 1].map((t) => {
    const v = ymin + (ymax - ymin) * t;
    return `<line x1="${pad}" y1="${sy(v)}" x2="${w - pad}" y2="${sy(v)}" stroke="var(--c-line)"/>
      <text x="${pad - 8}" y="${sy(v) + 4}" text-anchor="end">${Number(v.toFixed(2))}</text>`;
  }).join('');
  // The reader must be able to tell which point is which: every x tick is labelled.
  const xticks = [0, 0.5, 1].map((t) => {
    const v = xmin + (xmax - xmin) * t;
    const left = pad + ((v - xmin) / (xmax - xmin || 1)) * (w - pad * 2);
    return `<line x1="${left}" y1="${h - pad}" x2="${left}" y2="${h - pad + 4}" stroke="var(--c-line)"/>
      <text x="${left}" y="${h - pad + 18}" text-anchor="middle">${Number(v.toFixed(2))}</text>`;
  }).join('');
  const rows = pts.map((p) => `<tr><td>${esc(p.label || '')}</td><td>${p.x}</td><td>${p.y}</td><td>${chip(p.state)}</td></tr>`).join('');
  return `<figure class="inst" data-instrument="xy_plot" style="--min-h:220px">
    <svg class="inst-svg inst-graphic" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(d.aria || 'Plot')}">${ticks}${xticks}${fit}${dots}</svg>
    <div class="inst-fallback"><table><caption>${esc(d.caption || 'Points')}</caption><thead><tr><th scope="col">Label</th><th scope="col">X</th><th scope="col">Y</th><th scope="col">State</th></tr></thead><tbody>${rows}</tbody></table></div></figure>`;
}

/* ---------- 7. console ---------- */
function consoleView(d) {
  const lines = (d.lines || []).map((l) => {
    const cls = l.kind === 'in' ? 'in' : l.kind === 'err' ? 'err' : l.kind === 'note' ? 'note' : 'out';
    const prefix = l.kind === 'in' ? '$ ' : '';
    const exit = l.exit != null ? `  [exit ${l.exit}]` : '';
    return `<span class="${cls}">${prefix}${esc(l.text)}${exit}</span>`;
  }).join('\n');
  return `<figure class="inst" data-instrument="console" style="--min-h:160px">
    <pre class="inst-console" aria-label="${esc(d.aria || 'Transcript')}">${lines}</pre></figure>`;
}

/* ---------- 8. diff ---------- */
function diffView(d) {
  const before = (d.before || []).map((l) => `<li class="${l.startsWith('-') ? 'del' : ''}">${esc(l.replace(/^[- ]/, ''))}</li>`).join('');
  const after = (d.after || []).map((l) => `<li class="${l.startsWith('+') ? 'add' : ''}">${esc(l.replace(/^[+ ]/, ''))}</li>`).join('');
  return `<figure class="inst" data-instrument="diff" style="--min-h:160px">
    <div class="inst-diff">
      <ol aria-label="Before">${before}</ol>
      <ol aria-label="After">${after}</ol>
    </div></figure>`;
}

const RENDERERS = { state_machine: stateMachine, timeline_rail: timelineRail, ledger, compare_bars: compareBars, meter, xy_plot: xyPlot, console: consoleView, diff: diffView };

export function renderInstrument({ id, data }) {
  const fn = RENDERERS[id];
  if (!fn) throw new Error(`R18_UNKNOWN_TOKEN: no instrument '${id}' in spec v1`);
  return fn(data || {});
}

export function renderAll(data) {
  return Object.keys(RENDERERS).map((id) => renderInstrument({ id, data: data[id] })).join('\n');
}
