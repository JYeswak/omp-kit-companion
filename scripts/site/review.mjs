#!/usr/bin/env bun
// Review receipts: a non-author verdict bound to the exact page digest. The reader is whoever
// the harness says it is (AGENT_NAME), never a free-text argument, and the page records who
// rendered it - so a seat cannot certify its own page.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** The authoring seat a rendered page names, or null when the renderer recorded none. */
export function renderedBy(html) {
	const m = html.match(/<meta name="rendered-by" content="([^"]*)"/);
	return m && m[1] ? m[1] : null;
}

/** What makes a receipt valid on its own terms: bound to the page, from a different seat. */
export function receiptProblems(receipt, html) {
	const problems = [];
	if (!receipt || typeof receipt !== 'object') return ['no receipt'];
	if (receipt.page_sha256 !== sha256(html)) problems.push('page digest does not match these bytes');
	if (!receipt.reviewer_id) problems.push('no reviewer identity');
	const author = renderedBy(html);
	if (author && receipt.reviewer_id === author) problems.push(`self-review: ${author} rendered this page`);
	if (!receipt.cues || receipt.cues.length < 1) problems.push('no cue recorded');
	if (receipt.verdict !== 'pass' && receipt.verdict !== 'fail') problems.push('verdict must be pass or fail');
	return problems;
}

/** Aggregate receipts for one digest: distinct seats and whether the level bar is met. */
export function showReceipts(receipts, html, level = 1) {
	const sha = sha256(html);
	const mine = receipts.filter((r) => r.page_sha256 === sha);
	const valid = mine.filter((r) => receiptProblems(r, html).length === 0);
	const seats = [...new Set(valid.map((r) => r.reviewer_id))];
	const need = level >= 1 ? 3 : 1;
	return { digest: sha, receipts: mine.length, valid: valid.length, distinct_seats: seats, need, ok: seats.length >= need };
}

function identity() {
	const name = process.env.AGENT_NAME;
	if (!name) return null;
	const session = process.env.OMP_SESSION_ID || process.env.CLAUDE_SESSION_ID || `${name}:${process.ppid}`;
	return { id: name, session };
}

function loadStore(dir) {
	const f = join(dir, 'receipts.json');
	if (!existsSync(f)) return [];
	try { const a = JSON.parse(readFileSync(f, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; }
}

export function recordReceipt(html, opts, dir) {
	const who = identity();
	if (!who) return { ok: false, code: 'NO_SEAT_IDENTITY', detail: 'AGENT_NAME is not set: a receipt needs a seat identity, not a free-text name' };
	const receipt = {
		page_sha256: sha256(html),
		reviewer_id: who.id,
		reviewer_session: who.session,
		verdict: opts.verdict,
		cues: opts.cues ?? [],
		viewports: opts.viewports ?? [],
		date: new Date().toISOString(),
	};
	const problems = receiptProblems(receipt, html);
	if (problems.length) return { ok: false, code: 'R43_REVIEW_RECEIPT_MISSING_OR_STALE', detail: problems.join('; ') };
	mkdirSync(dir, { recursive: true });
	const receipts = loadStore(dir);
	receipts.push(receipt);
	writeFileSync(join(dir, 'receipts.json'), JSON.stringify(receipts, null, 1));
	return { ok: true, receipt };
}

if (import.meta.main) {
	const argv = process.argv.slice(2);
	const cmd = argv[0];
	const rest = argv.slice(1);
	const target = rest.find((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--'))) ?? null;
	const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
	const all = (name) => rest.reduce((acc, v, i) => (v === name && rest[i + 1] ? [...acc, rest[i + 1]] : acc), []);
	const dir = resolve(flag('--dir') || '.omp-kit/site-reviews');
	if (cmd === 'record') {
		if (!target) { console.error(JSON.stringify({ ok: false, code: 'SITE_ARGS', detail: 'record <page.html> --verdict pass|fail [--cue text]...' })); process.exit(2); }
		const html = readFileSync(target, 'utf8');
		const cues = all('--cue');
		const vp = flag('--viewports');
		const r = recordReceipt(html, { verdict: flag('--verdict') || 'pass', cues, viewports: vp ? vp.split(',') : [] }, dir);
		console.log(JSON.stringify(r));
		process.exit(r.ok ? 0 : 1);
	}
	if (cmd === 'show') {
		const digest = flag('--digest');
		const file = flag('--page') || target;
		const html = file ? readFileSync(file, 'utf8') : '';
		const level = flag('--level') === '1' ? 1 : 0;
		const receipts = loadStore(dir);
		const out = showReceipts(receipts, html, level);
		if (digest && out.digest.slice(0, digest.length) !== digest && out.digest !== digest) {
			const match = receipts.filter((r) => r.page_sha256.startsWith(digest));
			out.digest_matches = match.length;
		}
		out.ok = out.ok && !(digest && out.digest.slice(0, digest.length) !== digest);
		console.log(JSON.stringify(out));
		process.exit(out.ok ? 0 : 1);
	}
	console.error(JSON.stringify({ ok: false, code: 'SITE_ARGS', detail: 'usage: review.mjs record|show ...' }));
	process.exit(2);
}
