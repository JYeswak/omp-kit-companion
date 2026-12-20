#!/usr/bin/env bun
// The credit contract: every third-party tool, skill or method a page tells a reader to use names
// its author and its source; a skill from Jeffrey Emanuel's JSM library also names his paid service.
// One implementation: `site render` refuses a story that breaks it, `site check` re-proves it on the
// data and on the rendered bytes, and `frontend check` runs it on a public page's decisions file.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const PAID_SERVICE_URL = 'https://jeffreys-skills.md';
export const JEFFREY_AUTHOR = 'Jeffrey Emanuel (Dicklesworthstone)';
/** The sentence a page carries above its credits (J-2026-12-18-42): it states what each line is,
 *  never a disclaimer about what the kit "invented" (J-2026-12-18-43 forbids that line). */
export const FRAMING = 'Each line names the author, the source and the license of the tool, skill or method it installs.';

export const CODES = {
  missing: 'CREDIT_MISSING',
  paid: 'CREDIT_PAID_SERVICE_MISSING',
  license: 'CREDIT_LICENSE_INVALID',
  pageAuthor: 'CREDIT_PAGE_OMITS_AUTHOR',
  noSection: 'CREDIT_NO_SECTION',
  reserved: 'CREDIT_SECTION_RESERVED',
};

const here = dirname(new URL(import.meta.url).pathname);
export const JSM_INDEX_PATH = join(here, '..', 'reference', 'credits', 'jsm-skills.json');

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const isUrl = (v) => /^https?:\/\/[^\s]+$/.test(text(v));
const isPaidLink = (v) => {
  const t = text(v);
  if (!isUrl(t)) return false;
  try {
    const host = new URL(t).host.toLowerCase();
    return host === 'jeffreys-skills.md' || host.endsWith('.jeffreys-skills.md');
  } catch {
    return false;
  }
};
// "open-source <SPDX>" takes an SPDX identifier or an SPDX LicenseRef; the other two are literal.
const licenseOk = (v) => {
  const t = text(v);
  return t === 'paid' || t === 'ours' || /^open-source [A-Za-z0-9.+-]+$/.test(t);
};
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The skill a command installs or names: an explicit `skill`, or the name in `jsm install X`,
 *  `/skill X`, `skill://X`, or a bare `X` with no separators. */
export function skillName(item) {
  if (!item || typeof item !== 'object') return null;
  const explicit = text(item.skill);
  if (explicit) return explicit;
  const cmd = text(item.command_or_path);
  if (!cmd) return null;
  const m = cmd.match(/(?:^|\s)(?:jsm\s+(?:install|add)|skill:\/\/|\/skill)\s*([A-Za-z0-9@._-]+)/);
  if (m) return m[1];
  return /^[A-Za-z0-9@._-]+$/.test(cmd) ? cmd : null;
}

/** The shipped JSM index (a snapshot of `jsm list --json` filtered to is_jeffreys) plus any extra
 *  names the caller supplies. An unreadable index is not a silent pass: the caller decides. */
export function loadJsmIndex(file = JSM_INDEX_PATH, extra = []) {
  let names = [];
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    names = Array.isArray(doc.skills) ? doc.skills.map(text).filter(Boolean) : [];
  } catch {
    names = [];
  }
  return new Set([...names, ...extra]);
}

/**
 * Check one story/decisions document's install list and, when `page` is given, the rendered bytes.
 * Returns every finding; a caller refuses on any. `jsm` is the set of JSM-library skill names.
 */
export function checkCredits(doc, { jsm = new Set(), page = null } = {}) {
  const findings = [];
  const add = (code, path, detail) => findings.push({ code, path, detail });
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    add(CODES.missing, 'install', 'the story data is not an object, so nothing can be credited');
    return { ok: false, findings, authors: [] };
  }
  const install = doc.install;
  if (install === undefined || install === null) return { ok: true, findings, authors: [] };
  if (!Array.isArray(install)) {
    add(CODES.missing, 'install', 'install must be an array of {command_or_path, author, source_url, license}');
    return { ok: false, findings, authors: [] };
  }
  const authors = new Map();
  install.forEach((item, index) => {
    const at = `install[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      add(CODES.missing, at, `${JSON.stringify(item)} is a bare string or value; use {command_or_path, author, source_url, license} (and skill when the item installs a skill)`);
      return;
    }
    const command = text(item.command_or_path);
    const author = text(item.author);
    const source = text(item.source_url);
    if (!command) add(CODES.missing, at, 'command_or_path is required: the exact command or path the page tells the reader to use');
    if (!author) add(CODES.missing, at, 'author is required: the person or project whose work this is (Jeffrey Emanuel\'s work names Jeffrey Emanuel (Dicklesworthstone))');
    if (!isUrl(source)) add(CODES.missing, at, 'source_url is required: an http(s) link to where the work is published');
    if (!licenseOk(item.license)) {
      add(CODES.license, at, 'license must be "open-source <SPDX id>", "paid" or "ours" (got ' + JSON.stringify(item.license ?? null) + ')');
    } else if (author.includes('Emanuel') && text(item.license) === 'ours') {
      add(CODES.license, at, 'Jeffrey Emanuel\'s work is not ours; name its license and, for a JSM-library skill, his paid service');
    }
    const name = skillName(item);
    const fromJsm = text(item.library) === 'jsm' || (name !== null && jsm.has(name));
    if (fromJsm && !isPaidLink(item.paid_service_url)) {
      add(CODES.paid, at, `${name ?? command} is a JSM-library skill; set paid_service_url to ${PAID_SERVICE_URL} so the reader knows it is a paid service`);
    }
    if (author) {
      const key = author.toLowerCase();
      const row = authors.get(key) ?? { author, source_url: source, license: text(item.license), paid_service_url: isPaidLink(item.paid_service_url) ? text(item.paid_service_url) : null, uses: [] };
      if (command) row.uses.push(command);
      authors.set(key, row);
    }
  });

  if (page !== null) {
    const html = String(page);
    if (install.length > 0 && !/<section\b[^>]*\bid="credits"/.test(html)) {
      add(CODES.noSection, 'page', `the story names ${install.length} install item(s) and the page carries no credits section (id="credits")`);
    }
    install.forEach((item, index) => {
      if (!item || typeof item !== 'object') return;
      const author = text(item.author);
      const source = text(item.source_url);
      if (author && !html.includes(esc(author))) add(CODES.pageAuthor, `install[${index}]`, `the page omits ${author} next to its install line`);
      if (source && !html.includes(esc(source))) add(CODES.pageAuthor, `install[${index}]`, `the page omits the source ${source} next to its install line`);
    });
  }
  return { ok: findings.length === 0, findings, authors: [...authors.values()] };
}

/** One install line with its credit: the command, its author, its source, its license and, for a
 *  paid service, where to subscribe. The renderer emits these so a page cannot show a tool without
 *  its author, and `site check` re-proves the same strings on the bytes. */
export function creditLine(item) {
  const command = esc(item.command_or_path);
  const author = esc(item.author);
  const license = esc(item.license);
  const paid = isPaidLink(item.paid_service_url) ? ` · <a class="credit-paid" href="${esc(item.paid_service_url)}">paid service</a>` : '';
  return `<li class="credit-line"><code>${command}</code> — ${author}, <a class="credit-source" href="${esc(item.source_url)}">${esc(item.source_url)}</a>, <span class="credit-license">${license}</span>${paid}</li>`;
}

/** The page's credits section: the framing sentence, then one line per install item. */
export function creditsSection(install) {
  return `<section class="credits" id="credits">
  <h2>Credits</h2>
  <p class="caption">${esc(FRAMING)}</p>
  <ul class="credit-list">
    ${install.map(creditLine).join('\n    ')}
  </ul>
</section>`;
}
