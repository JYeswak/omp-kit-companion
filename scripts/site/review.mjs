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
	if (!receipt.reviewer_session) problems.push('no reviewer session');
	const author = renderedBy(html);
	// Fail closed: a page that does not name its renderer cannot prove a non-author pass.
	if (!author) problems.push('the page names no rendered-by seat, so a non-author receipt cannot be established');
	else if (receipt.reviewer_id === author) problems.push(`self-review: ${author} rendered this page`);
	if (!Array.isArray(receipt.cues) || receipt.cues.length < 1) problems.push('no cue recorded');
	if (receipt.verdict !== 'pass' && receipt.verdict !== 'fail') problems.push('verdict must be pass or fail');
	return problems;
}

const isRenderReceipt = (r) => Boolean(r) && typeof r === 'object' && r.type === 'render';

/** The author session the store's render receipt binds to one page digest. */
function renderAuthor(receipts, digest) {
	const renders = receipts.filter(isRenderReceipt);
	const binding = renders.find((r) => r.page_sha256 === digest && typeof r.author_session === 'string' && r.author_session.length > 0);
	return { renders, binding: binding ?? null };
}

/** What makes a review receipt structurally valid; session binding is checked separately. */
function reviewProblems(receipt) {
	const problems = [];
	if (!receipt || typeof receipt !== 'object') return ['no receipt'];
	if (!receipt.reviewer_id) problems.push('no reviewer identity');
	if (!receipt.reviewer_session) problems.push('no reviewer session');
	if (!Array.isArray(receipt.cues) || receipt.cues.length < 1) problems.push('no cue recorded');
	if (receipt.verdict !== 'pass' && receipt.verdict !== 'fail') problems.push('verdict must be pass or fail');
	return problems;
}

/** Count distinct non-author reviewer sessions bound to one page digest. */
function countReviews(reviews, authorSession, level) {
	let sameSession = false;
	const accepted = [];
	const sessions = new Set();
	for (const r of reviews) {
		if (reviewProblems(r).length > 0) continue;
		if (r.reviewer_session === authorSession || sessions.has(r.reviewer_session)) {
			sameSession = true;
			continue;
		}
		sessions.add(r.reviewer_session);
		accepted.push(r);
	}
	const passing = accepted.filter((r) => r.verdict === 'pass');
	const failing = accepted.filter((r) => r.verdict === 'fail');
	const seats = [...new Set(passing.map((r) => r.reviewer_id))];
	const passingSessions = [...new Set(passing.map((r) => r.reviewer_session))];
	const need = level >= 1 ? 3 : 1;
	const ok = !sameSession && passingSessions.length >= need && failing.length === 0;
	return {
		valid: accepted.length,
		passing: passing.length,
		failing: failing.length,
		distinct_seats: seats,
		distinct_sessions: passingSessions,
		need,
		ok,
		...(sameSession ? { code: 'R43_SAME_SESSION' } : {}),
	};
}

/** Aggregate receipts for one page: the author session comes from the store's render receipt. */
export function showReceipts(receipts, html, level = 1) {
	const sha = sha256(html);
	const mine = receipts.filter((r) => r && typeof r === 'object' && r.page_sha256 === sha);
	const { renders, binding } = renderAuthor(receipts, sha);
	const need = level >= 1 ? 3 : 1;
	const tampered = renders.some((r) => r.page_sha256 !== sha);
	if (tampered || !binding) {
		return {
			digest: sha,
			receipts: mine.length,
			valid: 0,
			passing: 0,
			failing: 0,
			distinct_seats: [],
			distinct_sessions: [],
			need,
			ok: false,
			code: tampered ? 'R43_TAMPERED_BINDING' : 'R43_MISSING_BINDING',
		};
	}
	const reviews = mine.filter((r) => !isRenderReceipt(r));
	return { digest: sha, receipts: mine.length, ...countReviews(reviews, binding.author_session, level) };
}

/** Digest lookup: ambiguity and render binding are refused before session comparison. */
export function showByDigest(receipts, prefix, level = 1) {
	const mine = receipts.filter((r) => r && typeof r === 'object' && typeof r.page_sha256 === 'string' && r.page_sha256.startsWith(prefix));
	const full = [...new Set(mine.map((r) => r.page_sha256))];
	const need = level >= 1 ? 3 : 1;
	const empty = { digest_prefix: prefix, receipts: mine.length, valid: 0, passing: 0, failing: 0, distinct_seats: [], distinct_sessions: [], need, ok: false };
	// A prefix naming two or more full digests carries no quorum: refuse before counting.
	if (full.length > 1) return { ...empty, code: 'R43_AMBIGUOUS_DIGEST' };
	// Zero matches keep the legacy uncoded refusal.
	if (full.length === 0) return empty;
	const target = full[0];
	const binding = receipts.filter(isRenderReceipt).find((r) => r.page_sha256 === target && typeof r.author_session === 'string' && r.author_session.length > 0);
	if (!binding) return { ...empty, code: 'R43_MISSING_BINDING' };
	const reviews = mine.filter((r) => !isRenderReceipt(r));
	return { digest_prefix: prefix, receipts: mine.length, ...countReviews(reviews, binding.author_session, level) };
}

function identity() {
	const name = process.env.AGENT_NAME;
	if (!name) return null;
	// A receipt needs a session identity the harness set, not a pid: a synthesised session is not
	// distinctness. Absent the env var the record refuses instead of inventing one.
	const session = process.env.OMP_SESSION_ID || process.env.CLAUDE_SESSION_ID;
	if (!session) return { missingSession: true };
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
	if (who.missingSession) return { ok: false, code: 'NO_SESSION_IDENTITY', detail: 'neither OMP_SESSION_ID nor CLAUDE_SESSION_ID is set: a receipt needs the harness session, not a synthesised one' };
	const receipt = {
		page_sha256: sha256(html),
		reviewer_id: who.id,
		reviewer_session: who.session,
		author_id: renderedBy(html),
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
		const verdict = flag('--verdict');
		if (verdict !== 'pass' && verdict !== 'fail') { console.error(JSON.stringify({ ok: false, code: 'SITE_ARGS', detail: 'record needs --verdict pass or fail' })); process.exit(2); }
		const html = readFileSync(target, 'utf8');
		const cues = all('--cue');
		const vp = flag('--viewports');
		const r = recordReceipt(html, { verdict, cues, viewports: vp ? vp.split(',') : [] }, dir);
		console.log(JSON.stringify(r));
		process.exit(r.ok ? 0 : 1);
	}
	if (cmd === 'show') {
		const digest = flag('--digest');
		const file = flag('--page') || target;
		const level = flag('--level') === '1' ? 1 : 0;
		const receipts = loadStore(dir);
		const out = digest && !file ? showByDigest(receipts, digest, level) : showReceipts(receipts, readFileSync(file, 'utf8'), level);
		console.log(JSON.stringify(out));
		process.exit(out.ok ? 0 : 1);
	}
	console.error(JSON.stringify({ ok: false, code: 'SITE_ARGS', detail: 'usage: review.mjs record|show ...' }));
	process.exit(2);
}
