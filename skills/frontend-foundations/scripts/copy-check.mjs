#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_SKIP = new Set(["script", "style", "template"]);
const PROSE = new Set(["p", "li", "h1", "h2", "h3", "h4", "figcaption", "dd", "dt", "blockquote", "summary"]);
const RUN_BOUNDARIES = new Set([...PROSE, "h5", "h6", "td", "th", "caption", "div", "section", "article", "aside", "header", "footer", "figure", "details", "ul", "ol", "dl", "label", "button", "legend", "br"]);
const ENTITY = Object.freeze({ amp: "&", apos: "'", copy: "©", deg: "°", emsp: "\u2003", ensp: "\u2002", euro: "€", gt: ">", hellip: "…", ldquo: "“", lsquo: "‘", lt: "<", mdash: "—", nbsp: "\u00a0", ndash: "–", para: "¶", plusmn: "±", quot: '"', raquo: "»", reg: "®", rdquo: "”", rsquo: "’", sect: "§", trade: "™", times: "×" });
const PUNCTUATION = new Set(Array.from(".,;:!?()[]{}<>\"“”‘’—–-/\\|@#$%^&*+=~`…«»¡¿'’"));
const MAX_TEXT_LINES = 40;

function space(c) { return c === " " || c === "\n" || c === "\r" || c === "\t" || c === "\f" || c === "\u00a0"; }
function nameChar(c) { return c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === ":" || c === "-" || c === "_"); }
function decimal(value) { if (!value) return false; for (const c of value) if (c < "0" || c > "9") return false; return true; }
function hexadecimal(value) { if (!value) return false; for (const c of value) if (!((c >= "0" && c <= "9") || (c >= "a" && c <= "f") || (c >= "A" && c <= "F"))) return false; return true; }
function decode(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "&") { out += text[i]; continue; }
    const end = text.indexOf(";", i + 1);
    if (end < 0 || end - i > 16) { out += "&"; continue; }
    const name = text.slice(i + 1, end);
    let value = ENTITY[name];
    if (name[0] === "#") {
      const hex = name.length > 2 && (name[1] === "x" || name[1] === "X");
      const digits = name.slice(hex ? 2 : 1);
      if (hex ? hexadecimal(digits) : decimal(digits)) {
        const code = Number.parseInt(digits, hex ? 16 : 10);
        if (code === 0) value = "\ufffd";
        else if (code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) value = String.fromCodePoint(code);
      }
    }
    if (value === undefined) { out += "&"; continue; }
    out += value;
    i = end;
  }
  return out;
}
function findTagEnd(html, start) {
  let quote = "";
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quote) { if (c === quote) quote = ""; }
    else if (c === "\"" || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}
function parseAttrs(html, start, end) {
  const attrs = new Set();
  const values = Object.create(null);
  let i = start;
  while (i < end && nameChar(html[i])) i++;
  while (i < end) {
    while (i < end && (space(html[i]) || html[i] === "/")) i++;
    if (i >= end) break;
    const begin = i;
    while (i < end && !space(html[i]) && html[i] !== "=" && html[i] !== "/" && html[i] !== ">") i++;
    if (begin === i) { i++; continue; }
    const name = html.slice(begin, i).toLowerCase();
    attrs.add(name);
    while (i < end && space(html[i])) i++;
    let value = "";
    if (html[i] === "=") {
      i++;
      while (i < end && space(html[i])) i++;
      if (html[i] === "\"" || html[i] === "'") {
        const quote = html[i++];
        const valueStart = i;
        while (i < end && html[i] !== quote) i++;
        value = html.slice(valueStart, i);
        if (i < end) i++;
      } else {
        const valueStart = i;
        while (i < end && !space(html[i]) && html[i] !== ">") i++;
        value = html.slice(valueStart, i);
      }
    }
    values[name] = decode(value);
  }
  return { attrs, values };
}
function rawClose(html, tag, from) {
  const sought = "</" + tag;
  for (let i = from; i + sought.length <= html.length; i++) {
    let matches = true;
    for (let j = 0; j < sought.length; j++) if (html[i + j].toLowerCase() !== sought[j]) { matches = false; break; }
    const next = html[i + sought.length];
    if (matches && (next === ">" || space(next) || next === "/")) return i;
  }
  return -1;
}
function tokenize(html) {
  const root = { tag: "#root", attrs: new Set(), values: {}, children: [] };
  const stack = [root];
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
    } else if (html[i] !== "<") {
      const next = html.indexOf("<", i);
      const end = next < 0 ? html.length : next;
      stack[stack.length - 1].children.push({ text: decode(html.slice(i, end)) });
      i = end;
    } else if (html.startsWith("<!", i) || html.startsWith("<?", i)) {
      const end = findTagEnd(html, i + 2);
      i = end < 0 ? html.length : end + 1;
    } else {
      const end = findTagEnd(html, i + 1);
      if (end < 0) { stack[stack.length - 1].children.push({ text: "<" }); i++; continue; }
      let p = i + 1;
      while (p < end && space(html[p])) p++;
      const closing = html[p] === "/";
      if (closing) p++;
      const nameStart = p;
      while (p < end && nameChar(html[p])) p++;
      if (p === nameStart) { i = end + 1; continue; }
      const tag = html.slice(nameStart, p).toLowerCase();
      if (closing) {
        for (let n = stack.length - 1; n > 0; n--) if (stack[n].tag === tag) { stack.length = n; break; }
        i = end + 1;
        continue;
      }
      const { attrs, values } = parseAttrs(html, p, end);
      const node = { tag, attrs, values, children: [] };
      stack[stack.length - 1].children.push(node);
      i = end + 1;
      if (RAW_SKIP.has(tag)) {
        const close = rawClose(html, tag, i);
        if (close < 0) i = html.length;
        else { const closeEnd = findTagEnd(html, close + 2); i = closeEnd < 0 ? html.length : closeEnd + 1; }
      } else if (!VOID.has(tag) && html[end - 1] !== "/") stack.push(node);
    }
  }
  return root;
}
function wordCount(text) {
  const chars = Array.from(text);
  let count = 0;
  let active = false;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const code = c.codePointAt(0);
    const alphaNumeric = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code >= 0x80 && !space(c) && !PUNCTUATION.has(c);
    const connector = (c === "'" || c === "’" || c === "-") && i > 0 && i + 1 < chars.length &&
      isAlphaNumeric(chars[i - 1]) && isAlphaNumeric(chars[i + 1]);
    const word = alphaNumeric || connector;
    if (word && !active) count++;
    active = word;
  }
  return count;
}
function isAlphaNumeric(c) {
  const code = c.codePointAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code >= 0x80 && !space(c) && !PUNCTUATION.has(c);
}
function sentences(text) {
  const result = [];
  let start = 0;
  for (let i = 0; i + 1 < text.length; i++) {
    if ((text[i] === "." || text[i] === "!" || text[i] === "?") && space(text[i + 1])) {
      result.push(text.slice(start, i + 1).trim());
      i++;
      while (i + 1 < text.length && space(text[i + 1])) i++;
      start = i + 1;
    }
  }
  if (start < text.length) result.push(text.slice(start).trim());
  return result.map((text) => ({ text, words: wordCount(text) })).filter((item) => item.words >= 3);
}
function selectorMatches(node, selectors) {
  for (const selector of selectors) {
    if (selector[0] === "[") {
      const attribute = parseAttributeSelector(selector);
      if (attribute && node.attrs.has(attribute.name) &&
          (!attribute.hasValue || node.values[attribute.name] === attribute.value)) return true;
    } else if (selector[0] === ".") {
      if (classContains(node.values.class || "", selector.slice(1))) return true;
    } else if (node.tag === selector.toLowerCase()) return true;
  }
  return false;
}
function parseAttributeSelector(selector) {
  const body = selector.slice(1, -1);
  let equals = -1;
  for (let i = 0; i < body.length; i++) if (body[i] === "=") { if (equals >= 0) return null; equals = i; }
  const name = equals < 0 ? body : body.slice(0, equals);
  if (!isSimpleSelectorName(name)) return null;
  if (equals < 0) return { name: name.toLowerCase(), hasValue: false };
  let value = body.slice(equals + 1);
  if (value[0] === '"') {
    if (value.length < 2 || value[value.length - 1] !== '"' || value.slice(1, -1).includes('"')) return null;
    value = value.slice(1, -1);
  } else {
    if (!value) return null;
    for (const c of value) if (!nameChar(c)) return null;
  }
  return { name: name.toLowerCase(), hasValue: true, value };
}
function appendJoinedText(target, value) {
  if (target.joinSpace && target.text && value &&
      !space(target.text[target.text.length - 1]) && !space(value[0])) target.text += " ";
  target.text += value;
  target.joinSpace = false;
}
function classContains(classes, wanted) {
  let start = 0;
  while (start < classes.length) {
    while (start < classes.length && space(classes[start])) start++;
    let end = start;
    while (end < classes.length && !space(classes[end])) end++;
    if (classes.slice(start, end) === wanted) return true;
    start = end + 1;
  }
  return false;
}
function sectionName(node, position) {
  if (node.values.id) return node.values.id;
  if (node.values["aria-label"]) return `[aria-label=${node.values["aria-label"]}]`;
  if (node.values["aria-labelledby"]) return `[aria-labelledby=${node.values["aria-labelledby"]}]`;
  return `section ${position}`;
}
function collect(root, exemptions) {
  const result = { openWords: 0, foldedWords: 0, sections: [], prose: [], paragraphs: [] };
  const sectionStack = [];
  let run = null;
  function flushRun() {
    if (run && run.text.trim()) result.prose.push(run);
    run = null;
  }
  function markTextBoundary(paragraph) {
    if (run) run.joinSpace = true;
    if (paragraph) paragraph.joinSpace = true;
  }
  function visit(node, folded, activeProse, activeTag, paragraph) {
    if (node.text !== undefined) {
      const words = wordCount(node.text);
      if (folded) result.foldedWords += words;
      else {
        result.openWords += words;
        for (const section of sectionStack) section.openWords += words;
      }
      if (paragraph) appendJoinedText(paragraph, node.text);
      if (activeProse) {
        if (!run) run = { tag: activeTag, section: sectionStack.length ? sectionStack[sectionStack.length - 1].id : null, folded, text: "", joinSpace: false };
        appendJoinedText(run, node.text);
      }
      return;
    }
    if (node.tag === "head") return;
    if (selectorMatches(node, exemptions)) { markTextBoundary(paragraph); return; }
    // Every <section> is budgeted. One without an id is named by its label or its position, so an unnamed act
    // (an opening hero, say) cannot sit outside every section budget.
    const section = node.tag === "section" ? { id: sectionName(node, result.sections.length + 1), openWords: 0 } : null;
    if (section) { result.sections.push(section); sectionStack.push(section); }
    const isBoundary = RUN_BOUNDARIES.has(node.tag);
    if (isBoundary) flushRun();
    markTextBoundary(paragraph);
    const ownProse = PROSE.has(node.tag);
    const nextActive = activeProse || ownProse;
    const nextTag = activeProse ? activeTag : ownProse ? node.tag : activeTag;
    const isFolded = folded || node.tag === "details" && !node.attrs.has("open");
    const nextParagraph = node.tag === "p" ? { section: sectionStack.length ? sectionStack[sectionStack.length - 1].id : null, folded: isFolded, text: "", joinSpace: false } : paragraph;
    if (node.tag === "p") result.paragraphs.push(nextParagraph);
    for (const child of node.children) {
      const summaryOfClosedDetails = node.tag === "details" && !node.attrs.has("open") && child.tag === "summary";
      visit(child, summaryOfClosedDetails ? folded : isFolded, nextActive, nextTag, nextParagraph);
    }
    if (isBoundary) flushRun();
    else markTextBoundary(paragraph);
    if (section) sectionStack.pop();
  }
  visit(root, false, false, null, null);
  flushRun();
  return result;
}
function validateBudget(doc) {
  if (doc.version !== 1 || !Array.isArray(doc.pages) || !doc.readers || !Array.isArray(doc.banned_phrases) || !Array.isArray(doc.exempt)) throw new Error("invalid copy budget: expected version 1, pages, readers, banned_phrases and exempt");
  for (const page of doc.pages) if (!page || typeof page.file !== "string" || typeof page.reader !== "string" || !doc.readers[page.reader]) throw new Error("invalid copy budget page entry");
  for (const [name, reader] of Object.entries(doc.readers)) {
    for (const key of ["max_open_words", "max_section_open_words", "max_sentence_words", "max_median_sentence_words", "max_paragraph_words", "max_duplicate_sentences"]) if (!Number.isFinite(reader[key]) || reader[key] < 0) throw new Error(`invalid ${name} reader limit: ${key}`);
    if (!Array.isArray(reader.forbid_in_prose)) throw new Error(`invalid ${name} reader limit: forbid_in_prose`);
  }
  for (const selector of doc.exempt) {
    let valid = typeof selector === "string" && selector.length > 0;
    if (valid && selector[0] === "[") valid = selector.endsWith("]") && selector.length > 2 && parseAttributeSelector(selector) !== null;
    else if (valid && selector[0] === ".") valid = isSimpleSelectorName(selector.slice(1));
    else if (valid) valid = isSimpleSelectorName(selector);
    if (!valid) throw new Error("unsupported exempt selector: " + String(selector));
  }
}
function isSimpleSelectorName(value) {
  if (!value || !((value[0] >= "a" && value[0] <= "z") || (value[0] >= "A" && value[0] <= "Z"))) return false;
  for (const c of value) if (!nameChar(c)) return false;
  return true;
}
function pageReport(page, budget, baseDir, baseline, baselineEnabled) {
  const tree = tokenize(readFileSync(resolve(baseDir, page.file), "utf8"));
  const data = collect(tree, budget.exempt);
  const reader = budget.readers[page.reader];
  const allSentences = [];
  const violations = [];
  const duplicateCounts = new Map();
  const forbidden = [];
  const banned = [];
  const paragraphs = data.paragraphs.map((paragraph) => {
    const text = paragraph.text.trim();
    return { section: paragraph.section, folded: paragraph.folded, words: wordCount(text), text };
  });
  for (const block of data.prose) {
    const content = block.text.trim();
    for (const sentence of sentences(content)) {
      const item = { section: block.section, text: sentence.text, words: sentence.words, folded: block.folded };
      allSentences.push(item);
      let normalized = "";
      let spacing = false;
      for (const c of item.text.toLowerCase()) {
        if (space(c)) { if (!spacing) normalized += " "; spacing = true; }
        else { normalized += c; spacing = false; }
      }
      while (normalized.endsWith(".") || normalized.endsWith("!") || normalized.endsWith("?")) normalized = normalized.slice(0, -1);
      if (item.words >= 6) duplicateCounts.set(normalized, (duplicateCounts.get(normalized) || 0) + 1);
      for (const value of reader.forbid_in_prose) if (item.text.includes(value)) forbidden.push({ section: item.section, sentence: item.text, forbidden: value, folded: item.folded });
      for (const phrase of budget.banned_phrases) if (item.text.toLowerCase().includes(phrase.toLowerCase())) banned.push({ section: item.section, sentence: item.text, phrase, folded: item.folded });
    }
  }
  const openSentences = allSentences.filter((item) => !item.folded);
  const sentenceLengths = openSentences.map((item) => item.words).sort((a, b) => a - b);
  const median = sentenceLengths.length ? sentenceLengths.length % 2 ? sentenceLengths[(sentenceLengths.length - 1) / 2] : (sentenceLengths[sentenceLengths.length / 2 - 1] + sentenceLengths[sentenceLengths.length / 2]) / 2 : 0;
  const longestSentence = allSentences.reduce((best, item) => item.words > best.words ? item : best, { section: null, text: "", words: 0, folded: false });
  const longestParagraph = paragraphs.reduce((best, item) => item.words > best.words ? item : best, { section: null, text: "", words: 0, folded: false });
  const duplicates = [...duplicateCounts].filter(([, count]) => count > 1).map(([sentence, count]) => ({ sentence, count })).sort((a, b) => a.sentence.localeCompare(b.sentence, "en"));
  function add(code, value, limit, detail, folded = false) { violations.push({ code, value, limit, detail, ...(folded ? { folded: true } : {}) }); }
  if (data.openWords > reader.max_open_words) add("max_open_words", data.openWords, reader.max_open_words, `${data.openWords} open words`);
  for (const section of data.sections) if (section.openWords > reader.max_section_open_words) add("max_section_open_words", section.openWords, reader.max_section_open_words, `${section.id}: ${section.openWords} open words`);
  for (const item of allSentences) if (item.words > reader.max_sentence_words) add("max_sentence_words", item.words, reader.max_sentence_words, `${item.folded ? "folded: true; " : ""}${item.section || "(no section)"}: ${item.words} words: ${item.text}`, item.folded);
  if (median > reader.max_median_sentence_words) add("max_median_sentence_words", median, reader.max_median_sentence_words, `${median} words median`);
  for (const item of paragraphs) if (item.words > reader.max_paragraph_words) add("max_paragraph_words", item.words, reader.max_paragraph_words, `${item.folded ? "folded: true; " : ""}${item.section || "(no section)"}: ${item.words} words: ${item.text}`, item.folded);
  for (const item of forbidden) add("forbidden_prose", 1, 0, `${item.folded ? "folded: true; " : ""}${item.section || "(no section)"}: contains ${JSON.stringify(item.forbidden)}: ${item.sentence}`, item.folded);
  for (const item of banned) add("banned_phrase", 1, 0, `${item.folded ? "folded: true; " : ""}${item.section || "(no section)"}: banned phrase ${JSON.stringify(item.phrase)}: ${item.sentence}`, item.folded);
  if (duplicates.length > reader.max_duplicate_sentences) add("duplicate_sentences", duplicates.length, reader.max_duplicate_sentences, `${duplicates.length} duplicate sentence(s): ${duplicates.map((item) => item.sentence).join(" | ")}`);
  if (baselineEnabled && !baseline) add("baseline_missing", 1, 0, "no baseline report entry for this page");
  if (baseline && data.openWords > baseline.open_words) add("open_words_grew", data.openWords, baseline.open_words, `open words grew from ${baseline.open_words} to ${data.openWords}`);
  const orderedViolations = violations.map((item, index) => ({ ...item, index, excess: item.limit === 0 ? item.value : item.value / item.limit - 1 }))
    .sort((a, b) => b.excess - a.excess || a.code.localeCompare(b.code, "en") || a.index - b.index)
    .map(({ index, ...item }) => item);
  return {
    file: page.file,
    reader: page.reader,
    ...(baselineEnabled ? { baseline: baseline ? { status: "matched", open_words: baseline.open_words } : { status: "missing" } } : {}),
    open_words: data.openWords,
    folded_words: data.foldedWords,
    sections: data.sections,
    sentence_count: allSentences.length,
    open_sentence_count: allSentences.filter((item) => !item.folded).length,
    folded_sentence_count: allSentences.filter((item) => item.folded).length,
    median_sentence_words: median,
    max_sentence_words: longestSentence.words,
    longest_sentence: longestSentence,
    longest_paragraph: longestParagraph,
    reading_time_minutes: data.openWords / 238,
    forbidden_sentences: forbidden,
    banned_phrases: banned,
    duplicates,
    violations: orderedViolations
  };
}

function parseArgs(argv) {
  let budget = "./copy.budget.json";
  let baseline = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") json = true;
    else if (argv[i] === "--budget" && i + 1 < argv.length) budget = argv[++i];
    else if (argv[i] === "--baseline" && i + 1 < argv.length) baseline = argv[++i];
    else throw new Error("usage: node copy-check.mjs [--budget copy.budget.json] [--baseline prior-report.json] [--json]");
  }
  return { budget, baseline, json };
}
function validateBaseline(doc) {
  if (!doc || doc.version !== 1 || !Array.isArray(doc.pages)) throw new Error("invalid baseline report: expected version 1 and pages");
  const pages = new Map();
  for (const page of doc.pages) {
    if (!page || typeof page.file !== "string" || !Number.isFinite(page.open_words) || page.open_words < 0 || pages.has(page.file)) throw new Error("invalid baseline report page entry");
    pages.set(page.file, page);
  }
  return pages;
}
function main() {
  const args = parseArgs(process.argv.slice(2));
  const budgetPath = resolve(args.budget);
  const budget = JSON.parse(readFileSync(budgetPath, "utf8"));
  validateBudget(budget);
  const baseDir = dirname(budgetPath);
  const baselineDoc = args.baseline ? JSON.parse(readFileSync(resolve(args.baseline), "utf8")) : null;
  const baselinePages = baselineDoc ? validateBaseline(baselineDoc) : new Map();
  const baselineMissing = [];
  const pages = budget.pages.map((page) => {
    const baseline = baselinePages.get(page.file) || null;
    if (args.baseline && !baseline) baselineMissing.push(page.file);
    return pageReport(page, budget, baseDir, baseline, Boolean(args.baseline));
  });
  const report = {
    version: 1,
    budget: args.budget,
    ...(args.baseline ? { baseline: args.baseline, baseline_missing_pages: baselineMissing } : {}),
    pages,
    passed: pages.every((page) => page.violations.length === 0)
  };
  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    const lines = [];
    const allViolations = pages.flatMap((page) => page.violations.map((violation) => ({ file: page.file, ...violation })))
      .map((item, index) => ({ ...item, index, excess: item.limit === 0 ? item.value : item.value / item.limit - 1 }))
      .sort((a, b) => b.excess - a.excess || a.file.localeCompare(b.file, "en") || a.code.localeCompare(b.code, "en") || a.index - b.index);
    for (const page of pages) {
      const baselineNote = page.baseline?.status === "missing" ? ", baseline page missing" : "";
      lines.push(`${page.file}: open ${page.open_words}, folded ${page.folded_words}, reading ${page.reading_time_minutes.toFixed(2)} min${baselineNote}`);
    }
    const available = Math.max(0, MAX_TEXT_LINES - lines.length);
    const omitted = allViolations.length > available;
    const visibleCount = Math.max(0, available - (omitted ? 1 : 0));
    for (const item of allViolations.slice(0, visibleCount)) lines.push(`${item.file}: ${item.code}: ${item.detail}`);
    if (omitted) lines.push(`... additional violations omitted (showing ${visibleCount})`);
    process.stdout.write(lines.join("\n") + "\n");
  }
  return report.passed ? 0 : 1;
}
export { validateBudget };
// Skills are installed as symlinks into one store, so compare real paths: a symlinked run must still run main(),
// never exit 0 with no output.
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (invokedDirectly()) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`copy-check: ${error.message}\n`);
    process.exitCode = 2;
  }
}