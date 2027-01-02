// Real-Chromium regression suite for the opt-in WebGL backend.
//
// The jsdom suite (tests/render-backend.test.mjs) drives a *mock* GL context, so
// it can only prove the code paths run — not that anything is actually
// rasterised, that camera/hit-test geometry agree with the composited pixels, or
// that real GL errors, texture limits and context loss behave. These tests run
// the shipped index.html in Chromium with a real (SwiftShader) WebGL 1 context,
// decode the composited PNG of the canvas, and assert on real pixels.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import test from 'node:test';
import { chromium } from 'playwright';
import bundledChromium from '@sparticuz/chromium';

const GRAPH = {
  version: 2,
  title: 'webgl-audit',
  mode: 'select',
  nodes: [
    { id: 'n1', label: 'Alpha', x: -220, y: -120, order: 0, shape: 'circle', color: '#0ea5e9', width: 90, height: 60 },
    { id: 'n2', label: 'Beta', x: 220, y: -120, order: 1, shape: 'square', color: '#22c55e', width: 90, height: 60 },
    { id: 'n3', label: 'Gamma', x: 0, y: 140, order: 2, shape: 'diamond', color: '#f59e0b', width: 90, height: 60 },
  ],
  edges: [
    { id: 'e1', from: 'n1', to: 'n2', directed: true, direction: 'directed', weight: '3', label: 'ab', type: '', color: '#94a3b8', strokeStyle: 'solid' },
    { id: 'e2', from: 'n2', to: 'n3', directed: true, direction: 'directed', weight: '7', label: 'bc', type: '', color: '#f472b6', strokeStyle: 'dashed' },
    { id: 'e3', from: 'n3', to: 'n1', directed: false, direction: 'undirected', weight: '1', label: '', type: '', color: '#38bdf8' },
  ],
  customAttributes: [],
  graphCustom: {},
  settings: { renderBackend: 'webgl' },
};

async function launch(t) {
  const dir = process.env.BROWSER_DIR;
  bundledChromium.setGraphicsMode = true;
  const args = bundledChromium.args.filter(arg => arg !== '--single-process' && arg !== '--in-process-gpu' && !arg.startsWith('--headless='));
  const libDirs = [dir, dir ? join(dir, 'lib') : '', '/tmp', '/tmp/lib', '/tmp/al2023/lib'].filter(Boolean);
  const env = {
    ...process.env,
    LD_LIBRARY_PATH: [...libDirs, process.env.LD_LIBRARY_PATH || ''].filter(Boolean).join(':'),
    FONTCONFIG_FILE: process.env.FONTCONFIG_FILE || (dir && dir !== '/tmp' ? join(dir, 'fonts.conf') : '/tmp/fonts/fonts.conf'),
    VK_ICD_FILENAMES: process.env.VK_ICD_FILENAMES || (dir && existsSync(join(dir, 'vk_swiftshader_icd.json')) ? join(dir, 'vk_swiftshader_icd.json') : '/tmp/al2023/vk_swiftshader_icd.json'),
  };
  const browser = await chromium.launch({
    executablePath: dir ? join(dir, 'chromium') : await bundledChromium.executablePath(),
    args,
    env,
  });
  t.after(() => browser.close());
  return browser;
}

const settle = (page, frames = 4) => page.evaluate(n => new Promise(res => {
  let i = 0;
  const tick = () => (++i >= n ? res() : requestAnimationFrame(tick));
  requestAnimationFrame(tick);
}), frames);

/**
 * Wait for the autosave to reach localStorage. The app debounces writes, so a
 * fixed number of animation frames is not enough to observe a committed edit.
 */
async function savedGraph(page, predicate, timeout = 4000) {
  const src = predicate.toString();
  await page.waitForFunction(src => {
    try {
      const g = JSON.parse(localStorage.getItem('graph-editor-pro-v2'));
      return new Function('g', `return (${src})(g)`)(g);
    } catch { return false; }
  }, src, { timeout });
  return page.evaluate(() => JSON.parse(localStorage.getItem('graph-editor-pro-v2')));
}

async function open(t, { graph = GRAPH, patch = null, deviceScaleFactor = 1 } = {}) {
  const browser = await launch(t);
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 1000 }, deviceScaleFactor });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
  if (patch) await page.addInitScript(patch);
  await page.goto(new URL('../../index.html', import.meta.url).href);
  await page.evaluate(g => localStorage.setItem('graph-editor-pro-v2', JSON.stringify(g)), graph);
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('#graphGlCanvas'));
  await settle(page);
  return { page, consoleErrors };
}

/** Minimal PNG (8-bit RGB/RGBA, non-interlaced) decoder — Playwright screenshots only. */
function decodePng(buf) {
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
      assert.equal(bitDepth, 8, 'screenshot PNG is 8-bit');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(channels, `unsupported PNG color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const line = raw.subarray(p, p + stride); p += stride;
    const cur = Buffer.from(line);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      switch (filter) {
        case 1: cur[x] = (cur[x] + a) & 255; break;
        case 2: cur[x] = (cur[x] + b) & 255; break;
        case 3: cur[x] = (cur[x] + ((a + b) >> 1)) & 255; break;
        case 4: {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          cur[x] = (cur[x] + pr) & 255; break;
        }
        default: break;
      }
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { width, height, channels, data: out };
}

const hex = v => [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)];

/** Screenshot an element and summarise its pixels; optionally locate a colour blob. */
async function pixels(page, selector, { probeColors = [] } = {}) {
  const shot = await page.locator(selector).screenshot();
  const img = decodePng(shot);
  const { width, height, channels, data } = img;
  let nonEmpty = 0, total = 0;
  const hist = new Map();
  const blobs = new Map(probeColors.map(c => [c, { n: 0, sx: 0, sy: 0 }]));
  const targets = probeColors.map(c => [c, hex(c)]);
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * channels;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const a = channels === 4 ? data[i + 3] : 255;
      total++;
      // Anything differing from the canvas background is "painted".
      if (a > 8 && (r > 8 || g > 8 || b > 8)) nonEmpty++;
      const key = `${r >> 4},${g >> 4},${b >> 4}`;
      hist.set(key, (hist.get(key) || 0) + 1);
      for (const [hexKey, [tr, tg, tb]] of targets) {
        if (Math.abs(r - tr) <= 26 && Math.abs(g - tg) <= 26 && Math.abs(b - tb) <= 26) {
          const blob = blobs.get(hexKey);
          blob.n++; blob.sx += x; blob.sy += y;
        }
      }
    }
  }
  const found = {};
  for (const [k, v] of blobs) found[k] = v.n ? { count: v.n, x: Math.round(v.sx / v.n), y: Math.round(v.sy / v.n) } : null;
  return { width, height, nonEmpty, total, distinct: hist.size, blobs: found, hist };
}

const backend = page => page.evaluate(() => ({
  select: document.getElementById('renderBackendSelect')?.value,
  status: document.getElementById('renderBackendStatus')?.textContent || '',
  wrapClass: document.getElementById('canvasWrap')?.className || '',
  canvasDisplay: getComputedStyle(document.getElementById('graphGlCanvas')).display,
  a11y: document.getElementById('graphA11yLayer')?.textContent || '',
  svgNodes: document.querySelectorAll('#nodesLayer .node').length,
  svgEdges: document.querySelectorAll('#edgesLayer .edge').length,
}));

const glFlags = page => page.evaluate(() => {
  const c = document.getElementById('graphGlCanvas');
  // The app prefers a WebGL2 context; a mismatched-mode getContext() on an
  // already-bound canvas returns null, so probe in the app's order.
  const gl = c.getContext('webgl2') || c.getContext('webgl');
  let err = -1;
  if (gl) err = gl.getError();
  return { glError: err, lost: gl ? gl.isContextLost() : true, w: c.width, h: c.height };
});

// ---------------------------------------------------------------------------
// Hardened pixel-probe helpers (PR #71 regression tests). They were built for
// CI's real Chrome against the sandbox' SwiftShader Chromium: fixed canvas
// coordinates and unhidden HUD chrome made pixel assertions flaky or, worse,
// silently wrong (gizmo-bounds rgba(34,211,238,.5) faked an edge-reanchor
// delta for months by splitting the probed blob).
// ---------------------------------------------------------------------------

/** Count pixels close to `color` inside a screenshot-space rect. */
async function regionCount(page, selector, rect, color) {
  const shot = await page.locator(selector).screenshot();
  const img = decodePng(shot);
  const [tr, tg, tb] = hex(color);
  let n = 0;
  const x0 = Math.max(0, rect.x0 | 0), x1 = Math.min(img.width, rect.x1 | 0);
  const y0 = Math.max(0, rect.y0 | 0), y1 = Math.min(img.height, rect.y1 | 0);
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * img.width + x) * img.channels;
      if (Math.abs(img.data[i] - tr) <= 26 && Math.abs(img.data[i + 1] - tg) <= 26 && Math.abs(img.data[i + 2] - tb) <= 26) n++;
    }
  }
  return n;
}

const a11ySel = page => page.evaluate(() => document.getElementById('graphA11yLayer')?.textContent || '');

/** Dispatch pointer/wheel events in ONE task so queueRender coalesces them into a single pass. */
function coalescedInput(page, { down, up, wheel }) {
  return page.evaluate(({ down, up, wheel }) => {
    const canvas = document.getElementById('graphGlCanvas');
    const rect = canvas.getBoundingClientRect();
    const at = (p) => ({ bubbles: true, cancelable: true, clientX: rect.left + p.x, clientY: rect.top + p.y, pointerId: 7, isPrimary: true, pointerType: 'mouse', button: 0, buttons: 1 });
    if (down) canvas.dispatchEvent(new PointerEvent('pointerdown', at(down)));
    if (up) canvas.dispatchEvent(new PointerEvent('pointerup', at(up)));
    if (wheel) canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: rect.left + wheel.x, clientY: rect.top + wheel.y, deltaY: wheel.deltaY ?? -240 }));
  }, { down, up, wheel });
}

/**
 * Centroid + count of the LARGEST connected component of pixels close to
 * `color`, in screenshot space. Whole-image centroids are not usable: the
 * app's cursor-following toolbar is rendered over the canvas in element
 * screenshots and its accent (#0ea5e9 / #94a3b8 icons / white text) merges
 * with same-coloured node blobs, dragging the centroid onto UI chrome.
 */
async function blob(page, selector, color) {
  const shot = await page.locator(selector).screenshot();
  const img = decodePng(shot);
  const [tr, tg, tb] = hex(color);
  const step = 2;
  const gw = Math.ceil(img.width / step), gh = Math.ceil(img.height / step);
  const mask = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const x = gx * step, y = gy * step;
      const i = (y * img.width + x) * img.channels;
      if (Math.abs(img.data[i] - tr) <= 26 && Math.abs(img.data[i + 1] - tg) <= 26 && Math.abs(img.data[i + 2] - tb) <= 26) mask[gy * gw + gx] = 1;
    }
  }
  let best = null;
  const stack = new Int32Array(gw * gh);
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s]) continue;
    let sp = 0; stack[sp++] = s; mask[s] = 0;
    let n = 0, sx = 0, sy = 0, x0 = gw, x1 = -1, y0 = gh, y1 = -1;
    while (sp > 0) {
      const p = stack[--sp];
      const gx = p % gw, gy = (p / gw) | 0;
      n++; sx += gx * step; sy += gy * step;
      if (gx < x0) x0 = gx; if (gx > x1) x1 = gx;
      if (gy < y0) y0 = gy; if (gy > y1) y1 = gy;
      if (gx > 0 && mask[p - 1]) { mask[p - 1] = 0; stack[sp++] = p - 1; }
      if (gx < gw - 1 && mask[p + 1]) { mask[p + 1] = 0; stack[sp++] = p + 1; }
      if (gy > 0 && mask[p - gw]) { mask[p - gw] = 0; stack[sp++] = p - gw; }
      if (gy < gh - 1 && mask[p + gw]) { mask[p + gw] = 0; stack[sp++] = p + gw; }
    }
    if (!best || n > best.count) best = { count: n, x: sx / n, y: sy / n, w: (x1 - x0 + 1) * step, h: (y1 - y0 + 1) * step };
  }
  return best;
}

/**
 * Hide the floating HUD and transform overlays (mode FAB, selection/edge/gizmo
 * tool rows, zoom controls, status/stats pills, gizmo layer) before pixel
 * work: their accents (#0ea5e9 button, #94a3b8 icons, #22d3ee highlights /
 * active tool / gizmo-box-accent / dashed gizmo-bounds rgba(34,211,238,.5),
 * white captions) sit over the canvas in element screenshots and skew colour
 * probes. visibility keeps layout stable so canvas-relative coordinates still
 * line up afterwards. (#zoom-controls is a CLASS in the template —
 * .zoom-controls — not an id.)
 */
function hideHud(page) {
  return page.evaluate(() => {
    for (const el of document.querySelectorAll('.canvas-hud, .mode-fab, .sel-tools, .edge-tools, .gizmo-tools, .zoom-controls, #statusPill, #statsPill, #gizmoLayer')) {
      el.style.visibility = 'hidden';
    }
  });
}

/**
 * Tap a guaranteed-empty canvas spot: scan the composited screenshot for a
 * pure-background row (grid lines included) across the middle half of the
 * canvas and tap there. Fixed coordinates are not portable — the fitted band
 * of a dense graph moves with font metrics, so a spot that is empty in one
 * browser can sit on a node or label in another.
 */
async function tapEmpty(page, xFrac) {
  const img = decodePng(await page.locator('#graphGlCanvas').screenshot());
  const x0 = Math.floor(img.width * 0.25), x1 = Math.floor(img.width * 0.75);
  for (let y = img.height - 6; y > img.height * 0.25; y -= 4) {
    let clean = true;
    for (let x = x0; x < x1; x += 4) {
      const i = (y * img.width + x) * img.channels;
      if (Math.abs(img.data[i] - 2) > 30 || Math.abs(img.data[i + 1] - 6) > 30 || Math.abs(img.data[i + 2] - 23) > 30) { clean = false; break; }
    }
    if (clean) {
      const pt = { x: Math.round(img.width * xFrac), y };
      await coalescedInput(page, { down: pt, up: pt });
      return pt;
    }
  }
  throw new Error('no empty-canvas row found to tap');
}

test('webgl: backend activates, canvas is visible, real pixels are rasterised', async t => {
  const { page, consoleErrors } = await open(t);
  const b = await backend(page);
  assert.equal(b.select, 'webgl');
  assert.match(b.wrapClass, /webgl-active/);
  assert.equal(b.canvasDisplay, 'block', 'GL canvas must be visible in webgl mode');
  const contextAttributes = await page.evaluate(() => (document.getElementById('graphGlCanvas').getContext('webgl2') || document.getElementById('graphGlCanvas').getContext('webgl'))?.getContextAttributes());
  assert.equal(contextAttributes?.alpha, false, 'the visible WebGL canvas uses an opaque drawing buffer');
  assert.equal(b.svgNodes, 0, 'no per-node SVG DOM in webgl mode');
  assert.match(b.a11y, /Graph \(WebGL\): 3 nodes, 3 edges/);

  const flags = await glFlags(page);
  assert.equal(flags.glError, 0, 'no GL error after rendering');
  assert.equal(flags.lost, false);

  const px = await pixels(page, '#graphGlCanvas', { probeColors: ['#0ea5e9', '#22c55e', '#f59e0b'] });
  assert.ok(px.nonEmpty > px.total * 0.02, `expected the canvas to be painted, got ${px.nonEmpty}/${px.total}`);
  assert.ok(px.distinct >= 4, `expected several distinct colours, got ${px.distinct}`);
  assert.ok(px.blobs['#0ea5e9']?.count > 50, 'circle node fill (Alpha, #0ea5e9) is on screen');
  assert.ok(px.blobs['#22c55e']?.count > 50, 'square node fill (Beta, #22c55e) is on screen');
  assert.ok(px.blobs['#f59e0b']?.count > 50, 'diamond node fill (Gamma, #f59e0b) is on screen');
  assert.deepEqual(consoleErrors, []);
});

test('webgl: opaque canvas preserves the selected background beneath the GL grid', async t => {
  const graph = {
    version: 2, title: 'opaque-canvas-background', mode: 'select', nodes: [], edges: [],
    settings: { renderBackend: 'webgl', canvasBgColor: '#123456', graphDefaults: { labelsPolicy: 'off' } },
  };
  const { page, consoleErrors } = await open(t, { graph });
  const attrs = await page.evaluate(() => (document.getElementById('graphGlCanvas').getContext('webgl2') || document.getElementById('graphGlCanvas').getContext('webgl'))?.getContextAttributes());
  assert.equal(attrs?.alpha, false, 'opaque output avoids a full-canvas alpha composite');
  const bgCount = await regionCount(page, '#graphGlCanvas', { x0: 0, y0: 0, x1: 1200, y1: 800 }, '#123456');
  assert.ok(bgCount > 100, `blank canvas pixels retain the selected background color (${bgCount} sampled pixels)`);
  assert.equal((await glFlags(page)).glError, 0);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: atlas-backed node uses an unmasked textured quad and remains visible', async t => {
  const graph = {
    version: 2, title: 'textured-quad-node', mode: 'select',
    nodes: [{ id: 'only', label: '', x: 0, y: 0, order: 0, shape: 'circle', color: '#0ea5e9', width: 90, height: 60 }],
    edges: [],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };
  const { page, consoleErrors } = await open(t, {
    graph,
    patch: () => {
      window.__texturedQuadIndexCounts = [];
      const isTextured = gl => {
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        return Boolean(program && gl.getUniformLocation(program, 'uTex'));
      };
      // The app prefers a WebGL2 context, whose prototype carries its own
      // draw methods — hook every prototype that owns them (an inherited
      // method is already covered by the base-prototype hook).
      const glProtos = [WebGLRenderingContext.prototype];
      if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
      for (const proto of glProtos) {
        for (const method of ['drawArrays', 'drawElements']) {
          if (!Object.prototype.hasOwnProperty.call(proto, method)) continue;
          const draw = proto[method];
          proto[method] = function (...args) {
            if (isTextured(this)) window.__texturedQuadIndexCounts.push(args[method === 'drawArrays' ? 2 : 1]);
            return draw.apply(this, args);
          };
        }
      }
    },
  });
  await settle(page, 4);
  const counts = await page.evaluate(() => window.__texturedQuadIndexCounts.slice());
  assert.ok(counts.length > 0, 'the atlas-backed node uses the unmasked textured path');
  assert.ok(counts.every(count => count === 6), `one node contributes exactly two sprite triangles (vertex counts: ${counts.join(',')})`);
  const px = await pixels(page, '#graphGlCanvas', { probeColors: ['#0ea5e9'] });
  assert.ok(px.blobs['#0ea5e9']?.count > 50, 'the textured quad preserves the circle sprite pixels');
  assert.deepEqual(await glFlags(page).then(f => f.glError), 0, 'textured-quad path remains GL-error-free');
  assert.deepEqual(consoleErrors, []);
});

test('webgl: node hit-testing/selection agrees with the painted pixels', async t => {
  const { page, consoleErrors } = await open(t);
  const box = await page.locator('#graphGlCanvas').boundingBox();
  const px = await pixels(page, '#graphGlCanvas', { probeColors: ['#f59e0b'] });
  const blob = px.blobs['#f59e0b'];
  assert.ok(blob, 'Gamma is painted');
  // Click exactly where Gamma was painted. (Screenshot is 1:1 with CSS px here.)
  await page.mouse.move(box.x + blob.x, box.y + blob.y);
  await page.mouse.down();
  await settle(page, 2);
  await page.mouse.up();
  await settle(page, 4);

  const sel = await page.evaluate(() => ({
    panel: document.getElementById('selectionPanel')?.textContent || '',
    a11y: document.getElementById('graphA11yLayer')?.textContent || '',
  }));
  assert.match(sel.a11y, /Selected: 1 nodes/, 'geometry hit-test selected the node under the cursor');
  assert.match(sel.panel, /Gamma|Label|Type/i, 'selection panel describes the clicked node');

  // Drag it and confirm the pixels move with the drag (retained-buffer path).
  await page.mouse.move(box.x + blob.x, box.y + blob.y);
  await page.mouse.down();
  await page.mouse.move(box.x + blob.x + 140, box.y + blob.y + 60, { steps: 10 });
  await page.mouse.up();
  await settle(page, 4);
  const moved = await pixels(page, '#graphGlCanvas', { probeColors: ['#f59e0b'] });
  assert.ok(moved.blobs['#f59e0b'], 'dragged node still painted');
  assert.ok(moved.blobs['#f59e0b'].x > blob.x + 60, `node followed the drag (${blob.x} -> ${moved.blobs['#f59e0b'].x})`);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: small-node self-loop apex remains hit-testable outside the cheap-reject band', async t => {
  const graph = structuredClone(GRAPH);
  graph.nodes = [{ id: 'tiny', label: '', x: 0, y: 0, order: 0, shape: 'circle', color: '#020617', width: 10, height: 10, strokeSize: 0 }];
  graph.edges = [{ id: 'loop', from: 'tiny', to: 'tiny', directed: false, direction: 'undirected', weight: '', label: '', color: '#ff00ff', strokeSize: 3 }];
  graph.settings.graphDefaults = { ...(graph.settings.graphDefaults || {}), edgeWeightMode: 'none', labelsPolicy: 'on' };
  const { page, consoleErrors } = await open(t, { graph });
  const box = await page.locator('#graphGlCanvas').boundingBox();
  const shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  let apex = null;
  for (let y = 0; y < shot.height; y++) {
    for (let x = 0; x < shot.width; x++) {
      const i = (y * shot.width + x) * shot.channels;
      const r = shot.data[i], g = shot.data[i + 1], b = shot.data[i + 2];
      if (r > 150 && b > 150 && g < 100) { apex = { x, y }; break; }
    }
    if (apex) break;
  }
  assert.ok(apex, 'self-loop renders magenta pixels');
  await page.mouse.click(box.x + apex.x, box.y + apex.y);
  await settle(page, 4);
  const a11y = await page.locator('#graphA11yLayer').textContent();
  assert.match(a11y, /Selected: 0 nodes, 1 edges/, `clicking the loop apex selects its edge: ${a11y}`);
  assert.equal((await glFlags(page)).glError, 0);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: distant parallel lanes on tiny nodes remain hit-testable', async t => {
  const graph = structuredClone(GRAPH);
  graph.nodes = [
    { id: 'left', label: '', x: -20, y: 0, order: 0, shape: 'circle', color: '#020617', width: 10, height: 10, strokeSize: 0 },
    { id: 'right', label: '', x: 20, y: 0, order: 1, shape: 'circle', color: '#020617', width: 10, height: 10, strokeSize: 0 },
  ];
  graph.edges = Array.from({ length: 12 }, (_, i) => ({ id: `lane-${i}`, from: 'left', to: 'right', directed: false, direction: 'undirected', weight: '', label: '', color: '#ff00ff', strokeSize: 3 }));
  graph.settings.graphDefaults = { ...(graph.settings.graphDefaults || {}), edgeWeightMode: 'none', labelsPolicy: 'on' };
  const { page, consoleErrors } = await open(t, { graph });
  const box = await page.locator('#graphGlCanvas').boundingBox();
  const shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  let outerLane = null;
  for (let y = 0; y < shot.height; y++) {
    for (let x = 0; x < shot.width; x++) {
      const i = (y * shot.width + x) * shot.channels;
      const r = shot.data[i], g = shot.data[i + 1], b = shot.data[i + 2];
      if (r > 150 && b > 150 && g < 100) { outerLane = { x, y }; break; }
    }
    if (outerLane) break;
  }
  assert.ok(outerLane, 'parallel lanes render magenta pixels');
  await page.mouse.click(box.x + outerLane.x, box.y + outerLane.y);
  await settle(page, 4);
  const a11y = await page.locator('#graphA11yLayer').textContent();
  assert.match(a11y, /Selected: 0 nodes, 1 edges/, `clicking an outer lane selects an edge: ${a11y}`);
  assert.equal((await glFlags(page)).glError, 0);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: grid color-only edits repaint the retained grid', async t => {
  const { page, consoleErrors } = await open(t);
  const canvas = page.locator('#canvasWrap');
  const before = await canvas.screenshot();
  await page.evaluate(() => {
    const input = document.getElementById('gridMinorColor');
    input.value = '#ff0000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle(page, 6);
  const after = await canvas.screenshot();
  assert.ok(!after.equals(before), 'the changed minor-grid color reaches the composited graph viewport');
  const backdrop = await page.evaluate(() => getComputedStyle(document.getElementById('gridLayer')).backgroundImage);
  assert.equal(backdrop, 'none', 'WebGL grid colors are not painted through a CSS gradient backdrop');
  assert.equal((await glFlags(page)).glError, 0);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: empty scene draws the world grid through the retained WebGL segment', async t => {
  const graph = {
    version: 2, title: 'webgl-grid-segment', mode: 'select', nodes: [], edges: [],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };
  const { page, consoleErrors } = await open(t, {
    graph,
    patch: () => {
      window.__gridDrawCalls = 0;
      // Hook both GL prototypes: the app prefers WebGL2, whose draw methods
      // live on WebGL2RenderingContext.prototype (see textured-quad test).
      const glProtos = [WebGLRenderingContext.prototype];
      if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
      for (const proto of glProtos) {
        for (const method of ['drawArrays', 'drawElements']) {
          if (!Object.prototype.hasOwnProperty.call(proto, method)) continue;
          const draw = proto[method];
          proto[method] = function (...args) {
            window.__gridDrawCalls++;
            return draw.apply(this, args);
          };
        }
      }
    },
  });
  await page.evaluate(() => {
    const main = document.querySelector('.main');
    if (main) main.classList.remove('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
  });
  await settle(page, 6);
  const first = await page.evaluate(() => ({
    draws: window.__gridDrawCalls,
    image: getComputedStyle(document.getElementById('gridLayer')).backgroundImage,
    error: (document.getElementById('graphGlCanvas').getContext('webgl2') || document.getElementById('graphGlCanvas').getContext('webgl'))?.getError() ?? null,
  }));
  await page.evaluate(() => document.getElementById('btnZoomIn')?.click());
  await settle(page, 6);
  const box = await page.locator('#canvasWrap').boundingBox();
  const panX = box.x + box.width / 2, panY = box.y + box.height / 2;
  await page.mouse.move(panX, panY);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(panX + 40, panY + 25, { steps: 3 });
  await page.mouse.up({ button: 'middle' });
  await settle(page, 6);
  const afterCameraMotion = await page.evaluate(() => ({
    draws: window.__gridDrawCalls,
    image: getComputedStyle(document.getElementById('gridLayer')).backgroundImage,
    error: (document.getElementById('graphGlCanvas').getContext('webgl2') || document.getElementById('graphGlCanvas').getContext('webgl'))?.getError() ?? null,
  }));
  assert.ok(first.draws > 0, `an empty graph still submits the grid through WebGL: ${JSON.stringify(first)}`);
  assert.equal(first.image, 'none', 'the grid is not rasterized as a CSS gradient');
  assert.ok(afterCameraMotion.draws > first.draws, 'pan and zoom redraw the retained WebGL grid');
  assert.equal(afterCameraMotion.image, 'none', 'camera updates do not move or repaint a CSS grid backdrop');
  assert.equal(first.error, 0, 'the retained GL grid starts without WebGL errors');
  assert.equal(afterCameraMotion.error, 0, 'camera-updated GL grid remains error-free');
  assert.deepEqual(consoleErrors, []);
});

test('webgl: visible text quads on one atlas page stay batched across offscreen labels', async t => {
  const graph = {
    version: 2, title: 'text-frustum-batch', mode: 'select',
    nodes: Array.from({ length: 20 }, (_, i) => ({
      id: `n${i}`, label: 'OBe', x: i % 2 ? 5000 + i * 100 : 0, y: 0, order: i,
      shape: 'circle', color: '#0ea5e9', width: 80, height: 60,
      labelFont: 'Arial', labelSize: 24, labelColor: '#ffffff',
    })),
    edges: [],
    settings: {
      renderBackend: 'webgl',
      graphDefaults: { labelsPolicy: 'on' },
      camera: { x: -500, y: -300, w: 1000, h: 600 },
    },
  };
  const { page, consoleErrors } = await open(t, {
    graph,
    patch: () => {
      window.__textDraws = 0;
      window.__textVerts = 0;
      window.__allDraws = 0;
      window.__textDrawsByFrame = {};
      window.__drawFrame = 0;
      const originalRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => originalRaf(timestamp => {
        window.__drawFrame++;
        callback(timestamp);
      });
      const isTextured = gl => {
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const location = program && gl.getUniformLocation(program, 'uUseTex');
        if (location) return Number(gl.getUniform(program, location)) > 0.5;
        return Boolean(program && gl.getUniformLocation(program, 'uTex'));
      };
      // Hook both GL prototypes (app prefers WebGL2; see textured-quad test).
      const glProtos = [WebGLRenderingContext.prototype];
      if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
      for (const proto of glProtos) {
        for (const method of ['drawArrays', 'drawElements']) {
          if (!Object.prototype.hasOwnProperty.call(proto, method)) continue;
          const draw = proto[method];
          proto[method] = function (...args) {
            window.__allDraws++;
            if (isTextured(this)) {
              window.__textDraws++;
              window.__textVerts += method === 'drawElements' ? args[1] : args[2];
              const frame = window.__drawFrame || 0;
              window.__textDrawsByFrame[frame] = (window.__textDrawsByFrame[frame] || 0) + 1;
            }
            return draw.apply(this, args);
          };
        }
      }
    },
  });
  await page.evaluate(() => {
    window.__textDraws = 0;
    window.__textVerts = 0;
    window.__allDraws = 0;
    window.__textDrawsByFrame = {};
    const main = document.querySelector('.main');
    if (main) main.classList.remove('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
    document.getElementById('btnZoomIn')?.click();
  });
  await settle(page, 6);
  const result = await page.evaluate(() => ({
    draws: window.__textDraws,
    verts: window.__textVerts,
    allDraws: window.__allDraws,
    maxDrawsPerFrame: Math.max(0, ...Object.values(window.__textDrawsByFrame || {})),
    backend: document.getElementById('renderBackendSelect')?.value,
    error: (document.getElementById('graphGlCanvas').getContext('webgl2') || document.getElementById('graphGlCanvas').getContext('webgl'))?.getError() ?? null,
  }));
  assert.ok(result.verts >= 120, `ten visible nodes and labels remain submitted: ${JSON.stringify(result)}`);
  assert.ok(result.maxDrawsPerFrame <= 4, `same-page text/node batches do not fragment by offscreen glyph (${JSON.stringify(result)})`);
  assert.equal(result.error, 0, 'indexed text batching leaves WebGL error-free');
  assert.deepEqual(consoleErrors, []);
});

test('webgl: no-uint text index fallback chunks large label pools into bounded 16-bit draws', async t => {
  const browser = await launch(t);
  const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 900 } });
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const scriptStart = html.indexOf('<script>');
  const scriptBody = scriptStart >= 0 ? scriptStart + '<script>'.length : -1;
  const closureAt = html.lastIndexOf('})();');
  assert.ok(scriptBody > 0 && closureAt > scriptBody, 'built app script and closure are available');
  const instrument = `
    window.__fallbackTextDraws = [];
    // This test exercises the WebGL1 no-OES_element_index_uint fallback, so
    // refuse WebGL2 contexts and let the app settle for WebGL1 as it does on
    // WebGL2-less browsers; then suppress the uint extension on whichever
    // GL prototype the app ends up using.
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, attrs) {
      if (type === 'webgl2') return null;
      return originalGetContext.call(this, type, attrs);
    };
    const glProtos = [WebGLRenderingContext.prototype];
    if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
    for (const glProto of glProtos) {
      if (Object.prototype.hasOwnProperty.call(glProto, 'getExtension')) {
        const originalGetExtension = glProto.getExtension;
        glProto.getExtension = function(name) {
          if (name === 'OES_element_index_uint') return null;
          return originalGetExtension.call(this, name);
        };
      }
      if (Object.prototype.hasOwnProperty.call(glProto, 'drawElements')) {
        const originalDrawElements = glProto.drawElements;
        glProto.drawElements = function(mode, count, type, offset) {
          window.__fallbackTextDraws.push({ mode, count, type, offset });
          return originalDrawElements.call(this, mode, count, type, offset);
        };
      }
    }
  `;
  const hookedHtml = html.slice(0, scriptBody) + instrument + html.slice(scriptBody, closureAt)
    + 'window.__fallbackHook = { state, graphGl, graphGlRender };\n' + html.slice(closureAt);
  await page.setContent(hookedHtml, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__fallbackHook));
  await page.evaluate(() => {
    const hook = window.__fallbackHook;
    hook.state.settings.renderBackend = 'webgl';
    hook.state.settings.graphDefaults = { ...(hook.state.settings.graphDefaults || {}), labelsPolicy: 'on' };
    hook.state.nodes = Array.from({ length: 16_400 }, (_, i) => ({
      id: `fallback-${i}`, label: 'X', x: 0, y: 0, order: i,
      shape: 'rect', color: '#0ea5e9', width: 20, height: 20,
    }));
    hook.state.edges = [];
    hook.graphGl.textCache?.clear();
    window.__fallbackTextDraws.length = 0;
    hook.graphGlRender();
  });
  await settle(page, 8);
  const result = await page.evaluate(() => {
    const hook = window.__fallbackHook;
    const gl = document.getElementById('graphGlCanvas').getContext('webgl2') || document.getElementById('graphGlCanvas').getContext('webgl');
    return {
      slots: hook.graphGl.textPool?.slotCount || 0,
      draws: window.__fallbackTextDraws,
      error: gl.getError(),
    };
  });
  assert.equal(result.slots, 16_400, 'the scene crosses the 16,384-quad Uint16 boundary');
  // The no-uint test graph also has a large indexed node-mesh draw now. It
  // precedes labels in the frame; assert against the final pair, which is the
  // text segment being tested here.
  assert.ok(result.draws.length >= 4,
    `large node and text meshes are split into bounded 16-bit chunks (${JSON.stringify(result.draws)})`);
  assert.deepEqual(result.draws.slice(-2).map(draw => [draw.count, draw.type]), [[98_304, 0x1403], [96, 0x1403]],
    `the large text quad batch uses the expected bounded UNSIGNED_SHORT chunks (${JSON.stringify(result.draws)})`);
  assert.equal(result.error, 0, 'chunked fallback leaves WebGL error-free');
});

async function colorBounds(page, selector, color) {
  const img = decodePng(await page.locator(selector).screenshot());
  const [tr, tg, tb] = hex(color);
  let count = 0, minX = img.width, maxX = -1, minY = img.height, maxY = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * img.channels;
    if (Math.abs(img.data[i] - tr) <= 80 && Math.abs(img.data[i + 1] - tg) <= 100 && Math.abs(img.data[i + 2] - tb) <= 80) {
      count++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  return count ? { count, width: maxX - minX + 1, height: maxY - minY + 1 } : null;
}

test('webgl: node labels keep their size when returning from point LOD', async t => {
  const graph = {
    version: 2, title: 'lod-label-size', mode: 'select', nodes: [
      { id: 'label', label: 'Label size probe', x: 0, y: 0, order: 0, shape: 'circle', width: 90, height: 60, labelSize: 24, labelColor: '#ff00ff' },
    ], edges: [], customAttributes: [], graphCustom: {},
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' } },
  };
  const { page } = await open(t, { graph });
  const box = await page.locator('#canvasWrap').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let beforeLod = null;
  let enteredLod = false;
  for (let i = 0; i < 50; i++) {
    await page.mouse.wheel(0, 240);
    await settle(page, 3);
    const summary = await page.locator('#graphA11yLayer').textContent();
    if (/zoomed out/i.test(summary)) { enteredLod = true; break; }
    beforeLod = await colorBounds(page, '#graphGlCanvas', '#ff00ff');
  }
  assert.ok(enteredLod, 'real wheel input crosses into point/line LOD');
  assert.ok(beforeLod?.count > 0, 'the node label is visible immediately before LOD');
  await page.mouse.wheel(0, -240);
  await settle(page, 4);
  assert.doesNotMatch(await page.locator('#graphA11yLayer').textContent(), /zoomed out/i, 'one reverse wheel step restores normal rendering');
  const afterLod = await colorBounds(page, '#graphGlCanvas', '#ff00ff');
  assert.ok(afterLod?.count > 0, 'the node label is visible after restoring normal rendering');
  for (const dimension of ['width', 'height']) {
    const delta = Math.abs(afterLod[dimension] - beforeLod[dimension]);
    assert.ok(delta <= Math.max(3, beforeLod[dimension] * 0.15), `label ${dimension} stays stable across the LOD boundary (${beforeLod[dimension]} -> ${afterLod[dimension]})`);
  }
  assert.equal((await glFlags(page)).glError, 0);
});

test('webgl: camera pan/zoom keeps painting (retained buffers + LOD point path)', async t => {
  const { page, consoleErrors } = await open(t);
  const box = await page.locator('#canvasWrap').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 180, cy + 90, { steps: 12 });
  await page.mouse.up();
  await settle(page, 4);
  const afterPan = await pixels(page, '#graphGlCanvas', { probeColors: ['#0ea5e9'] });
  assert.ok(afterPan.nonEmpty > 0, 'graph still painted after pan');
  assert.ok(afterPan.blobs['#0ea5e9'], 'nodes still painted after pan');
  assert.equal((await glFlags(page)).glError, 0);

  // "Coverage" must be measured in node-coloured pixels, not in non-empty
  // pixels: the grid now paints the whole viewport, so a non-empty count is
  // saturated at 100% and cannot grow with zoom.
  const blueBefore = afterPan.blobs['#0ea5e9'].count;
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -240);
  await settle(page, 4);
  const zoomedIn = await pixels(page, '#graphGlCanvas', { probeColors: ['#0ea5e9'] });
  assert.ok(zoomedIn.blobs['#0ea5e9'], 'nodes still painted after zooming in');
  assert.ok(zoomedIn.blobs['#0ea5e9'].count > blueBefore, `zoom in enlarges node coverage (${blueBefore} -> ${zoomedIn.blobs['#0ea5e9']?.count})`);

  // Zoom out far enough to cross the LOD threshold (shape radius < 3px). The
  // wheel step is viewport/camera dependent, so drive until the summary reports
  // LOD rather than guessing a step count (14 steps stopped just short).
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, 240);
    await settle(page, 2);
    const summary = await page.evaluate(() => document.getElementById('graphA11yLayer')?.textContent || '');
    if (/zoomed out/i.test(summary)) break;
  }
  await settle(page, 4);
  const zoomedOut = await pixels(page, '#graphGlCanvas', { probeColors: ['#0ea5e9'] });
  assert.ok(zoomedOut.nonEmpty > 0, 'zoomed-out LOD still paints');
  const b = await backend(page);
  assert.match(b.a11y, /zoomed out/i, 'LOD mode reported in the a11y summary');
  assert.equal((await glFlags(page)).glError, 0);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: matrix and edge list use canvas renderers with working cell editing', async t => {
  const { page, consoleErrors } = await open(t);
  await page.click('[data-view-btn="graph"]'); // hide graph, show matrix+edges
  await settle(page, 6);
  const hosts = await page.evaluate(() => ({
    matrixCanvas: !!document.querySelector('#matrixHost canvas.matrix-canvas'),
    edgeCanvas: !!document.querySelector('#edgeListHost canvas.edge-list-canvas'),
    matrixRole: document.querySelector('#matrixHost canvas.matrix-canvas')?.getAttribute('role'),
    edgeRole: document.querySelector('#edgeListHost canvas.edge-list-canvas')?.getAttribute('role'),
    domTables: document.querySelectorAll('#matrixHost table').length,
  }));
  assert.ok(hosts.matrixCanvas, 'matrix canvas renderer active');
  assert.ok(hosts.edgeCanvas, 'edge list canvas renderer active');
  assert.equal(hosts.matrixRole, 'grid');
  assert.equal(hosts.edgeRole, 'grid');
  assert.equal(hosts.domTables, 0, 'no DOM table in canvas mode');

  const matrixPx = await pixels(page, '#matrixHost canvas.matrix-canvas', { probeColors: [] });
  assert.ok(matrixPx.nonEmpty > matrixPx.total * 0.2, 'matrix canvas is painted');
  const edgePx = await pixels(page, '#edgeListHost canvas.edge-list-canvas', { probeColors: [] });
  assert.ok(edgePx.nonEmpty > edgePx.total * 0.2, 'edge-list canvas is painted');

  // Keyboard edit: create an edge in an empty cell. The canvas is scrolled into
  // view first: the matrix host sits below the graph, and Chromium parks focus
  // scroll in a way that can leave the overlay input outside the viewport.
  await page.evaluate(() => {
    const c = document.querySelector('#matrixHost canvas.matrix-canvas');
    c.scrollIntoView({ block: 'center' });
    c.focus();
  });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await settle(page, 3);
  const editorVisible = await page.evaluate(() => {
    const ed = document.querySelector('#matrixHost .matrix-canvas-editor');
    return !!ed && getComputedStyle(ed).display !== 'none';
  });
  const dbgOpen = await page.evaluate(() => {
    const ed = document.querySelector('#matrixHost .matrix-canvas-editor');
    return { display: getComputedStyle(ed).display, focused: document.activeElement === ed, rect: ed.getBoundingClientRect().toJSON(), value: ed.value };
  });
  assert.ok(editorVisible, 'matrix overlay editor opened');
  const dbgAfterType = await page.evaluate(() => {
    const ed = document.querySelector('#matrixHost .matrix-canvas-editor');
    return { value: ed?.value, focused: document.activeElement === ed };
  });
  await page.keyboard.type('4');
  const dbgAfterType2 = await page.evaluate(() => {
    const ed = document.querySelector('#matrixHost .matrix-canvas-editor');
    return { value: ed?.value, focused: document.activeElement === ed };
  });
  await page.keyboard.press('Enter');
  await settle(page, 6);
  const editorAfter = await page.evaluate(() => {
    const ed = document.querySelector('#matrixHost .matrix-canvas-editor');
    return {
      value: ed?.value,
      display: ed ? getComputedStyle(ed).display : null,
      live: document.querySelector('#matrixHost .visually-hidden')?.textContent,
      activeRect: ed ? ed.getBoundingClientRect().toJSON() : null,
    };
  });
  const saved = await savedGraph(page, g => (g.edges || []).some(e => e.weight === '4'));
  const edges = saved.edges;
  assert.ok(edges.length >= 4, 'graph edges preserved and the edited cell created one');
  assert.ok(edges.some(e => e.weight === '4'), `edited weight persisted ${JSON.stringify({ dbgOpen, dbgAfterType, dbgAfterType2, editorAfter, edges: edges.map(e => [e.id, e.weight]) })} (got ${JSON.stringify(edges.map(e => [e.id, e.weight]))})`);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: matrix canvas cell editing works with pointer input', async t => {
  // The keyboard flow is covered above; this guards the MOUSE path. The DOM
  // table's #matrixHost pointerdown handler used to see the canvas overlay
  // editor as its own open field and blur + lock it on the very press that
  // opened it, so typed weights never reached the graph.
  const { page, consoleErrors } = await open(t);
  await page.click('[data-view-btn="graph"]'); // hide graph, show matrix+edges
  await settle(page, 6);
  // matrixCellSize(): cellW 64, cellH 34, headerW 140, headerH 58; rows/cols
  // follow node order: n1=0, n2=1, n3=2 (row = from, col = to).
  const cellPos = (row, col) => page.evaluate(([r, c]) => {
    const cv = document.querySelector('#matrixHost canvas.matrix-canvas');
    const rect = cv.getBoundingClientRect();
    return { x: rect.left + 140 + c * 64 + 32, y: rect.top + 58 + r * 34 + 17 };
  }, [row, col]);
  const editorState = () => page.evaluate(() => {
    const ed = document.querySelector('#matrixHost .matrix-canvas-editor');
    return ed ? { display: getComputedStyle(ed).display, value: ed.value, focused: document.activeElement === ed } : null;
  });

  // dblclick an EMPTY cell (n2 -> n1), type a weight, Enter: creates the edge.
  let pos = await cellPos(1, 0);
  await page.mouse.dblclick(pos.x, pos.y);
  await settle(page, 3);
  assert.equal((await editorState()).focused, true, 'overlay editor focused after dblclick');
  await page.keyboard.type('41');
  assert.equal((await editorState()).value, '41', 'typed text reaches the overlay editor');
  await page.keyboard.press('Enter');
  await settle(page, 4);
  let saved = await savedGraph(page, g => (g.edges || []).some(e => e.weight === '41'));
  assert.ok(saved.edges.some(e => e.from === 'n2' && e.to === 'n1' && e.weight === '41'), 'weight entry created the edge in the clicked cell');

  // click+click a POPULATED cell (n1 -> n2, weight 3), replace with parallel
  // weights "3;4": creates the second edge between the same node pair.
  pos = await cellPos(0, 1);
  await page.mouse.click(pos.x, pos.y);
  await settle(page, 2);
  await page.mouse.click(pos.x, pos.y);
  await settle(page, 3);
  assert.equal((await editorState()).focused, true, 'overlay editor focused after click+click');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('3;4');
  assert.equal((await editorState()).value, '3;4', 'parallel weight text reaches the overlay editor');
  await page.keyboard.press('Enter');
  await settle(page, 4);
  saved = await savedGraph(page, g => (g.edges || []).filter(e => e.from === 'n1' && e.to === 'n2').length === 2);
  const pair = saved.edges.filter(e => e.from === 'n1' && e.to === 'n2').map(e => e.weight).sort();
  assert.deepEqual(pair, ['3', '4'], 'both parallel weights committed');

  // dblclick the parallel cell again: the editor shows every weight, and
  // editing both of them updates both edges.
  pos = await cellPos(0, 1);
  await page.mouse.dblclick(pos.x, pos.y);
  await settle(page, 3);
  assert.equal((await editorState()).value, '3;4', 'editor shows all weights of the cell');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('5;6');
  await page.keyboard.press('Enter');
  await settle(page, 4);
  saved = await savedGraph(page, g => {
    const es = (g.edges || []).filter(e => e.from === 'n1' && e.to === 'n2').map(e => e.weight).sort();
    return es.length === 2 && es[0] === '5' && es[1] === '6';
  });
  assert.deepEqual(saved.edges.filter(e => e.from === 'n1' && e.to === 'n2').map(e => e.weight).sort(), ['5', '6'], 'both parallel weights edited');
  assert.deepEqual(consoleErrors, []);
});

test('webgl: context loss falls back to SVG and restores without data loss', async t => {
  const { page } = await open(t);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('graph-editor-pro-v2')));
  await page.evaluate(() => {
    const canvas = document.getElementById('graphGlCanvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    window.__loseExt = gl.getExtension('WEBGL_lose_context');
    window.__loseExt.loseContext();
  });
  await settle(page, 8);
  const afterLoss = await backend(page);
  assert.equal(afterLoss.select, 'webgl', 'user preference is preserved');
  assert.match(afterLoss.wrapClass, /svg-active/, 'fell back to SVG rendering');
  assert.ok(afterLoss.svgNodes >= 3, 'SVG nodes repainted after fallback');
  assert.match(afterLoss.status, /lost|SVG/i);
  const svgPx = await pixels(page, '#canvasWrap', { probeColors: ['#0ea5e9'] });
  assert.ok(svgPx.blobs['#0ea5e9'], 'SVG fallback shows the nodes');

  await page.evaluate(() => window.__loseExt.restoreContext());
  await settle(page, 10);
  const afterRestore = await backend(page);
  assert.match(afterRestore.wrapClass, /webgl-active/, 'restored the WebGL backend');
  const restoredPx = await pixels(page, '#graphGlCanvas', { probeColors: ['#0ea5e9'] });
  assert.ok(restoredPx.nonEmpty > 0, 'graph repainted in WebGL after restore');
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('graph-editor-pro-v2')));
  assert.deepEqual(after.nodes, before.nodes);
  assert.deepEqual(after.edges, before.edges);
});

test('webgl: degrades gracefully when WebGL is unavailable', async t => {
  const browser = await launch(t);
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 1000 } });
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      if (type === 'webgl' || type === 'experimental-webgl') return null;
      return orig.call(this, type, ...rest);
    };
  });
  await page.goto(new URL('../../index.html', import.meta.url).href);
  await page.evaluate(g => localStorage.setItem('graph-editor-pro-v2', JSON.stringify(g)), GRAPH);
  await page.reload();
  await settle(page, 6);
  const b = await backend(page);
  assert.match(b.wrapClass, /svg-active/);
  assert.ok(b.svgNodes >= 3, 'SVG backend used when WebGL is missing');
  assert.match(b.status, /not available|SVG/i);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#matrixHost table').length), 1, 'matrix stays a DOM table');
});

test('webgl: large graph paints without GL errors', async t => {
  const N = 220;
  const big = { ...GRAPH, nodes: [], edges: [], settings: { ...GRAPH.settings } };
  for (let i = 0; i < N; i++) {
    big.nodes.push({ id: `n${i}`, label: `N${i}`, x: (i % 20) * 90 - 900, y: Math.floor(i / 20) * 70 - 350, order: i, shape: 'circle', color: '#0ea5e9', width: 60, height: 44 });
  }
  for (let i = 0; i < N; i++) {
    big.edges.push({ id: `e${i}`, from: `n${i}`, to: `n${(i * 7 + 3) % N}`, directed: true, direction: 'directed', weight: '', label: '' });
  }
  const { page, consoleErrors } = await open(t, { graph: big });
  assert.equal((await glFlags(page)).glError, 0);
  const px = await pixels(page, '#graphGlCanvas', { probeColors: ['#0ea5e9'] });
  assert.ok(px.nonEmpty > px.total * 0.03, 'large graph painted');
  assert.ok(px.blobs['#0ea5e9'].count > 50, 'nodes painted');
  assert.match((await backend(page)).a11y, new RegExp(`${N} nodes, ${N} edges`));
  assert.deepEqual(consoleErrors, []);
});

test('webgl: no fonts are bundled and multilingual labels use browser fallback', async t => {
  const graph = structuredClone(GRAPH);
  graph.nodes[0].label = 'Label A';
  graph.nodes[1].label = 'Ж alpha α';
  graph.nodes[2].label = 'مرحبا';
  const { page, consoleErrors } = await open(t, { graph });
  assert.equal(await page.evaluate(() => Array.from(document.fonts).length), 0, 'app did not register bundled font faces');
  assert.equal((await glFlags(page)).glError, 0);
  const px = await pixels(page, '#graphGlCanvas');
  assert.ok(px.nonEmpty > px.total * 0.02, 'graph and labels paint through browser fallback');
  assert.deepEqual(consoleErrors, []);
});

test('system font scan lists browser-visible font families and adds them to label suggestions', async t => {
  const patch = () => {
    Object.defineProperty(window, 'queryLocalFonts', {
      configurable: true,
      value: async () => [
        { family: 'QA Installed Sans', fullName: 'QA Installed Sans Regular', style: 'Regular' },
        { family: 'QA Installed Sans', fullName: 'QA Installed Sans Bold', style: 'Bold' },
        { family: 'QA Installed Serif', fullName: 'QA Installed Serif Regular', style: 'Regular' },
      ],
    });
  };
  const { page, consoleErrors } = await open(t, { patch });
  await page.evaluate(() => {
    document.getElementById('btnMenu')?.click();
    const panel = document.getElementById('toolsPanel');
    if (panel) { panel.classList.add('open'); panel.removeAttribute('inert'); panel.setAttribute('aria-hidden', 'false'); }
  });
  await page.locator('#tab-style').click();
  await page.evaluate(() => { const details = document.querySelector('#panel-style details'); if (details) details.open = true; });
  const commonOptions = await page.locator('#fontList option').evaluateAll(items => items.map(item => item.value));
  assert.ok(commonOptions.includes('Arial'), 'common families are available as suggestions');
  assert.equal(await page.locator('#systemFontList').innerText(), '', 'the detected-font list does not claim suggestions are installed');
  await page.locator('#scanSystemFonts').click();
  await page.waitForFunction(() => document.getElementById('systemFontStatus')?.textContent.includes('Found 2 font families'));
  const listed = await page.locator('#systemFontList').innerText();
  assert.match(listed, /QA Installed Sans/);
  assert.match(listed, /QA Installed Serif/);
  assert.equal((listed.match(/QA Installed Sans/g) || []).length, 1, 'multiple faces of one family appear once');
  const options = await page.locator('#fontList option').evaluateAll(items => items.map(item => item.value));
  assert.ok(options.includes('QA Installed Sans'), 'detected family is suggested in label-font fields');
  assert.deepEqual(consoleErrors, []);
});

test('separate emoji and Unifont node fonts render cleanly with appropriate texture filtering', async t => {
  const graph = structuredClone(GRAPH);
  graph.edges = [];
  graph.settings.canvasBgColor = '#020617';
  graph.nodes[0] = { ...graph.nodes[0], label: '😀 🎉', labelFont: 'QA Color Emoji', labelColor: '#ffffff', labelPosition: 'right', labelSize: 48, color: '#020617', strokeSize: 0 };
  graph.nodes[1] = { ...graph.nodes[1], label: 'Unifont 42', labelFont: 'QA Unifont', labelColor: '#ffffff', labelPosition: 'right', labelSize: 42, color: '#020617', strokeSize: 0 };
  graph.nodes[2] = { ...graph.nodes[2], label: '', color: '#020617', strokeSize: 0 };
  const trackTextureFilters = () => {
    // Hook both GL prototypes: the app prefers WebGL2, whose texParameteri
    // lives on WebGL2RenderingContext.prototype (see textured-quad test).
    const glProtos = [WebGLRenderingContext.prototype];
    if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
    for (const proto of glProtos) {
      if (!Object.prototype.hasOwnProperty.call(proto, 'texParameteri')) continue;
      const original = proto.texParameteri;
      proto.texParameteri = function(target, pname, value) {
        if (pname === this.TEXTURE_MAG_FILTER) (window.__fontMagFilters ||= []).push(value);
        return original.call(this, target, pname, value);
      };
    }
  };
  const { page, consoleErrors } = await open(t, { graph, patch: trackTextureFilters });
  await page.evaluate(() => {
    document.getElementById('btnMenu')?.click();
    const panel = document.getElementById('toolsPanel');
    if (panel) { panel.classList.add('open'); panel.removeAttribute('inert'); panel.setAttribute('aria-hidden', 'false'); }
    window.__fontMagFilters = [];
  });
  await page.locator('#tab-style').click();
  await page.evaluate(() => { const details = document.querySelector('#panel-style details'); if (details) details.open = true; });
  const upload = async (family, file, nearest = false) => {
    await page.locator('#sessionFontFamily').fill(family);
    const nearestInput = page.locator('#sessionFontNearest');
    if (nearest) await nearestInput.check(); else await nearestInput.uncheck();
    await page.locator('#sessionFontFile').setInputFiles(file);
    await page.waitForFunction(name => document.getElementById('sessionFontStatus')?.textContent.includes(name), family);
    await page.waitForFunction(name => Array.from(document.fonts).some(face => face.family.replace(/^["']|["']$/g, '') === name && face.status === 'loaded'), family);
  };
  await upload('QA Color Emoji', join(process.cwd(), 'node_modules/@fontsource/noto-color-emoji/files/noto-color-emoji-9-400-normal.woff2'));
  assert.equal(await page.evaluate(() => window.__fontMagFilters.includes(WebGLRenderingContext.prototype.LINEAR)), true, 'smooth color emoji sampling uses linear filtering');
  await upload('QA Unifont', join(process.cwd(), 'node_modules/@fontsource/unifont/files/unifont-latin-400-normal.woff2'), true);
  assert.equal(await page.evaluate(() => window.__fontMagFilters.includes(WebGLRenderingContext.prototype.NEAREST)), true, 'pixel-style Unifont sampling uses nearest filtering');
  assert.equal(await page.evaluate(() => document.fonts.check('400 48px "QA Color Emoji"', '😀 🎉')), true);
  assert.equal(await page.evaluate(() => document.fonts.check('400 42px "QA Unifont"', 'Unifont 42')), true);
  await settle(page, 8);
  const shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  let saturatedBrightPixels = 0;
  for (let i = 0; i < shot.data.length; i += shot.channels) {
    const r = shot.data[i], g = shot.data[i + 1], b = shot.data[i + 2];
    if (Math.max(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) > 55) saturatedBrightPixels++;
  }
  assert.ok(saturatedBrightPixels > 20, `color emoji adds saturated glyph pixels (${saturatedBrightPixels})`);
  assert.equal((await glFlags(page)).glError, 0);
  assert.deepEqual(consoleErrors, []);
});

test('session font upload accepts a local TTF face and offers it to label controls', async t => {
  const fontPath = join(process.env.BROWSER_DIR || '', 'fonts/fonts/Open_Sans/OpenSans-Regular.ttf');
  if (!process.env.BROWSER_DIR || !existsSync(fontPath)) {
    t.skip('requires the Open Sans test font installed by scripts/browser-setup.sh');
    return;
  }
  const { page, consoleErrors } = await open(t);
  await page.evaluate(() => {
    document.getElementById('btnMenu')?.click();
    const panel = document.getElementById('toolsPanel');
    if (panel) { panel.classList.add('open'); panel.removeAttribute('inert'); panel.setAttribute('aria-hidden', 'false'); }
  });
  await page.locator('#tab-style').click();
  await page.evaluate(() => { const details = document.querySelector('#panel-style details'); if (details) details.open = true; });
  await page.locator('#sessionFontFamily').fill('Session Upload Test');
  await page.locator('#sessionFontNearest').check();
  await page.locator('#sessionFontFile').setInputFiles(fontPath);
  await page.waitForFunction(() => document.querySelector('#sessionFontStatus')?.textContent.includes('Session Upload Test'));
  await page.waitForFunction(() => Array.from(document.fonts).some(face => face.family.replace(/^["']|["']$/g, '') === 'Session Upload Test' && face.status === 'loaded'));
  assert.ok(await page.locator('#fontList option').evaluateAll(options => options.some(option => option.value === 'Session Upload Test')));
  await page.locator('#sessionFontList button').click();
  assert.equal(await page.locator('#sessionFontList .session-font-row').count(), 0);
  assert.equal(await page.locator('#fontList option').evaluateAll(options => options.some(option => option.value === 'Session Upload Test')), false);
  assert.deepEqual(consoleErrors, []);
});

/**
 * The render-backend picker lives inside a collapsed <details>, so Playwright
 * reports it as "not visible" until the settings group is expanded. Opening it
 * through the DOM avoids depending on the summary's click target.
 */
async function openBackendSelect(page) {
  // The picker lives in the tools sidebar, which is hidden until its tab is
  // active; the rendering-backend <details> is also collapsed by default.
  await page.evaluate(() => {
    document.getElementById('btnMenu')?.click();
    const panel = document.getElementById('toolsPanel');
    if (panel) { panel.classList.add('open'); panel.removeAttribute('inert'); panel.setAttribute('aria-hidden', 'false'); }
    document.getElementById('tab-perf')?.click();
  });
  await page.evaluate(() => {
    const sel = document.getElementById('renderBackendSelect');
    for (let el = sel; el; el = el.parentElement) {
      if (el.tagName === 'DETAILS') el.open = true;
    }
  });
  await page.locator('#renderBackendSelect').waitFor({ state: 'visible', timeout: 5000 });
}

test('webgl: settings toggle reverts to SVG and back, and persists across reload', async t => {
  const { page, consoleErrors } = await open(t);
  await openBackendSelect(page);
  await page.selectOption('#renderBackendSelect', 'svg');
  await settle(page, 4);
  let b = await backend(page);
  assert.match(b.wrapClass, /svg-active/);
  assert.ok(b.svgNodes >= 3);

  await page.selectOption('#renderBackendSelect', 'webgl');
  await settle(page, 4);
  b = await backend(page);
  assert.match(b.wrapClass, /webgl-active/);
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('#graphGlCanvas'));
  await settle(page, 6);
  b = await backend(page);
  assert.equal(b.select, 'webgl', 'preference persisted');
  assert.match(b.wrapClass, /webgl-active/, 'restored directly into WebGL on boot');
  assert.deepEqual(consoleErrors, []);
});

test('webgl: atlas node quads outside the viewport are omitted while visible quads remain submitted', async t => {
  const graph = {
    version: 2,
    title: 'node-frustum-cull',
    mode: 'select',
    nodes: [
      { id: 'center', label: '', x: 0, y: 0, order: 0, shape: 'circle', color: '#0ea5e9', width: 80, height: 80 },
      ...Array.from({ length: 24 }, (_, i) => ({
        id: `far${i}`, label: '', x: 5000 + i * 100, y: 5000 + i * 100, order: i + 1,
        shape: 'circle', color: '#0ea5e9', width: 80, height: 80,
      })),
    ],
    edges: [],
    settings: {
      renderBackend: 'webgl',
      inheritDefaults: false,
      graphDefaults: { labelsPolicy: 'off' },
      camera: { x: -500, y: -300, w: 1000, h: 600 },
    },
  };
  const { page, consoleErrors } = await open(t, {
    graph,
    patch: () => {
      window.__texturedVerts = 0;
      window.__texturedDraws = 0;
      // Count per animation frame: settle() legitimately renders several
      // frames, so totals alone cannot prove "one batch per frame".
      window.__cullFrame = 0;
      window.__texturedByFrame = {};
      const originalRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => originalRaf(timestamp => {
        window.__cullFrame++;
        callback(timestamp);
      });
      const record = count => {
        const frame = window.__texturedByFrame[window.__cullFrame || 0] ||= { draws: 0, verts: 0 };
        frame.draws++;
        frame.verts += count;
      };
      const isTextured = gl => {
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const location = program && gl.getUniformLocation(program, 'uUseTex');
        if (location) return Number(gl.getUniform(program, location)) > 0.5;
        return Boolean(program && gl.getUniformLocation(program, 'uTex'));
      };
      // Hook both GL prototypes (app prefers WebGL2; see textured-quad test).
      const glProtos = [WebGLRenderingContext.prototype];
      if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
      for (const proto of glProtos) {
        if (Object.prototype.hasOwnProperty.call(proto, 'bufferData')) {
          const bufferData = proto.bufferData;
          proto.bufferData = function(target, source, ...rest) {
            return bufferData.call(this, target, source, ...rest);
          };
        }
        if (Object.prototype.hasOwnProperty.call(proto, 'drawArrays')) {
          const drawArrays = proto.drawArrays;
          proto.drawArrays = function (mode, first, count) {
            window.__cullGl = this;
            if (isTextured(this)) { window.__texturedVerts += count; window.__texturedDraws++; record(count); }
            return drawArrays.call(this, mode, first, count);
          };
        }
        if (Object.prototype.hasOwnProperty.call(proto, 'drawElements')) {
          const drawElements = proto.drawElements;
          proto.drawElements = function (mode, count, type, offset) {
            window.__cullGl = this;
            if (isTextured(this)) { window.__texturedVerts += count; window.__texturedDraws++; record(count); }
            return drawElements.call(this, mode, count, type, offset);
          };
        }
      }
    },
  });
  await page.evaluate(() => {
    const main = document.querySelector('.main');
    if (main) main.classList.remove('v-matrix', 'v-edges');
    window.__texturedVerts = 0;
    window.__texturedDraws = 0;
    window.__texturedByFrame = {};
    window.dispatchEvent(new Event('resize'));
  });
  await settle(page, 4);
  const result = await page.evaluate(() => {
    const frames = Object.values(window.__texturedByFrame || {});
    return {
      texturedVerts: window.__texturedVerts || 0,
      texturedDraws: window.__texturedDraws || 0,
      maxDrawsPerFrame: frames.reduce((m, f) => Math.max(m, f.draws), 0),
      maxVertsPerFrame: frames.reduce((m, f) => Math.max(m, f.verts), 0),
      error: window.__cullGl?.getError?.() ?? null,
    };
  });
  assert.ok(result.maxVertsPerFrame >= 6 && result.maxVertsPerFrame <= 6 * 25,
    `the visible center node is included without exploding into per-node draws: ${JSON.stringify(result)}`);
  assert.equal(result.maxDrawsPerFrame, 1, `visible ellipse sprite stays in one mixed triangle batch per frame (got ${result.maxDrawsPerFrame})`);
  assert.equal(result.error, 0, 'no WebGL errors during culling');
  assert.deepEqual(consoleErrors, []);
});

test('webgl: incremental add moves plain-rect selection ring and batches >800 labels without texture thrash', async t => {
  const sqGraph = {
    version: 2,
    title: 'sq-add',
    mode: 'node',
    nodes: [
      { id: 'n1', label: 'First', x: -200, y: 0, order: 0, shape: 'square', color: '#f43f5e', strokeColor: '#f43f5e', width: 70, height: 70 },
    ],
    edges: [],
    settings: {
      renderBackend: 'webgl',
      inheritDefaults: false,
      nodeShape: 'square',
      nodeColor: '#f43f5e',
      nodeStrokeColor: '#f43f5e',
      nodeWidth: 70,
      nodeHeight: 70,
      graphDefaults: { labelsPolicy: 'off' },
      camera: { x: -500, y: -300, w: 1000, h: 600 },
    },
  };
  const { page, consoleErrors } = await open(t, { graph: sqGraph });
  // Hide matrix/edges panes so canvas coordinates stay large and predictable.
  await page.evaluate(() => {
    const m = document.querySelector('.main');
    if (m) m.classList.remove('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
  });
  await settle(page, 4);
  const box = await page.locator('#graphGlCanvas').boundingBox();
  assert.ok(box && box.width > 400 && box.height > 300);

  const p1 = { x: box.x + box.width * 0.48, y: box.y + box.height * 0.5 };
  const p2 = { x: box.x + box.width * 0.72, y: box.y + box.height * 0.5 };
  await page.mouse.click(p1.x, p1.y);
  await settle(page, 4);
  const shot1 = decodePng(await page.locator('#graphGlCanvas').screenshot());
  await page.mouse.click(p2.x, p2.y);
  await settle(page, 4);
  const shot2 = decodePng(await page.locator('#graphGlCanvas').screenshot());

  const countRing = (img, cx, cy) => {
    let cyan = 0, rose = 0;
    const x0 = Math.max(0, Math.floor(cx - 65)), x1 = Math.min(img.width - 1, Math.ceil(cx + 65));
    const y0 = Math.max(0, Math.floor(cy - 65)), y1 = Math.min(img.height - 1, Math.ceil(cy + 65));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * img.width + x) * img.channels;
        const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
        if (g > 170 && b > 190 && r < 90) cyan++;
        if (r > 190 && g < 110 && b > 60 && b < 140) rose++;
      }
    }
    return { cyan, rose };
  };
  const r1Before = countRing(shot1, p1.x - box.x, p1.y - box.y);
  const r1After = countRing(shot2, p1.x - box.x, p1.y - box.y);
  const r2After = countRing(shot2, p2.x - box.x, p2.y - box.y);
  assert.ok(r1Before.rose > 200 && r1Before.cyan > 80, `first added square should be painted with selection ring (${JSON.stringify(r1Before)})`);
  assert.ok(r1After.rose > 200 && r1After.cyan < 10, `first square selection ring should clear when second node is added (${JSON.stringify(r1After)})`);
  assert.ok(r2After.rose > 200 && r2After.cyan > 80, `second added square should be painted with selection ring (${JSON.stringify(r2After)})`);
  assert.deepEqual(consoleErrors, []);

  // >800 unique labels: atlas must batch draws and avoid thrashing textures on add.
  const manyNodes = Array.from({ length: 900 }, (_, i) => ({
    id: `m${i + 1}`, label: `Lab${i + 1}`, x: (i % 30) * 110, y: Math.floor(i / 30) * 110,
    shape: 'circle', color: '#0ea5e9', width: 50, height: 50,
  }));
  const manyGraph = {
    version: 2,
    title: 'many-labels',
    mode: 'node',
    nodes: manyNodes,
    edges: [],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' }, camera: { x: -450, y: -450, w: 1200, h: 800 } },
  };
  const { page: pMany, consoleErrors: errsMany } = await open(t, {
    graph: manyGraph,
    patch: () => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, opts) {
        const ctx = orig.call(this, type, opts);
        if (ctx && (type === 'webgl' || type === 'experimental-webgl') && !ctx.__cntWrapped) {
          ctx.__cntWrapped = true;
          const c = { createTexture: 0, drawArrays: 0, bufferData: 0 };
          window.__glCnt = c;
          window.__glRef = ctx;
          for (const k of Object.keys(c)) {
            const fn = ctx[k];
            ctx[k] = function () { c[k]++; return fn.apply(this, arguments); };
          }
        }
        return ctx;
      };
    },
  });
  await pMany.evaluate(() => {
    const m = document.querySelector('.main');
    if (m) m.classList.remove('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
  });
  await settle(pMany, 4);
  const mbox = await pMany.locator('#graphGlCanvas').boundingBox();
  await pMany.mouse.click(mbox.x + 80, mbox.y + 80); // warm selected circle entry
  await settle(pMany, 4);
  const before = await pMany.evaluate(() => ({ ...window.__glCnt }));
  await pMany.mouse.click(mbox.x + 200, mbox.y + 80);
  await settle(pMany, 4);
  const res = await pMany.evaluate(() => ({
    cnt: { ...window.__glCnt },
    err: window.__glRef.getError(),
    a11y: document.getElementById('graphA11yLayer')?.textContent || '',
  }));
  assert.equal(res.err, 0, 'no WebGL error on >800-label add');
  assert.match(res.a11y, /902 nodes/, `expected 902 nodes, got: ${res.a11y}`);
  assert.equal(res.cnt.createTexture - before.createTexture, 0, 'no texture churn on >800-label add');
  assert.equal(res.cnt.bufferData - before.bufferData, 0, 'no VBO reallocation on >800-label add');
  assert.ok(res.cnt.drawArrays - before.drawArrays <= 20, `expected atlas-batched drawArrays, got ${res.cnt.drawArrays - before.drawArrays}`);
  assert.deepEqual(errsMany, []);
});

test('webgl: incremental edits keep pixels and GL error state accurate', async t => {
  const graph = {
    version: 2,
    title: 'inc-pixels',
    mode: 'select',
    viewBox: { x: 0, y: 0, w: 1000, h: 600 },
    nodes: [
      { id: 'n1', label: 'A', x: 200, y: 300, order: 0, shape: 'circle', color: '#0ea5e9', strokeColor: '#0ea5e9', width: 70, height: 70 },
      { id: 'n2', label: 'B', x: 520, y: 300, order: 1, shape: 'circle', color: '#a855f7', strokeColor: '#a855f7', width: 70, height: 70 },
      { id: 'n3', label: 'C', x: 820, y: 300, order: 2, shape: 'square', color: '#f59e0b', strokeColor: '#f59e0b', width: 70, height: 70 },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', direction: 'directed', weight: '', color: '#64748b', strokeSize: 5 },
      { id: 'e2', from: 'n2', to: 'n3', direction: 'directed', weight: '', color: '#64748b', strokeSize: 5 },
    ],
    settings: {
      renderBackend: 'webgl',
      inheritDefaults: false,
      graphDefaults: { labelsPolicy: 'on', edgeWeightMode: 'none' },
    },
  };
  const { page, consoleErrors } = await open(t, {
    graph,
    patch: () => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, opts) {
        const ctx = orig.call(this, type, opts);
        if (ctx && (type === 'webgl' || type === 'experimental-webgl')) window.__glRef = ctx;
        return ctx;
      };
    },
  });
  await page.evaluate(() => {
    const m = document.querySelector('.main');
    if (m) m.classList.remove('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
  });
  await settle(page, 4);
  const box = await page.locator('#graphGlCanvas').boundingBox();
  const toPage = async (wx, wy) => page.evaluate(({ wx, wy }) => {
    const saved = JSON.parse(localStorage.getItem('graph-editor-pro-v2') || '{}');
    const vb = saved.viewBox || { x: 0, y: 0, w: 1000, h: 600 };
    const r = document.getElementById('graphGlCanvas').getBoundingClientRect();
    const s = Math.min(r.width / vb.w, r.height / vb.h);
    return { x: r.left + (r.width - vb.w * s) / 2 + (wx - vb.x) * s, y: r.top + (r.height - vb.h * s) / 2 + (wy - vb.y) * s };
  }, { wx, wy });

  const countInBox = (img, cx, cy, half, pred) => {
    let n = 0;
    const x0 = Math.max(0, Math.floor(cx - half)), x1 = Math.min(img.width - 1, Math.ceil(cx + half));
    const y0 = Math.max(0, Math.floor(cy - half)), y1 = Math.min(img.height - 1, Math.ceil(cy + half));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * img.width + x) * img.channels;
        if (pred(img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3])) n++;
      }
    }
    return n;
  };
  const isRed = (r, g, b) => r > 190 && g < 100 && b < 100;
  const isGreen = (r, g, b) => g > 170 && r < 100 && b < 130;
  const isAmber = (r, g, b) => r > 200 && g > 130 && g < 190 && b < 60;
  const isCyanHalo = (r, g, b) => g > 160 && b > 190 && r < 120;

  // 1. Change n1 (circle) color to red and n3 (square) color to green.
  let p = await toPage(200, 300);
  await page.mouse.click(p.x, p.y);
  await settle(page, 3);
  await page.evaluate(() => {
    const el = document.getElementById('selNodeColor');
    el.value = '#ef4444';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle(page, 4);
  let shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  assert.ok(countInBox(shot, p.x - box.x, p.y - box.y, 40, isRed) > 200, 'n1 recolored to red');

  const p3 = await toPage(820, 300);
  await page.mouse.click(p3.x, p3.y);
  await settle(page, 3);
  await page.evaluate(() => {
    const el = document.getElementById('selNodeColor');
    el.value = '#22c55e';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle(page, 4);
  shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  assert.ok(countInBox(shot, p3.x - box.x, p3.y - box.y, 40, isGreen) > 200, 'n3 square recolored to green');

  // 2. Select e1 -> cyan halo appears at midpoint; switch to e2 -> halo moves from e1 to e2; recolor e2 to red.
  const pe1 = await toPage(360, 300);
  const pe2 = await toPage(670, 300);
  await page.mouse.click(pe1.x, pe1.y);
  await settle(page, 4);
  shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  assert.ok(countInBox(shot, pe1.x - box.x, pe1.y - box.y, 35, isCyanHalo) > 30, 'e1 shows selection halo');

  await page.mouse.click(pe2.x, pe2.y);
  await settle(page, 4);
  shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  assert.ok(countInBox(shot, pe1.x - box.x, pe1.y - box.y, 35, isCyanHalo) < 10, 'e1 selection halo cleared when e2 selected');
  assert.ok(countInBox(shot, pe2.x - box.x, pe2.y - box.y, 35, isCyanHalo) > 30, 'e2 shows selection halo');

  await page.evaluate(() => {
    const el = document.getElementById('selEdgeColor');
    el.value = '#ef4444';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle(page, 4);
  // Click empty canvas so the halo clears and we can see the red edge body directly.
  const empty = await toPage(200, 100);
  await page.mouse.click(empty.x, empty.y);
  await settle(page, 4);
  shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  assert.ok(countInBox(shot, pe2.x - box.x, pe2.y - box.y, 35, isRed) > 40, 'e2 edge body recolored to red');

  // 3. Add a parallel edge n2 -> n3 -> creates curved off-axis edge pixels above/below y=300
  //    (parallel spacing is 30 -> ±15 control point -> ±7.5..15 curve separation).
  await page.click('#modeEdge');
  const p2 = await toPage(520, 300);
  await page.mouse.move(p2.x, p2.y);
  await page.mouse.down();
  await page.mouse.move(p3.x, p3.y, { steps: 6 });
  await page.mouse.up();
  await settle(page, 4);
  const a11yAfterPar = await page.evaluate(() => document.getElementById('graphA11yLayer')?.textContent || '');
  assert.match(a11yAfterPar, /3 edges/, `parallel edge should be added (${a11yAfterPar})`);
  // Clear selection so we inspect both curved parallel lanes directly (e2 is red, new edge is slate/cyan).
  await page.click('#modeSelect');
  await page.mouse.click(empty.x, empty.y);
  await settle(page, 4);
  const aboveMid = await toPage(670, 290);
  const belowMid = await toPage(670, 310);
  shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  const lanePx = countInBox(shot, aboveMid.x - box.x, aboveMid.y - box.y, 12, isRed)
    + countInBox(shot, belowMid.x - box.x, belowMid.y - box.y, 12, isRed);
  assert.ok(lanePx > 20, `existing red edge e2 should shift to curved parallel lane (px=${lanePx})`);

  // 4. Delete n1 (red) -> red pixels vanish; add a new node right after delete -> renders cleanly; undo restores n1.
  await page.click('#modeSelect');
  await page.mouse.click(p.x, p.y);
  await settle(page, 3);
  await page.click('#btnDelete');
  await settle(page, 4);
  shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  assert.ok(countInBox(shot, p.x - box.x, p.y - box.y, 40, isRed) < 10, 'deleted n1 pixels removed');
  assert.ok(countInBox(shot, p3.x - box.x, p3.y - box.y, 40, isGreen) > 200, 'n3 stays intact after deleting n1');

  await page.click('#modeNode');
  const pNew = await toPage(200, 480);
  await page.mouse.click(pNew.x, pNew.y);
  await settle(page, 4);
  const a11yAfterAdd = await page.evaluate(() => document.getElementById('graphA11yLayer')?.textContent || '');
  assert.match(a11yAfterAdd, /3 nodes/, 'node added after delete');
  await page.click('#btnUndo');
  await settle(page, 3);
  await page.click('#btnUndo');
  await settle(page, 4);
  shot = decodePng(await page.locator('#graphGlCanvas').screenshot());
  assert.ok(countInBox(shot, p.x - box.x, p.y - box.y, 40, isRed) > 200, 'undo restores deleted n1 pixels');
  assert.ok(countInBox(shot, p3.x - box.x, p3.y - box.y, 40, isAmber) === 0, 'n3 keeps green color after undo of delete');

  const glErr = await page.evaluate(() => window.__glRef.getError());
  assert.equal(glErr, 0, `expected zero GL errors across incremental edits, got ${glErr}`);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: ResizeObserver-cached viewport updates on pane toggle and flip keeps incremental buffers intact', async t => {
  const g = {
    version: 2,
    title: 'vp-flip',
    mode: 'select',
    nodes: [
      { id: 'n1', label: 'A', x: -160, y: 0, order: 0, shape: 'circle', color: '#0ea5e9', width: 50, height: 50 },
      { id: 'n2', label: 'B', x: 160, y: 0, order: 1, shape: 'circle', color: '#22c55e', width: 50, height: 50 },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', directed: true, direction: 'directed', color: '#ef4444', strokeSize: 4, label: '', weight: '' },
    ],
    settings: {
      renderBackend: 'webgl',
      autosave: true,
      graphDefaults: { labelsPolicy: 'off' },
      camera: { x: -400, y: -250, w: 800, h: 500 },
    },
  };
  const { page, consoleErrors } = await open(t, { graph: g });
  await page.evaluate(() => {
    const m = document.querySelector('.main');
    if (m) m.classList.remove('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
  });
  await settle(page, 6);
  const fullBox = await page.locator('#graphGlCanvas').boundingBox();
  assert.ok(fullBox && fullBox.height > 400, 'canvas expanded without bottom panes');

  // Show bottom panes -> ResizeObserver + layout signature must update cached viewport & canvas height.
  await page.evaluate(() => {
    const m = document.querySelector('.main');
    if (m) m.classList.add('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
  });
  await settle(page, 6);
  const shrunkBox = await page.locator('#graphGlCanvas').boundingBox();
  assert.ok(shrunkBox && shrunkBox.height < fullBox.height - 40, `canvas shrunk after pane toggle (${shrunkBox?.height} vs ${fullBox.height})`);

  // Select e1 by clicking its midpoint in the shrunk viewport, flip direction, verify zero GL errors.
  const midX = shrunkBox.x + shrunkBox.width / 2;
  const midY = shrunkBox.y + shrunkBox.height / 2;
  await page.mouse.click(midX, midY);
  await settle(page, 4);
  const flipDisabled = await page.locator('#btnFlipEdges').isDisabled();
  assert.equal(flipDisabled, false, 'edge hit-test succeeded after viewport resize');
  await page.evaluate(() => document.getElementById('btnFlipEdges')?.click());
  await settle(page, 4);
  const afterFlipGraph = await savedGraph(page, g => g.edges?.[0]?.from === 'n2' && g.edges?.[0]?.to === 'n1');
  assert.equal(`${afterFlipGraph.edges[0].from}->${afterFlipGraph.edges[0].to}`, 'n2->n1', 'flipped edge persisted as n2->n1');
  // Undo in WebGL restores n1->n2 cleanly with zero GL errors.
  await page.click('#btnUndo');
  await settle(page, 4);
  const afterUndoGraph = await savedGraph(page, g => g.edges?.[0]?.from === 'n1' && g.edges?.[0]?.to === 'n2');
  assert.equal(`${afterUndoGraph.edges[0].from}->${afterUndoGraph.edges[0].to}`, 'n1->n2', 'undo restored flipped edge to n1->n2');
  const glErr = await page.evaluate(() => {
    const c = document.getElementById('graphGlCanvas');
    const gl = c && (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl'));
    return gl ? gl.getError() : -1;
  });
  assert.equal(glErr, 0, `expected zero GL errors, got ${glErr}`);
  assert.deepEqual(consoleErrors, []);
});

test('WebGL unkeyed layout shift refreshes hit-test on gesture start and replacing clicks toggle edge/node selection pixels', async (t) => {
  const g = {
    version: 2,
    title: 'shift-replace',
    mode: 'select',
    nodes: [
      { id: 'n1', label: 'A', x: -200, y: 0, order: 0, shape: 'circle', color: '#f97316', width: 64, height: 64 },
      { id: 'n2', label: 'B', x: 200, y: 0, order: 1, shape: 'square', color: '#22c55e', width: 64, height: 64 },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', directed: true, direction: 'directed', color: '#ef4444', strokeSize: 4, label: '', weight: '' },
    ],
    settings: {
      renderBackend: 'webgl',
      autosave: false,
      canvasBgColor: '#020617',
      graphDefaults: { labelsPolicy: 'off' },
    },
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
  };
  const { page, consoleErrors } = await open(t, { graph: g });
  await page.evaluate(() => {
    const m = document.querySelector('.main');
    if (m) m.classList.remove('v-matrix', 'v-edges');
    window.dispatchEvent(new Event('resize'));
  });
  await settle(page, 6);

  // Hide the SVG gizmo overlay during PNG capture so its cyan dashed bounds
  // (.gizmo-bounds at x=-232, overlapping n1's left stroke) and center handle
  // (.gizmo-box-accent at (0,0)) never mask or mimic WebGL selection pixels.
  const countCyan = async (cx, cy, half) => {
    const buf = await page.locator('#graphGlCanvas').screenshot({
      style: '#gizmoLayer { visibility: hidden !important; }',
    });
    const { width, height, channels, data } = decodePng(buf);
    const box = await page.locator('#graphGlCanvas').boundingBox();
    const lx = Math.round(cx - box.x);
    const ly = Math.round(cy - box.y);
    let hits = 0;
    for (let y = Math.max(0, ly - half); y <= Math.min(height - 1, ly + half); y++) {
      for (let x = Math.max(0, lx - half); x <= Math.min(width - 1, lx + half); x++) {
        const i = (y * width + x) * channels;
        if (data[i] < 100 && data[i + 1] > 180 && data[i + 2] > 200) hits++;
      }
    }
    return hits;
  };

  // Shrink/shift #canvasWrap inside .workspace (without changing class or inline
  // style on .main/#canvasWrap/#graphCanvas or firing window resize) and click
  // e1's shifted midpoint synchronously in the same tick before ResizeObserver.
  const coords = await page.evaluate(() => {
    const svg = document.getElementById('graphCanvas');
    const before = svg.getBoundingClientRect();
    const banner = document.createElement('div');
    banner.id = 'testShiftBanner';
    banner.style.height = '96px';
    banner.style.flexShrink = '0';
    const main = document.querySelector('.main');
    main.parentNode.insertBefore(banner, main);
    const r = svg.getBoundingClientRect();
    const midX = r.left + r.width / 2;
    const midY = r.top + r.height / 2;
    const wrap = document.getElementById('canvasWrap');
    for (const type of ['pointerdown', 'pointerup']) {
      wrap.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        buttons: type === 'pointerdown' ? 1 : 0, pointerId: 1, pointerType: 'mouse',
        clientX: midX, clientY: midY,
      }));
    }
    // n1 is at world (-200, 0) with radius 32 inside the 1000x660 viewBox centered at (0, 0).
    // Probe n1's selection ring on its far-left side (opposite e1) and e1 off-center (+95, 0)
    // so neither probe overlaps the other element or n2's arrowhead.
    const s = Math.min(r.width / 1000, r.height / 660);
    return {
      midYBefore: before.top + before.height / 2,
      svgHeight: r.height,
      midX, midY,
      edgeProbeX: midX + 95 * s,
      n1X: midX - 200 * s, n1Y: midY,
      n1RingX: midX - 236 * s, ringHalf: Math.max(8, Math.round(8 * s)),
    };
  });
  assert.ok(Math.abs(coords.midYBefore - coords.midY) > 20, `expected layout shift to move midpoint (${coords.midYBefore} -> ${coords.midY})`);
  await page.waitForFunction(h => {
    const c = document.getElementById('graphGlCanvas');
    return c && Math.abs(c.getBoundingClientRect().height - h) <= 1;
  }, coords.svgHeight);
  await settle(page, 4);
  const a11y1 = await page.locator('#graphA11yLayer').textContent();
  assert.match(a11y1 || '', /Selected: 0 nodes, 1 edges/, `expected e1 selected after unkeyed layout shift, got: ${a11y1}`);
  const edgeCyanSelected = await countCyan(coords.edgeProbeX, coords.midY, 18);
  assert.ok(edgeCyanSelected > 10, `expected cyan edge halo after selecting e1 (hits=${edgeCyanSelected})`);

  // Replacing click: e1 -> atlas circle n1. Edge halo must clear and node ring must appear.
  await page.mouse.click(coords.n1X, coords.n1Y);
  await settle(page, 6);
  const a11y2 = await page.locator('#graphA11yLayer').textContent();
  assert.match(a11y2 || '', /Selected: 1 nodes, 0 edges/, `expected n1 selected after replacing click, got: ${a11y2}`);
  const edgeCyanCleared = await countCyan(coords.edgeProbeX, coords.midY, 18);
  const nodeCyanSelected = await countCyan(coords.n1RingX, coords.n1Y, coords.ringHalf);
  assert.ok(edgeCyanCleared < 5, `expected e1 cyan halo cleared on replacing click (hits=${edgeCyanCleared})`);
  assert.ok(nodeCyanSelected > 10, `expected n1 cyan selection ring on replacing click (hits=${nodeCyanSelected})`);

  // Replacing click back: n1 -> e1. Node ring must clear and edge halo must return.
  await page.mouse.click(coords.midX, coords.midY);
  await settle(page, 6);
  const a11y3 = await page.locator('#graphA11yLayer').textContent();
  assert.match(a11y3 || '', /Selected: 0 nodes, 1 edges/, `expected e1 selected on reverse replacing click, got: ${a11y3}`);
  const nodeCyanCleared = await countCyan(coords.n1RingX, coords.n1Y, coords.ringHalf);
  const edgeCyanReturned = await countCyan(coords.edgeProbeX, coords.midY, 18);
  assert.ok(nodeCyanCleared < 5, `expected n1 cyan ring cleared on reverse replacing click (hits=${nodeCyanCleared})`);
  assert.ok(edgeCyanReturned > 10, `expected e1 cyan halo returned on reverse replacing click (hits=${edgeCyanReturned})`);

  const glErr = await page.evaluate(() => {
    const c = document.getElementById('graphGlCanvas');
    const gl = c && (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl'));
    return gl ? gl.getError() : -1;
  });
  assert.equal(glErr, 0, `expected zero GL errors, got ${glErr}`);
  assert.deepEqual(consoleErrors, []);
});


// ---------------------------------------------------------------------------
// Regression tests for the add-latency review findings (PR #71 review round):
// text-memo/atlas liveness across label churn, edge-halo tracking outside the
// selection-only frame, combined selection deltas, plate-label device-pixel
// raster parity, and endpoint type re-anchoring + unlabeled-node repaints.
// ---------------------------------------------------------------------------

test('webgl: >800-label off/on churn rebinds from the atlas without deleted-texture binds', async t => {
  const patch = () => {
    window.__deletedTex = new Set();
    window.__badBinds = 0;
    window.__newTex = 0;
    // Hook both GL prototypes (app prefers WebGL2; see textured-quad test).
    const glProtos = [WebGLRenderingContext.prototype];
    if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
    for (const proto of glProtos) {
      if (Object.prototype.hasOwnProperty.call(proto, 'deleteTexture')) {
        const del = proto.deleteTexture;
        proto.deleteTexture = function (tex) { if (tex) window.__deletedTex.add(tex); return del.call(this, tex); };
      }
      if (Object.prototype.hasOwnProperty.call(proto, 'bindTexture')) {
        const bind = proto.bindTexture;
        proto.bindTexture = function (target, tex) {
          if (tex && window.__deletedTex.has(tex)) window.__badBinds++;
          return bind.call(this, target, tex);
        };
      }
      if (Object.prototype.hasOwnProperty.call(proto, 'createTexture')) {
        const create = proto.createTexture;
        proto.createTexture = function () { window.__newTex++; return create.call(this); };
      }
    }
  };
  const graph = structuredClone(GRAPH);
  graph.nodes = []; graph.edges = [];
  graph.settings = { renderBackend: 'webgl', canvasBgColor: '#020617', graphDefaults: { labelsPolicy: 'on' } };
  for (let i = 0; i < 880; i++) {
    graph.nodes.push({
      id: 'n' + i, label: 'Label ' + i,
      x: (i % 37) * 24 - 432, y: Math.floor(i / 37) * 8.5 - 280,
      order: i, shape: 'circle', color: '#0ea5e9', width: 10, height: 10, labelColor: '#ffffff', labelSize: 3,
    });
  }
  const { page, consoleErrors } = await open(t, { graph, patch });
  await settle(page, 6);
  await hideHud(page);
  // Labels off -> labels on: the churn that poisoned the old per-label texture
  // cache with deleted-texture binds. The atlas keeps page-level allocations
  // across the cycle (that is its job), so the lifecycle invariants are the
  // bind guard below and zero texture allocations on later adds.
  await page.evaluate(() => {
    const el = document.getElementById('defLabelsPolicy');
    el.value = 'off'; el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle(page, 3);
  await page.evaluate(() => {
    const el = document.getElementById('defLabelsPolicy');
    el.value = 'on'; el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle(page, 6);
  // Two real adds so the memo serves hits across frames while the atlas holds
  // the churned label set. Taps target rows found to be pure background at
  // run time — the fitted label band moves with font metrics across browsers.
  await page.evaluate(() => document.querySelector('[data-mode="node"]').click());
  await settle(page, 4);
  // Take the texture baseline as late as possible: atlas page flushes are
  // frame-driven, and a flush landing between an early baseline and the taps
  // would be misattributed to the adds.
  await page.locator('#graphGlCanvas').screenshot();
  await settle(page, 2);
  const afterChurn = await page.evaluate(() => window.__newTex);
  await tapEmpty(page, 0.35);
  await settle(page, 4);
  await tapEmpty(page, 0.65);
  await settle(page, 6);
  assert.match(await a11ySel(page), /882 nodes/, 'both taps added nodes (empty canvas rows)');

  const bad = await page.evaluate(() => ({ badBinds: window.__badBinds, newTex: window.__newTex }));
  assert.equal(bad.badBinds, 0, 'the text memo/atlas must never hand back a deleted texture');
  assert.equal(bad.newTex - afterChurn, 0, `adds after the churn must allocate no textures (got ${bad.newTex - afterChurn})`);
  const flags = await glFlags(page);
  assert.equal(flags.glError, 0, 'no GL error after rendering >800 labels and adding nodes');
  // Visibility check across white AND gray AA bands: 3px labels antialias
  // soft in some browsers (system font vs bundled), so a near-white-only
  // probe undercounts. The bands tile (134..255); a vanished label set is 0.
  const px = await pixels(page, '#graphGlCanvas', { probeColors: ['#ffffff', '#d0d0d0', '#a0a0a0'] });
  const labelPx = (px.blobs['#ffffff']?.count || 0) + (px.blobs['#d0d0d0']?.count || 0) + (px.blobs['#a0a0a0']?.count || 0);
  assert.ok(labelPx > 30, `labels still painted after the off/on churn (${labelPx} label-toned sampled px across white/gray AA bands)`);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: edge halos track selection on camera+selection frames and combined replaces', async t => {
  const graph = structuredClone(GRAPH);
  // The weight-colour ramp's low end defaults to #22d3ee — the halo probe
  // colour — so weight-tinted edges would masquerade as halo pixels. Steer
  // the ramp (and e3's stock colour) clear of the probe tolerance.
  graph.settings.canvasBgColor = '#020617';
  graph.settings.graphDefaults = { edgeWeightColorLow: '#0f766e', edgeWeightColorHigh: '#d946ef' };
  graph.nodes.push({ id: 'n4', label: 'Delta', x: 200, y: 180, order: 3, shape: 'circle', color: '#a78bfa', width: 90, height: 60 });
  graph.edges[2].color = '#f43f5e';
  const { page, consoleErrors } = await open(t, { graph });
  await hideHud(page);
  // Largest-component blobs: node colours can share the toolbar accent.
  let b1 = await blob(page, '#graphGlCanvas', '#0ea5e9');
  let b2 = await blob(page, '#graphGlCanvas', '#22c55e');
  const b3 = await blob(page, '#graphGlCanvas', '#f59e0b');
  assert.ok(b1 && b2 && b3, 'base nodes painted');
  // e1 is the straight segment between the node centres: its midpoint is on
  // the edge pixels regardless of label/weight overlays (hit test is geometry).
  let mid = { x: (b1.x + b2.x) / 2, y: (b1.y + b2.y) / 2 };
  const halo = () => regionCount(page, '#graphGlCanvas', { x0: mid.x - 60, x1: mid.x + 60, y0: mid.y - 30, y1: mid.y + 30 }, '#22d3ee');

  // 1. Plain edge click: selection-only frame paints the halo.
  await coalescedInput(page, { down: mid, up: mid });
  await settle(page, 4);
  assert.match(await a11ySel(page), /Selected: 0 nodes, 1 edges/);
  assert.ok(await halo() > 20, 'edge halo painted after a plain edge click');

  // 2. Combined replacing click (node on, edge off in one frame): ring on, halo off.
  await coalescedInput(page, { down: { x: b3.x, y: b3.y }, up: { x: b3.x, y: b3.y } });
  await settle(page, 4);
  assert.match(await a11ySel(page), /Selected: 1 nodes, 0 edges/);
  assert.ok(await halo() < 10, 'edge halo cleared by the combined replace');
  const ring = await regionCount(page, '#graphGlCanvas', { x0: b3.x - 90, x1: b3.x + 90, y0: b3.y - 90, y1: b3.y + 90 }, '#22d3ee');
  assert.ok(ring > 20, `node selection ring painted via the O(k) selection delta (${ring})`);

  // 3. Coalesced edge click + camera move (selection-only is false on that
  //    frame): the halo must still appear.
  await coalescedInput(page, { down: mid, up: mid, wheel: { ...mid, deltaY: -240 } });
  await settle(page, 4);
  assert.match(await a11ySel(page), /Selected: 0 nodes, 1 edges/);
  b1 = await blob(page, '#graphGlCanvas', '#0ea5e9');
  b2 = await blob(page, '#graphGlCanvas', '#22c55e');
  const mid2 = { x: (b1.x + b2.x) / 2, y: (b1.y + b2.y) / 2 };
  const halo2 = await regionCount(page, '#graphGlCanvas', { x0: mid2.x - 60, x1: mid2.x + 60, y0: mid2.y - 30, y1: mid2.y + 30 }, '#22d3ee');
  assert.ok(halo2 > 20, `halo painted on a camera+selection combined frame (${halo2})`);

  // 4. Coalesced empty click + camera move: the same frame must CLEAR the halo.
  await coalescedInput(page, { down: { x: 30, y: 30 }, up: { x: 30, y: 30 }, wheel: { x: 30, y: 30, deltaY: -240 } });
  await settle(page, 4);
  assert.match(await a11ySel(page), /Selected: 0 nodes, 0 edges/);
  // Full-canvas count is safe with the HUD hidden (its accent highlights sit
  // within the halo probe tolerance and would masquerade as a live halo).
  const total = await regionCount(page, '#graphGlCanvas', { x0: 0, x1: 4000, y0: 0, y1: 4000 }, '#22d3ee');
  assert.ok(total < 10, `halo cleared on a camera+selection combined frame (${total} stray halo px)`);
  assert.deepEqual(consoleErrors, []);
});

test('webgl: plate-mode labels raster at device pixels at dpr 2 (plate/text memo parity)', async t => {
  const patch = () => {
    window.__textRasterHeights = [];
    // The text atlas blits label rasters through a small dirty-rect scratch
    // canvas + texSubImage2D (full-page 1024² texImage2D uploads are excluded);
    // standalone label textures arrive via texImage2D with a label-sized
    // canvas. Both carry the raster height we need to measure. The shape atlas
    // (GlShapeAtlas) uploads scratch canvases through the same two calls and
    // is NOT text — filter by the upload's call stack so the ratio below
    // compares like with like.
    const watch = (fn) => function (...args) {
      const src = args.find(a => a && typeof a === 'object' && a.tagName === 'CANVAS' && typeof a.height === 'number');
      if (src && src.height <= 512 && new Error().stack.includes('GlTextCache')) window.__textRasterHeights.push(src.height);
      return fn.apply(this, args);
    };
    // Hook both GL prototypes (app prefers WebGL2; see textured-quad test).
    const glProtos = [WebGLRenderingContext.prototype];
    if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
    for (const proto of glProtos) {
      if (Object.prototype.hasOwnProperty.call(proto, 'texImage2D')) proto.texImage2D = watch(proto.texImage2D);
      if (Object.prototype.hasOwnProperty.call(proto, 'texSubImage2D')) proto.texSubImage2D = watch(proto.texSubImage2D);
    }
  };
  const graph = structuredClone(GRAPH);
  graph.nodes = [{ id: 'n1', label: 'Hi', x: 0, y: 0, order: 0, shape: 'circle', color: '#0ea5e9', width: 90, height: 60, labelColor: '#ffffff', labelSize: 13 }];
  graph.edges = [];
  // Plate mode lives in graphDefaults.labelOutline — top-level
  // settings.labelOutlineMode is not read by labelOutlineConf() and silently
  // tests 'outline' mode instead. The explicit viewBox pins the fit scale so
  // raster heights are predictable across browsers and font sets.
  graph.viewBox = { x: -150, y: -100, w: 300, h: 200 };
  graph.settings = {
    renderBackend: 'webgl',
    canvasBgColor: '#020617',
    graphDefaults: { labelsPolicy: 'on', labelOutline: 'plate', labelOutlineColor: '#020617' },
  };
  // Device-pixel stamping is asserted as a RATIO between dpr 1 and dpr 2:
  // raster heights scale with the font metrics of whatever fallback font the
  // environment resolves, so an absolute floor mis-derives across browsers —
  // but h(dpr2)/h(dpr1) ≈ 2 whenever the memo stamps device pixels, and ≈ 1
  // if it ever stamps CSS pixels again.
  const probe = async (deviceScaleFactor) => {
    const { page, consoleErrors } = await open(t, { graph, patch, deviceScaleFactor });
    await settle(page, 5);
    await hideHud(page);
    const nodeBlob = await blob(page, '#graphGlCanvas', '#0ea5e9');
    const heights = await page.evaluate(() => window.__textRasterHeights);
    const surface = await page.evaluate(() => {
      const canvas = document.getElementById('graphGlCanvas');
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const rect = canvas.getBoundingClientRect();
      return { antialias: gl.getContextAttributes()?.antialias, backing: [canvas.width, canvas.height], css: [rect.width, rect.height] };
    });
    await page.close();
    return { heights, nodeBlob, surface, consoleErrors };
  };
  const r1 = await probe(1);
  const r2 = await probe(2);
  assert.equal(r1.surface.antialias, false, 'DPR 1 skips costly MSAA for the measured 60fps path');
  assert.equal(r2.surface.antialias, false, 'DPR 2 uses native device-pixel sampling instead of costly extra MSAA');
  assert.ok(r2.surface.backing[0] / r2.surface.css[0] > 1.9 && r2.surface.backing[1] / r2.surface.css[1] > 1.9,
    `DPR 2 still renders at full device-pixel resolution (${r2.surface.backing} backing / ${r2.surface.css} CSS)`);
  assert.ok(r1.nodeBlob && r1.nodeBlob.count > 800 && r1.nodeBlob.count < 60000, `node painted at the pinned fit scale (dpr1 ${r1.nodeBlob?.count} sampled px)`);
  assert.ok(r1.heights.length > 0 && r2.heights.length > 0, `label rasters were produced (dpr1 ${r1.heights.length}, dpr2 ${r2.heights.length})`);
  const h1 = Math.max(...r1.heights), h2 = Math.max(...r2.heights);
  const ratio = h2 / h1;
  assert.ok(ratio > 1.6 && ratio < 2.4,
    `plate pass must stamp device pixels (max raster h1=${h1}, h2=${h2}, ratio=${ratio.toFixed(2)} — a CSS-pixel raster gives ratio ~1)`);
  assert.deepEqual(r2.consoleErrors, []);
});

test('webgl: changing a node type re-anchors incident edges and repaints unlabeled nodes (type-style geometry)', async t => {
  const graph = structuredClone(GRAPH);
  // Colours chosen to avoid the UI chrome palette (#0ea5e9 accent, #94a3b8
  // icons) so the largest-component blobs are the node/edge themselves.
  graph.nodes = [
    { id: 'n1', label: 'Anchor', x: -180, y: 0, order: 0, type: 'small', color: '#f97316' },
    { id: 'n2', label: 'Target', x: 180, y: 0, order: 1, shape: 'square', width: 90, height: 60, color: '#22c55e' },
    // Unlabeled + edgeless: only an actual repaint can show its type change.
    { id: 'n3', label: '', x: 0, y: 230, order: 2, type: 'small', color: '#a78bfa' },
  ];
  graph.edges = [{ id: 'e1', from: 'n1', to: 'n2', directed: true, direction: 'directed', type: '', color: '#f472b6' }];
  graph.settings = {
    renderBackend: 'webgl',
    nodeTypeStyles: {
      small: { width: 40, height: 40, shape: 'circle' },
      big: { width: 150, height: 110, shape: 'rect' },
    },
  };
  const { page, consoleErrors } = await open(t, { graph });
  await hideHud(page);
  // Largest-component blobs keep the node/edge centroids clear of the
  // cursor-following toolbar's same-coloured accent and icons.
  const nodeBefore = await blob(page, '#graphGlCanvas', '#f97316');
  const edgeBefore = await blob(page, '#graphGlCanvas', '#f472b6');
  assert.ok(nodeBefore && edgeBefore, 'anchor node and its edge painted');
  // Select the anchor node (synthetic tap) and change its type through the panel.
  await coalescedInput(page, { down: { x: nodeBefore.x, y: nodeBefore.y }, up: { x: nodeBefore.x, y: nodeBefore.y } });
  await settle(page, 3);
  assert.match(await a11ySel(page), /Selected: 1 nodes, 0 edges/, 'the anchor node is selected');
  // Single-node selections edit through #selNodeType (#mulNodeType is the
  // multi-selection batch field and only exists for 2+ selected items).
  assert.ok(await page.locator('#selNodeType').count(), 'the type change control is rendered for typed nodes');
  // Open the tools sidebar so the field is interactable; force the fill in
  // case the selection section is not the active tab.
  await page.evaluate(() => {
    document.getElementById('btnMenu')?.click();
    const panel = document.getElementById('toolsPanel');
    if (panel) { panel.classList.add('open'); panel.removeAttribute('inert'); panel.setAttribute('aria-hidden', 'false'); }
  });
  await page.locator('#selNodeType').fill('big', { force: true });
  await page.locator('#selNodeType').press('Tab', { force: true });
  await settle(page, 5);
  const nodeAfter = await blob(page, '#graphGlCanvas', '#f97316');
  const edgeAfter = await blob(page, '#graphGlCanvas', '#f472b6');
  assert.ok(nodeAfter.count > nodeBefore.count * 1.5, `the node grew with the big type style (${nodeBefore.count} -> ${nodeAfter.count} sampled px)`);
  // The edge is anchored to the node boundary: growing the node 40 -> 150 wide
  // shortens the edge and moves its centroid toward the target.
  assert.ok(edgeAfter.x > edgeBefore.x + 8, `edge re-anchored to the new boundary (${edgeBefore.x} -> ${edgeAfter.x})`);

  // Phase 2: an UNLABELED, edgeless node must repaint its type change with no
  // other edit in between. A scene-key that ignores n.type swallows exactly
  // this change (nothing else in the frame forces a repaint).
  const n3Before = await blob(page, '#graphGlCanvas', '#a78bfa');
  assert.ok(n3Before && n3Before.count > 120, `unlabeled node painted (${n3Before?.count} sampled px)`);
  await coalescedInput(page, { down: { x: n3Before.x, y: n3Before.y }, up: { x: n3Before.x, y: n3Before.y } });
  await settle(page, 3);
  assert.match(await a11ySel(page), /Selected: 1 nodes, 0 edges/, 'the unlabeled node is selected');
  await page.locator('#selNodeType').fill('big', { force: true });
  await page.locator('#selNodeType').press('Tab', { force: true });
  await settle(page, 5);
  const n3After = await blob(page, '#graphGlCanvas', '#a78bfa');
  assert.ok(n3After.count > n3Before.count * 1.5,
    `unlabeled node type change must repaint without any other edit (${n3Before.count} -> ${n3After.count} sampled px)`);

  const flags = await glFlags(page);
  assert.equal(flags.glError, 0);
  assert.deepEqual(consoleErrors, []);
});
