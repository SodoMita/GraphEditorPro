// Real-Chromium suite for tessellated glyph rendering.
//
// The jsdom suite (tests/text-tessellation.test.mjs) proves the geometry and
// the rasteriser against a mock 2D context; it cannot prove that the pixels
// the app stages really reach a WebGL texture, that a real GL context stays
// error-free, or that the shipped upload flow (session font -> FontFace ->
// parsed face) lands on the tessellated path. These tests run the shipped
// index.html in Chromium with a real (SwiftShader) WebGL context, drive the
// real font-upload control, capture the ImageData the rasteriser stages with
// putImageData, and compare it to an independent reference pipeline.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { decodePng } from './png-decode.mjs';
import {
  buildTessFont,
  parsedTessFont,
  labelBoxLayout,
  placeReferenceContours,
  referenceCoverage,
  composeReference,
  rgbaDiff,
  edgeBoundErrors,
  inkStats,
} from '../helpers/tess-font.mjs';

const FONT_FAMILY = 'TessQA';
const FALLBACK_FAMILY = 'TessWoff2QA';
const WOFF2 = join(process.cwd(), 'node_modules/@fontsource/unifont/files/unifont-latin-400-normal.woff2');
const OTF = () => ({ name: 'TessQA.otf', mimeType: 'font/otf', buffer: Buffer.from(buildTessFont().bytes) });

const GRAPH = {
  version: 2,
  title: 'tessellation-qa',
  mode: 'select',
  nodes: [
    { id: 'n1', label: 'OBe', x: -260, y: -40, order: 0, shape: 'circle', color: '#0ea5e9', width: 130, height: 84, labelFont: FONT_FAMILY, labelSize: 34, labelColor: '#ffffff' },
    { id: 'n2', label: 'AVI', x: 260, y: -40, order: 1, shape: 'square', color: '#22c55e', width: 130, height: 84, labelFont: FONT_FAMILY, labelSize: 34, labelColor: '#ffffff' },
    { id: 'n3', label: 'BOe', x: 0, y: 200, order: 2, shape: 'diamond', color: '#f59e0b', width: 130, height: 84, labelFont: FONT_FAMILY, labelSize: 34, labelColor: '#ffffff' },
  ],
  edges: [],
  customAttributes: [],
  graphCustom: {},
  settings: { renderBackend: 'webgl', canvasBgColor: '#020617' },
};

const HOOK = `
globalThis.__tess = {
  glyphRasterStats, GlTextCache, graphGl, sessionFonts, runtimeParsedFonts,
  fontOutlineProblem, ensureRuntimeFont, parseRuntimeFont, graphGlRender, currentCamera, state,
};`;

/**
 * Wraps the Canvas text/path raster entry points so a test can prove they are
 * never used to produce label pixels. Offscreen (detached) canvases are the
 * label rasterisers — atlas pages and the standalone canvas — while every UI
 * canvas stays in the document.
 */
const TRACE_INIT = () => {
  const t = {
    fillText: 0, strokeText: 0, fill: 0, stroke: 0,
    fillTextOff: 0, strokeTextOff: 0, fillOff: 0, strokeOff: 0,
    shots: [],
  };
  window.__trace = t;
  window.__traceOn = false;
  window.__captureShots = false;
  const offscreen = ctx => !ctx.canvas || !ctx.canvas.isConnected;
  for (const name of ['fillText', 'strokeText', 'fill', 'stroke']) {
    const orig = CanvasRenderingContext2D.prototype[name];
    CanvasRenderingContext2D.prototype[name] = function (...args) {
      if (window.__traceOn) {
        t[name]++;
        if (offscreen(this)) t[`${name}Off`]++;
      }
      return orig.apply(this, args);
    };
  }
  const put = CanvasRenderingContext2D.prototype.putImageData;
  CanvasRenderingContext2D.prototype.putImageData = function (img, dx, dy, ...rest) {
    if (window.__traceOn && window.__captureShots && offscreen(this)) {
      t.shots.push({ w: img.width, h: img.height, dx, dy, data: Array.from(img.data) });
    }
    return put.call(this, img, dx, dy, ...rest);
  };
};

async function launch(t) {
  const dir = process.env.BROWSER_DIR;
  const browser = await chromium.launch(dir ? {
    executablePath: join(dir, 'chromium'),
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    env: { ...process.env, LD_LIBRARY_PATH: [dir, join(dir, 'lib')].join(':'), FONTCONFIG_FILE: join(dir, 'fonts.conf') },
  } : { channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  return browser;
}

const settle = (page, frames = 6) => page.evaluate(n => new Promise(res => {
  let i = 0;
  const tick = () => (++i >= n ? res() : requestAnimationFrame(tick));
  requestAnimationFrame(tick);
}), frames);

/** Load a hook-instrumented copy of the shipped index.html (fully inline). */
async function openPage(browser, { graph = GRAPH, deviceScaleFactor = 1 } = {}) {
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 1000 }, deviceScaleFactor });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
  await page.addInitScript(TRACE_INIT);
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const at = html.lastIndexOf('})();');
  assert.ok(at > 0, 'app script tail found');
  const head = html.slice(0, at);
  assert.ok(head.includes('init();'), 'test hook must land inside the app scope');
  const dir = mkdtempSync(join(tmpdir(), 'tess-qa-'));
  writeFileSync(join(dir, 'index.html'), head + HOOK + '\n' + html.slice(at));
  await page.goto('file://' + join(dir, 'index.html'));
  await page.evaluate(g => localStorage.setItem('graph-editor-pro-v2', JSON.stringify(g)), graph);
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('#graphGlCanvas') && !!window.__tess);
  await settle(page);
  return { page, consoleErrors };
}

async function open(t, opts) {
  const browser = await launch(t);
  const opened = await openPage(browser, opts);
  return { browser, ...opened };
}

/** Upload a font through the real session-font control. */
async function uploadFont(page, family, file) {
  await page.evaluate(() => {
    document.getElementById('btnMenu')?.click();
    const panel = document.getElementById('toolsPanel');
    if (panel) { panel.classList.add('open'); panel.removeAttribute('inert'); panel.setAttribute('aria-hidden', 'false'); }
  });
  await page.locator('#tab-style').click();
  await page.evaluate(() => {
    const details = document.querySelector('#panel-style details');
    if (details) details.open = true;
  });
  await page.locator('#sessionFontFamily').fill(family);
  await page.locator('#sessionFontFile').setInputFiles(file);
  await page.waitForFunction(name => document.getElementById('sessionFontStatus')?.textContent.includes(name), family);
  await page.waitForFunction(name => Array.from(document.fonts)
    .some(face => face.family.replace(/^[\"']|[\"']$/g, '') === name && face.status === 'loaded'), family);
}

/** Hide the floating HUD so element screenshots contain only canvas pixels. */
function hideHud(page) {
  return page.evaluate(() => {
    for (const el of document.querySelectorAll('.canvas-hud, .mode-fab, .sel-tools, .edge-tools, .gizmo-tools, .zoom-controls, #statusPill, #statsPill, #gizmoLayer')) {
      el.style.visibility = 'hidden';
    }
  });
}

function glFlags(page) {
  return page.evaluate(() => {
    const c = document.getElementById('graphGlCanvas');
    // The app prefers a WebGL2 context; probe in the app's order (a
    // mismatched-mode getContext() on a bound canvas returns null).
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    return { glError: gl ? gl.getError() : -1, lost: gl ? gl.isContextLost() : true, w: c.width, h: c.height };
  });
}

const hex = v => [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)];

/** Count pixels close to `color` in an element screenshot (label ink probe). */
async function colorInk(page, selector, color) {
  const img = decodePng(await page.locator(selector).screenshot());
  const [tr, tg, tb] = hex(color);
  let n = 0;
  for (let i = 0; i < img.data.length; i += img.channels) {
    if (Math.abs(img.data[i] - tr) <= 40 && Math.abs(img.data[i + 1] - tg) <= 40 && Math.abs(img.data[i + 2] - tb) <= 40) n++;
  }
  return n;
}

const snapshot = page => page.evaluate(() => ({ ...window.__tess.glyphRasterStats }));

/** Start/stop capturing the offscreen rasters the app itself stages. */
const startCapture = page => page.evaluate(() => {
  window.__trace.shots.length = 0;
  window.__traceOn = true;
  window.__captureShots = true;
});
const stopCapture = page => page.evaluate(() => {
  window.__traceOn = false;
  window.__captureShots = false;
  const shots = window.__trace.shots;
  const out = { w: shots.reduce((m, s) => Math.max(m, s.w), 0), n: shots.length };
  shots.length = 0;
  return out;
});

/**
 * Run one traced GlTextCache.make against the real GL context and return the
 * staged raster plus every Canvas text/path call it made.
 */
async function tracedMake(page, { key, text, fontPx, family, outlineMode = 'none', outlineWidth = 0 }) {
  return page.evaluate(({ key, text, fontPx, family, outlineMode, outlineWidth }) => {
    const canvas = document.getElementById('graphGlCanvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    const cache = new window.__tess.GlTextCache(gl);
    const trace = window.__trace;
    const snap = () => ({
      fillText: trace.fillText, strokeText: trace.strokeText, fill: trace.fill, stroke: trace.stroke,
      fillTextOff: trace.fillTextOff, strokeTextOff: trace.strokeTextOff, fillOff: trace.fillOff, strokeOff: trace.strokeOff,
      shots: trace.shots.length,
    });
    trace.shots.length = 0;
    window.__traceOn = true;
    window.__captureShots = true;
    const before = snap();
    const entry = cache.make(key, text, fontPx, family, '#ffffff', outlineMode, '#020617', outlineWidth, 400);
    const afterMake = snap();
    const statsAfterMake = { ...window.__tess.glyphRasterStats };
    // Cache hit: the same key must be served without any raster work.
    const entry2 = cache.make(key, text, fontPx, family, '#ffffff', outlineMode, '#020617', outlineWidth, 400);
    const afterHit = snap();
    cache.flush();
    const errAfterFlush = gl.getError();
    cache.clear();
    const entry3 = cache.make(key, text, fontPx, family, '#ffffff', outlineMode, '#020617', outlineWidth, 400);
    const afterClear = snap();
    const errAfterClear = gl.getError();
    const shots = trace.shots.map(s => ({ w: s.w, h: s.h, dx: s.dx, dy: s.dy, data: s.data }));
    window.__traceOn = false;
    window.__captureShots = false;
    return {
      entry: entry ? { w: entry.w, h: entry.h, textW: entry.textW, fontPx: entry.fontPx, layoutW: entry.layoutW, layoutH: entry.layoutH, cropX: entry.cropX || 0, cropY: entry.cropY || 0 } : null,
      hit: Boolean(entry2),
      afterClearEntry: entry3 ? { w: entry3.w, h: entry3.h } : null,
      before, afterMake, afterHit, afterClear,
      errAfterFlush, errAfterClear,
      statsAfterMake,
      stats: { ...window.__tess.glyphRasterStats },
      shots,
    };
  }, { key, text, fontPx, family, outlineMode, outlineWidth });
}

const delta = (a, b) => {
  const d = {};
  for (const k of Object.keys(a)) d[k] = b[k] - a[k];
  return d;
};

function cropRgba(data, width, x, y, cropWidth, cropHeight) {
  const out = new Uint8ClampedArray(cropWidth * cropHeight * 4);
  for (let row = 0; row < cropHeight; row++) {
    const from = ((y + row) * width + x) * 4;
    out.set(data.subarray(from, from + cropWidth * 4), row * cropWidth * 4);
  }
  return out;
}

function referenceFor(text, fontPx, outlineWidth = 0) {
  const font = parsedTessFont();
  const box = labelBoxLayout(font, text, fontPx, outlineWidth);
  const rings = placeReferenceContours(font, text, box.originX, box.baseline, fontPx);
  const refFill = referenceCoverage(rings, box.w, box.h, { supersample: 8 });
  const refStroke = outlineWidth > 0
    ? referenceCoverage(rings, box.w, box.h, { supersample: 8, mode: 'stroke', strokeWidth: outlineWidth })
    : null;
  const fill = [255, 255, 255, 255];
  const outline = [2, 6, 23, 255];
  return { box, expected: composeReference(refFill, refStroke, fill, outlineWidth > 0 ? outline : null) };
}

test('tessellated labels stage reference-matching pixels with no Canvas text/path calls', async t => {
  const { page, consoleErrors } = await open(t);
  await uploadFont(page, FONT_FAMILY, OTF());
  await settle(page, 10);
  const pre = await snapshot(page);

  const text = 'OBe';
  const fontPx = 40;
  const run = await tracedMake(page, { key: 'chromium-tess', text, fontPx, family: FONT_FAMILY });

  assert.ok(run.entry, 'the fixture face produces an atlas entry');
  const made = delta(run.before, run.afterMake);
  assert.equal(made.fillText, 0, 'no fillText() produced the glyph pixels');
  assert.equal(made.strokeText, 0, 'no strokeText() produced the glyph pixels');
  assert.equal(made.fill, 0, 'no fill() produced the glyph pixels');
  assert.equal(made.stroke, 0, 'no stroke() produced the glyph pixels');
  assert.equal(made.shots, 1, 'exactly one staged raster');
  assert.equal(run.statsAfterMake.canvasFallback, pre.canvasFallback, 'the supported path adds no Canvas fallback');
  assert.ok(run.statsAfterMake.tessellated > pre.tessellated,
    `tessellated raster counted (${pre.tessellated} -> ${run.statsAfterMake.tessellated})`);

  // The staged pixels must match an independent reference rasterisation.
  const { box, expected } = referenceFor(text, fontPx);
  const shot = run.shots[0];
  assert.equal(run.entry.layoutW, box.w, 'layout width retains the mirrored full box');
  assert.equal(run.entry.layoutH, box.h, 'layout height retains the mirrored full box');
  assert.equal(shot.w, run.entry.w, 'staged width uses the cropped sprite bounds');
  assert.equal(shot.h, run.entry.h, 'staged height uses the cropped sprite bounds');
  const actual = Uint8ClampedArray.from(shot.data);
  const expectedCropped = cropRgba(expected, box.w, run.entry.cropX, run.entry.cropY, shot.w, shot.h);
  const diff = rgbaDiff(actual, expectedCropped);
  assert.ok(diff.mean < 4, `staged pixels match the reference (mean ${diff.mean.toFixed(2)}/255, worst ${diff.max})`);
  const structural = edgeBoundErrors(actual, expectedCropped, shot.w, shot.h, 64);
  assert.equal(structural.offEdge, 0, `every large difference sits on an antialiased edge (${JSON.stringify(structural)})`);

  // Counters are holes in the real staged raster: the O counter centre is
  // transparent while the ring around it is solid.
  const at = (x, y) => actual[(y * shot.w + x) * 4 + 3];
  const oCx = Math.round(box.originX + 330 / 1000 * fontPx) - run.entry.cropX;
  const oCy = Math.round(box.baseline - 360 / 1000 * fontPx) - run.entry.cropY;
  assert.ok(at(oCx, oCy) < 30, `O counter centre is a hole (alpha ${at(oCx, oCy)})`);
  let ring = 0;
  for (let dx = -1; dx <= 1; dx++) ring = Math.max(ring, at(oCx + Math.round(0.22 * fontPx) + dx, oCy));
  assert.ok(ring > 200, `O ring is solid (alpha ${ring})`);
  assert.ok(inkStats(actual, shot.w, shot.h).ink > 300, 'the staged raster carries real ink');

  // Atlas lifecycle on the real GL context: a hit does no work, flush and
  // clear leave the context error-free, and a re-raster happens after clear.
  const hit = delta(run.afterMake, run.afterHit);
  assert.equal(hit.shots, 0, 'a cache hit stages no new pixels');
  assert.equal(hit.fillText + hit.strokeText + hit.fill + hit.stroke, 0, 'a cache hit paints nothing');
  assert.ok(run.hit, 'the cache returns an entry for the repeated key');
  assert.equal(run.errAfterFlush, 0, `flush leaves no GL error (${run.errAfterFlush})`);
  const cleared = delta(run.afterHit, run.afterClear);
  assert.equal(cleared.shots, 1, 'clear() forces a fresh raster');
  assert.ok(run.afterClearEntry, 'the entry survives a clear + re-raster');
  assert.equal(run.errAfterClear, 0, `re-raster leaves no GL error (${run.errAfterClear})`);
  assert.equal((await glFlags(page)).glError, 0, 'the app GL context stays error-free');
  assert.deepEqual(consoleErrors, []);
});

test('outline-backed label rasters reuse a supersampled tier for nearby zoom sizes', async t => {
  const { page, consoleErrors } = await open(t);
  await uploadFont(page, FONT_FAMILY, OTF());
  await settle(page, 8);
  const result = await page.evaluate(() => {
    const { graphGl, glyphRasterStats } = window.__tess;
    const cache = graphGl.textCache;
    const before = glyphRasterStats.tessellated;
    const make = px => cache.make(`t:OBe|${px}|TessQA|#ffffff|none|#020617|0`, 'OBe', px, 'TessQA', '#ffffff', 'none', '#020617', 0, 400, true);
    const first = make(40);
    const afterFirst = glyphRasterStats.tessellated;
    const next = make(42);
    return {
      same: first === next,
      fontPx: first?.fontPx,
      before,
      afterFirst,
      afterNext: glyphRasterStats.tessellated,
      hasFirst: Boolean(first),
    };
  });
  assert.ok(result.hasFirst, 'the parsed outline face creates a label raster');
  assert.equal(result.same, true, 'nearby requested sizes resolve to the same raster tier and cache entry');
  assert.ok(result.fontPx >= 42 && result.fontPx <= 51, `tier is supersampled but bounded (${result.fontPx}px for 40–42px requests)`);
  assert.ok(result.afterFirst > result.before, 'first use rasterizes tessellated glyphs');
  assert.equal(result.afterNext, result.afterFirst, 'the nearby zoom size reuses pixels without rerasterizing the full label');
  assert.equal((await glFlags(page)).glError, 0, 'tier reuse leaves WebGL error-free');
  assert.deepEqual(consoleErrors, []);
});

test('different long labels reuse cached per-glyph triangle geometry', async t => {
  const { page, consoleErrors } = await open(t);
  await uploadFont(page, FONT_FAMILY, OTF());
  await settle(page, 10);
  const result = await page.evaluate(({ family }) => {
    const gl = document.getElementById('graphGlCanvas').getContext('webgl2') || document.getElementById('graphGlCanvas').getContext('webgl');
    const cache = new window.__tess.GlTextCache(gl);
    const before = { ...window.__tess.glyphRasterStats };
    // Deliberately use different strings at the same raster size. The common
    // symbols should hit the geometry cache even though each whole label is a
    // distinct texture entry.
    cache.make('geometry-label-a', 'OBe', 44, family, '#fff', 'none', '#000', 0);
    cache.make('geometry-label-b', 'eBO', 44, family, '#fff', 'none', '#000', 0);
    const after = { ...window.__tess.glyphRasterStats };
    cache.dispose();
    return { before, after };
  }, { family: FONT_FAMILY });
  assert.ok(result.after.geometryCacheBuilds > result.before.geometryCacheBuilds, 'first labels build symbol triangles');
  assert.ok(result.after.geometryCacheHits > result.before.geometryCacheHits, 'the second distinct string reuses shared symbol triangles');
  assert.deepEqual(consoleErrors, []);
});

test('the live WebGL renderer draws fixture-font labels through tessellation', async t => {
  const { page, consoleErrors } = await open(t);
  const pre = await snapshot(page);
  await uploadFont(page, FONT_FAMILY, OTF());
  await settle(page, 10);
  const post = await snapshot(page);

  // The upload invalidated the atlas, so every label re-rasterised: the delta
  // must be tessellated work with no new Canvas fallback.
  assert.ok(post.tessellated > pre.tessellated,
    `labels re-rasterised through tessellation (${pre.tessellated} -> ${post.tessellated})`);
  assert.equal(post.canvasFallback, pre.canvasFallback, 'no new Canvas fallback after the face arrived');

  // Steady state: an idle frame issues no offscreen (label) text/path call.
  const idleBefore = await page.evaluate(() => {
    const t = window.__trace;
    window.__traceOn = true;
    return { fillTextOff: t.fillTextOff, strokeTextOff: t.strokeTextOff, fillOff: t.fillOff, strokeOff: t.strokeOff };
  });
  await settle(page, 8);
  const idleAfter = await page.evaluate(() => {
    window.__traceOn = false;
    const t = window.__trace;
    return { fillTextOff: t.fillTextOff, strokeTextOff: t.strokeTextOff, fillOff: t.fillOff, strokeOff: t.strokeOff };
  });
  assert.deepEqual(idleAfter, idleBefore, 'an idle render loop never touches Canvas text/path APIs');

  // Real glyph pixels on the real canvas: white label ink against the dark bg.
  await hideHud(page);
  const whiteInk = await colorInk(page, '#graphGlCanvas', '#ffffff');
  assert.ok(whiteInk > 300, `fixture-font labels paint white glyph pixels (${whiteInk})`);
  const flags = await glFlags(page);
  assert.equal(flags.glError, 0, `no GL error while rendering labels (${flags.glError})`);
  assert.equal(flags.lost, false, 'the context stays alive');
  assert.deepEqual(consoleErrors, []);
});

test('live WebGL composes shared glyph masks into one quad sprite per long label', async t => {
  const graph = JSON.parse(JSON.stringify(GRAPH));
  graph.nodes[0].label = 'OBeAVI OBeAVI';
  const { page, consoleErrors } = await open(t, { graph });
  await uploadFont(page, FONT_FAMILY, OTF());
  await settle(page, 10);
  const info = await page.evaluate(({ label }) => {
    const cache = window.__tess.graphGl.textCache;
    const parent = Array.from(cache.map.values()).find(entry => entry.glyphComposite && entry.key.includes(label));
    const glyphEntries = Array.from(cache.map.keys()).filter(key => key.startsWith('glyph:'));
    return {
      parts: parent?.glyphCount || 0,
      uniqueGlyphMasks: parent?.glyphRefs?.length || 0,
      composite: Boolean(parent?.glyphComposite),
      glyphTextures: glyphEntries.length,
      tessellated: window.__tess.glyphRasterStats.tessellated,
      glError: cache.gl.getError(),
    };
  }, { label: graph.nodes[0].label });
  await hideHud(page);
  const ink = await colorInk(page, '#graphGlCanvas', '#ffffff');
  assert.equal(info.parts, Array.from(graph.nodes[0].label).length, 'live scene keeps individually cached glyph masks');
  assert.ok(info.uniqueGlyphMasks > 0 && info.uniqueGlyphMasks < info.parts, 'composite retains only unique glyph-mask references');
  assert.equal(info.composite, true, 'the glyph masks are assembled into a single atlas tile for drawing');
  assert.ok(info.glyphTextures > 0 && info.glyphTextures < info.parts, `repeated symbols share atlas entries (${info.glyphTextures} textures for ${info.parts} symbols)`);
  assert.ok(info.tessellated > 0, 'live WebGL labels pass through glyph tessellation');
  assert.ok(ink > 50, 'the composed glyph-mask tile paints visible label pixels');
  assert.equal(info.glError, 0, 'glyph composition leaves the real WebGL context error-free');
  assert.deepEqual(consoleErrors, []);
});

test('zoom preview reuses raster tiers; the committed frame re-rasters text at the new zoom tier', async t => {
  const { page, consoleErrors } = await open(t);
  await uploadFont(page, FONT_FAMILY, OTF());
  await settle(page, 8);
  const result = await page.evaluate(() => {
    const h = window.__tess;
    const g = h.graphGl;
    const base = h.currentCamera();
    const factor = 2;
    const camera = {
      ...base,
      x: base.x + (base.w - base.w / factor) / 2,
      y: base.y + (base.h - base.h / factor) / 2,
      w: base.w / factor,
      h: base.h / factor,
    };
    const textBefore = g.lastTextZoomBucket;
    const shapeBefore = g.lastNodePsBucket;
    h.graphGlRender(camera, true);
    const textPreview = g.lastTextZoomBucket;
    const shapePreview = g.lastNodePsBucket;
    const previewError = g.gl?.getError?.() ?? null;
    // A non-camera-only render is the zoom-end commit: text must be
    // re-rasterized at the new zoom tier exactly here, not mid-preview.
    h.graphGlRender(camera, false);
    const textCommitted = g.lastTextZoomBucket;
    const shapeCommitted = g.lastNodePsBucket;
    const commitError = g.gl?.getError?.() ?? null;
    // A second committed frame at the same camera must not re-rasterize again.
    h.graphGlRender(camera, false);
    return {
      textBefore, textPreview, textCommitted, textCommitted2: g.lastTextZoomBucket,
      shapeBefore, shapePreview, shapeCommitted,
      previewError, commitError,
    };
  });
  assert.equal(result.textPreview, result.textBefore, 'zoom preview keeps the current text raster tier');
  assert.equal(result.shapePreview, result.shapeBefore, 'zoom preview keeps the current shape raster tier');
  assert.ok(result.textCommitted > result.textBefore, `committed (zoom-end) frame re-rasters text at the zoomed-in tier (${result.textBefore} -> ${result.textCommitted})`);
  assert.equal(result.textCommitted2, result.textCommitted, 'a second committed frame at the same zoom does not re-rasterize text again');
  assert.equal(result.shapeCommitted, result.shapeBefore, 'camera zoom changes sampling, not the shape raster tier');
  assert.equal(result.previewError, 0, 'preview draw is error-free');
  assert.equal(result.commitError, 0, 'committed reraster draw is error-free');
  assert.deepEqual(consoleErrors, []);
});

test('retained camera-only frames reuse the verified scene geometry hash', async t => {
  const { page, consoleErrors } = await open(t);
  const result = await page.evaluate(() => {
    const g = window.__tess.graphGl;
    const cam = window.__tess.currentCamera();
    // Ensure a completed ordinary render has committed the scene fingerprint
    // before checking the preview fast path.
    window.__tess.graphGlRender(cam, false);
    const hash = g.lastGeomHash;
    const sceneKey = g.lastSceneKeyFull;
    g.geomHashNodesVisitedTotal = 0;
    window.__tess.graphGlRender({ ...cam, x: cam.x + 10 }, true);
    window.__tess.graphGlRender({ ...cam, x: cam.x + 20 }, true);
    return {
      hash,
      finalHash: g.lastGeomHash,
      sceneKey,
      finalSceneKey: g.lastSceneKeyFull,
      visited: g.geomHashNodesVisitedTotal || 0,
      hashValid: g.fpHashValid,
      nodeRef: g.fpNodesRef === window.__tess.state.nodes,
      edgeRef: g.fpEdgesRef === window.__tess.state.edges,
      glError: g.gl?.getError?.() ?? null,
    };
  });
  assert.ok(result.hashValid && result.nodeRef && result.edgeRef, 'the full rendered scene has a verified, unchanged snapshot');
  assert.equal(result.finalHash, result.hash, 'camera-only previews retain the verified geometry hash');
  assert.equal(result.finalSceneKey, result.sceneKey, 'camera-only previews retain the scene fingerprint');
  assert.equal(result.visited, 0, 'camera previews scan no node geometry');
  assert.equal(result.glError, 0);
  assert.deepEqual(consoleErrors, []);
});

test('the staged raster scales with the requested pixel size and device pixel ratio', async t => {
  const { browser, page, consoleErrors } = await open(t);

  // Baseline: the app's own label rasters staged while the uploaded face
  // re-renders the graph at devicePixelRatio 1.
  await startCapture(page);
  await uploadFont(page, FONT_FAMILY, OTF());
  await settle(page, 10);
  const base = await stopCapture(page);
  assert.ok(base.n > 0, `the upload re-raster staged label boxes (${base.n})`);

  // Doubling the requested raster size doubles the box and grows the ink, and
  // the larger raster still matches its own reference.
  const small = await tracedMake(page, { key: 'chromium-size-small', text: 'OI', fontPx: 16, family: FONT_FAMILY });
  const large = await tracedMake(page, { key: 'chromium-size-large', text: 'OI', fontPx: 32, family: FONT_FAMILY });
  assert.ok(small.entry && large.entry, 'both raster sizes produce entries');
  assert.ok(Math.abs(large.entry.h - small.entry.h * 2) <= 4,
    `box height scales with the raster size (${small.entry.h} -> ${large.entry.h})`);
  const inkSmall = inkStats(Uint8ClampedArray.from(small.shots[0].data), small.shots[0].w, small.shots[0].h).ink;
  const inkLarge = inkStats(Uint8ClampedArray.from(large.shots[0].data), large.shots[0].w, large.shots[0].h).ink;
  assert.ok(inkLarge > inkSmall * 2.5, `ink grows with the raster size (${inkSmall} -> ${inkLarge})`);
  const { box, expected } = referenceFor('OI', 32);
  const shot = large.shots[0];
  const actual = Uint8ClampedArray.from(shot.data);
  assert.equal(large.entry.layoutW, box.w);
  assert.equal(large.entry.layoutH, box.h);
  assert.equal(shot.w, large.entry.w);
  const expectedCropped = cropRgba(expected, box.w, large.entry.cropX, large.entry.cropY, shot.w, shot.h);
  const diff = rgbaDiff(actual, expectedCropped);
  assert.ok(diff.mean < 4, `32px cropped raster matches the reference (mean ${diff.mean.toFixed(2)})`);
  assert.equal(edgeBoundErrors(actual, expectedCropped, shot.w, shot.h, 64).offEdge, 0, 'differences stay edge-only');

  // Device pixel ratio: at 2x the same labels stage a ~2x wider raster.
  const { page: page2, consoleErrors: errors2 } = await openPage(browser, { deviceScaleFactor: 2 });
  await startCapture(page2);
  await uploadFont(page2, FONT_FAMILY, OTF());
  await settle(page2, 10);
  const retina = await stopCapture(page2);
  assert.equal(await page2.evaluate(() => window.devicePixelRatio), 2, 'the page runs at 2x');
  assert.ok(retina.n > 0, `the 2x pass staged label boxes (${retina.n})`);
  assert.ok(retina.w >= base.w * 1.8,
    `label rasters scale with the device pixel ratio (${base.w} -> ${retina.w})`);
  assert.equal((await glFlags(page2)).glError, 0);
  assert.deepEqual(errors2, []);
  assert.deepEqual(consoleErrors, []);
});

test('a face without obtainable outlines falls back explicitly and stays bounded', async t => {
  const { page, consoleErrors } = await open(t);
  assert.ok(existsSync(WOFF2), 'the woff2 test face is installed');
  await uploadFont(page, FONT_FAMILY, OTF());
  await uploadFont(page, FALLBACK_FAMILY, { name: 'TessWoff2QA.woff2', mimeType: 'font/woff2', buffer: readFileSync(WOFF2) });
  await settle(page, 10);
  const before = await snapshot(page);

  const run = await tracedMake(page, { key: 'chromium-woff2', text: 'Hello', fontPx: 20, family: FALLBACK_FAMILY });
  assert.ok(run.entry, 'the fallback still produces an atlas entry');
  const made = delta(run.before, run.afterMake);
  assert.equal(made.fillText, 1, 'the documented fallback paints with fillText()');
  assert.equal(made.strokeText, 0, 'the fallback does not stroke');
  assert.equal(made.shots, 0, 'no tessellated pixels are staged for the fallback');
  assert.equal(run.statsAfterMake.canvasFallback, before.canvasFallback + 1,
    `exactly one fallback recorded (before ${JSON.stringify(before)}, after ${JSON.stringify(run.statsAfterMake)})`);
  assert.equal(run.statsAfterMake.fallbackReason, 'face-not-parseable', 'the reason names the unparseable face');
  assert.equal(run.statsAfterMake.tessellated, before.tessellated, 'the fallback stages no tessellated raster');

  // The fallback is bounded: the supported family still tessellates afterwards.
  const good = await tracedMake(page, { key: 'chromium-after-fallback', text: 'OBe', fontPx: 24, family: FONT_FAMILY });
  const goodMade = delta(good.before, good.afterMake);
  assert.equal(goodMade.fillText, 0, 'the supported path stays Canvas-free after a fallback');
  assert.equal(goodMade.shots, 1, 'the supported path stages its raster');
  assert.ok(good.statsAfterMake.tessellated > run.stats.tessellated, 'tessellation resumes for supported faces');
  assert.equal((await glFlags(page)).glError, 0);
  assert.deepEqual(consoleErrors, []);
});
