// Tier B: the four rules that need a real browser. One probe function, serialized into the
// page, so the measurement is identical whether it runs under Playwright on a worker or under
// any other driver. Playwright is imported lazily: without it the rules report UNVERIFIED,
// never PASS.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const CASES = [
  { name: "desk-1440", width: 1440, height: 900, root: "16px" },
  { name: "tab-768", width: 768, height: 900, root: "16px" },
  { name: "phone-390", width: 390, height: 844, root: "16px" },
  { name: "phone-390-200", width: 390, height: 844, root: "32px" },
  { name: "phone-320-200", width: 320, height: 700, root: "32px" },
];

// Runs in the page. Returns raw measurements only; the rules are decided in Node.
export function tierbProbe(input) {
  const { root } = input;
  document.documentElement.style.fontSize = root;
  const cw = document.documentElement.clientWidth;
  const sw = document.documentElement.scrollWidth;
  const cta = document.querySelector(".cta.is-primary");
  const ctaTop = cta ? Math.round(cta.getBoundingClientRect().top) : null;
  const faces = {};
  for (const el of document.querySelectorAll("body *")) {
    if (!el.textContent || !el.textContent.trim()) continue;
    const primary = getComputedStyle(el).fontFamily.split(",")[0].replace(/["']/g, "").trim();
    faces[primary] = (faces[primary] || 0) + 1;
  }
  const controls = [...document.querySelectorAll("button, select, input, textarea, a.cta")].map((el) => ({
    el: el.tagName.toLowerCase(),
    face: getComputedStyle(el).fontFamily.split(",")[0].replace(/["']/g, "").trim(),
  }));
  const overflowing = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.right > cw + 1) overflowing.push({ el: el.tagName.toLowerCase() + "." + String(el.className).slice(0, 24), right: Math.round(r.right) });
  }
  const footer = document.querySelector("footer");
  const footerBottom = footer ? Math.round(footer.getBoundingClientRect().bottom + scrollY) : null;
  const scrollH = document.documentElement.scrollHeight;
  return { cw, sw, ctaTop, faces, controls, overflowing: overflowing.slice(0, 8), anims: document.getAnimations().length, vh: innerHeight, footerBottom, scrollH };
}

export function judgeTierB(samples, declaredFaces) {
  const results = [];
  const byCase = (name) => samples.find((s) => s.name === name);

  const overflowBad = samples.filter((s) => s.m.sw > s.m.cw).map((s) => `${s.name} ${s.m.sw}>${s.m.cw}`);
  results.push({ code: "R12_OVERFLOW_AT_200", ok: overflowBad.length === 0, detail: overflowBad });

  const undeclared = new Set();
  for (const s of samples) {
    for (const [face, n] of Object.entries(s.m.faces)) if (!declaredFaces.includes(face)) undeclared.add(`${face}×${n}`);
    for (const c of s.m.controls) if (!declaredFaces.includes(c.face)) undeclared.add(`${c.el}:${c.face}`);
  }
  results.push({ code: "R13_CONTROL_OVERRIDES_TYPE", ok: undeclared.size === 0, detail: [...undeclared] });

  const desk = byCase("desk-1440");
  results.push({ code: "R14_FOLD_UNMEASURED", ok: !!desk && desk.m.ctaTop !== null && desk.m.ctaTop < desk.m.vh,
    detail: desk ? `primary CTA at y ${desk.m.ctaTop} of ${desk.m.vh}` : "no desktop sample" });

  const dead = samples.filter((s) => s.m.footerBottom !== null && s.m.scrollH - s.m.footerBottom > 8).map((s) => `${s.name} scroll ${s.m.scrollH} vs footer ${s.m.footerBottom}`);
  results.push({ code: "R30_DEAD_SCROLL", ok: dead.length === 0, detail: dead });

  const reduced = samples.every((s) => s.reduced ? s.reduced.anims === 0 && s.reduced.rulePresent : false);
  results.push({ code: "R17_NO_REDUCED_MOTION", ok: reduced,
    detail: samples.map((s) => `${s.name}: anims=${s.reduced ? s.reduced.anims : "?"} rule=${s.reduced ? s.reduced.rulePresent : "?"}`) });
  return results;
}

/** Runs the probe under Playwright. Throws a named error when Playwright is absent. */
export async function measureTierB(file, declaredFaces) {
  let chromium;
  try { ({ chromium } = await import("playwright")); }
  catch { throw new Error("PLAYWRIGHT_ABSENT"); }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(resolve(file)).href);
    const samples = [];
    for (const c of CASES) {
      await page.setViewportSize({ width: c.width, height: c.height });
      const m = await page.evaluate(tierbProbe, { root: c.root });
      const rulePresent = await page.evaluate(() => {
        for (const sheet of document.styleSheets) {
          let rules = [];
          try { rules = [...sheet.cssRules]; } catch { continue; }
          for (const r of rules) if (r.media && r.conditionText.includes("reduced-motion") && /animation-name\s*:\s*none/.test(r.cssText)) return true;
        }
        return false;
      });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const anims = await page.evaluate(() => document.getAnimations().length);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      samples.push({ name: c.name, m, reduced: { anims, rulePresent } });
    }
    return judgeTierB(samples, declaredFaces);
  } finally {
    await browser.close();
  }
}
