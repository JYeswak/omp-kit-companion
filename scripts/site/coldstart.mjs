#!/usr/bin/env bun
// Objective half of the cold-start measurement: re-render each agent's content.json and compare
// bytes with the page they shipped. A difference means the page was hand-edited — the exact
// behaviour the process forbids — and no self-report can hide it.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { renderSite, Refusal } from './render.mjs';
import { runChecks, withBrowserTier } from './check.mjs';

const here = dirname(new URL(import.meta.url).pathname);
const root = process.argv[2] ? process.argv[2] : join(here, '../../var/agent-tmp/coldstart');

const rows = [];
for (const agent of readdirSync(root)) {
  const agentDir = join(root, agent);
  if (!statSync(agentDir).isDirectory()) continue;
  for (const brief of readdirSync(agentDir)) {
    const dir = join(agentDir, brief);
    if (!statSync(dir).isDirectory()) continue;
    const contentPath = join(dir, 'content.json');
    const outPath = join(dir, 'out.html');
    if (!existsSync(contentPath) || !existsSync(outPath)) { rows.push({ agent, brief, status: 'INCOMPLETE' }); continue; }
    const shipped = readFileSync(outPath, 'utf8');
    let fresh = null, refusal = null;
    try { fresh = renderSite(JSON.parse(readFileSync(contentPath, 'utf8'))); }
    catch (e) { refusal = e instanceof Refusal ? e.code : String(e && e.message ? e.message : e); }
    const handEdited = fresh === null ? null : fresh !== shipped;
    const res = await withBrowserTier(outPath, runChecks(shipped));
    rows.push({ agent, brief, handEdited, check: `${res.passed}/${res.total}`, ok: res.ok, refusal,
      failed: res.failed.map((f) => f.code) });
  }
}

const complete = rows.filter((r) => r.status !== 'INCOMPLETE');
const summary = {
  sites: complete.length,
  incomplete: rows.length - complete.length,
  hand_edited: complete.filter((r) => r.handEdited === true).length,
  check_green: complete.filter((r) => r.ok).length,
  first_pass_no_hand_edit: complete.filter((r) => r.ok && r.handEdited === false).length,
  refusals: complete.reduce((n, r) => n + (r.refusal ? 1 : 0), 0),
};
console.log(JSON.stringify({ summary, rows }, null, 1));
process.exit(summary.sites > 0 && summary.check_green === summary.sites && summary.hand_edited === 0 ? 0 : 1);
