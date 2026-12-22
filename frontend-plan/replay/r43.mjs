#!/usr/bin/env node
// r43.mjs — shared-session and mutation replay probe for the
// r43-session-binding bead. Builds the shared-session probe store in memory,
// runs digest and page lookups through a review module, and prints one
// verdict line. Fails (exit 1, "1 fail" prefix) on a defective fixture or an
// unrefused lookup; passes (exit 0, "1 pass" prefix) on the fixed behavior.
import fs from "node:fs";
import { runSync } from "../../src/kitlib/run.ts";

const FULL_DIGEST = "b02de6ffb916aece94b35f7168cc75852e4a5cf0e96f4f67ff61054a4c2df5c7";
const SHORT_DIGEST = "b02de6ffb916";
const PAGE = "frontend-plan/fixtures/r43-session-page.html";
const MUTATION_DIR = "frontend-plan/fixtures/r43-session-mutation";

function usage() {
  console.error("usage: bun frontend-plan/replay/r43.mjs [--m shared|mutation-digest|mutation-page|mixed] [--review <path>] [--mod <VAR>] [--store <dir>]");
  process.exit(2);
}

const args = process.argv.slice(2);
let mode = "shared";
let review = "scripts/site/review.mjs";
let store = "var/agent-tmp/r43-shared";
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--m") mode = args[++i] ?? mode;
  else if (a === "--review") review = args[++i] ?? review;
  else if (a === "--mod") {
    const v = process.env[args[++i] ?? ""];
    if (!v) { console.log("1 fail: " + (mode === "shared" ? "shared reviewer session" : mode === "mixed" ? "mixed digest" : mode === "mutation-digest" ? "digest mutation" : "page mutation") + " missing review module env"); process.exit(1); }
    review = v;
  } else if (a === "--store") store = args[++i] ?? store;
  else usage();
}
if (!["shared", "mutation-digest", "mutation-page", "mixed"].includes(mode)) usage();

const dec = new TextDecoder();
function runLookup(lookupArgs) {
  const r = runSync(["bun", review, "show", ...lookupArgs], { deadline_s: 120 });
  return { rc: r.rc ?? 1, out: dec.decode(r.stdout) + dec.decode(r.stderr) };
}

if (mode === "mixed") {
  // Same twelve-hex prefix, two full digests, three clean sessions: the only
  // refusal reason is the ambiguity, so the guard fires before any counting.
  const ALT_DIGEST = FULL_DIGEST.slice(0, -1) + (FULL_DIGEST.endsWith("7") ? "8" : "7");
  const mixedStore = "var/agent-tmp/r43-mixed";
  fs.mkdirSync(mixedStore, { recursive: true });
  const reviewEntry = (id, session, digest) => ({
    reviewer_id: id, reviewer_session: session, date: "2026-12-21T00:00:00Z",
    page_sha256: digest, cues: ["mixed-digest probe"], verdict: "pass",
  });
  const receipts = [
    { type: "render", author_session: "sess-author-1", date: "2026-12-21T00:00:00Z", page_sha256: FULL_DIGEST },
    reviewEntry("fable-1", "sess-fable-1", FULL_DIGEST),
    reviewEntry("astra-1", "sess-astra-1", FULL_DIGEST),
    reviewEntry("joshua-1", "sess-joshua-1", ALT_DIGEST),
  ];
  fs.writeFileSync(mixedStore + "/receipts.json", JSON.stringify(receipts));
  const r = runLookup(["--digest", SHORT_DIGEST, "--level", "1", "--dir", mixedStore]);
  const ok = r.rc === 1 && r.out.indexOf("R43_AMBIGUOUS_DIGEST") >= 0;
  console.log(ok ? "1 pass: mixed digest refused rc=1" : "1 fail: mixed digest unrefused rc=" + r.rc);
  process.exit(ok ? 0 : 1);
}

if (mode === "shared") {
  fs.mkdirSync(store, { recursive: true });
  const reviewEntry = (id, session) => ({
    reviewer_id: id, reviewer_session: session, date: "2026-12-21T00:00:00Z",
    page_sha256: FULL_DIGEST, cues: ["shared-session probe"], verdict: "pass",
  });
  const receipts = [
    { type: "render", author_session: "sess-author-1", date: "2026-12-21T00:00:00Z", page_sha256: FULL_DIGEST },
    reviewEntry("fable-1", "sess-fable-1"),
    reviewEntry("astra-1", "sess-astra-1"),
    reviewEntry("joshua-1", "sess-fable-1"),
  ];
  fs.writeFileSync(store + "/receipts.json", JSON.stringify(receipts));
  const d = runLookup(["--digest", SHORT_DIGEST, "--level", "1", "--dir", store]);
  const p = runLookup(["--page", PAGE, "--level", "1", "--dir", store]);
  const dok = d.rc === 1 && d.out.indexOf("R43_SAME_SESSION") >= 0;
  const pok = p.rc === 1 && p.out.indexOf("R43_SAME_SESSION") >= 0;
  const ok = dok && pok;
  console.log((ok ? "1 pass: " : "1 fail: ") + "shared reviewer session digest=" + d.rc + " page=" + p.rc);
  process.exit(ok ? 0 : 1);
}

const lookupArgs = mode === "mutation-digest"
  ? ["--digest", SHORT_DIGEST, "--level", "1", "--dir", MUTATION_DIR]
  : ["--page", PAGE, "--level", "1", "--dir", MUTATION_DIR];
const label = mode === "mutation-digest" ? "digest mutation" : "page mutation";
const r = runLookup(lookupArgs);
if (r.out.indexOf("R43_SAME_SESSION") >= 0) {
  console.log("1 pass: " + label + " refused with R43_SAME_SESSION");
} else if (r.rc === 0) {
  console.log("1 fail: " + label + " unrefused: " + r.out.trim());
  process.exit(1);
} else {
  console.log("1 fail: " + label + " refused without named code: " + r.out.trim());
  process.exit(1);
}
