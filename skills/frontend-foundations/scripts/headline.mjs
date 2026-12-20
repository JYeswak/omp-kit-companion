// headline.mjs — HEADLINECHECK1 (ompkit-headlinecheck1-x0f32).
// Ports the shipped Beyond the Prompt checker (check_headline.py):
// a published headline is a claim the body pays off, enforced by a check
// that fails a build shipping a caption or a question. Predicate words and
// order match the Python source; the gate calls checkHeadlines() once per
// checkFrontend run and prefixes every finding with the page.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { HTML5_ENTITIES, INVALID_CHARREFS } from "./html5entities.mjs";

const TAGS_SOURCE = "<[^>]+>";
const INTERROGATIVE_SOURCE =
  "^(what|why|how|who|whom|when|where|which|is|are|was|were|do|does|did|can|could|" +
  "should|would|will|shall|may|might)\\b";
const VERB_SOURCE =
  "\\b(got|became|becomes|means|meant|took|takes|makes|made|turned|turns|changed|shipped|" +
  "checked|proved|earned|failed|held|kept|moved|bought|learned|built|wrote|written)\\b";
// "said" is allowed only inside a clause that also carries a stronger verb; a
// headline whose only verb is "said" is reported (see the anecdote below).
const WEAK_ONLY_SOURCE = "^(looked|seemed|felt|said|thought|built|made)$";
const DEVICE_SOURCE =
  "\\b(ipad|iphone|ipod|macbook|laptop|desktop|chrome|safari|firefox|figma|notion|slack|" +
  "vercel|netlify|github|google|apple)\\b";

// Mirrors CPython html.unescape exactly (tables in ./html5entities.mjs):
// numeric charrefs with or without `;`, `&#[xX]` hex, the full HTML5 named
// table, longest-prefix legacy forms without `;` (`&ampx` -> `&x`), and the
// numeric exception table (`&#0;` -> U+FFFD). No decoded reference may leak a
// `;` into the turn test below.
function unescapeEntities(s) {
  return s.replace(/&(?:#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/g, (m) => {
    const body = m.slice(1);
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const digits = body.slice(hex ? 2 : 1).replace(/;$/, "");
      const num = hex ? Number.parseInt(digits, 16) : Number.parseInt(digits, 10);
      if (!Number.isSafeInteger(num)) return m;
      if (INVALID_CHARREFS.has(num)) return INVALID_CHARREFS.get(num);
      if (num > 0 && num < 0x110000 && (num < 0xd800 || num > 0xdfff)) {
        return String.fromCodePoint(num);
      }
      return "�";
    }
    if (body.endsWith(";") && HTML5_ENTITIES.has(body)) return HTML5_ENTITIES.get(body);
    const name = body.endsWith(";") ? body.slice(0, -1) : body;
    for (let i = name.length; i > 0; i--) {
      const key = name.slice(0, i);
      if (!key.endsWith(";") && HTML5_ENTITIES.has(key)) {
        return HTML5_ENTITIES.get(key) + name.slice(i) + (body.endsWith(";") ? ";" : "");
      }
    }
    return m;
  });
}

// Exactly one <h1>: tags stripped, entities unescaped, trimmed. Two or zero
// is a refusal naming the count (mirrors text_of raising SystemExit).
export function headlineOf(html) {
  // Fold only the tag's ASCII spelling; Unicode lowercasing can shift offsets.
  const scan = html.replace(/H1/g, "h1");
  let count = 0;
  let firstStart = 0;
  let firstEnd = 0;
  for (let offset = 0; ;) {
    const open = scan.indexOf("<h1", offset);
    if (open === -1) break;
    const openEnd = scan.indexOf(">", open + 3);
    if (openEnd === -1) break;
    const close = scan.indexOf("</h1>", openEnd + 1);
    if (close === -1) break; // No later opener can have a closer either.

    if (++count === 1) {
      firstStart = openEnd + 1;
      firstEnd = close;
    }
    offset = close + 5;
  }
  if (count !== 1) {
    throw new Error(count + " <h1> elements, need exactly 1");
  }
  return unescapeEntities(html.slice(firstStart, firstEnd).replace(new RegExp(TAGS_SOURCE, "g"), "")).trim();
}

// Same reasons, in the same order and with the same predicate words, as
// check_headline.py: question, device or vendor, verb of consequence,
// length 12..110, single phrase.
export function checkHeadline(text) {
  const why = [];
  if (text.includes("?") || new RegExp(INTERROGATIVE_SOURCE, "i").test(text)) {
    why.push("is a question; state the claim the page proves");
  }
  const dev = text.match(new RegExp(DEVICE_SOURCE, "i"));
  if (dev) {
    why.push("names a device or vendor (" + dev[0] + "); a prop is not a reader's stake");
  }
  // Only unambiguous finite forms: "build", "work" and "check" are nouns too,
  // and a noun matching the verb list would let a caption pass.
  const verbs = (text.match(new RegExp(VERB_SOURCE, "gi")) ?? []).filter(
    (v) => !new RegExp(WEAK_ONLY_SOURCE, "i").test(v)
  );
  if (verbs.length === 0) {
    why.push("has no verb of consequence; a caption is not a headline");
  }
  // Code points, like Python len(): an astral character is one, not two.
  const n = [...text].length;
  if (!(n >= 12 && n <= 110)) {
    why.push("length " + n + " outside 12..110");
  }
  if (!new RegExp("[.:;,—]|\\band\\b").test(text)) {
    why.push("is a single phrase; a headline needs a turn (two clauses or a colon)");
  }
  return why;
}

function listHtmlPages(buildAbs) {
  const pages = [];
  const walk = (dirAbs) => {
    for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
      const full = join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".html")) {
        pages.push(relative(buildAbs, full).split("\\").join("/"));
      }
    }
  };
  walk(buildAbs);
  pages.sort();
  return pages;
}

// One more check for checkFrontend: every .html page in the served build
// directory carries a headline that passes checkHeadline. A page is exempt
// only by a reasoned entry under headline.exempt in the decisions file:
// { "page": "<path>", "reason": "<why>" }. An exempt entry without a reason
// is itself a problem.
export function checkHeadlines(buildAbs, doc) {
  const problems = [];
  const rawExempt = doc && typeof doc === "object" && !Array.isArray(doc) ? doc.headline : undefined;
  const rawList = rawExempt && typeof rawExempt === "object" && !Array.isArray(rawExempt)
    ? rawExempt.exempt
    : undefined;
  const exempt = new Map();
  if (rawList !== undefined) {
    if (!Array.isArray(rawList)) {
      problems.push("headline: exempt must be a list of { page, reason }");
    } else {
      rawList.forEach((entry, index) => {
        const page = entry && typeof entry.page === "string" ? entry.page : "";
        const reason = entry && typeof entry.reason === "string" ? entry.reason.trim() : "";
        if (!page || !reason) {
          problems.push(
            "headline: " + (page || "exempt[" + index + "]") +
              ": exempt without a reason (an exemption names the page and the reason)"
          );
        } else {
          exempt.set(page, reason);
        }
      });
    }
  }
  let pages;
  try {
    pages = listHtmlPages(buildAbs);
  } catch (error) {
    problems.push("headline: cannot list build pages (" + String((error && error.message) || error) + ")");
    return problems;
  }
  for (const page of pages) {
    if (exempt.has(page)) continue;
    let text;
    try {
      text = headlineOf(readFileSync(join(buildAbs, page), "utf8"));
    } catch (error) {
      problems.push("headline: " + page + ": " + String((error && error.message) || error));
      continue;
    }
    for (const reason of checkHeadline(text)) {
      problems.push("headline: " + page + ": " + reason);
    }
  }
  return problems;
}
