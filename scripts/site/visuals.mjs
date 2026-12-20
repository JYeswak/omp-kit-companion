#!/usr/bin/env bun
// The v2 diagram items: deterministic layout, live text for every label, no raster, no script.
// One idea per diagram; the layout is computed from the data, never hand-placed, and the same
// data renders byte-identical SVG across runs (the density floor is met by the labels, not by
// decorative ink).
import { renderInstrument } from '../../skills/frontend-foundations/reference/spec/v1/instruments.mjs';
import { renderScene, SCENES } from './scenes/render.mjs';

const ESC = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const T = { pad: 16, node_w: 168, node_h: 44, gap_x: 56, gap_y: 34, font: 13, label_ceiling: 24 };

/** Layer nodes by longest path from the sources; ties keep input order, so layout is stable. */
function layers(nodes, edges) {
	const ids = nodes.map((n) => n.id);
	const incoming = new Map(ids.map((id) => [id, 0]));
	for (const e of edges) if (incoming.has(e.to)) incoming.set(e.to, incoming.get(e.to) + 1);
	const depth = new Map(ids.map((id) => [id, 0]));
	for (let pass = 0; pass <= ids.length; pass++) {
		let moved = false;
		for (const e of edges) {
			if (!depth.has(e.from) || !depth.has(e.to)) continue;
			const want = depth.get(e.from) + 1;
			if (depth.get(e.to) < want) { depth.set(e.to, want); moved = true; }
		}
		if (!moved) break;
	}
	const cols = new Map();
	for (const n of nodes) {
		const d = depth.get(n.id) ?? 0;
		if (!cols.has(d)) cols.set(d, []);
		cols.get(d).push(n);
	}
	return cols;
}

/** Nodes into columns/rows with a deterministic origin. */
function place(nodes, edges, direction) {
	const cols = layers(nodes, edges);
	const positions = new Map();
	let maxRows = 0;
	for (const [d, list] of [...cols.entries()].sort((a, b) => a[0] - b[0])) {
		maxRows = Math.max(maxRows, list.length);
		list.forEach((n, row) => positions.set(n.id, { x: d, y: row, node: n }));
	}
	const wide = direction === 'row';
	// Depth is the x axis and the row index is the y axis for every direction (see `at` below), so the width
	// always comes from the column count and the height from the longest column. The earlier swap (maxRows for w
	// when not wide) clipped a six-node chain in state_ladder to the first column and stretched an edgeless
	// contrast_pair to 1288 px wide (fixed 2026-12-17, found wiring the lesson figures).
	const w = cols.size * (T.node_w + T.gap_x) - T.gap_x + T.pad * 2;
	const h = maxRows * (T.node_h + T.gap_y) - T.gap_y + T.pad * 2 + (wide ? 28 : 0);
	const at = (p) => (wide
		? { x: T.pad + p.x * (T.node_w + T.gap_x), y: T.pad + 28 + p.y * (T.node_h + T.gap_y) }
		: { x: T.pad + p.x * (T.node_w + T.gap_x), y: T.pad + p.y * (T.node_h + T.gap_y) });
	return { positions, at, w, h };
}

const labelAt = (x, y, text, opts = {}) =>
	`<text x="${x}" y="${y}" font-size="${T.font}"${opts.anchor ? ` text-anchor="${opts.anchor}"` : ''}${opts.cls ? ` class="${opts.cls}"` : ''}${opts.role ? ` role="${opts.role}"` : ''}>${ESC(text)}</text>`;

function drawNodes(positions, at, out) {
	for (const [, p] of positions) {
		const { x, y } = at(p);
		const state = p.node.state ? ` class="state-${ESC(p.node.state)}" data-state="${ESC(p.node.state)}"` : '';
		out.push(`<rect x="${x}" y="${y}" width="${T.node_w}" height="${T.node_h}" rx="6"${state}/>`);
		// A state dot carries the node's verdict in shape as well as colour; every node has one.
		out.push(`<circle cx="${x + 10}" cy="${y + 12}" r="3"${state}/>`);
		out.push(labelAt(x + 20, y + 30, p.node.label, { cls: 'node-label' }));
	}
}

function drawEdges(edges, positions, at, out, counter) {
	for (const e of edges) {
		const a = positions.get(e.from), b = positions.get(e.to);
		if (!a || !b) continue;
		const pa = at(a), pb = at(b);
		const ax = pa.x + (pb.x > pa.x ? T.node_w : pb.x < pa.x ? 0 : T.node_w / 2);
		const bx = pb.x + (pb.x < pa.x ? T.node_w : pb.x > pa.x ? 0 : T.node_w / 2);
		const ay = pa.y + T.node_h / 2, by = pb.y + T.node_h / 2;
		out.push(`<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" class="edge"/>`);
		if (e.label) out.push(labelAt((ax + bx) / 2, (ay + by) / 2 - 6, `${counter ? `${counter(e)}. ` : ''}${e.label}`, { anchor: 'middle', cls: 'edge-label' }));
	}
}

/** The live canvas exhibit: a static final-frame SVG as the rest state, plus an opt-in script that
 *  steps the frames only while visible and only when reduced motion is off. The script is bounded by
 *  the item's js_budget_bytes and is never what the reader needs to see the data. */
export function renderExhibit(id, data) {
	const frames = Array.isArray(data.frames) ? data.frames : [];
	if (frames.length < 2) return { ok: false, code: 'R16_INSTRUMENT_NO_REST_STATE', detail: 'an exhibit needs at least two frames' };
	const final = frames[frames.length - 1];
	const items = Array.isArray(final.items) ? final.items : [];
	if (items.length < 4) return { ok: false, code: 'R_DENSITY_UNDER_FLOOR', detail: `final frame carries ${items.length} items, needs 4` };
	const rowH = 34, w = 560, minH = id === 'hero_flow' ? 360 : 280;
	const h = Math.max(minH, T.pad * 2 + 40 + items.length * rowH);
	const max = Math.max(...items.map((i) => Number(i.value) || 0), 1);
	const out = [];
	out.push(`<g role="presentation">`);
	out.push(labelAt(T.pad, T.pad + 14, data.question ?? data.title ?? id, { cls: 'exhibit-question' }));
	// The rest state names the frame the reader is seeing, so the still picture is not anonymous.
	out.push(labelAt(w - T.pad, T.pad + 14, String(final.label ?? final.state ?? ''), { anchor: 'end', cls: 'exhibit-question' }));
	items.forEach((it, n) => {
		const y = T.pad + 40 + n * rowH;
		const bar = Math.max(2, Math.round(((Number(it.value) || 0) / max) * (w - T.pad * 2 - 220)));
		out.push(`<rect x="${T.pad}" y="${y}" width="${bar}" height="18" rx="3" class="exhibit-bar" data-state="${ESC(final.state ?? '')}"/>`);
		out.push(`<line x1="${T.pad}" y1="${y + 26}" x2="${w - T.pad}" y2="${y + 26}" class="row-rule"/>`);
		out.push(labelAt(T.pad + 200, y + 14, String(it.label ?? ''), { cls: 'item-label' }));
		out.push(labelAt(w - T.pad, y + 14, `${it.value ?? ''}`, { anchor: 'end', cls: 'item-value' }));
		// Each state's own value is live text too, so the reader can read every frame without motion.
		out.push(labelAt(T.pad + 200, y + 30, frames.map((f) => `${(f.items ?? []).find((x) => x.id === it.id)?.value ?? '–'}`).join(' · '), { cls: 'frame-trace' }));
	});
	out.push(`</g>`);
	const svg = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${ESC(data.title ?? id)}">${out.join('')}</svg>`;
	// The controls are declared by the item's contract; the page layer renders them beside the canvas
	// and this script wires them. The final-frame SVG stays the rest state for a reader without
	// scripting; once the canvas mounts, the script hides that SVG so the two are never shown together,
	// and it finds its own canvas, rest SVG and controls through the figure around its script tag.
	const controls = Array.isArray(data.controls) && data.controls.length
		? data.controls.map((c) => ({ id: String(c.id ?? ''), label: String(c.label ?? c.id ?? '') })).filter((c) => ['play', 'pause', 'step'].includes(c.id))
		: [{ id: 'play', label: 'Play' }, { id: 'pause', label: 'Pause' }, { id: 'step', label: 'Step' }];
	// The payload crosses into an inline <script> from page data: write every character that can end
	// or change the script (<, >, &, U+2028, U+2029) as a JS unicode escape. The value the script reads
	// is unchanged; a label like "</script>" can no longer close the element.
	const payload = JSON.stringify({
		interval: Math.max(200, Number(data.motion?.interval_ms) || 1200),
		frames: frames.map((f) => ({ label: String(f.label ?? f.state ?? ''), items: (f.items ?? []).map((x) => ({ label: String(x.label ?? ''), value: Number(x.value) || 0 })) })),
	}).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
	// The script starts at its own tag and addresses the figure around it, so two exhibits on one page
	// never share a canvas, a rest SVG or a set of controls.
	const script = `(function(){
var D=${payload},i=${frames.length - 1},timer=null,sc=document.currentScript,host=sc&&sc.closest?sc.closest('figure'):null;
if(!host)return;var c=host.querySelector('canvas'),W=${w},H=${h};
if(!c||!c.getContext)return;var x=c.getContext('2d');if(!x)return;c.hidden=false;
var rest=host.querySelector('.fig-body svg');if(rest)rest.style.display='none';
var reduced=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
var cs=getComputedStyle(document.documentElement),ink=cs.getPropertyValue('--accent-soft')||'#5b6472',txt=cs.getPropertyValue('--text')||'#e8ecf4';
function draw(n){var f=D.frames[n]||D.frames[0],it=f.items||[],m=1,k,j,y,bw,barW=W-16-200-16;
for(k=0;k<it.length;k++){if(it[k].value>m)m=it[k].value;}
x.clearRect(0,0,W,H);x.font='13px ui-monospace, Menlo, monospace';x.textAlign='left';x.fillStyle=txt;x.fillText(f.label,16,24);
for(j=0;j<it.length;j++){y=48+j*34;bw=Math.max(2,Math.round((it[j].value/m)*barW));x.fillStyle=ink;x.fillRect(16,y,bw,18);x.fillStyle=txt;x.fillText(it[j].label,16+barW+8,y+13);x.textAlign='right';x.fillText(String(it[j].value),W-16,y+13);x.textAlign='left';}}
function tick(){if(document.hidden)return;i=(i+1)%D.frames.length;draw(i);}
function start(){if(timer!==null||reduced)return;timer=setInterval(tick,D.interval);}
function stop(){if(timer!==null){clearInterval(timer);timer=null;}}
function step(){stop();tick();}
var q=function(t){return host.querySelector('[data-exhibit-control="'+t+'"]');};
var p=q('play'),u=q('pause'),s=q('step');
if(p)p.addEventListener('click',start);if(u)u.addEventListener('click',stop);if(s)s.addEventListener('click',step);
document.addEventListener('visibilitychange',function(){if(document.hidden)stop();});
draw(i);if(!reduced)start();
})();`;
	const js = script.length;
	// The item's ceiling is fixed by the catalogue; content may ask for less, never more.
	const ceiling = id === 'hero_flow' ? 65536 : 32768;
	const asked = Number(data.js_budget_bytes);
	const budget = Number.isFinite(asked) && asked > 0 ? Math.min(asked, ceiling) : ceiling;
	if (js > budget) return { ok: false, code: 'R46_JS_BUDGET_EXCEEDED', detail: `item js ${js} > budget ${budget}` };
	// The catalogue's control contract is enforced, not declared: a play/pause/step path must exist.
	if (!controls.some((c) => c.id === 'play') || !controls.some((c) => c.id === 'step')) {
		return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: 'an exhibit needs play and step controls' };
	}
	const prims = (out.join('').match(/<(rect|line|circle|path|polyline|polygon|ellipse)\b/g) || []).length;
	if (prims < 15) return { ok: false, code: 'R_DENSITY_UNDER_FLOOR', detail: `exhibit primitives ${prims} < 15` };
	if (!(data.motion && typeof data.motion.consequence === 'string' && data.motion.consequence.length > 3)) {
		return { ok: false, code: 'R38_PURE_LOOP', detail: 'the motion contract must declare the consequence the motion reveals' };
	}
	const eq = frames.map((f, n) => `frame ${n + 1} ${f.label ?? f.state ?? ''}: ${(f.items ?? []).map((x) => `${x.label} ${x.value}`).join(', ')}`);
	return {
		ok: true, id, width: w, height: h, svg,
		equivalent: { kind: 'list', rows: eq, count: frames.length },
		labels: items.length, primitives: prims, controls,
		js_bytes: js, js_budget_bytes: budget, title: data.title ?? id, script,
	};
}

/** A labelled plate: one subject, its labels and their callouts. A decorative plate carries no
 *  claim and is hidden from assistive technology; an informative one carries the label list. */
export function renderPlate(id, data) {
	const labels = Array.isArray(data.labels) ? data.labels : [];
	const callouts = Array.isArray(data.callouts) ? data.callouts : [];
	const decorative = id === 'plate_close';
	if (labels.length < 4) return { ok: false, code: 'R_DENSITY_UNDER_FLOOR', detail: `plate carries ${labels.length} labels, needs 4` };
	if (!decorative && !callouts.length) return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: 'an informative plate needs callouts' };
	const w = 520, h = 320;
	const out = [];
	out.push(`<g role="presentation">`);
	out.push(`<rect x="${T.pad}" y="${T.pad}" width="${w - T.pad * 2}" height="${h - T.pad * 2 - 24}" rx="8" class="plate-subject"/>`);
	for (const l of labels) {
		const x = T.pad + 20 + (Number(l.x) || 0) * ((w - T.pad * 2 - 40) / 100);
		const y = T.pad + 30 + (Number(l.y) || 0) * ((h - T.pad * 2 - 84) / 100);
		out.push(`<circle cx="${Math.round(x)}" cy="${Math.round(y)}" r="3" class="plate-dot"/>`);
		out.push(`<line x1="${Math.round(x)}" y1="${Math.round(y)}" x2="${Math.round(x + 24)}" y2="${Math.round(y - 14)}" class="plate-leader"/>`);
		out.push(labelAt(Math.round(x + 28), Math.round(y - 16), String(l.text ?? ''), { cls: 'plate-label' }));
	}
	out.push(labelAt(T.pad, h - T.pad, String(data.subject ?? ''), { cls: 'plate-subject-label' }));
	out.push(`</g>`);
	const svg = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"${decorative ? ' aria-hidden="true"' : ` role="img" aria-label="${ESC(data.subject ?? id)}"`}>${out.join('')}</svg>`;
	const rows = decorative ? [] : [...labels.map((l) => String(l.text ?? '')), ...callouts.map((c) => String(c.text ?? ''))];
	return {
		ok: true, id, width: w, height: h, svg,
		equivalent: { kind: decorative ? 'none' : 'list', rows, count: rows.length },
		labels: labels.length, primitives: (out.join('').match(/<(rect|line|circle|path|polyline|polygon|ellipse)\b/g) || []).length,
		role: decorative ? 'decorative' : 'informative', title: data.subject ?? id,
	};
}

/** Build one diagram item: svg string, the accessible equivalent, and the counts the checks use. */
export function renderDiagram(id, data) {
	const nodes = Array.isArray(data.nodes) ? data.nodes : [];
	const edges = Array.isArray(data.edges) ? data.edges : [];
	if (!nodes.length) return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: 'no nodes' };
	const direction = id === 'sequence_rail' ? 'row' : id === 'state_ladder' ? 'col' : 'col';
	const { positions, at, w, h } = place(nodes, edges, direction === 'row' ? 'row' : 'col');
	// The contrast pair prints its delta under the drawing: the label sat at h - pad + 18, past the
	// viewBox bottom, so the delta value was clipped out of the picture (seen 2026-12-18).
	const H = h + (id === 'contrast_pair' && data.delta ? 22 : 0);
	const out = [];
	// An information-free context needs at least two nodes and one edge; a one-node box is a label.
	const needsEdge = id !== 'contrast_pair';
	if (nodes.length < 2 || (needsEdge && edges.length < 1)) return { ok: false, code: 'R36_FILLER_VISUAL', detail: needsEdge ? 'a diagram needs at least two nodes and one edge' : 'a contrast pair needs at least two sides' };
	if (id === 'contrast_pair' && !data.delta) return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: 'a contrast pair needs the delta it is contrasting' };
	out.push(`<g role="presentation">`);
	drawNodes(positions, at, out);
	let n = 0;
	drawEdges(edges, positions, at, out, () => ++n);
	if (id === 'contrast_pair' && data.delta) {
		const colX = T.pad + (T.node_w + T.gap_x) / 2;
		out.push(`<line x1="${colX}" y1="${T.pad}" x2="${colX}" y2="${h - T.pad}" class="delta-axis"/>`);
		out.push(labelAt(colX, H - 4, `Δ ${data.delta.label ?? ''} ${data.delta.value ?? ''}${data.delta.unit ? ` ${data.delta.unit}` : ''}`, { anchor: 'middle', cls: 'delta-label' }));
	}
	out.push(`</g>`);
	// The equivalent is generated from the same data; its row count is the R40 count.
	// The equivalent is read aloud and, under 40rem, shown as the figure's text: it names the node
	// labels, not their ids, and leaves out the state keyword (the reader is told what the step is,
	// not that a rectangle has a CSS class; the 2026-12-18 composition pass found raw "n1 → n2" and
	// "(pending)" reaching readers).
	const nodeName = new Map(nodes.map((x) => [String(x.id), String(x.label ?? x.id)]));
	const eq = [
		...nodes.map((x) => String(x.label ?? x.id)),
		...edges.map((e, i) => `step ${i + 1}: ${nodeName.get(String(e.from)) ?? e.from} → ${nodeName.get(String(e.to)) ?? e.to}${e.label ? ` — ${e.label}` : ''}`),
	];
	const labels = nodes.map((x) => String(x.label ?? '')).filter(Boolean);
	// Geometric primitives only - the same set the extractor counts (path, line, polyline, circle,
	// rect, ellipse, polygon). Text and grouping tags are not ink.
	const primitives = (out.join('').match(/<(rect|line|circle|path|polyline|polygon|ellipse)\b/g) || []).length;
	// The joint density floor from the spec: primitives alone do not pass, so a diagram that carries
	// text must also carry live labels, and a sparse diagram is refused rather than shipped thin.
	if (primitives < 15) return { ok: false, code: 'R_DENSITY_UNDER_FLOOR', detail: `primitives ${primitives} < 15` };
	if (labels.length < 4) return { ok: false, code: 'R_DENSITY_UNDER_FLOOR', detail: `live labels ${labels.length} < 4` };
	return {
		ok: true, id, width: w, height: H,
		svg: `<svg viewBox="0 0 ${w} ${H}" width="${w}" height="${H}" role="img" aria-label="${ESC(data.title ?? id)}">${out.join('')}</svg>`,
		equivalent: { kind: 'list', rows: eq, count: eq.length },
		labels: labels.length,
		primitives,
		title: data.title ?? id,
	};
}

/**
 * The dependency tree: every node names its parent, so the drawing is a hierarchy rather than a graph.
 * Depth comes from the parent chain (the same longest-path rule `place` uses), siblings keep input
 * order, and the equivalent is a nested list so a reader hears depth rather than a flat node list.
 * A second root, a parent that is not a node and a parent cycle are refused: each would draw a shape
 * the data does not describe.
 */
export function renderTree(id, data) {
	const nodes = (Array.isArray(data.nodes) ? data.nodes : []).map((n) => ({ ...n, id: String(n.id) }));
	if (nodes.length < 2) return { ok: false, code: 'R36_FILLER_VISUAL', detail: 'a tree needs at least two nodes' };
	const byId = new Map();
	for (const n of nodes) {
		if (byId.has(n.id)) return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: `duplicate node id ${n.id}` };
		byId.set(n.id, n);
	}
	const isRoot = (n) => n.parent === null || n.parent === undefined;
	const roots = nodes.filter(isRoot);
	if (roots.length !== 1) return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: `${roots.length} roots; a tree has exactly one` };
	const edges = [];
	for (const n of nodes) {
		if (isRoot(n)) continue;
		const parent = String(n.parent);
		if (!byId.has(parent)) return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: `${n.id} names a parent that is not a node: ${parent}` };
		edges.push({ from: parent, to: n.id });
	}
	for (const n of nodes) {
		const seen = new Set();
		let at = n;
		while (!isRoot(at)) {
			if (seen.has(at.id)) return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: `a parent cycle passes through ${at.id}` };
			seen.add(at.id);
			at = byId.get(String(at.parent));
		}
	}
	const { positions, at, w, h } = place(nodes, edges, 'col');
	const H = h + (data.note ? 22 : 0);
	const out = [];
	out.push(`<g role="presentation">`);
	drawNodes(positions, at, out);
	let n = 0;
	drawEdges(edges, positions, at, out, () => ++n);
	if (data.note) out.push(labelAt(T.pad, H - 4, data.note, { cls: 'note-label' }));
	out.push(`</g>`);
	const kids = new Map();
	for (const e of edges) {
		if (!kids.has(e.from)) kids.set(e.from, []);
		kids.get(e.from).push(e.to);
	}
	const name = (nodeId) => String(byId.get(nodeId)?.label ?? nodeId);
	const eq = [];
	const walk = (nodeId, depth) => {
		eq.push(`${'— '.repeat(depth)}${name(nodeId)}${depth === 0 ? ' (root)' : ` (depth ${depth})`}`);
		for (const child of kids.get(nodeId) ?? []) walk(child, depth + 1);
	};
	walk(roots[0].id, 0);
	// With one parent per node a cycle cannot hang off the root: it forms a component of its own, which the
	// walk never reaches. Count what the walk visited rather than trusting the cycle probe above.
	if (eq.length !== nodes.length) {
		const seenIds = new Set(eq.map((row) => row.replace(/^— /g, '').replace(/ \((root|depth \d+)\)$/, '')));
		const unreachable = nodes.filter((n) => !seenIds.has(String(n.label ?? n.id))).map((n) => n.id);
		return { ok: false, code: 'R40_EQUIVALENT_MISMATCH', detail: `unreachable from the root (a cycle or a second component): ${unreachable.join(', ')}` };
	}
	const labels = nodes.map((x) => String(x.label ?? '')).filter(Boolean);
	const primitives = (out.join('').match(/<(rect|line|circle|path|polyline|polygon|ellipse)\b/g) || []).length;
	if (primitives < 15) return { ok: false, code: 'R_DENSITY_UNDER_FLOOR', detail: `primitives ${primitives} < 15` };
	if (labels.length < 4) return { ok: false, code: 'R_DENSITY_UNDER_FLOOR', detail: `live labels ${labels.length} < 4` };
	return {
		ok: true, id, width: w, height: H,
		svg: `<svg viewBox="0 0 ${w} ${H}" width="${w}" height="${H}" role="img" aria-label="${ESC(data.title ?? id)}">${out.join('')}</svg>`,
		equivalent: { kind: 'list', rows: eq, count: eq.length },
		labels: labels.length,
		primitives,
		role: 'informative',
		title: data.title ?? id,
	};
}

const DIAGRAMS = new Set(['arch_map', 'sequence_rail', 'state_ladder', 'contrast_pair']);
const TREES = new Set(['dependency_tree']);
const EXHIBITS = new Set(['hero_flow', 'figure_flow']);
const PLATES = new Set(['plate_section', 'plate_close']);

// Every instrument item the v2 catalogue advertises through the v1 renderer. state_machine, timeline_rail,
// meter and diff were listed in the catalogue with v1_renderer but missing here, so the standalone verb
// answered R34 for items the catalogue published (found 2026-12-17 while wiring lesson figures).
const INSTRUMENTS = new Set(['compare_bars', 'ledger', 'xy_plot', 'console', 'state_machine', 'timeline_rail', 'meter', 'diff']);

/**
 * The four advertised instrument items render through spec v1's own renderer: the v2 item's contract is the
 * v1 renderer's data contract, so the standalone verb and a page's instrument slot cannot drift. Returns the
 * same shape as the other classes so the CLI and the page treat every item alike.
 */
function renderInstrumentItem(id, data) {
	let html;
	try {
		html = renderInstrument({ id, data });
	} catch (error) {
		return { ok: false, code: 'R34_VISUAL_NOT_IN_CATALOG', detail: `${id}: ${String(error?.message ?? error)}` };
	}
	const svg = html.match(/<svg[\s\S]*?<\/svg>/)?.[0] ?? '';
	const equivalent = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
		.map((match) => match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim())
		.filter((row) => row.length > 0);
	return {
		ok: true,
		role: 'informative',
		svg,
		title: data.title ?? data.caption ?? id,
		labels: (data.series ?? data.events ?? data.points ?? data.lines ?? []).length,
		primitives: (svg.match(/<(?:rect|line|circle|path|text|polyline|polygon)\b/g) ?? []).length,
		height: 160,
		equivalent: { kind: 'table', rows: equivalent, count: equivalent.length },
	};
}

/** The catalogue's single entry point: an item id plus its data, one of the five classes. */
export function renderVisual(id, data) {
	if (SCENES[id]) return renderScene(id, data);
	if (EXHIBITS.has(id)) return renderExhibit(id, data);
	if (PLATES.has(id)) return renderPlate(id, data);
	if (TREES.has(id)) return renderTree(id, data);
	if (DIAGRAMS.has(id)) return renderDiagram(id, data);
	if (INSTRUMENTS.has(id)) return renderInstrumentItem(id, data);
	return { ok: false, code: 'R34_VISUAL_NOT_IN_CATALOG', detail: `no item '${id}' in the catalogue` };
}

if (import.meta.main) {
	const [cmd, id, ...rest] = process.argv.slice(2);
	const dataFlag = rest.indexOf('--data');
	const outFlag = rest.indexOf('--out');
	if (cmd !== 'render' || !id || dataFlag < 0) {
		console.error(JSON.stringify({ ok: false, code: 'SITE_ARGS', detail: 'usage: visuals.mjs render <id> --data <file> [--out <file>]' }));
		process.exit(2);
	}
	const { readFileSync, writeFileSync } = await import('node:fs');
	const { join, dirname } = await import('node:path');
	const { fileURLToPath } = await import('node:url');
	// The identity a figure carries is the catalogue's own version, never a placeholder: an instrument item is
	// version 2 while the diagram, exhibit and plate items are version 1.
	const here = dirname(fileURLToPath(import.meta.url));
	const catalog = JSON.parse(readFileSync(join(here, '..', '..', 'skills', 'frontend-foundations', 'reference', 'spec', 'v2', 'catalog.json'), 'utf8'));
	const item = (catalog.items ?? []).find((candidate) => candidate.id === id);
	if (!item) { console.error(JSON.stringify({ ok: false, code: 'R34_VISUAL_NOT_IN_CATALOG', detail: `no item '${id}' in the catalogue` })); process.exit(3); }
	const version = Number(item.version ?? 1);
	const data = JSON.parse(readFileSync(rest[dataFlag + 1], 'utf8'));
	const r = renderVisual(id, data);
	if (!r.ok) { console.error(JSON.stringify(r)); process.exit(3); }
	// Every interpolation goes through ESC: labels, titles and ids reach the page from data.
	const html = `<!doctype html><meta charset="utf-8"><title>${ESC(id)}</title><figure data-visual="${ESC(id)}@${version}"><div class="fig-body">${r.svg}</div><figcaption>${ESC(r.title)}</figcaption><ul class="inst-fallback">${r.equivalent.rows.map((x) => `<li>${ESC(x)}</li>`).join('')}</ul>${r.script ? `<canvas id="${ESC(id)}-canvas" width="${Number(r.width) || 560}" height="${Number(r.height) || 220}"${r.width ? '' : ' aria-hidden="true"'}></canvas><script>${r.script}</script>` : ''}</figure>\n`;
	if (outFlag >= 0) writeFileSync(rest[outFlag + 1], html);
	console.log(JSON.stringify({ ok: true, id, primitives: r.primitives, labels: r.labels, equivalent_count: r.equivalent.count, height: r.height, bytes: html.length, out: outFlag >= 0 ? rest[outFlag + 1] : null }));
}
