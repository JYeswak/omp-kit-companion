// Playwright driver for the total extractor. Same EXTRACT_SRC the browser harness runs, so a
// worker and this Mac produce the same shape; the coverage assertions travel with the data.
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { EXTRACT_SRC } from './extract.mjs';

const [url, out] = process.argv.slice(2);
if (!url || !out) { console.error('usage: extract.run.mjs <url> <out.json>'); process.exit(2); }

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1365, height: 768 } });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('h1', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const data = await page.evaluate(EXTRACT_SRC);
  writeFileSync(out, JSON.stringify(data, null, 1));
  console.log(JSON.stringify({
    ok: true, url: data.url, elements: data.coverage.elements_total, recorded: data.coverage.elements_recorded,
    rules: data.coverage.rules_walked, inaccessible_sheets: data.coverage.inaccessible_sheets.length,
    checks: data.coverage.checks, out,
  }));
} finally {
  await browser.close();
}
