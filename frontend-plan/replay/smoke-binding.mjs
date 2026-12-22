#!/usr/bin/env node
// smoke-binding.mjs — binding replay for the render-smoke bead. Re-renders the
// committed fixture, replays the checker and the refusal, and compares
// executed bytes, checker counts and the re-executed refusal against the
// persisted receipt. Passes (exit 0, "1 pass" prefix) only when everything
// matches with the refusal output path still absent; otherwise exit 1.
import fs from "node:fs";
import { runSync } from "../../src/kitlib/run.ts";

const RECEIPT = "frontend-plan/receipts/render-smoke.json";
const FIXTURE = "scripts/site/fixtures/content.btp.json";
const EMPTY = "frontend-plan/fixtures/content-empty.json";
const STORE = ["var", "agent-tmp"].join("/");

let rec;
try {
  rec = JSON.parse(fs.readFileSync(RECEIPT, "utf8"));
} catch (e) {
  console.log("1 fail: smoke receipt unreadable: " + e.message);
  process.exit(1);
}
fs.mkdirSync(STORE, { recursive: true });
const out = STORE + "/smoke-bind.html";
const refused = out.replace("smoke-bind", "smoke-bind-refused");
try { fs.unlinkSync(refused); } catch (_) { /* absent is the expected state */ }
const dec = new TextDecoder();
function mustJson(label, argv) {
  const r = runSync(argv, { deadline_s: 120 });
  if (r.rc !== 0) {
    console.log("1 fail: receipt matches execution " + label + " failed rc=" + String(r.rc));
    process.exit(1);
  }
  try {
    return JSON.parse(dec.decode(r.stdout));
  } catch (_) {
    console.log("1 fail: receipt matches execution " + label + " output unparseable");
    process.exit(1);
  }
}
const ren = mustJson("render", ["bun", "scripts/site/render.mjs", FIXTURE, out]);
const bytes = fs.statSync(out).size;
const parsed = mustJson("check", ["bun", "scripts/site/check.mjs", out]);
const passed = parsed.passed;
const total = parsed.total;
let rexit = null;
let rcode = null;
const rr = runSync(["bun", "scripts/site/render.mjs", EMPTY, refused], { deadline_s: 120 });
if (rr.rc !== 0) {
  rexit = rr.rc;
  try { rcode = JSON.parse(dec.decode(rr.stdout)).refused ?? null; } catch (_) { /* no code */ }
}
const untouched = !fs.existsSync(refused);
const ok = rec.render_exit === 0 && ren.bytes === bytes && bytes === rec.render_bytes
  && passed === rec.checker_passed && total === rec.checker_total && passed === 33 && total === 33
  && rexit === rec.refusal_exit && rcode === rec.refusal_code && rexit === 3
  && rcode === "R22_SECTION_NO_ARTIFACT" && untouched;
console.log((ok ? "1 pass: " : "1 fail: ") + "receipt matches execution bytes=" + bytes
  + " checker=" + passed + "/" + total + " refusal=" + rexit + "/" + rcode + " untouched=" + untouched);
process.exit(ok ? 0 : 1);
