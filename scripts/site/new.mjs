#!/usr/bin/env bun
// Scaffolds one archetype's content.json: every required slot of the archetype, the catalogue ids a
// builder may use, one declared focal visual and the absent-visual fallback. The scaffold is marked
// so the renderer refuses it until the author replaces the placeholders - a template that renders
// silently is how placeholder prose reached shipped pages before.
//
// It also writes the two decisions the story gate reads before any page: the `story` spine (one
// thesis, 3-7 beats, each naming the catalogue item that shows it operating) and the decisions file
// with all 30 foundations at `default` plus `questionsNotAsked`. `init.mjs` in the skill builds the
// same decisions document from the same reference table; the parity test
// (tests/cli/site-new-story.test.ts) fails when the two drift, so this is a second driver of one
// contract, not a second contract.
//
// Usage: new.mjs <archetype> [--out FILE] [--foundations FILE] [--beat N] [--beats N] [--story FILE]
//        [--replace-story]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const here = dirname(new URL(import.meta.url).pathname);
const skill = join(here, '..', '..', 'skills', 'frontend-foundations');
const spec = join(skill, 'reference', 'spec');
const grammar = JSON.parse(readFileSync(join(spec, 'v1', 'grammar.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(spec, 'v2', 'catalog.json'), 'utf8'));
const FOUNDATIONS_MD = join(skill, 'references', 'foundations.md');

const refuse = (code, detail, extra = {}) => {
	console.error(JSON.stringify({ ok: false, code, detail, ...extra }));
	process.exit(3);
};

// One pass over argv: a flag owns the token after it unless that token is itself a flag.
const argv = process.argv.slice(2);
const positional = [];
const flags = {};
for (let i = 0; i < argv.length; i += 1) {
	const token = argv[i];
	if (token.startsWith('--')) {
		const next = argv[i + 1];
		if (next !== undefined && !next.startsWith('--')) { flags[token] = next; i += 1; }
		else flags[token] = true;
	} else positional.push(token);
}
const flag = (name) => (typeof flags[name] === 'string' ? flags[name] : null);

const archetype = positional[0];
if (!archetype) refuse('SITE_ARGS', 'usage: new.mjs <archetype> [--out FILE] [--foundations FILE] [--beat N] [--beats N] [--story FILE]');
const a = grammar.archetypes.find((x) => x.id === archetype);
if (!a) refuse('R18_UNKNOWN_TOKEN', `no archetype '${archetype}'`, { known: grammar.archetypes.map((x) => x.id) });

const out = resolve(flag('--out') ?? positional[1] ?? `${archetype}.content.json`);
const foundationsPath = resolve(flag('--foundations') ?? join(dirname(out), 'frontend.foundations.json'));
const storyPath = flag('--story') === null ? null : resolve(flag('--story'));
const replaceStory = flags['--replace-story'] === true;

const beatNumber = (raw, name) => {
	const n = Number(raw);
	if (!Number.isInteger(n) || n < 1) refuse('SITE_ARGS', `${name} must be a positive whole number, got '${String(raw)}'`);
	return n;
};
const beatIndex = flag('--beat') === null ? 1 : beatNumber(flag('--beat'), '--beat');
const beatCount = flag('--beats') === null ? 3 : beatNumber(flag('--beats'), '--beats');
if (beatCount < 3 || beatCount > 7) refuse('SITE_ARGS', `--beats must be 3-7 (references/foundations.md: Q13), got ${String(beatCount)}`);

const advertised = catalog.items.filter((it) => it.status === 'advertised');
const byClass = (c) => advertised.filter((it) => it.class === c).map((it) => `${it.id}@${it.version}`);

// ---------- the story spine (Q13) ----------
// The gate's own rule: one thesis and 3-7 beats, each carrying finding, evidence, turningPoint, cost
// and visual. `visual` is a script phrase ("change over time"), not an item id: the visual index maps
// the phrase to catalogue candidates, so a beat survives a better item landing.
const BEAT_FIELDS = ['finding', 'evidence', 'turningPoint', 'cost', 'visual'];
const blank = (v) => typeof v !== 'string' || v.trim().length === 0;

function storyProblem(story) {
	if (story === null || story === undefined || typeof story !== 'object' || Array.isArray(story)) return 'story is not an object';
	if (blank(story.thesis)) return 'story.thesis is missing or blank';
	const beats = Array.isArray(story.beats) ? story.beats : [];
	if (beats.length < 3 || beats.length > 7) return `story.beats needs 3-7 ordered beats (has ${String(beats.length)})`;
	for (let index = 0; index < beats.length; index += 1) {
		const beat = beats[index] !== null && typeof beats[index] === 'object' ? beats[index] : {};
		for (const field of BEAT_FIELDS) if (blank(beat[field])) return `story.beats[${String(index)}].${field} is missing or blank`;
	}
	return null;
}

const requiredClass = { hero: 'live_canvas_exhibit', instrument_section: 'instrument', gallery: 'image_card', compare: 'instrument' }[a.id];
// The item this archetype's own visual slot renders; the beat it binds to names it, so the story and
// the content cannot disagree about what the page shows first.
const focal = a.id === 'hero' ? 'hero_flow@1' : a.id === 'instrument_section' ? 'console@2' : null;

// A scaffolded beat is blank on purpose: the gate refuses a blank field, so a scaffold can never
// pass the story check by being written. `write` says what belongs there without filling it, and an
// existing blank scaffold is replaced (not a conflict) when the next archetype is scaffolded.
function scaffoldBeat(n) {
	const at = n === beatIndex ? focal : null;
	return {
		finding: '', evidence: '', turningPoint: '', cost: '', visual: '',
		write: at
			? `beat ${n}: finding, evidence, turningPoint, cost, visual - the script phrase this page's first figure shows operating (${at})`
			: `beat ${n}: finding, evidence, turningPoint, cost, visual - the script phrase, e.g. change over time`,
	};
}

const scaffoldStory = () => ({
	status: 'unfilled',
	note: 'Blank on purpose: the frontend check refuses a blank thesis or beat, so fill every field (finding, evidence, turningPoint, cost, visual) before the page can pass.',
	thesis: '',
	beats: Array.from({ length: beatCount }, (_, i) => scaffoldBeat(i + 1)),
});

/** A story file may be the bare spine or a whole decisions document. */
function readStory(path) {
	let raw;
	try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (e) {
		return { error: `cannot read ${path}: ${e instanceof Error ? e.message : String(e)}` };
	}
	const story = raw && typeof raw === 'object' && raw.story && typeof raw.story === 'object' ? raw.story : raw;
	const problem = storyProblem(story);
	return problem === null ? { story } : { error: `${path}: ${problem}` };
}

// ---------- the decisions file (init.mjs's contract, one row format) ----------
// Rows are `| F<n> | name | question | default | verifier |`; a cell never crosses a pipe, so the
// negated classes keep the match linear. The verifier text decides command vs human judgment.
function foundationRows(md) {
	const rows = [];
	for (const line of md.split('\n')) {
		const m = line.match(/^\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|$/);
		if (!m) continue;
		const cells = m.slice(1, 6).map((c) => c.trim());
		if (!/^F\d+$/.test(cells[0])) continue;
		rows.push({ id: cells[0], name: cells[1], question: cells[2], deflt: cells[3], verifier: cells[4] });
	}
	return rows;
}
const JUDGE_TERMS = ['unverified', 'owner accept', 'critic', 'review', 'walkthrough'];
const judgeReason = (text) => (JUDGE_TERMS.some((term) => text.toLowerCase().includes(term)) ? text : null);

let rows;
try { rows = foundationRows(readFileSync(FOUNDATIONS_MD, 'utf8')); } catch (e) {
	refuse('SITE_FOUNDATIONS_UNAVAILABLE', `cannot read ${FOUNDATIONS_MD}: ${e instanceof Error ? e.message : String(e)}`);
}
if (rows.length === 0) refuse('SITE_FOUNDATIONS_UNAVAILABLE', `no checklist rows parsed from ${FOUNDATIONS_MD}`);

const defaultFoundations = {};
for (const r of rows) {
	const entry = { choice: 'default' };
	const judge = judgeReason(r.verifier);
	if (judge !== null) entry.judge = judge;
	else entry.verifier = { argv: ['node', `verifiers/${r.id}.mjs`], timeoutMs: 15000 };
	entry.name = r.name;
	entry.default = r.deflt;
	defaultFoundations[r.id] = entry;
}

const seededQuestions = [{
	question: 'What would the owner or the paying user ask that F0-F29 do not? Start from the owner question bank in references/foundations.md and add any the project raises; one entry per question.',
	answer: '',
}];

const defaultDoc = {
	version: 2,
	generatedBy: 'omp-kit site new',
	source: 'references/foundations.md',
	buildDir: 'dist',
	note: 'omp-kit frontend check runs each verifier.argv itself (argv, bounded time, no shell) and binds results to buildDir + this file. Implement every verifiers/<ID>.mjs as an executable exiting 0/1 with deterministic stdout, or replace its verifier with a judge note. Legacy evidence/status fields are never trusted.',
	questionsNotAsked: seededQuestions,
	foundations: defaultFoundations,
};

// ---------- merge, never replace ----------
let existing = null;
if (existsSync(foundationsPath)) {
	let parsed;
	try { parsed = JSON.parse(readFileSync(foundationsPath, 'utf8')); } catch (e) {
		refuse('SITE_FOUNDATIONS_INVALID', `${foundationsPath} exists and is not JSON: ${e instanceof Error ? e.message : String(e)}`, { path: foundationsPath });
	}
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
		refuse('SITE_FOUNDATIONS_INVALID', `${foundationsPath} exists and is not a JSON object`, { path: foundationsPath });
	}
	existing = parsed;
}

let provided = null;
if (storyPath !== null) {
	const read = readStory(storyPath);
	if (read.error !== undefined) refuse('SITE_STORY_INVALID', read.error, { path: storyPath });
	provided = read.story;
}

let storySource;
let story;
const keptStory = existing !== null && storyProblem(existing.story) === null ? existing.story : null;
if (keptStory !== null) {
	if (provided !== null && JSON.stringify(provided) !== JSON.stringify(keptStory) && !replaceStory) {
		refuse('SITE_STORY_CONFLICT',
			`${foundationsPath} already carries a complete story; pass --replace-story to replace it, or edit the file`,
			{ path: foundationsPath });
	}
	story = provided !== null && replaceStory ? provided : keptStory;
	storySource = provided !== null && replaceStory ? storyPath : 'existing';
} else if (provided !== null) {
	story = provided;
	storySource = storyPath;
} else {
	story = scaffoldStory();
	storySource = 'scaffold';
}

const keptFoundations = existing !== null && existing.foundations && typeof existing.foundations === 'object' && !Array.isArray(existing.foundations)
	? existing.foundations : {};
const keptQuestions = existing !== null && Array.isArray(existing.questionsNotAsked) && existing.questionsNotAsked.length > 0
	? existing.questionsNotAsked : seededQuestions;

const decisions = existing === null
	? { ...defaultDoc, story }
	: {
		...defaultDoc, ...existing,
		buildDir: existing.buildDir ?? defaultDoc.buildDir,
		questionsNotAsked: keptQuestions,
		foundations: { ...defaultFoundations, ...keptFoundations },
		story,
	};

// ---------- the content scaffold ----------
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
// Every section names the beat it answers, and its anchor names the beat too, so a page's sections
// and its story beats are the same names in the same order. The archetype stays in the anchor
// because a beat may carry more than one section (a close is the last beat's exit).
if (a.id !== 'hero') slots.id = `beat-${beatIndex}-${a.id}`;
slots.beat = `beat-${beatIndex}`;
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
		beat: `beat-${beatIndex}`,
		story: foundationsPath,
	},
	sections: [{ archetype: a.id, ...slots }],
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(content, null, 2) + '\n');
writeFileSync(foundationsPath, JSON.stringify(decisions, null, 2) + '\n');

console.log(JSON.stringify({
	ok: true, archetype: a.id, out, slots: Object.keys(slots),
	beat: `beat-${beatIndex}`,
	foundations: { path: foundationsPath, created: existing === null, decided: Object.keys(defaultFoundations).length,
		kept: Object.keys(keptFoundations).length, questions: decisions.questionsNotAsked.length },
	story: { source: storySource, thesis_written: storySource !== 'existing', beats: story.beats.length,
		unfilled: story.status === 'unfilled' },
	catalog: { live_canvas_exhibit: byClass('live_canvas_exhibit'), diagram_set: byClass('diagram_set'), instrument: byClass('instrument'), plate: byClass('plate'), image_card: byClass('image_card') },
	caption_slots: catalog.caption_contract.slots,
}));
