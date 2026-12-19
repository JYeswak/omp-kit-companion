#!/usr/bin/env bun
// The five numbers the tick reports, computed from artifacts rather than from any agent's
// self-report. Each site directory holds content.json and the out.html the agent shipped;
// the page is re-rendered here and byte-compared, so a hand edit cannot hide.
//
//   decisions_open            renderer refusals that required a human design choice (always 0:
//                             the renderer either fills the slot or refuses the content)
//   hand_fixes_per_site       pages whose bytes differ from a fresh render under the CURRENT
//                             generator; a page rendered by an older generator also differs, so a
//                             non-zero number is a prompt to regenerate and re-measure, not proof
//                             that a human edited the file
//   first_pass_yield          pages green on the static rule set, no repair cycle. A rule the
//                             browser tier could not measure is reported as unverified, never as a
//                             failure: counting "playwright is absent here" as a failed page made a
//                             clean cohort read 0% and hid the coverage gap inside the yield.
//   time_to_first_green       from the agent's report.json when present, else null
//   decision_findings_per_site from review.json when present (non-author read), else null
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { renderSite, Refusal } from './render.mjs';
import { runChecks, withBrowserTier } from './check.mjs';

const here = dirname(new URL(import.meta.url).pathname);
const root = process.argv[2] ? process.argv[2] : join(here, '../../var/agent-tmp/coldstart');

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

const rows = [];
for (const group of readdirSync(root)) {
  const groupDir = join(root, group);
  if (!statSync(groupDir).isDirectory()) continue;
  for (const brief of readdirSync(groupDir)) {
    const dir = join(groupDir, brief);
    if (!statSync(dir).isDirectory()) continue;
    const contentPath = join(dir, 'content.json');
    const outPath = join(dir, 'out.html');
    if (!existsSync(contentPath) || !existsSync(outPath)) { rows.push({ group, brief, status: 'INCOMPLETE' }); continue; }
    const shipped = readFileSync(outPath, 'utf8');
    let fresh = null, refusal = null;
    try { fresh = renderSite(JSON.parse(readFileSync(contentPath, 'utf8'))); }
    catch (e) { refusal = e instanceof Refusal ? e.code : String(e && e.message ? e.message : e); }
    const res = await withBrowserTier(outPath, runChecks(shipped));
    const report = readJson(join(dir, 'report.json')) ?? {};
    const review = readJson(join(dir, 'review.json')) ?? {};
    rows.push({
      group, brief,
      hand_edited: fresh === null ? null : fresh !== shipped,
      check: `${res.passed}/${res.total}`,
      // A static rule that failed is a failed page; a rule the browser tier could not measure is
      // coverage, counted separately, so the yield never mixes "not measured" with "failed".
      green: res.failed.every((f) => f.unverified === true),
      unverified: res.failed.filter((f) => f.unverified === true).length,
      refusal,
      minutes: typeof report.minutes === 'number' ? report.minutes : null,
      // A time is only a measurement when the harness clock produced it. An agent's own "10" is an
      // estimate; it is reported separately and never feeds the aggregate (objective: no estimates in
      // place of observations).
      time_measured: report.source === 'harness' || report.source === 'measured',
      decision_findings: typeof review.decision_findings === 'number' ? review.decision_findings : null,
    });
  }
}

const done = rows.filter((r) => r.status !== 'INCOMPLETE');
const measuredTime = done.filter((r) => r.minutes !== null && r.time_measured === true);
const selfReportedTime = done.filter((r) => r.minutes !== null && r.time_measured !== true);
const withReview = done.filter((r) => r.decision_findings !== null);
const metrics = {
  sites: done.length,
  browser_unverified_sites: done.filter((r) => r.unverified > 0).length,
  decisions_open: done.filter((r) => r.refusal && !r.green).length,
  hand_fixes_per_site: done.length ? done.filter((r) => r.hand_edited === true).length / done.length : null,
  first_pass_yield: done.length ? done.filter((r) => r.green && r.hand_edited === false).length / done.length : null,
  time_to_first_green_minutes: measuredTime.length ? Math.max(...measuredTime.map((r) => r.minutes)) : null,
  decision_findings_per_site: withReview.length ? withReview.reduce((n, r) => n + r.decision_findings, 0) / withReview.length : null,
};
const timeCoverage = {
  measured_sites: measuredTime.length,
  self_reported_sites: selfReportedTime.length,
  self_reported_values: selfReportedTime.map((r) => ({ group: r.group, brief: r.brief, minutes: r.minutes })),
};
// Every target is a count or a rate; the browser coverage is reported beside them, never as a pass.
const targets = {
  decisions_open: 0, hand_fixes_per_site: 0, browser_unverified_sites: 0, first_pass_yield: 0.9, time_to_first_green_minutes: 10, decision_findings_per_site: 0,
};
const unmeasured = Object.entries(metrics).filter(([, v]) => v === null).map(([k]) => k);
const verdict = unmeasured.length === 0 && Object.entries(targets).every(([k, t]) => {
  const v = metrics[k];
  return k === 'first_pass_yield' ? v >= t : k === 'time_to_first_green_minutes' ? v < t : v === t;
});
const summaryPath = process.argv.indexOf('--summary') >= 0 ? process.argv[process.argv.indexOf('--summary') + 1] : null;
const report = { ok: verdict, metrics, targets, unmeasured, time_coverage: timeCoverage };
if (summaryPath) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(summaryPath, JSON.stringify({ ...report, ts: new Date().toISOString() }, null, 1));
  report.summary = summaryPath;
}
console.log(JSON.stringify({ ...report, rows }, null, 1));
process.exit(verdict ? 0 : 1);
