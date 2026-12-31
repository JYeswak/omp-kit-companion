#!/usr/bin/env bun
// Review receipts: a non-author verdict bound to the exact page digest. The reader is whoever
// the harness says it is (AGENT_NAME), never a free-text argument, and the page records who
// rendered it - so a seat cannot certify its own page.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Text comparison is whitespace-equivalent and uses decoded DOM text, never markup. */
export const normalizeCueText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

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
	else if (!receipt.cues.some((c) => typeof c === 'string' && normalizeCueText(c))) problems.push('no nonblank cue recorded');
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
	else if (!receipt.cues.some((c) => typeof c === 'string' && normalizeCueText(c))) problems.push('no nonblank cue recorded');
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
	const empty = { digest_prefix: prefix, receipts: mine.length, valid: 0, passing: 0, failing: 0, distinct_seats: [], distinct_sessions: [], need, ok: false, visual_proof: false };
	// A prefix naming two or more full digests carries no quorum: refuse before counting.
	if (full.length > 1) return { ...empty, code: 'R43_AMBIGUOUS_DIGEST' };
	// Zero matches keep the legacy uncoded refusal.
	if (full.length === 0) return empty;
	const target = full[0];
	const binding = receipts.filter(isRenderReceipt).find((r) => r.page_sha256 === target && typeof r.author_session === 'string' && r.author_session.length > 0);
	if (!binding) return { ...empty, code: 'R43_MISSING_BINDING' };
	const reviews = mine.filter((r) => !isRenderReceipt(r));
	return { digest_prefix: prefix, receipts: mine.length, visual_proof: false, ...countReviews(reviews, binding.author_session, level) };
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

const DEFAULT_VIEWPORT = { width: 1440, height: 900, label: '1440x900' };

/** Bounded viewport list: declared WxH sizes clamped to sane bounds, else the desktop default. */
function judgedViewports(viewports) {
	const out = [];
	for (const value of Array.isArray(viewports) ? viewports : []) {
		const m = /^(\d{2,5})x(\d{2,5})$/.exec(String(value).trim());
		if (!m) continue;
		const width = Math.min(3840, Math.max(320, Number(m[1])));
		const height = Math.min(2160, Math.max(240, Number(m[2])));
		const label = `${width}x${height}`;
		if (!out.some((v) => v.label === label)) out.push({ width, height, label });
	}
	return out.length ? out : [DEFAULT_VIEWPORT];
}

/** Runs in the page: text that is actually rendered and visible, excluding markup-only text. */
function collectVisibleTextInPage() {
	const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK', 'CANVAS']);
	const root = document.body || document.documentElement;
	if (!root) return '';
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const parts = [];
	let node;
	while ((node = walker.nextNode())) {
		const value = node.nodeValue;
		if (!value || !value.trim()) continue;
		const parent = node.parentElement;
		if (!parent || skip.has(parent.tagName)) continue;
		let visible = true;
		for (let el = parent; el; el = el.parentElement) {
			if (skip.has(el.tagName) || el.hidden || el.getAttribute('hidden') !== null) { visible = false; break; }
			const style = getComputedStyle(el);
			if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) { visible = false; break; }
		}
		if (!visible) continue;
		const range = document.createRange();
		range.selectNodeContents(node);
		const rects = range.getClientRects();
		let hasArea = false;
		for (const rect of rects) {
			if (rect.width > 0 && rect.height > 0) { hasArea = true; break; }
		}
		if (!hasArea) continue;
		parts.push(value);
	}
	return parts.join(' ');
}

// Portable visible-text model used when no local browser is available (for example the CI fast
// lane). It parses the supplied HTML and inline styles, applies the cascade for properties that
// hide text, and returns RENDER_UNAVAILABLE rather than guessing on an unsupported visibility rule.
const PORTABLE_MAX_HTML = 4_000_000, PORTABLE_SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK', 'CANVAS']);
const PORTABLE_VOID = new Set(['AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR']);
const PORTABLE_RAW = new Set(['SCRIPT', 'STYLE', 'TITLE', 'TEXTAREA', 'NOSCRIPT', 'TEMPLATE']);
const PORTABLE_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', bull: '•', times: '×', divide: '÷', deg: '°', plusmn: '±', frac12: '½', laquo: '«', raquo: '»', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', ne: '≠', le: '≤', ge: '≥', check: '✓', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', zwj: '\u200d', zwnj: '\u200c' };

function decodeReviewEntities(text) {
	return String(text).replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, body) => {
		if (body[0] === '#') {
			const hex = body[1] === 'x' || body[1] === 'X', code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
			if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
			try { return String.fromCodePoint(code); } catch { return whole; }
		}
		return PORTABLE_ENTITIES[body.toLowerCase()] ?? whole;
	});
}
function parseReviewAttributes(raw) {
	const attrs = new Map();
	const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	let match;
	while ((match = re.exec(raw))) {
		const name = match[1].toLowerCase();
		if (name && name !== '/') attrs.set(name, decodeReviewEntities(match[2] ?? match[3] ?? match[4] ?? ''));
	}
	return attrs;
}
function parseReviewHtml(html) {
	const root = { type: 'element', tag: '#ROOT', attrs: new Map(), children: [], parent: null };
	const stack = [root], lower = html.toLowerCase(), n = html.length;
	let i = 0;
	const addText = (value) => { if (value) stack[stack.length - 1].children.push({ type: 'text', value: decodeReviewEntities(value) }); };
	while (i < n) {
		if (html[i] !== '<') { const next = html.indexOf('<', i); const end = next < 0 ? n : next; addText(html.slice(i, end)); i = end; continue; }
		if (html.startsWith('<!--', i)) { const end = html.indexOf('-->', i + 4); i = end < 0 ? n : end + 3; continue; }
		if (html[i + 1] === '!' || html[i + 1] === '?') { const end = html.indexOf('>', i + 2); i = end < 0 ? n : end + 1; continue; }
		if (html[i + 1] === '/') {
			const end = html.indexOf('>', i + 2);
			const name = html.slice(i + 2, end < 0 ? n : end).trim().split(/\s+/)[0].toUpperCase();
			for (let k = stack.length - 1; k >= 1; k -= 1) if (stack[k].tag === name) { stack.length = k; break; }
			i = end < 0 ? n : end + 1; continue;
		}
		const tagMatch = /^<([A-Za-z][^\s/>]*)/.exec(html.slice(i, Math.min(n, i + 80)));
		if (!tagMatch) { addText('<'); i += 1; continue; }
		const tag = tagMatch[1].toUpperCase();
		let j = i + tagMatch[0].length, quote = null;
		while (j < n) { const ch = html[j]; if (quote) { if (ch === quote) quote = null; } else if (ch === '"' || ch === "'") quote = ch; else if (ch === '>') break; j += 1; }
		const rawAttrs = html.slice(i + tagMatch[0].length, j);
		const attrs = parseReviewAttributes(rawAttrs);
		const selfClosing = /\/\s*$/.test(rawAttrs);
		const el = { type: 'element', tag, attrs, children: [], parent: stack[stack.length - 1] };
		stack[stack.length - 1].children.push(el);
		i = j >= n ? n : j + 1;
		if (PORTABLE_RAW.has(tag)) {
			const needle = '</' + tag.toLowerCase();
			let endIdx = n, pos = lower.indexOf(needle, i);
			while (pos >= 0) { let k = pos + needle.length; while (k < n && /\s/.test(html[k])) k += 1; if (html[k] === '>') { endIdx = pos; break; } pos = lower.indexOf(needle, pos + 1); }
			if (tag === 'STYLE') el.rawStyle = html.slice(i, endIdx);
			if (endIdx >= n) i = n;
			else { const close = html.indexOf('>', endIdx); i = close < 0 ? n : close + 1; }
			continue;
		}
		if (!selfClosing && !PORTABLE_VOID.has(tag)) stack.push(el);
	}
	return root;
}
function splitCssTopLevel(text, delimiter) {
	const out = [];
	let current = '', depth = 0, quote = null;
	for (const ch of text) {
		if (quote) { current += ch; if (ch === quote) quote = null; continue; }
		if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
		if (ch === '(' || ch === '[') { depth += 1; current += ch; continue; }
		if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); current += ch; continue; }
		if (ch === delimiter && depth === 0) { out.push(current); current = ''; continue; }
		current += ch;
	}
	out.push(current);
	return out;
}
function parseCssDeclarations(body) {
	const decls = [];
	for (const piece of splitCssTopLevel(body, ';')) {
		const colon = piece.indexOf(':');
		if (colon < 1) continue;
		const prop = piece.slice(0, colon).trim().toLowerCase(); let value = piece.slice(colon + 1).trim();
		if (!prop || !value) continue;
		const important = /!\s*important\s*$/i.test(value); if (important) value = value.replace(/!\s*important\s*$/i, '').trim();
		decls.push({ prop, value, important });
	}
	return decls;
}

const VISIBILITY_PROPS = new Set(['display', 'visibility', 'opacity', 'content-visibility', 'font-size']);
const affectsVisibility = (body) => /(?:^|[;{])\s*(?:display|visibility|opacity|content-visibility|font-size)\s*:/i.test(body);

function cssLengthPx(number, unit) {
	const value = Number(number);
	if (!Number.isFinite(value)) return null;
	const u = (unit || 'px').toLowerCase();
	if (u === 'px') return value;
	if (u === 'em' || u === 'rem') return value * 16;
	if (u === 'pt') return value * (96 / 72);
	if (u === 'in') return value * 96;
	if (u === 'cm') return value * (96 / 2.54);
	return null;
}
function mediaQueryMatches(raw, viewport, state) {
	for (const query of splitCssTopLevel(raw, ',')) {
		const parts = query.trim().split(/\s+and\s+/i);
		let matches = true, recognized = true;
		for (const partRaw of parts) {
			const part = partRaw.trim().toLowerCase();
			if (!part || /^(?:only\s+)?(?:all|screen)$/.test(part)) continue;
			if (/^(?:only\s+)?print$/.test(part)) { matches = false; continue; }
			const bounds = /^\(\s*(min|max)-(width|height)\s*:\s*([0-9.]+)\s*(px|em|rem|pt|in|cm)?\s*\)$/.exec(part);
			if (bounds) {
				const px = cssLengthPx(bounds[3], bounds[4]), actual = bounds[2] === 'width' ? viewport.width : viewport.height;
				if (px === null) { recognized = false; break; }
				if (bounds[1] === 'min' && actual < px) matches = false;
				if (bounds[1] === 'max' && actual > px) matches = false;
				continue;
			}
			const exact = /^\(\s*(width|height)\s*:\s*([0-9.]+)\s*(px|em|rem|pt|in|cm)?\s*\)$/.exec(part);
			if (exact) {
				const px = cssLengthPx(exact[2], exact[3]); if (px === null) { recognized = false; break; }
				if ((exact[1] === 'width' ? viewport.width : viewport.height) !== px) matches = false;
				continue;
			}
			recognized = false; break;
		}
		if (!recognized) { state.unsupported = true; continue; }
		if (matches) return true;
	}
	return false;
}
function findMatchingBrace(css, open) {
	let depth = 0, quote = null;
	for (let i = open; i < css.length; i += 1) {
		const ch = css[i];
		if (quote) { if (ch === quote) quote = null; continue; }
		if (ch === '"' || ch === "'") { quote = ch; continue; }
		if (ch === '{') depth += 1;
		else if (ch === '}') { depth -= 1; if (depth === 0) return i; }
	}
	return -1;
}
function compileCompoundSelector(text) {
	let i = 0;
	const c = { tag: null, ids: [], classes: [], attrs: [], nots: [], pseudos: [], never: false, specificity: 0 };
	const tagMatch = /^(\*|[A-Za-z][A-Za-z0-9-]*)/.exec(text);
	if (tagMatch) { if (tagMatch[1] !== '*') { c.tag = tagMatch[1].toUpperCase(); c.specificity += 1; } i = tagMatch[0].length; }
	while (i < text.length) {
		const ch = text[i];
		if (ch === '#') {
			const m = /^#([A-Za-z0-9_-]+)/.exec(text.slice(i));
			if (!m) return null;
			c.ids.push(m[1]); c.specificity += 100; i += m[0].length; continue;
		}
		if (ch === '.') {
			const m = /^\.([A-Za-z0-9_-]+)/.exec(text.slice(i));
			if (!m) return null;
			c.classes.push(m[1]); c.specificity += 10; i += m[0].length; continue;
		}
		if (ch === '[') {
			let k = i + 1, quote = null;
			while (k < text.length) { const x = text[k]; if (quote) { if (x === quote) quote = null; } else if (x === '"' || x === "'") quote = x; else if (x === ']') break; k += 1; }
			if (k >= text.length) return null;
			const m = /^([A-Za-z_:][-A-Za-z0-9_:.]*)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/.exec(text.slice(i + 1, k).trim());
			if (!m) return null;
			c.attrs.push({ name: m[1].toLowerCase(), op: m[2] || null, value: decodeReviewEntities(m[3] ?? m[4] ?? m[5] ?? '') });
			c.specificity += 10; i = k + 1; continue;
		}
		if (ch === ':') {
			if (text.startsWith('::', i)) { c.never = true; return c; }
			if (text.startsWith(':not(', i)) {
				let k = i + 5, depth = 1;
				while (k < text.length && depth > 0) { if (text[k] === '(') depth += 1; else if (text[k] === ')') depth -= 1; k += 1; }
				if (depth !== 0) return null;
				const inner = compileCompoundSelector(text.slice(i + 5, k - 1).trim());
				if (!inner) return null;
				c.nots.push(inner); c.specificity += 10; i = k; continue;
			}
			const pseudo = /^:(root|first-child|last-child|only-child|empty)(?![A-Za-z-])/.exec(text.slice(i));
			if (pseudo) { c.pseudos.push(pseudo[1]); c.specificity += 10; i += pseudo[0].length; continue; }
			if (/^:(?:hover|focus|focus-visible|focus-within|active|visited|link|target|checked|disabled)(?![A-Za-z-])/.exec(text.slice(i))) { c.never = true; return c; }
			return null;
		}
		return null;
	}
	return c;
}
function compileSelector(selector) {
	const tokens = [];
	let current = '', depth = 0, quote = null;
	const flush = () => { if (current.trim()) tokens.push({ type: 'compound', text: current.trim() }); current = ''; };
	for (let i = 0; i < selector.length; i += 1) {
		const ch = selector[i];
		if (quote) { current += ch; if (ch === quote) quote = null; continue; }
		if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
		if (ch === '[' || ch === '(') { depth += 1; current += ch; continue; }
		if (ch === ']' || ch === ')') { depth = Math.max(0, depth - 1); current += ch; continue; }
		if (depth === 0 && (/\s/.test(ch) || ch === '>')) {
			flush();
			if (ch === '>') { if (tokens.length && tokens[tokens.length - 1].type === 'comb') tokens[tokens.length - 1].value = '>'; else tokens.push({ type: 'comb', value: '>' }); }
			else if (tokens.length && tokens[tokens.length - 1].type !== 'comb') tokens.push({ type: 'comb', value: ' ' });
			continue;
		}
		current += ch;
	}
	flush();
	if (tokens.length && tokens[tokens.length - 1].type === 'comb') tokens.pop();
	if (!tokens.length || tokens[0].type !== 'compound') return null;
	const compounds = [], combinators = [];
	for (let i = 0; i < tokens.length; i += 1) {
		if (i % 2 === 0) {
			if (tokens[i].type !== 'compound') return null;
			const compiled = compileCompoundSelector(tokens[i].text);
			if (!compiled) return null;
			compounds.push(compiled);
		} else {
			if (tokens[i].type !== 'comb') return null;
			combinators.push(tokens[i].value);
		}
	}
	if (combinators.length !== compounds.length - 1) return null;
	if (compounds.some((x) => x.never)) return { never: true, specificity: 0 };
	return { compounds, combinators, specificity: compounds.reduce((sum, x) => sum + x.specificity, 0) };
}
function collectReviewCss(cssText, viewport, rules, state) {
	const css = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
	let i = 0;
	while (i < css.length) {
		while (i < css.length && /\s/.test(css[i])) i += 1;
		if (i >= css.length) break;
		if (css[i] === '@') {
			const brace = css.indexOf('{', i), semi = css.indexOf(';', i);
			if (semi >= 0 && (brace < 0 || semi < brace)) { i = semi + 1; continue; }
			if (brace < 0) break;
			const header = css.slice(i, brace).trim(), end = findMatchingBrace(css, brace);
			const body = css.slice(brace + 1, end < 0 ? css.length : end);
			if (/^@media\b/i.test(header)) {
				const before = state.unsupported;
				const matched = mediaQueryMatches(header.slice(6).trim(), viewport, state);
				if (!state.unsupported) { if (matched) collectReviewCss(body, viewport, rules, state); }
				else if (affectsVisibility(body)) state.unsupported = true;
				else state.unsupported = before;
			} else if (/^@layer\b/i.test(header)) collectReviewCss(body, viewport, rules, state);
			else if (/^@supports\b/i.test(header)) { if (affectsVisibility(body)) state.unsupported = true; }
			else if (affectsVisibility(body)) state.unsupported = true;
			i = end < 0 ? css.length : end + 1; continue;
		}
		const brace = css.indexOf('{', i);
		if (brace < 0) break;
		const selectorText = css.slice(i, brace).trim(), end = findMatchingBrace(css, brace);
		const body = css.slice(brace + 1, end < 0 ? css.length : end);
		const declarations = parseCssDeclarations(body);
		const visibilityRule = declarations.some((d) => VISIBILITY_PROPS.has(d.prop));
		if (declarations.some((d) => VISIBILITY_PROPS.has(d.prop) && /\bvar\s*\(/i.test(d.value))) state.unsupported = true;
		for (const rawSelector of splitCssTopLevel(selectorText, ',')) {
			const selector = rawSelector.trim();
			if (!selector) continue;
			const compiled = compileSelector(selector);
			if (!compiled) { if (visibilityRule) state.unsupported = true; continue; }
			if (compiled.never) continue;
			rules.push({ selector: compiled, declarations, order: rules.length });
		}
		i = end < 0 ? css.length : end + 1;
	}
}
function attributeMatches(actual, op, expected) {
	if (actual === undefined) return false;
	if (!op) return true;
	if (op === '=') return actual === expected;
	if (op === '~=') return actual.split(/\s+/).includes(expected);
	if (op === '|=') return actual === expected || actual.startsWith(expected + '-');
	if (op === '^=') return actual.startsWith(expected);
	if (op === '$=') return actual.endsWith(expected);
	if (op === '*=') return actual.includes(expected);
	return false;
}
function matchesCompound(el, compound) {
	if (!el || el.type !== 'element' || compound.never) return false;
	if (compound.tag && el.tag !== compound.tag) return false;
	for (const id of compound.ids) if (el.attrs.get('id') !== id) return false;
	if (compound.classes.length) {
		const classes = (el.attrs.get('class') || '').split(/\s+/).filter(Boolean);
		for (const cls of compound.classes) if (!classes.includes(cls)) return false;
	}
	for (const attr of compound.attrs) if (!attributeMatches(el.attrs.get(attr.name), attr.op, attr.value)) return false;
	for (const not of compound.nots) if (matchesCompound(el, not)) return false;
	for (const pseudo of compound.pseudos) {
		if (pseudo === 'root') { if (!el.parent || el.parent.tag !== '#ROOT') return false; }
		else if (pseudo === 'empty') { if (el.children.some((x) => x.type === 'element' || (x.type === 'text' && x.value.trim()))) return false; }
		else {
			const siblings = el.parent ? el.parent.children.filter((x) => x.type === 'element') : [];
			if (pseudo === 'first-child' && siblings[0] !== el) return false;
			if (pseudo === 'last-child' && siblings[siblings.length - 1] !== el) return false;
			if (pseudo === 'only-child' && (siblings.length !== 1 || siblings[0] !== el)) return false;
		}
	}
	return true;
}
function matchesSelector(el, compiled) {
	if (compiled.never) return false;
	let index = compiled.compounds.length - 1;
	if (!matchesCompound(el, compiled.compounds[index])) return false;
	let current = el;
	while (index > 0) {
		if (compiled.combinators[index - 1] === '>') {
			const parent = current.parent;
			if (!parent || !matchesCompound(parent, compiled.compounds[index - 1])) return false;
			current = parent;
		} else {
			let ancestor = current.parent, found = null;
			while (ancestor && ancestor.type === 'element') {
				if (matchesCompound(ancestor, compiled.compounds[index - 1])) { found = ancestor; break; }
				ancestor = ancestor.parent;
			}
			if (!found) return false;
			current = found;
		}
		index -= 1;
	}
	return true;
}
function collectStyleTexts(node, out) {
	if (node.type === 'element' && node.tag === 'STYLE' && typeof node.rawStyle === 'string') out.push({ media: node.attrs.get('media') || '', text: node.rawStyle });
	if (node.children) for (const child of node.children) collectStyleTexts(child, out);
}
function findFirstTag(node, tag) {
	if (node.type === 'element' && node.tag === tag) return node;
	if (node.children) for (const child of node.children) {
		const found = findFirstTag(child, tag);
		if (found) return found;
	}
	return null;
}
function computedReviewStyle(el, rules) {
	const winners = new Map();
	const apply = (decls, specificity, order) => {
		for (const decl of decls) {
			const existing = winners.get(decl.prop), important = decl.important ? 1 : 0;
			if (!existing || important > existing.important || (important === existing.important && (specificity > existing.specificity || (specificity === existing.specificity && order >= existing.order)))) {
				winners.set(decl.prop, { value: decl.value, important, specificity, order });
			}
		}
	};
	for (const rule of rules) if (matchesSelector(el, rule.selector)) apply(rule.declarations, rule.selector.specificity, rule.order);
	if (el.attrs.has('style')) apply(parseCssDeclarations(el.attrs.get('style')), 1000, rules.length + 1);
	return winners;
}
function visibleTextForViewport(html, viewport) {
	const root = parseReviewHtml(html), state = { unsupported: false }, styleTexts = [], rules = [];
	collectStyleTexts(root, styleTexts);
	for (const style of styleTexts) {
		if (style.media && !mediaQueryMatches(style.media, viewport, state)) continue;
		collectReviewCss(style.text, viewport, rules, state);
	}
	if (state.unsupported) return { ok: false, detail: 'portable renderer cannot evaluate a visibility rule' };
	const body = findFirstTag(root, 'BODY') || root, parts = [];
	const visit = (node, inherited) => {
		if (node.type === 'text') { if (inherited.visible) parts.push(node.value); return; }
		if (node.type !== 'element') return;
		if (node.tag !== '#ROOT' && PORTABLE_SKIP.has(node.tag)) return;
		const style = computedReviewStyle(node, rules);
		if ((style.get('display')?.value || '').trim().toLowerCase() === 'none' || node.attrs.has('hidden')) return;
		if ((style.get('content-visibility')?.value || '').trim().toLowerCase() === 'hidden') return;
		const fontSize = style.get('font-size')?.value;
		if (fontSize && /^0+(?:\.0+)?\s*(?:px|em|rem|pt|%|in|cm)?$/i.test(fontSize.trim())) return;
		const visibilityValue = (style.get('visibility')?.value || '').trim().toLowerCase();
		const visible = visibilityValue === 'hidden' || visibilityValue === 'collapse' ? false : visibilityValue === 'visible' ? true : inherited.visible;
		let opacity = inherited.opacity;
		const opacityValue = style.get('opacity')?.value;
		if (opacityValue !== undefined) { const parsed = Number.parseFloat(opacityValue); if (Number.isFinite(parsed)) opacity *= Math.min(1, Math.max(0, parsed)); }
		if (opacity <= 0) return;
		if (node.tag === 'DETAILS' && !node.attrs.has('open')) {
			const summary = node.children.find((child) => child.type === 'element' && child.tag === 'SUMMARY');
			if (summary) visit(summary, { visible, opacity });
			return;
		}
		for (const child of node.children) visit(child, { visible, opacity });
	};
	const bodyStyle = computedReviewStyle(body, rules), bodyDisplay = (bodyStyle.get('display')?.value || '').trim().toLowerCase();
	if (bodyDisplay !== 'none' && !body.attrs.has('hidden')) {
		const visibilityValue = (bodyStyle.get('visibility')?.value || '').trim().toLowerCase();
		const visible = visibilityValue !== 'hidden' && visibilityValue !== 'collapse';
		const opacityValue = bodyStyle.get('opacity')?.value, parsed = opacityValue === undefined ? 1 : Number.parseFloat(opacityValue);
		const opacity = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 1;
		if (opacity > 0) for (const child of body.children) visit(child, { visible, opacity });
	}
	return { ok: true, text: normalizeCueText(parts.join(' ')) };
}

/** Portable visible-text observation of the exact bytes at each judged viewport. */
export function portableRenderedVisibleText(html, viewports = []) {
	if (typeof html !== 'string' || html.length > PORTABLE_MAX_HTML) {
		return { ok: false, code: 'RENDER_UNAVAILABLE', detail: 'page exceeds the bounded portable renderer limit or is not text' };
	}
	const texts = [];
	for (const viewport of viewports) {
		const result = visibleTextForViewport(html, viewport);
		if (!result.ok) return { ok: false, code: 'RENDER_UNAVAILABLE', detail: result.detail };
		texts.push(result.text);
	}
	return { ok: true, texts };
}

/** Chromium executables to try when Playwright's default browser revision is absent. */
function chromiumExecutableCandidates(chromium) {
	const seen = new Set();
	const out = [];
	const add = (file) => {
		if (!file || seen.has(file)) return;
		try { if (statSync(file).isFile()) { seen.add(file); out.push(file); } } catch { /* absent or unreadable */ }
	};
	add(process.env.OMP_SITE_CHROMIUM);
	add(process.env.CHROME_PATH);
	try { add(chromium.executablePath()); } catch { /* no bundled path */ }
	const roots = [];
	if (process.env.PLAYWRIGHT_BROWSERS_PATH) roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
	roots.push(join(homedir(), 'Library', 'Caches', 'ms-playwright'));
	roots.push(join(homedir(), '.cache', 'ms-playwright'));
	for (const root of roots) {
		let names;
		try { names = readdirSync(root); } catch { continue; }
		const shellRevs = names
			.filter((name) => /^chromium_headless_shell-\d+$/.test(name))
			.sort((a, b) => Number(b.slice('chromium_headless_shell-'.length)) - Number(a.slice('chromium_headless_shell-'.length)))
			.slice(0, 4);
		for (const rev of shellRevs) {
			for (const rel of [
				'chrome-headless-shell-mac-arm64/chrome-headless-shell',
				'chrome-headless-shell-mac-x64/chrome-headless-shell',
				'chrome-headless-shell-linux64/chrome-headless-shell',
				'chrome-headless-shell-win64/chrome-headless-shell.exe',
			]) add(join(root, rev, rel));
		}
	}
	for (const file of [
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		'/Applications/Chromium.app/Contents/MacOS/Chromium',
		'/usr/bin/google-chrome',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
	]) add(file);
	return out.slice(0, 8);
}

async function launchLocalChromium(chromium) {
	let lastError = null;
	const launches = [{}, ...chromiumExecutableCandidates(chromium).map((executablePath) => ({ executablePath }))];
	for (const options of launches) {
		try {
			return await chromium.launch({
				headless: true,
				timeout: 15000,
				args: ['--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-sync'],
				...options,
			});
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError ?? new Error('no local chromium executable');
}
function cachedPlaywrightModules() {
	const cache = join(homedir(), '.bun', 'install', 'cache');
	let names;
	try { names = readdirSync(cache); } catch { return []; }
	const revision = (name) => Number(name.split('@@@').pop()) || 0;
	const version = (name) => name.replace(/^playwright(?:-core)?@/, '').split('@@@')[0].split('.').map((part) => Number(part) || 0);
	const newest = (pkg) => names
		.filter((name) => new RegExp(`^${pkg}@\\d+\\.\\d+\\.\\d+@@@\\d+$`).test(name))
		.sort((a, b) => {
			const av = version(a);
			const bv = version(b);
			for (let i = 0; i < 3; i += 1) if (av[i] !== bv[i]) return bv[i] - av[i];
			return revision(b) - revision(a);
		})
		.slice(0, 2)
		.map((name) => join(cache, name, 'index.mjs'));
	return [...newest('playwright'), ...newest('playwright-core')];
}

/** Loads Playwright from the local install or Bun's package cache; never fetches a page. */
async function loadPlaywright() {
	try {
		const mod = await import('playwright');
		if (mod && mod.chromium) return mod;
	} catch { /* fall through to local cache candidates */ }
	const candidates = [];
	if (process.env.PLAYWRIGHT_MODULE) candidates.push(process.env.PLAYWRIGHT_MODULE);
	candidates.push(...cachedPlaywrightModules());
	candidates.push(join(process.cwd(), 'node_modules', 'playwright', 'index.mjs'));
	candidates.push(join(process.cwd(), 'node_modules', 'playwright-core', 'index.mjs'));
	for (const file of candidates) {
		if (!existsSync(file)) continue;
		try {
			const mod = await import(pathToFileURL(file).href);
			if (mod && mod.chromium) return mod;
		} catch { /* try the next local candidate */ }
	}
	return null;
}

/** Rendered visible text of the exact supplied bytes at each judged viewport, with network blocked. */
export async function renderedVisibleText(html, viewports = []) {
	const playwright = await loadPlaywright();
	if (!playwright) return portableRenderedVisibleText(html, viewports);
	const { chromium } = playwright;
	let browser;
	try {
		browser = await launchLocalChromium(chromium);
		const page = await browser.newPage({ javaScriptEnabled: false });
		page.setDefaultTimeout(15000);
		await page.route('**/*', (route) => route.abort());
		const texts = [];
		for (const viewport of viewports) {
			await page.setViewportSize({ width: viewport.width, height: viewport.height });
			await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15000 });
			texts.push(normalizeCueText(await page.evaluate(collectVisibleTextInPage)));
		}
		return { ok: true, texts };
	} catch (error) {
		const fallback = portableRenderedVisibleText(html, viewports);
		if (fallback.ok) return fallback;
		return { ok: false, code: 'RENDER_UNAVAILABLE', detail: String(error && error.message ? error.message : error) };
	} finally {
		if (browser) await browser.close().catch(() => {});
	}
}
export async function recordReceipt(html, opts = {}, dir) {
	const who = identity();
	if (!who) return { ok: false, code: 'NO_SEAT_IDENTITY', detail: 'AGENT_NAME is not set: a receipt needs a seat identity, not a free-text name' };
	if (who.missingSession) return { ok: false, code: 'NO_SESSION_IDENTITY', detail: 'neither OMP_SESSION_ID nor CLAUDE_SESSION_ID is set: a receipt needs the harness session, not a synthesised one' };
	const viewports = judgedViewports(opts.viewports);
	const receipt = {
		page_sha256: sha256(html),
		reviewer_id: who.id,
		reviewer_session: who.session,
		author_id: renderedBy(html),
		verdict: opts.verdict,
		cues: opts.cues ?? [],
		viewports: viewports.map((viewport) => viewport.label),
		date: new Date().toISOString(),
	};
	const problems = receiptProblems(receipt, html);
	if (problems.length) return { ok: false, code: 'R43_REVIEW_RECEIPT_MISSING_OR_STALE', detail: problems.join('; ') };
	const cues = receipt.cues.filter((cue) => typeof cue === 'string').map(normalizeCueText).filter(Boolean);
	const observation = await renderedVisibleText(html, viewports);
	if (!observation.ok) return { ok: false, code: observation.code, detail: observation.detail };
	const missing = cues.filter((cue) => !observation.texts.every((text) => text.includes(cue)));
	if (missing.length) {
		return {
			ok: false,
			code: 'CUE_NOT_RENDERED',
			detail: `cue not present in the rendered visible text: ${missing.map((cue) => JSON.stringify(cue)).join(', ')}`,
		};
	}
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
		const r = await recordReceipt(html, { verdict, cues, viewports: vp ? vp.split(',') : [] }, dir);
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
