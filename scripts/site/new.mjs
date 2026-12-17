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
// The hero and instrument_section slots take a v1 instrument object (id + data), not a v2
// catalogue string: the renderer's checkInstrument reads .id and .data. A catalogue exhibit goes in
// a claim/instrument figure slot, not the instrument slot.
if (a.id === 'hero') {
	slots.instrument = { id: 'state_machine', data: { aria: '__what the exhibit shows__', caption: '__the caption__', states: [{ label: '__state one__', state: 'pending' }, { label: '__state two__', state: 'pending' }], events: [{ from: '__state one__', to: '__state two__', label: '__the recorded event__', verdict: 'pass', evidence: '__record__' }], initial: '__state one__', final: '__state two__' } };
	slots.focal = 'state_machine@2';
}
if (a.id === 'instrument_section') {
	slots.instrument = { id: 'console', data: { aria: '__what the transcript shows__', lines: [{ kind: 'in', text: '__the command__' }, { kind: 'out', text: '__the recorded output__', exit: 0 }] } };
	slots.focal = 'console@2';
}
if (a.id === 'gallery') slots.figures = byClass('image_card').length ? byClass('image_card') : [];
if (a.id === 'compare') slots.table = '__table rows__';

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
		note: 'Replace every __placeholder__ before render; R23 refuses unresolved placeholders by design.',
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
