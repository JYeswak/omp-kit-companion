#!/usr/bin/env bun
// Scaffolds one archetype's content.json: every required slot of the archetype, the catalogue ids a
// builder may use, one declared focal visual and the absent-visual fallback. The scaffold is marked
// so the renderer refuses it until the author replaces the placeholders - a template that renders
// silently is how placeholder prose reached shipped pages before.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const here = dirname(new URL(import.meta.url).pathname);
const spec = join(here, '..', '..', 'skills', 'frontend-foundations', 'reference', 'spec');
const grammar = JSON.parse(readFileSync(join(spec, 'v1', 'grammar.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(spec, 'v2', 'catalog.json'), 'utf8'));

const [archetype, outArg] = process.argv.slice(2);
if (!archetype || !outArg) {
	console.error(JSON.stringify({ ok: false, code: 'SITE_ARGS', detail: 'usage: new.mjs <archetype> <out.json>' }));
	process.exit(2);
}
const a = grammar.archetypes.find((x) => x.id === archetype);
if (!a) {
	console.error(JSON.stringify({ ok: false, code: 'R18_UNKNOWN_TOKEN', detail: `no archetype '${archetype}'`, known: grammar.archetypes.map((x) => x.id) }));
	process.exit(3);
}

const advertised = catalog.items.filter((it) => it.status === 'advertised');
const byClass = (c) => advertised.filter((it) => it.class === c).map((it) => `${it.id}@${it.version}`);

// One plausible value per slot, chosen by the slot's job. `__name__` forms are deliberate: R23
// refuses an unresolved placeholder, so a scaffold cannot reach a shipped page by accident.
const SLOT = {
	kicker: '__kicker__', h1: '__headline__', h2: '__section heading__', h3: '__claim heading__',
	accent_phrase: '__one accent phrase__', eyebrow: '__chapter number and name__',
	lede: '__one sentence of stakes__', body: '__the assertion, with its evidence__',
	caption: '__what the figure shows, its value and unit, its source, its caveat__',
	ask: '__the one thing a persuaded reader should do__', receipt: '__path or url to the record__',
	verdict: '__what the numbers decided__', aside: '__the thing that does not fit the argument__',
};
const slots = {};
for (const key of a.required) slots[key] = SLOT[key] ?? `__${key}__`;

// Instruments and figures: name catalogue ids rather than describing them, and declare the fallback
// the archetype renders when the visual is absent (plan M6).
const requiredClass = { hero: 'live_canvas_exhibit', instrument_section: 'instrument', gallery: 'image_card', compare: 'instrument' }[a.id];
// The renderer reads the content's own shapes, not the grammar's slot names: a hero carries a
// `headline` object (text + accent) and a `ctas` array; a receipt is a {label, href} object; a
// compare carries `columns` + `rows`; a ledger `entries`; a close `exit_links`; a gallery `figures`.
// The scaffold used to emit the grammar's slot names verbatim, so every scaffold was refused at
// render (section 'hero' missing h1, accent_phrase, cta_primary) - found by exercising the
// installed site verbs on 2026-12-17.
if (a.id === 'hero') {
	delete slots.h1; delete slots.accent_phrase; delete slots.cta_primary;
	slots.headline = { text: '__headline__ __one accent phrase__', accent: '__one accent phrase__' };
	slots.id = 'top';
	slots.ctas = [
		{ label: '__primary call to action__', href: '#top', primary: true },
		{ label: '__secondary link__', href: '#top' },
	];
	// The catalogued live exhibit, not a v1 instrument: the hero's class is live_canvas_exhibit, so
	// the scaffold must name an advertised item of that class (hero_flow) and a data contract the
	// renderer accepts once its slots are filled (two frames, eight labelled items, three controls).
	const heroItems = (base) => ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].map((name, i) => ({ id: `s${i + 1}`, label: `__${name} series__`, value: base + (i + 1) * 10 }));
	slots.instrument = { id: 'hero_flow', data: {
		title: '__what the exhibit shows__',
		question: '__the one question it answers__',
		frames: [
			{ state: 'measured', label: '__first frame__', items: heroItems(0) },
			{ state: 'verified', label: '__last frame__', items: heroItems(20) },
		],
		controls: [{ id: 'play', label: '__play__' }, { id: 'pause', label: '__pause__' }, { id: 'step', label: '__step__' }],
		motion: { consequence: '__what the motion reveals__', interval_ms: 900 },
	} };
	slots.focal = 'hero_flow@1';
}
if (a.id === 'instrument_section') {
	slots.instrument = { id: 'console', data: { aria: '__what the transcript shows__', lines: [{ kind: 'in', text: '__the command__' }, { kind: 'out', text: '__the recorded output__', exit: 0 }] } };
	slots.focal = 'console@2';
}
if (a.id === 'claim' || a.id === 'instrument_section' || a.id === 'ledger') {
	slots.receipt = { label: '__how we know__', href: '#top' };
}
if (a.id !== 'hero') slots.id = a.id;
if (a.id === 'compare') {
	delete slots.table;
	slots.columns = ['__row heading__', '__first column__', '__second column__'];
	slots.rows = [['__row one__', '__cell__', '__cell__'], ['__row two__', '__cell__', '__cell__']];
}
if (a.id === 'ledger') {
	slots.entries = [
		{ id: '__id__', what: '__what happened__', verdict: '__verdict__' },
		{ id: '__id__', what: '__what happened__', verdict: '__verdict__' },
	];
}
if (a.id === 'gallery') {
	// image_card items are blocked (no admitted card yet), so a gallery scaffold shows an admitted
	// diagram: six nodes and five edges clear the joint density floor (15 primitives, 4 live labels).
	slots.figures = [{
		visual: 'sequence_rail@1',
		caption: '__the caption__',
		data: {
			title: '__what the diagram shows__',
			kind: 'sequence_rail',
			nodes: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `n${n}`, label: `__step ${n}__`, state: 'measured' })),
			edges: [1, 2, 3, 4, 5].map((n) => ({ from: `n${n}`, to: `n${n + 1}`, label: '__the recorded event__' })),
		},
	}];
}
if (a.id === 'close') {
	slots.exit_links = [{ label: '__where next__', href: '#top' }];
}

const content = {
	site: {
		spec: grammar.spec_version,
		lang: 'en',
		title: '__site title__',
		description: '__one sentence description__',
		mast: '__masthead line__',
	},
	scaffold: {
		archetype: a.id,
		status: 'unfilled',
		note: 'Replace every __slot__ value before render; R23 refuses unresolved slot values by design.',
		focal: slots.focal ?? null,
		fallback: { on: 'absent', claim: '__one sentence the section states when the visual is absent__', data: 'none' },
		class: requiredClass ?? null,
	},
	sections: [{ archetype: a.id, ...slots }],
};

const out = resolve(outArg);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(content, null, 2) + '\n');
console.log(JSON.stringify({
	ok: true, archetype: a.id, out, slots: Object.keys(slots),
	catalog: { live_canvas_exhibit: byClass('live_canvas_exhibit'), diagram_set: byClass('diagram_set'), instrument: byClass('instrument'), plate: byClass('plate'), image_card: byClass('image_card') },
	caption_slots: catalog.caption_contract.slots,
}));
