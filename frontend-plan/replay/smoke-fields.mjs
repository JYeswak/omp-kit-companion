#!/usr/bin/env node
// smoke-fields.mjs — eight-field predicate for the smoke receipt. With a file
// argument it checks that file; with --env VAR it checks $VAR (set by
// plant-parent.sh to the parent's copy). Passes (exit 0) only when all eight
// executed fields pin; fails (exit 1, "1 fail" prefix) otherwise.
import fs from "node:fs";

const args = process.argv.slice(2);
let p = "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--env") {
    const v = process.env[args[++i] ?? ""];
    if (!v) { console.log("1 fail: smoke receipt missing env path"); process.exit(1); }
    p = v;
  } else if (!p) {
    p = args[i] ?? "";
  } else {
    console.error("usage: node frontend-plan/replay/smoke-fields.mjs [--env VAR] [path]");
    process.exit(2);
  }
}
if (!p) {
  console.error("usage: node frontend-plan/replay/smoke-fields.mjs [--env VAR] [path]");
  process.exit(2);
}
try {
  const a = JSON.parse(fs.readFileSync(p, "utf8"));
  const ok = a.render_exit === 0 && a.refusal_exit === 3 && a.refusal_code === "R22_SECTION_NO_ARTIFACT"
    && a.checker_passed === 33 && a.checker_total === 33 && a.render_bytes === 20033
    && a.spec === "v1" && a.pinned_by === "render-smoke";
  if (ok) {
    console.log("1 pass: smoke receipt pins all fields");
  } else {
    console.log("1 fail: smoke receipt field mismatch: " + JSON.stringify(a));
    process.exit(1);
  }
} catch (e) {
  console.log("1 fail: smoke receipt unreadable at parent: " + e.message);
  process.exit(1);
}
