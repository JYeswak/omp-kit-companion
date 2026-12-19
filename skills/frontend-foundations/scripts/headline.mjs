// Port of the shipped site headline checker (HEADLINECHECK1): a published
// headline is a claim the body pays off, so the frontend gate fails a build
// whose <h1> is a caption or a question.
//
// Rules (exact predicates from check_headline.py):
//   1. Exactly one <h1>.
//   2. Not a question: no "?" and no leading interrogative word.
//   3. Contains a finite verb of consequence.
//   4. 12 to 110 characters.
//   5. Names no device, browser or vendor.
//   6. At least two clauses or a colon (punctuation or "and").
//
// Pure string work only; the gate passes each built HTML file through it while
// hashing the build, so the finding is bound to the exact served bytes.

const INTERROGATIVE = /^(?:what|why|how|who|whom|when|where|which|is|are|was|were|do|does|did|can|could|should|would|will|shall|may|might)\b/i;
// Only unambiguous finite forms: "build", "work", "check" and "cost" are nouns too.
const VERB = /\b(?:got|became|becomes|means|meant|took|takes|makes|made|turned|turns|changed|shipped|checked|proved|earned|failed|held|kept|moved|bought|learned|built|wrote|written)\b/gi;
const WEAK_ONLY = /^(?:looked|seemed|felt|said|thought|built|made)$/i;
const DEVICE = /\b(?:ipad|iphone|ipod|macbook|laptop|desktop|chrome|safari|firefox|figma|notion|slack|vercel|netlify|github|google|apple)\b/i;
const TAGS = /<[^>]+>/g;
const TURN = /[.:;,—]|\band\b/;
const ENTITY = /&(?:#(\d+)|#x([0-9a-f]+)|([a-z][a-z0-9]+));/gi;
const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0",
  mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  copy: "©", reg: "®", trade: "™",
};

function decodeEntities(text) {
  return text.replace(ENTITY, (whole, dec, hex, name) => {
    if (dec !== undefined) {
      const cp = Number(dec);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    if (hex !== undefined) {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}

function textOf(raw) {
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/gi;
  const matches = [];
  let match;
  while ((match = h1.exec(raw)) !== null) matches.push(match[1]);
  if (matches.length !== 1) {
    return { error: `${matches.length} <h1> elements, need exactly 1` };
  }
  return { text: decodeEntities(matches[0].replace(TAGS, "")).trim() };
}

export function headlineReasons(text) {
  const reasons = [];
  if (text.includes("?") || INTERROGATIVE.test(text)) {
    reasons.push("is a question; state the claim the page proves");
  }
  const device = text.match(DEVICE);
  if (device) {
    reasons.push(`names a device or vendor (${device[0]}); a prop is not a reader's stake`);
  }
  const verbs = (text.match(VERB) || []).filter((verb) => !WEAK_ONLY.test(verb));
  if (verbs.length === 0) {
    reasons.push("has no verb of consequence; a caption is not a headline");
  }
  const length = [...text].length;
  if (length < 12 || length > 110) {
    reasons.push(`length ${length} outside 12..110`);
  }
  if (!TURN.test(text)) {
    reasons.push("is a single phrase; a headline needs a turn (two clauses or a colon)");
  }
  return reasons;
}

export function headlineProblemsForHtml(raw, label) {
  const extracted = textOf(raw);
  if (extracted.error) {
    return [`headline: FAIL ${label}: ${extracted.error}`];
  }
  const reasons = headlineReasons(extracted.text);
  if (reasons.length === 0) return [];
  return [
    `headline: FAIL ${label}: '${extracted.text}'`,
    ...reasons.map((reason) => `headline:   - ${reason}`),
  ];
}
