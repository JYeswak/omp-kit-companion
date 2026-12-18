#!/usr/bin/env bun
// The ranking instrument: one row per axis, page value against the pinned reference set.
// Two families: absolute floors (a page must clear them regardless of the references) and
// composition axes (compared with the median over the reference pages that carry visuals).
// Every reference value is recomputed from the given extracts, so a reviewer can re-derive it.
import { readFileSync, statSync } from 'node:fs';

export const AXES = [
	// floors: direction 'floor' means page_value must be >= threshold.
	{ axis: 'rest_state', family: 'floor', direction: '>=', get: (s) => s.share_with_rest, threshold: 1.0, why: 'every visual has a rest state' },
	{ axis: 'a11y_equivalent', family: 'floor', direction: '>=', get: (s) => s.share_with_equivalent, threshold: 1.0, why: 'every visual is paired with a data equivalent (the reference median is 0.00, so this floor is absolute)' },
	// The hero object is judged on what it lets the reader do, not on how much ink it carries: a bigger
	// static chart or a decorative animation inflates a primitive count without becoming operable.
	{ axis: 'hero_is_live_object', family: 'floor', direction: '>=', get: (s) => (s.hero_is_live_object === true ? 1 : 0), threshold: 1, why: 'the largest visual is an informative svg/canvas with live state, a control and a complete equivalent' },
	// composition: direction '>=' compares with the reference median.
	{ axis: 'hero_dominance', family: 'composition', direction: '>=', get: (s) => s.hero_dominance, why: 'largest visual area / total visual area' },
	{ axis: 'svg_with_labels', family: 'composition', direction: '>=', get: (s) => s.svg_with_labels, why: 'how many diagrams carry live text' },
	{ axis: 'visual_count', family: 'band', direction: 'in-band', get: (s) => s.count, band: [2, 10], why: 'the reference median is 5.5; a floor invites filler, zero invites a wall of prose' },
];

/** The hero object contract, read from the extractor's own records: the largest visual by area must be
 *  an informative svg/canvas with live state, at least one control, and a complete accessible equivalent.
 *  A bigger static chart, a decorative animation, or a hero with no equivalent does not pass. */
export function heroIsLiveObject(extract) {
	const v = extract.visuals ?? {};
	const recs = Array.isArray(v.records) ? v.records : [];
	const area = (r) => (r?.box?.w ?? 0) * (r?.box?.h ?? 0);
	const hero = recs.reduce((best, r) => (best === null || area(r) > area(best) ? r : best), null);
	if (!hero) return false;
	if (hero.kind !== 'svg' && hero.kind !== 'canvas') return false;
	if (hero.hidden === true || hero.aria?.role === 'presentation') return false;
	// Live state is canvas drawing, SMIL or a CSS animation. A transition (hover styling) is not live:
	// a static chart with a hover transition must not pass the hero floor.
	const live = hero.context === true || !!(hero.motion && (hero.motion.js || hero.motion.smil || hero.motion.animation === true));
	const equivalent = hero.equivalent && (hero.equivalent.table || hero.equivalent.details || hero.equivalent.data_link || hero.equivalent.list);
	const isControl = (i) => typeof i.el === 'string' && (/^(button|input|select|textarea)\b/.test(i.el) || i.role === 'button');
	const inBox = (i) => typeof i.top === 'number' && typeof i.left === 'number'
		&& typeof hero.box?.y === 'number' && typeof hero.box?.x === 'number'
		&& i.top >= hero.box.y && i.top <= hero.box.y + (hero.box.h ?? 0)
		&& i.left >= hero.box.x && i.left <= hero.box.x + (hero.box.w ?? 0);
	const controls = typeof hero.controls === 'number'
		? hero.controls > 0
		: (Array.isArray(extract.interactives) ? extract.interactives.some((i) => isControl(i) && inBox(i)) : false);
	return Boolean(live && equivalent && controls);
}

const median = (xs) => {
	const a = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y);
	if (!a.length) return null;
	return a.length % 2 ? a[(a.length - 1) / 2] : Math.round(((a[a.length / 2 - 1] + a[a.length / 2]) / 2) * 1000) / 1000;
};

/** Per-page summary from one extractor result. Pure: no IO, so the scorer is testable. */
export function summarize(extract) {
	const v = extract.visuals ?? {};
	const recs = Array.isArray(v.records) ? v.records : [];
	const area = (r) => (r?.box?.w ?? 0) * (r?.box?.h ?? 0);
	const total = recs.reduce((a, r) => a + area(r), 0);
	const largest = recs.reduce((a, r) => Math.max(a, area(r)), 0);
	return {
		site: extract.title ?? null,
		count: typeof v.count === 'number' ? v.count : recs.length,
		hero_dominance: total > 0 ? Math.round((largest / total) * 1000) / 1000 : null,
		svg_median_primitives: v.svg_median_primitives ?? null,
		svg_with_labels: v.svg_with_labels ?? null,
		share_with_rest: v.share_with_rest ?? null,
		share_with_equivalent: v.share_with_equivalent ?? null,
		share_with_motion: v.share_with_motion ?? null,
		hero_is_live_object: heroIsLiveObject(extract),
	};
}

/** Score one page summary against a set of reference summaries. Every row names its derivation. */
export function scoreExtracts(page, refs) {
	const rows = [];
	for (const a of AXES) {
		const pageValue = a.get(page);
		if (a.family === 'band') {
			const pass = typeof pageValue === 'number' && pageValue >= a.band[0] && pageValue <= a.band[1];
			rows.push({ axis: a.axis, family: a.family, direction: a.direction, page_value: pageValue, reference_median: median(refs.map(a.get)), threshold: `[${a.band[0]}, ${a.band[1]}]`, verdict: pass ? 'PASS' : 'FAIL', why: a.why });
			continue;
		}
		if (a.family === 'floor') {
			const pass = typeof pageValue === 'number' && pageValue >= a.threshold;
			rows.push({ axis: a.axis, family: a.family, direction: a.direction, page_value: pageValue, reference_median: median(refs.map(a.get)), threshold: a.threshold, verdict: pass ? 'PASS' : 'FAIL', why: a.why });
			continue;
		}
		const ref = median(refs.map(a.get));
		const pass = typeof pageValue === 'number' && typeof ref === 'number' && pageValue >= ref;
		rows.push({ axis: a.axis, family: a.family, direction: a.direction, page_value: pageValue, reference_median: ref, threshold: ref, verdict: pass ? 'PASS' : 'FAIL', why: a.why });
	}
	return { ok: rows.every((r) => r.verdict === 'PASS'), rows };
}

if (import.meta.main) {
	const [pageArg, ...refArgs] = process.argv.slice(2);
	if (!pageArg || !refArgs.length) {
		console.error(JSON.stringify({ ok: false, code: 'SITE_ARGS', detail: 'usage: score.mjs <page-extract.json> <reference-extract.json...>' }));
		process.exit(2);
	}
	const signed = refArgs.every((f) => {
		try { return statSync(f).isFile(); } catch { return false; }
	});
	if (!signed) {
		console.error(JSON.stringify({ ok: false, code: 'SCORE_REFERENCE_MISSING', detail: 'a reference extract does not exist', refs: refArgs }));
		process.exit(3);
	}
	const page = summarize(JSON.parse(readFileSync(pageArg, 'utf8')));
	const refs = refArgs.map((f) => summarize(JSON.parse(readFileSync(f, 'utf8'))));
	const result = scoreExtracts(page, refs);
	// Provenance: the scorer names what it read. A caller-supplied page summary is not accepted -
	// only an extractor output reaches this point.
	const out = { ok: result.ok, page, references: refs.map((r) => r.site), reference_files: refArgs.length, rows: result.rows };
	console.log(JSON.stringify(out, null, 1));
	process.exit(result.ok ? 0 : 1);
}
