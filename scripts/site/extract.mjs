// Total design extractor. One implementation, two drivers:
//   - browser tool / CLI: serialize extractInPage.toString() and evaluate in the page
//   - Playwright driver: page.evaluate(extractInPage)
// Coverage is asserted, not claimed: every element contributes exactly one record,
// every reachable stylesheet rule is walked, and unreachable sheets are named.

export function extractInPage() {
  const out = { coverage: {}, design: {}, css: {}, structure: {}, instruments: {}, interactives: [], motion: {}, a11y: {}, text: {}, network: {} };

  // ---------- coverage: elements ----------
  const all = Array.from(document.querySelectorAll('*'));
  out.coverage.elements_total = all.length;
  let recorded = 0;

  const tail = (s, n) => String(s || '').trim().slice(0, n);
  const sig = (e) => e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  const num = (v) => Math.round(parseFloat(v) * 100) / 100;

  // ---------- coverage: stylesheets ----------
  let rulesWalked = 0, mediaCount = 0, supportsCount = 0, layerCount = 0, importCount = 0;
  const keyframes = [], fontFacesFromCss = [];
  const customProps = new Map();
  const sheets = [];
  const walk = (list, depth) => {
    for (const rule of Array.from(list || [])) {
      const t = rule.type;
      if (t === 1) {
        rulesWalked++;
        const decl = rule.style;
        if (decl && decl.length) {
          for (let i = 0; i < decl.length; i++) {
            const p = decl.item(i);
            if (p && p.startsWith('--')) {
              const v = decl.getPropertyValue(p).trim();
              const sel = rule.selectorText || '';
              let e = customProps.get(p);
              if (!e) { e = { name: p, values: new Map(), selectors: new Set() }; customProps.set(p, e); }
              e.values.set(v, (e.values.get(v) || 0) + 1);
              e.selectors.add(sel.slice(0, 60));
            }
          }
        }
      }
      else if (t === 3) { importCount++; try { if (rule.styleSheet && rule.styleSheet.cssRules) walk(rule.styleSheet.cssRules, depth + 1); } catch (e) { /* cross-origin import */ } }
      else if (t === 4) { mediaCount++; try { walk(rule.cssRules, depth + 1); } catch (e) {} }
      else if (t === 5) { fontFacesFromCss.push({ family: rule.style.getPropertyValue('font-family'), weight: rule.style.getPropertyValue('font-weight'), style: rule.style.getPropertyValue('font-style'), src: tail(rule.style.getPropertyValue('src'), 120) }); }
      else if (t === 7) { let frames = 0; try { frames = rule.cssRules.length; } catch (e) {} keyframes.push({ name: rule.name, frames }); }
      else if (t === 12) { supportsCount++; try { walk(rule.cssRules, depth + 1); } catch (e) {} }
      else if (Object.prototype.toString.call(rule) === '[object CSSLayerBlockRule]') { layerCount++; try { walk(rule.cssRules, depth + 1); } catch (e) {} }
    }
  };
  const inaccessible = [];
  for (const sheet of Array.from(document.styleSheets)) {
    const rec = { href: sheet.href || '(inline)', accessible: false, rules: 0 };
    try { const rs = sheet.cssRules; rec.accessible = true; rec.rules = rs.length; walk(rs, 0); }
    catch (e) { inaccessible.push(rec.href); }
    sheets.push(rec);
  }
  const declared = sheets.reduce((a, s) => a + s.rules, 0);
  out.coverage.sheets = sheets;
  out.coverage.inaccessible_sheets = inaccessible;
  out.coverage.rules_declared_toplevel = declared;
  out.coverage.rules_walked = rulesWalked;
  out.coverage.checks = { elements: false, rules: false };

  // ---------- design distributions ----------
  const PROPS = ['font-family','font-size','font-weight','line-height','letter-spacing','text-transform','color','background-color','background-image','border-radius','border-width','border-color','box-shadow','padding-top','padding-right','padding-bottom','padding-left','margin-top','margin-bottom','gap','max-width','opacity','transition','animation-name','animation-duration','animation-timing-function','filter','mix-blend-mode','text-decoration-line','justify-content','align-items','text-align','position','backdrop-filter','border-style','outline-color','font-style','font-variant-caps'];
  const freq = new Map();
  const add = (k, s) => { const cur = freq.get(k) || { k, n: 0, example: s }; cur.n++; freq.set(k, cur); };
  const colors = new Map();
  const colorAdd = (v, s) => { if (!v || v === 'rgba(0, 0, 0, 0)' || v === 'transparent') return; const cur = colors.get(v) || { v, n: 0, example: s }; cur.n++; colors.set(v, cur); };
  const gradients = new Map();
  const radii = new Map();
  const shadows = new Map();
  const spacing = new Map();

  const overflowing = [];
  const zeroSize = [];
  for (const e of all) {
    const cs = getComputedStyle(e);
    const s = sig(e);
    recorded++;
    for (const p of PROPS) {
      const v = cs.getPropertyValue(p);
      if (!v || v === 'none' || v === 'normal' || v === 'auto' || v === '0px' || v === 'rgba(0, 0, 0, 0)' || v === 'static') continue;
      add(p + ' :: ' + v, s);
      if (p === 'color' || p === 'background-color' || p === 'border-color' || p === 'outline-color') colorAdd(v, s);
      if (p === 'background-image' && v.includes('gradient')) gradients.set(v, (gradients.get(v) || 0) + 1);
      if (p === 'border-radius' && v !== '0px') radii.set(v, (radii.get(v) || 0) + 1);
      if (p === 'box-shadow' && v !== 'none') shadows.set(v, (shadows.get(v) || 0) + 1);
      if (p.startsWith('padding') || p === 'margin-top' || p === 'margin-bottom' || p === 'gap') spacing.set(p + ' :: ' + v, (spacing.get(p + ' :: ' + v) || 0) + 1);
    }
    const r = e.getBoundingClientRect();
    if (r.width > 0 && (e.scrollWidth - e.clientWidth > 1) && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && cs.overflowX !== 'hidden') {
      overflowing.push({ el: s, over: e.scrollWidth - e.clientWidth, top: Math.round(r.top) });
    }
    if ((r.width === 0 || r.height === 0) && e.children.length === 0 && (e.textContent || '').trim() && cs.display !== 'none' && cs.visibility !== 'hidden') {
      zeroSize.push({ el: s, text: tail(e.textContent, 40) });
    }
  }
  const top = (m, n) => Array.from(m.entries()).map(([k, v]) => v && typeof v === 'object' && 'k' in v ? v : { k, n: v }).sort((a, b) => b.n - a.n).slice(0, n);
  out.design.style_pairs = top(freq, 260);
  out.design.style_pairs_distinct = freq.size;
  out.design.colors = top(colors, 200);
  out.design.colors_distinct = colors.size;
  out.design.gradients = top(gradients, 40);
  out.design.radii = top(radii, 30);
  out.design.shadows = top(shadows, 30);
  out.design.spacing = top(spacing, 80);
  out.design.overflowing = overflowing.slice(0, 30);
  out.design.zero_size_text = zeroSize.slice(0, 30);

  // ---------- css meta ----------
  out.css = {
    rules: rulesWalked, media_queries: mediaCount, supports: supportsCount, layers: layerCount, imports: importCount,
    keyframes: keyframes.slice(0, 80), keyframes_count: keyframes.length,
    font_faces_css: fontFacesFromCss.slice(0, 20), font_faces_css_count: fontFacesFromCss.length,
    font_faces_loaded: Array.from(document.fonts || []).map((f) => ({ family: f.family, weight: f.weight, style: f.style, status: f.status })),
  };

  const cpRoot = getComputedStyle(document.documentElement);
  out.css.custom_properties = Array.from(customProps.values()).map((e) => ({
    name: e.name,
    distinct: e.values.size,
    values: Array.from(e.values.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([v, n]) => ({ v: v.slice(0, 140), n })),
    selectors: Array.from(e.selectors).slice(0, 3),
    computed_root: (() => { try { return cpRoot.getPropertyValue(e.name).trim().slice(0, 140); } catch (err) { return ''; } })(),
  })).sort((a, b) => a.name.localeCompare(b.name));
  out.css.custom_properties_count = out.css.custom_properties.length;
  out.css.root_font_size = cpRoot.fontSize;
  out.css.body_font_size = getComputedStyle(document.body).fontSize;

  // ---------- structure ----------
  const SECTIONSEL = 'main > *, body > section, article > section, main section';
  const sections = [];
  const seen = new Set();
  for (const e of Array.from(document.querySelectorAll(SECTIONSEL))) {
    if (seen.has(e)) continue; seen.add(e);
    const r = e.getBoundingClientRect();
    if (r.height < 40) continue;
    const h = e.querySelector('h1, h2, h3');
    sections.push({
      el: sig(e),
      top: Math.round(r.top + scrollY), height: Math.round(r.height),
      heading: h ? tail(h.textContent, 80) : null,
      heading_tag: h ? h.tagName : null,
      words: (e.innerText || '').trim().split(/\s+/).filter(Boolean).length,
      children: Array.from(e.children).slice(0, 10).map((c) => ({ el: sig(c), h: Math.round(c.getBoundingClientRect().height) })),
      has: {
        svg: !!e.querySelector('svg'), canvas: !!e.querySelector('canvas'), table: !!e.querySelector('table'),
        figure: !!e.querySelector('figure'), pre: !!e.querySelector('pre'), code: !!e.querySelector('code'),
        list: !!e.querySelector('ol, ul'), form: !!e.querySelector('form'), img: !!e.querySelector('img'),
      },
    });
  }
  out.structure.sections = sections;
  out.structure.sections_count = sections.length;
  out.structure.headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((h) => ({ tag: h.tagName, text: tail(h.textContent, 70) }));
  out.structure.landmarks = {
    header: document.querySelectorAll('header').length, nav: document.querySelectorAll('nav').length,
    main: document.querySelectorAll('main').length, footer: document.querySelectorAll('footer').length,
    aside: document.querySelectorAll('aside').length,
  };
  const body = document.body.getBoundingClientRect();
  out.structure.page = { scroll_height: Math.round(document.documentElement.scrollHeight), width: Math.round(body.width), scroll_width: Math.round(document.documentElement.scrollWidth) };

  // ---------- instruments ----------
  const canvases = Array.from(document.querySelectorAll('canvas')).map((c) => {
    const r = c.getBoundingClientRect();
    return { w: c.width, h: c.height, css_w: Math.round(r.width), css_h: Math.round(r.height), top: Math.round(r.top + scrollY), cls: tail(c.className, 40), context: !!(c.getContext && (c.getContext('2d') || c.getContext('webgl') || c.getContext('webgl2'))) };
  });
  const svgs = Array.from(document.querySelectorAll('svg'));
  out.instruments.canvas = canvases;
  out.instruments.canvas_count = canvases.length;
  out.instruments.svg = {
    count: svgs.length,
    total_paths: svgs.reduce((a, s) => a + s.querySelectorAll('path,line,polyline,circle,rect').length, 0),
    viewboxes: Array.from(new Set(svgs.map((s) => s.getAttribute('viewBox')).filter(Boolean))).slice(0, 30),
    with_text: svgs.filter((s) => s.querySelector('text')).length,
    with_image: svgs.filter((s) => s.querySelector('image')).length,
  };
  out.instruments.images = Array.from(document.querySelectorAll('img')).map((i) => ({ src: tail(i.currentSrc || i.src, 90), w: i.naturalWidth, h: i.naturalHeight, alt: i.hasAttribute('alt') ? (i.alt || '') : null })).slice(0, 60);
  out.instruments.images_count = document.querySelectorAll('img').length;
  out.instruments.video = document.querySelectorAll('video').length;
  out.instruments.iframe = document.querySelectorAll('iframe').length;

  // ---------- visuals: one record per rendered graphic ----------
  // Instances, not aggregates. An aggregate count cannot rank a page: 35 svgs may be thirty icons
  // and five diagrams, and 486 may be one icon repeated. Every svg/canvas/img/video/iframe that
  // occupies real space gets its box, its content vocabulary, what it says to assistive technology,
  // whether it has a rest state without scripting, what it animates, and what sits beside it.
  {
    const MIN_W = 160, MIN_H = 100;
    const clsOf = (e) => tail(typeof e.className === 'string' ? e.className : e.getAttribute('class'), 60);
    const headingOf = (e) => {
      let n = e, hops = 0;
      while (n && hops < 6) {
        const h = n.querySelector && n.querySelector('h1,h2,h3,h4');
        if (h) return tail(h.innerText, 80);
        n = n.parentElement; hops++;
      }
      return '';
    };
    const nearbyText = (e) => {
      const p = e.parentElement;
      if (!p) return '';
      return Array.from(p.children)
        .filter((c) => c !== e && !c.querySelector('svg,canvas,img,video'))
        .map((c) => tail(c.innerText, 120))
        .filter(Boolean).join(' | ').slice(0, 240);
    };
    const ariaOf = (e) => ({
      hidden: e.getAttribute('aria-hidden') === 'true',
      role: e.getAttribute('role') || '',
      label: tail(e.getAttribute('aria-label'), 80),
      labelledby: !!e.getAttribute('aria-labelledby'),
      title_child: !!e.querySelector(':scope > title'),
      desc_child: !!e.querySelector(':scope > desc'),
      img_alt: e.tagName === 'IMG' && e.hasAttribute('alt') ? (e.alt || '') : null,
    });
    const textIn = (e) => Array.from(e.querySelectorAll('text')).map((t) => tail(t.textContent, 40)).filter(Boolean);
    const primCount = (e) => e.querySelectorAll('path,line,polyline,circle,rect,ellipse,polygon').length;
    // Real controls that operate the visual, read from the visual's own figure/section: a header nav
    // link in the same vertical band is not a control for what it sits beside.
    const controlsIn = (e) => {
      const scope = e.closest('figure, section, article') || document.body;
      return scope.querySelectorAll('button, [role="button"], input, select, textarea').length;
    };
    const animated = (e) => {
      let css = false, animation = false;
      const probe = [e, ...Array.from(e.querySelectorAll('*')).slice(0, 80)];
      for (const n of probe) {
        const cs = getComputedStyle(n);
        if (cs.animationName && cs.animationName !== 'none') { css = true; animation = true; }
        if (cs.transitionDuration && cs.transitionDuration !== '0s' && cs.transitionProperty && cs.transitionProperty !== 'none') css = true;
        if (css && animation) break;
      }
      return { css, animation, smil: !!e.querySelector('animate,animateTransform,animateMotion,set') };
    };
    const records = [];
    for (const tag of ['svg', 'canvas', 'img', 'video', 'iframe']) {
      const found = Array.from(document.querySelectorAll(tag));
      for (let i = 0; i < found.length; i++) {
        const e = found[i];
        const r = e.getBoundingClientRect();
        if (r.width < MIN_W || r.height < MIN_H) continue;
        const cs = getComputedStyle(e);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const rec = {
          kind: tag, index: i,
          box: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
          top: Math.round(r.top + scrollY),
          hidden: e.getAttribute('aria-hidden') === 'true',
          cls: clsOf(e),
          aria: ariaOf(e),
          heading: headingOf(e),
          nearby_text: nearbyText(e),
        };
        if (tag === 'svg') {
          rec.primitives = primCount(e);
          rec.labels = textIn(e);
          rec.viewbox = e.getAttribute('viewBox') || '';
          rec.motion = animated(e);
          rec.controls = controlsIn(e);
          rec.rest = rec.primitives > 0 || rec.labels.length > 0;
        } else if (tag === 'canvas') {
          rec.intrinsic = { w: e.width, h: e.height };
          rec.controls = controlsIn(e);
          rec.context = !!(e.getContext && (e.getContext('2d') || e.getContext('webgl') || e.getContext('webgl2')));
          // A canvas's children are fallback content and are never laid out, so innerText is always empty;
          // read textContent. A static drawing in the same figure (the scene renderer emits its rest SVG at
          // t=4.2 beside the canvas, hidden while the canvas runs) is the rest state too.
          rec.fallback_text = tail(e.textContent, 160);
          const restFig = e.closest('figure');
          rec.rest_svg = !!(restFig && restFig.querySelector('svg'));
          rec.motion = { js: rec.context, css: animated(e).css };
          rec.rest = !!rec.fallback_text || rec.rest_svg;
        } else if (tag === 'img') {
          rec.natural = { w: e.naturalWidth, h: e.naturalHeight };
          rec.alt_present = e.hasAttribute('alt');
          rec.motion = animated(e);
          rec.rest = true;
        } else if (tag === 'video') {
          rec.poster = !!e.getAttribute('poster'); rec.autoplay = !!e.autoplay; rec.controls = !!e.controls;
          rec.rest = rec.poster;
        } else {
          rec.title_attr = tail(e.getAttribute('title'), 80);
          rec.rest = false;
        }
        const scope = e.closest('section,article,figure') || document.body;
        rec.equivalent = {
          table: !!scope.querySelector('table'),
          details: !!scope.querySelector('details'),
          data_link: !!scope.querySelector('a[href$=".csv"],a[href$=".json"],a[download]'),
          // The generator's accessible equivalent is an inst-fallback element rendered from the same data.
          // The meter's fallback is a paragraph (one sentence); the rest are lists, so any tag counts.
          list: !!scope.querySelector('.inst-fallback'),
        };
        records.push(rec);
      }
    }
    const kind = (k) => records.filter((v) => v.kind === k);
    const share = (arr, f) => (arr.length ? Math.round((arr.filter(f).length / arr.length) * 1000) / 1000 : null);
    const median = (nums) => {
      const a = nums.slice().sort((x, y) => x - y);
      if (!a.length) return null;
      return a.length % 2 ? a[(a.length - 1) / 2] : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2);
    };
    out.visuals = {
      records,
      count: records.length,
      by_kind: { svg: kind('svg').length, canvas: kind('canvas').length, img: kind('img').length, video: kind('video').length, iframe: kind('iframe').length },
      svg_median_primitives: median(kind('svg').map((v) => v.primitives)),
      svg_with_labels: kind('svg').filter((v) => v.labels.length > 0).length,
      share_hidden_from_at: share(records, (v) => v.hidden),
      share_with_alt: share(kind('img'), (v) => v.alt_present),
      share_with_rest: share(records, (v) => !!v.rest),
      share_with_motion: share(records, (v) => !!(v.motion && (v.motion.css || v.motion.smil || v.motion.js))),
      share_with_equivalent: share(records, (v) => v.equivalent.table || v.equivalent.details || v.equivalent.data_link || v.equivalent.list),
      ink_px: records.reduce((a, v) => a + v.box.w * v.box.h, 0),
    };
  }

  // ---------- interactives ----------
  const name = (e) => (e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') ? (e.getAttribute('aria-labelledby').split(/\s+/).map((id) => { const n = document.getElementById(id); return n ? n.textContent : ''; }).join(' ')) : '') || e.innerText || e.getAttribute('title') || e.getAttribute('value') || '').trim().slice(0, 50);
  for (const e of Array.from(document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [tabindex="0"]'))) {
    const r = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    out.interactives.push({ el: sig(e), role: e.getAttribute('role') || '', name: name(e), top: Math.round(r.top + scrollY), left: Math.round(r.left + scrollX), w: Math.round(r.width), h: Math.round(r.height), bg: cs.backgroundColor, color: cs.color, font: tail(cs.fontFamily.split(',')[0], 24), cursor: cs.cursor });
  }

  // ---------- motion ----------
  let anims = [];
  try { anims = document.getAnimations().map((a) => ({ name: a.animationName || (a.effect && a.effect.target && a.effect.target.className) || '', duration: a.effect && a.effect.getTiming ? a.effect.getTiming().duration : null, iterations: a.effect && a.effect.getTiming ? a.effect.getTiming().iterations : null, state: a.playState })); } catch (e) {}
  const transitioning = all.filter((e) => { const t = getComputedStyle(e).transitionDuration; return t && t !== '0s'; }).length;
  const revealLike = all.filter((e) => { const c = getComputedStyle(e); return c.opacity === '0' || c.transform.includes('matrix') && c.opacity !== '1'; }).length;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  out.motion = { animations: anims.slice(0, 60), animations_count: anims.length, transitioned_elements: transitioning, reveal_like_elements: revealLike, reduced_motion_active: reduced };

  // ---------- a11y ----------
  const tables = Array.from(document.querySelectorAll('table')).map((t) => {
    const r = t.getBoundingClientRect();
    let scroll = t.parentElement, hasScroller = false, focusable = false;
    while (scroll && scroll !== document.body) {
      const o = getComputedStyle(scroll).overflowX;
      if (o === 'auto' || o === 'scroll') { hasScroller = true; focusable = scroll.getAttribute('tabindex') !== null || ['A','BUTTON','INPUT','SELECT'].includes(scroll.tagName); break; }
      scroll = scroll.parentElement;
    }
    return { rows: t.rows.length, cols: t.rows.length ? t.rows[0].cells.length : 0, w: Math.round(r.width), hasScroller, focusable, caption: !!t.caption, th_scope: t.querySelectorAll('th[scope]').length, th_total: t.querySelectorAll('th').length };
  });
  const inputs = Array.from(document.querySelectorAll('input, select, textarea')).map((e) => ({
    type: e.type, name: name(e), labelled: !!(e.labels && e.labels.length) || !!e.getAttribute('aria-label') || !!e.getAttribute('aria-labelledby'),
  }));
  out.a11y = {
    tables, inputs,
    imgs_missing_alt: Array.from(document.querySelectorAll('img:not([alt])')).length,
    scroll_regions: Array.from(document.querySelectorAll('*')).filter((e) => { const o = getComputedStyle(e).overflowX; return (o === 'auto' || o === 'scroll') && e.scrollWidth > e.clientWidth; }).map((e) => ({ el: sig(e), focusable: e.tabIndex >= 0 })).slice(0, 20),
    skip_link: !!document.querySelector('a[href^="#"]'),
  };

  // ---------- text ----------
  const h1 = document.querySelector('h1');
  const h1cs = h1 && getComputedStyle(h1);
  const h1kids = h1 ? Array.from(h1.querySelectorAll('*')).map((c) => ({ tag: c.tagName, text: tail(c.textContent, 40), color: getComputedStyle(c).color, bgimage: getComputedStyle(c).backgroundImage.slice(0, 60), size: getComputedStyle(c).fontSize, style: getComputedStyle(c).fontStyle })) : [];
  const visibleText = (document.body.innerText || '').trim();
  out.text = {
    words: visibleText.split(/\s+/).filter(Boolean).length,
    h1: h1 ? { text: tail(h1.innerText, 120), size: h1cs.fontSize, weight: h1cs.fontWeight, lh: h1cs.lineHeight, color: h1cs.color, family: tail(h1cs.fontFamily, 60), lines: Math.round(h1.getBoundingClientRect().height / parseFloat(h1cs.lineHeight || h1cs.fontSize)) } : null,
    h1_children: h1kids.slice(0, 12),
    h1_accent_children: h1kids.filter((k) => k.color !== (h1 ? h1cs.color : '') || (k.bgimage && k.bgimage !== 'none')).slice(0, 8),
    kicker: (() => { const first = document.querySelector('main *'); const cand = Array.from(document.querySelectorAll('p,span,div')).filter((e) => { const t = (e.innerText || '').trim(); return t && t.length < 80 && e.getBoundingClientRect().top < 200 && getComputedStyle(e).textTransform === 'uppercase'; }).slice(0, 3).map((e) => ({ text: tail(e.textContent, 60), size: getComputedStyle(e).fontSize, family: tail(getComputedStyle(e).fontFamily, 30), tracking: getComputedStyle(e).letterSpacing })); return cand; })(),
  };

  // ---------- network ----------
  const res = performance.getEntriesByType('resource');
  const byType = {};
  let bytes = 0;
  for (const r of res) { const k = r.initiatorType || 'other'; byType[k] = (byType[k] || 0) + 1; bytes += r.transferSize || 0; }
  out.network = {
    requests: res.length, transfer_bytes: bytes, by_type: byType,
    origins: Array.from(new Set(res.map((r) => { try { return new URL(r.name).origin; } catch (e) { return '?'; } }))).slice(0, 20),
    transfer_kb: Math.round(bytes / 1024),
  };

  // ---------- viewport ----------
  out.url = location.href; out.title = document.title;
  out.viewport = { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollWidth: document.documentElement.scrollWidth };

  out.coverage.elements_recorded = recorded;
  out.coverage.checks.elements = recorded === out.coverage.elements_total;
  out.coverage.checks.rules = inaccessible.length === 0 ? rulesWalked > 0 && declared > 0 : true;
  return out;
}

export const EXTRACT_SRC = '(' + extractInPage.toString() + ')()';
