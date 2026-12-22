// Informational real-browser interaction benchmark for the WebGL renderer.
// Run after `npm run build` with BROWSER_DIR pointing at a Chromium runtime, e.g.
// BROWSER_DIR=/tmp/browser-runtime node scripts/benchmark-renderer.mjs
// Optional A/B controls: BENCH_FONT_FILE, BENCH_FONT_FAMILY,
// BENCH_FONT_STYLE=smooth|pixel, BENCH_LABEL_BACKGROUND=none|plate,
// BENCH_TRANSPARENT=1 to compare the former transparent canvas against opaque output.
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import bundledChromium from '@sparticuz/chromium';
import opentype from 'opentype.js';
import { buildTessFont } from '../tests/helpers/tess-font.mjs';

const browserDir = process.env.BROWSER_DIR;
// Use the bundled Chromium runtime's known-good software-WebGL flags and libs.
// Drop its single-process/in-process-GPU defaults: they prevent SwiftShader's
// Vulkan backend from initializing in this environment.
bundledChromium.setGraphicsMode = true;
const browserArgs = bundledChromium.args.filter(arg => arg !== '--single-process' && arg !== '--in-process-gpu' && !arg.startsWith('--headless='));
const browserLibDirs = [browserDir, browserDir ? join(browserDir, 'lib') : '', '/tmp', '/tmp/lib', '/tmp/al2023/lib'].filter(Boolean);
const browserEnv = {
  ...process.env,
  LD_LIBRARY_PATH: [...browserLibDirs, process.env.LD_LIBRARY_PATH || ''].filter(Boolean).join(':'),
  FONTCONFIG_FILE: process.env.FONTCONFIG_FILE || (browserDir && browserDir !== '/tmp' ? join(browserDir, 'fonts.conf') : '/tmp/fonts/fonts.conf'),
  VK_ICD_FILENAMES: process.env.VK_ICD_FILENAMES || (browserDir && existsSync(join(browserDir, 'vk_swiftshader_icd.json')) ? join(browserDir, 'vk_swiftshader_icd.json') : '/tmp/al2023/vk_swiftshader_icd.json'),
};
const browser = await chromium.launch({
  executablePath: browserDir ? join(browserDir, 'chromium') : await bundledChromium.executablePath(),
  args: browserArgs,
  env: browserEnv,
});
const benchWidth = Math.max(320, Number.parseInt(process.env.BENCH_WIDTH || '1400', 10) || 1400);
const benchHeight = Math.max(240, Number.parseInt(process.env.BENCH_HEIGHT || '1000', 10) || 1000);
const benchNodeRaw = process.env.BENCH_NODES;
const benchNodeCount = Math.max(0, Number.parseInt(benchNodeRaw ?? '240', 10) || (benchNodeRaw === '0' ? 0 : 240));
const benchEdgeCount = Math.max(0, Number.parseInt(process.env.BENCH_EDGES || '0', 10) || 0);
const benchLabelRatio = Math.max(0, Math.min(1, Number(process.env.BENCH_LABEL_RATIO ?? (process.env.BENCH_LABELS === 'off' ? 0 : 1))));
const benchDpr = Math.max(0.5, Number(process.env.BENCH_DPR || '1') || 1);
const benchLongLabelLength = Math.max(0, Math.min(16384, Number.parseInt(process.env.BENCH_LONG_LABEL_LENGTH || '0', 10) || 0));
const benchFontStyle = process.env.BENCH_FONT_STYLE === 'pixel' ? 'pixel' : 'smooth';
const benchmarkFontFamily = process.env.BENCH_FONT_FAMILY || (benchFontStyle === 'pixel' ? 'BenchmarkPixel' : 'BenchmarkTess');
const suppliedFontFile = process.env.BENCH_FONT_FILE || '';
const benchLabelBackground = process.env.BENCH_LABEL_BACKGROUND === 'plate' ? 'plate' : 'none';
const buildPixelFont = () => {
  const patterns = {
    A: ['01110','10001','10001','11111','10001','10001','10001'],
    V: ['10001','10001','10001','10001','01010','01010','00100'],
    I: ['11111','00100','00100','00100','00100','00100','11111'],
    O: ['01110','10001','10001','10001','10001','10001','01110'],
    B: ['11110','10001','10001','11110','10001','10001','11110'],
    e: ['01110','10001','10000','11110','10000','10001','01110'],
  };
  const glyphPath = pattern => {
    const edges = new Map();
    const add = (ax, ay, bx, by) => {
      const key = `${ax},${ay}`, edge = { ax, ay, bx, by };
      const list = edges.get(key) || []; list.push(edge); edges.set(key, list);
    };
    const removeReverse = (ax, ay, bx, by) => {
      const list = edges.get(`${bx},${by}`);
      const i = list?.findIndex(e => e.bx === ax && e.by === ay) ?? -1;
      if (i >= 0) { list.splice(i, 1); if (!list.length) edges.delete(`${bx},${by}`); return true; }
      return false;
    };
    for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
      if (pattern[row][col] !== '1') continue;
      const x = col, y = 7 - row;
      for (const [ax, ay, bx, by] of [[x,y,x+1,y],[x+1,y,x+1,y+1],[x+1,y+1,x,y+1],[x,y+1,x,y]]) {
        if (!removeReverse(ax, ay, bx, by)) add(ax, ay, bx, by);
      }
    }
    const path = new opentype.Path();
    while (edges.size) {
      const [startKey, firstList] = edges.entries().next().value;
      const [sx, sy] = startKey.split(',').map(Number);
      let edge = firstList.shift(); if (!firstList.length) edges.delete(startKey);
      path.moveTo(50 + sx * 100, 50 + sy * 100);
      let x = edge.bx, y = edge.by;
      path.lineTo(50 + x * 100, 50 + y * 100);
      while (x !== sx || y !== sy) {
        const list = edges.get(`${x},${y}`);
        if (!list?.length) throw new Error('Pixel glyph boundary did not close');
        edge = list.shift(); if (!list.length) edges.delete(`${x},${y}`);
        x = edge.bx; y = edge.by;
        path.lineTo(50 + x * 100, 50 + y * 100);
      }
      path.close();
    }
    return path;
  };
  const entries = [['.notdef',0,null],['space',32,null],['A',65,'A'],['V',86,'V'],['I',73,'I'],['O',79,'O'],['B',66,'B'],['e',101,'e']];
  const glyphs = entries.map(([name, unicode, key], i) => new opentype.Glyph({
    name, unicode, advanceWidth: key === null ? (i === 0 ? 600 : 300) : 650,
    path: key ? glyphPath(patterns[key]) : i === 0 ? glyphPath(patterns.O) : new opentype.Path(),
  }));
  return new opentype.Font({ familyName: benchmarkFontFamily, styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs }).toArrayBuffer();
};
const makeLongLabel = (length, seed = 1) => {
  const alphabet = 'OBeAVI';
  let state = (seed + 1) >>> 0;
  let text = '';
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    text += alphabet[state % alphabet.length];
  }
  return text;
};
const fixtureDir = mkdtempSync(join(tmpdir(), 'renderer-bench-font-'));
const fixtureFont = suppliedFontFile || join(fixtureDir, `${benchmarkFontFamily}.otf`);
const benchmarkHtml = join(fixtureDir, 'index.html');
if (!suppliedFontFile) writeFileSync(fixtureFont, Buffer.from(benchFontStyle === 'pixel' ? buildPixelFont() : buildTessFont().bytes));
const requestedMaxAtlasSize = Math.max(0, Number.parseInt(process.env.BENCH_MAX_ATLAS_SIZE || '0', 10) || 0);
const sourceHtmlRaw = readFileSync(resolve('index.html'), 'utf8');
const atlasSizeMarker = 'Math.min(2048,mt)';
const sourceHtml = requestedMaxAtlasSize > 0
  ? sourceHtmlRaw.replace(atlasSizeMarker, `Math.min(${requestedMaxAtlasSize},mt)`)
  : sourceHtmlRaw;
if (requestedMaxAtlasSize > 0 && sourceHtml === sourceHtmlRaw) throw new Error('Could not find text-atlas size clamp for benchmark override');
const closureAt = sourceHtml.lastIndexOf('})();');
if (closureAt < 0) throw new Error('Could not find app closure for benchmark counters');
writeFileSync(benchmarkHtml, sourceHtml.slice(0, closureAt) +
  '\n globalThis.__rendererBenchHook = { glyphRasterStats, graphGl, sessionFonts, runtimeParsedFonts, runtimeFontResolution, state, currentCamera, applyPreviewCamera, applyCameraTransform, ensureRuntimeFont, parseRuntimeFont, graphGlRender, addNode, addEdge, deleteSelected, queueRender, get currentSegKey() { return currentSegKey; }, get webglGridGeom() { return webglGridGeom; }, get shapeAtlas() { return shapeAtlas; } };\n' +
  sourceHtml.slice(closureAt));
try {
  const alphabet = 'OBeAVI';
  const encodeLabel = n => {
    let code = n, out = '';
    for (let j = 0; j < 6; j++) { out = alphabet[code % alphabet.length] + out; code = Math.floor(code / alphabet.length); }
    return `OBeAVI ${out} AVI OBe`;
  };
  const nodes = Array.from({ length: benchNodeCount }, (_, i) => ({
    id: `n${i}`,
    label: i < Math.round(benchNodeCount * benchLabelRatio) ? encodeLabel(i) : '',
    x: ((i % 24) - 11.5) * 78,
    y: (Math.floor(i / 24) - 7) * 78,
    order: i,
    shape: 'circle', color: i % 2 ? '#0ea5e9' : '#22c55e', width: 54, height: 42,
    labelFont: benchmarkFontFamily, labelSize: 13,
  }));
  const edges = [];
  for (let from = 0; from < nodes.length && edges.length < benchEdgeCount; from++) {
    for (let to = from + 1; to < nodes.length && edges.length < benchEdgeCount; to++) {
      edges.push({ id: `e${edges.length}`, from: nodes[from].id, to: nodes[to].id, directed: false, weight: '1' });
    }
  }
  const graph = {
    version: 2, title: 'renderer-interaction-benchmark', mode: 'select', nodes, edges,
    customAttributes: [], graphCustom: {}, settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: benchLabelRatio > 0 ? 'on' : 'off', labelOutline: benchLabelBackground } },
  };
  const page = await browser.newPage({ offline: true, viewport: { width: benchWidth, height: benchHeight }, deviceScaleFactor: benchDpr });
  page.on('crash', () => console.error('benchmark page crashed'));
  page.on('pageerror', error => console.error(`benchmark page error: ${error.message}`));
  const forceNoAntialias = process.env.BENCH_ANTIALIAS === '0';
  const forceTransparentCanvas = process.env.BENCH_TRANSPARENT === '1';
  await page.addInitScript(({ forceNoAntialias, forceTransparentCanvas }) => {
    const stats = { draws: 0, indexedDraws: 0, indexedVertices: 0, texImageCalls: 0, texSubImageCalls: 0, uploadedTexturePixels: 0, bufferDataCalls: 0, bufferSubDataCalls: 0, uploadedBytes: 0 };
    window.__rendererBenchStats = stats;
    const p = WebGLRenderingContext.prototype;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      if ((args[0] === 'webgl' || args[0] === 'experimental-webgl') && args[1]) {
        args[1] = {
          ...args[1],
          ...(forceNoAntialias ? { antialias: false } : {}),
          ...(forceTransparentCanvas ? { alpha: true, premultipliedAlpha: true } : {}),
        };
      }
      const ctx = getContext.apply(this, args);
      if (ctx && (args[0] === 'webgl' || args[0] === 'experimental-webgl')) {
        window.__rendererBenchGl = ctx;
        if (forceTransparentCanvas && this.id === 'graphGlCanvas' && !ctx.__benchTransparentClear) {
          const clearColor = ctx.clearColor;
          ctx.clearColor = function () { return clearColor.call(this, 0, 0, 0, 0); };
          ctx.__benchTransparentClear = true;
        }
      }
      return ctx;
    };
    for (const name of ['drawArrays', 'drawElements', 'texImage2D', 'texSubImage2D', 'bufferData', 'bufferSubData']) {
      const original = p[name];
      p[name] = function (...args) {
        if (name === 'drawArrays' || name === 'drawElements') {
          stats.draws++;
          if (name === 'drawElements') { stats.indexedDraws++; stats.indexedVertices += Number(args[1]) || 0; }
        } else if (name === 'texImage2D' || name === 'texSubImage2D') {
          stats[name === 'texImage2D' ? 'texImageCalls' : 'texSubImageCalls']++;
          const source = name === 'texImage2D'
            ? (args.length === 6 ? args[5] : args[args.length - 1])
            : (args.length === 7 ? args[6] : args[args.length - 1]);
          if (source && Number.isFinite(source.width) && Number.isFinite(source.height)) stats.uploadedTexturePixels += source.width * source.height;
          else if (args.length >= 9) {
            const width = name === 'texImage2D' ? args[3] : args[4];
            const height = name === 'texImage2D' ? args[4] : args[5];
            stats.uploadedTexturePixels += (Number(width) || 0) * (Number(height) || 0);
          }
        } else {
          stats[name === 'bufferData' ? 'bufferDataCalls' : 'bufferSubDataCalls']++;
          const data = name === 'bufferData' ? args[1] : args[2];
          if (ArrayBuffer.isView(data)) stats.uploadedBytes += data.byteLength;
        }
        return original.apply(this, args);
      };
    }
    window.__rendererBenchReset = () => { for (const k of Object.keys(stats)) stats[k] = 0; };
  }, { forceNoAntialias, forceTransparentCanvas });
  const url = pathToFileURL(benchmarkHtml).href;
  await page.goto(url);
  await page.evaluate(g => localStorage.setItem('graph-editor-pro-v2', JSON.stringify(g)), graph);
  await page.reload();
  await page.waitForFunction(() => !!document.querySelector('#graphGlCanvas'));
  await page.evaluate(() => {
    document.getElementById('btnMenu')?.click();
    const panel = document.getElementById('toolsPanel');
    if (panel) { panel.classList.add('open'); panel.removeAttribute('inert'); panel.setAttribute('aria-hidden', 'false'); }
  });
  await page.locator('#tab-style').click();
  await page.evaluate(() => { const details = document.querySelector('#panel-style details'); if (details) details.open = true; });
  await page.locator('#sessionFontFamily').fill(benchmarkFontFamily);
  await page.locator('#sessionFontFile').setInputFiles(fixtureFont);
  await page.waitForFunction(family => document.getElementById('sessionFontStatus')?.textContent.includes(family), benchmarkFontFamily);
  await page.waitForFunction(family => Array.from(document.fonts).some(f => f.family.replace(/^[\"']|[\"']$/g, '') === family && f.status === 'loaded'), benchmarkFontFamily);
  if (benchLongLabelLength > 0) {
    const injectedLabels = Array.from({ length: benchNodeCount }, (_, i) => makeLongLabel(benchLongLabelLength, i + 1));
    await page.evaluate(({ labels, family }) => {
      const h = window.__rendererBenchHook;
      for (let i = 0; i < h.state.nodes.length; i++) {
        h.state.nodes[i].label = labels[i]; // benchmark-only injection beyond the app's current 80-character edit cap
        h.state.nodes[i].labelFont = family;
      }
      h.graphGl.textCache?.clear();
      h.graphGlRender();
    }, { labels: injectedLabels, family: benchmarkFontFamily });
  }
  await page.locator('#btnMenu').click();
  await page.evaluate(() => {
    window.__rendererBenchHook.graphGlRender();
    return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const fontState = await page.evaluate(family => {
    const h = window.__rendererBenchHook;
    const rec = h.ensureRuntimeFont(family, 400, h.state.nodes[0]?.label || 'OBe');
    const gl = h.graphGl.gl;
    const debug = gl?.getExtension?.('WEBGL_debug_renderer_info');
    const timer = gl?.getExtension?.('EXT_disjoint_timer_query');
    return { fontFamily: family, labelBackground: h.state.settings.graphDefaults?.labelOutline, nodes: h.state.nodes.length, edges: h.state.edges.length, labels: h.state.nodes.filter(n => n.label).length, uniqueLabels: new Set(h.state.nodes.map(n => n.label).filter(Boolean)).size, labelLengthMin: Math.min(...h.state.nodes.map(n => n.label?.length || 0)), labelLengthMax: Math.max(...h.state.nodes.map(n => n.label?.length || 0)), sampleFont: h.state.nodes.find(n => n.label)?.labelFont, registeredFaces: h.sessionFonts.length, resolved: Boolean(rec), parsed: Boolean(rec && h.parseRuntimeFont(rec)), tessellated: h.glyphRasterStats.tessellated, fallbackReason: h.glyphRasterStats.fallbackReason, renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : 'unavailable', antialias: gl?.getContextAttributes?.()?.antialias ?? null, alpha: gl?.getContextAttributes?.()?.alpha ?? null, gpuTimer: Boolean(timer), grid: { vMinor: h.webglGridGeom?.vMinor?.length || 0, hMinor: h.webglGridGeom?.hMinor?.length || 0, vMajor: h.webglGridGeom?.vMajor?.length || 0, hMajor: h.webglGridGeom?.hMajor?.length || 0 } };
  }, benchmarkFontFamily);
  fontState.dpr = benchDpr;
  console.log(`scene: ${JSON.stringify(fontState)}`);
  if (process.env.BENCH_SCREENSHOT) await page.locator('#graphGlCanvas').screenshot({ path: process.env.BENCH_SCREENSHOT });

  const cameraCpuProfiler = process.env.PROFILE_CAMERA_CPU === '1'
    ? await page.context().newCDPSession(page)
    : null;
  if (cameraCpuProfiler) {
    await cameraCpuProfiler.send('Profiler.enable');
    await cameraCpuProfiler.send('Profiler.setSamplingInterval', { interval: 100 });
  }
  const measure = async (name, act) => {
    await page.evaluate(() => {
      window.__rendererBenchFrames = [];
      window.__rendererBenchRunning = true;
      let last = performance.now();
      const frame = now => {
        if (!window.__rendererBenchRunning) return;
        window.__rendererBenchFrames.push(now - last);
        last = now;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      window.__rendererBenchReset();
      const g = window.__rendererBenchHook.graphGl;
      g.cameraOnlyGeomHashSkips = 0;
      g.lastGeomHashNodesVisited = 0;
      g.geomHashNodesVisitedTotal = 0;
    });
    if (cameraCpuProfiler && name === 'scene-zoom-in') await cameraCpuProfiler.send('Profiler.start');
    await act();
    if (cameraCpuProfiler && name === 'scene-zoom-in') {
      const { profile } = await cameraCpuProfiler.send('Profiler.stop');
      const byId = new Map(profile.nodes.map(node => [node.id, node]));
      const selfUs = new Map();
      for (let i = 0; i < profile.samples.length; i++) selfUs.set(profile.samples[i], (selfUs.get(profile.samples[i]) || 0) + (profile.timeDeltas?.[i] || 0));
      const top = [...selfUs.entries()].map(([id, us]) => {
        const frame = byId.get(id)?.callFrame || {};
        return { function: frame.functionName || '(anonymous)', file: frame.url?.split('/').at(-1) || '', line: frame.lineNumber == null ? null : frame.lineNumber + 1, selfMs: +(us / 1000).toFixed(2) };
      }).sort((a, b) => b.selfMs - a.selfMs).slice(0, 15);
      console.log(`devtools-cpu-profile-${name}: ${JSON.stringify({ durationMs: +((profile.endTime - profile.startTime) / 1000).toFixed(2), top })}`);
    }
    const data = await page.evaluate(() => {
      window.__rendererBenchRunning = false;
      const a = window.__rendererBenchFrames.slice(1).sort((x, y) => x - y);
      const percentile = p => a.length ? a[Math.min(a.length - 1, Math.floor((a.length - 1) * p))] : 0;
      return {
        frames: a.length,
        medianMs: +percentile(0.5).toFixed(2),
        p95Ms: +percentile(0.95).toFixed(2),
        p99Ms: +percentile(0.99).toFixed(2),
        over16ms: a.filter(x => x > 16).length,
        missed60Hz: a.filter(x => x > 16.7).length,
        over33_3ms: a.filter(x => x > 33.3).length,
        gl: { ...window.__rendererBenchStats },
        cameraOnlyGeomHashSkips: window.__rendererBenchHook.graphGl.cameraOnlyGeomHashSkips || 0,
        geomHashNodesVisitedTotal: window.__rendererBenchHook.graphGl.geomHashNodesVisitedTotal || 0,
        lastGeomHashNodesVisited: window.__rendererBenchHook.graphGl.lastGeomHashNodesVisited || 0,
        backing: [document.querySelector('#graphGlCanvas').width, document.querySelector('#graphGlCanvas').height],
        error: window.__rendererBenchGl?.getError?.() ?? null,
      };
    });
    console.log(`${name}: ${JSON.stringify(data)}`);
  };

  await measure('camera-pan', async () => {
    const box = await page.locator('#canvasWrap').boundingBox();
    const x = box.x + box.width - 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(x + 260, y + 150, { steps: 50 });
    await page.mouse.up({ button: 'middle' });
  });
  await measure('scene-zoom-in', async () => {
    const box = await page.locator('#canvasWrap').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -120);
  });
  await measure('scene-zoom-out', async () => {
    const box = await page.locator('#canvasWrap').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 120);
  });

  // Measure the page's idle animation cadence to distinguish background
  // Chromium/automation delays from frame intervals while WebGL is submitted.
  const idleFrames = await page.evaluate(async () => {
    const gaps = []; let last = 0;
    for (let i = 0; i < 60; i++) await new Promise(resolve => requestAnimationFrame(ts => { if (last) gaps.push(ts - last); last = ts; resolve(); }));
    gaps.sort((a, b) => a - b);
    const p = q => +gaps[Math.min(gaps.length - 1, Math.floor((gaps.length - 1) * q))].toFixed(2);
    return { frames: gaps.length, medianMs: p(0.5), p95Ms: p(0.95), p99Ms: p(0.99), over16ms: gaps.filter(x => x > 16).length, missed60Hz: gaps.filter(x => x > 16.7).length };
  });
  console.log(`idle-frame-intervals: ${JSON.stringify(idleFrames)}`);

  // Drive the retained camera-only renderer once per rAF without Playwright
  // input dispatch between frames. Report synchronous render cost separately
  // from rAF interval so automation/input scheduling is not misread as GPU time.
  const retainedPan = await page.evaluate(async () => {
    const h = window.__rendererBenchHook;
    const base = { ...h.currentCamera() };
    const gaps = [], renderMs = [];
    let last = 0;
    h.graphGl.cameraOnlyGeomHashSkips = 0;
    h.graphGl.geomHashNodesVisitedTotal = 0;
    const gl = h.graphGl.gl;
    const timer = gl?.getExtension?.('EXT_disjoint_timer_query');
    const queries = [];
    for (let i = 0; i < 60; i++) {
      await new Promise(resolve => requestAnimationFrame(ts => {
        if (last) gaps.push(ts - last);
        last = ts;
        const camera = { ...base, x: base.x + i * 3 };
        const query = timer?.createQueryEXT?.();
        const start = performance.now();
        if (query) timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
        h.graphGlRender(camera, true);
        if (query) { timer.endQueryEXT(timer.TIME_ELAPSED_EXT); queries.push(query); }
        renderMs.push(performance.now() - start);
        resolve();
      }));
    }
    h.graphGlRender(base, true);
    const gpuMs = [];
    if (timer) {
      const deadline = performance.now() + 3000;
      while (queries.length && performance.now() < deadline) {
        for (let i = queries.length - 1; i >= 0; i--) {
          if (timer.getQueryObjectEXT(queries[i], timer.QUERY_RESULT_AVAILABLE_EXT)) {
            gpuMs.push(timer.getQueryObjectEXT(queries[i], timer.QUERY_RESULT_EXT) / 1e6);
            timer.deleteQueryEXT(queries[i]);
            queries.splice(i, 1);
          }
        }
        if (queries.length) await new Promise(resolve => setTimeout(resolve, 0));
      }
      for (const query of queries) timer.deleteQueryEXT(query);
    }
    const sorted = a => a.slice().sort((x, y) => x - y);
    const percentile = (values, p) => { const a = sorted(values); return a.length ? +a[Math.min(a.length - 1, Math.floor((a.length - 1) * p))].toFixed(2) : 0; };
    return {
      frames: renderMs.length,
      renderMedianMs: percentile(renderMs, 0.5), renderP95Ms: percentile(renderMs, 0.95), renderP99Ms: percentile(renderMs, 0.99), renderOver16ms: renderMs.filter(x => x > 16).length,
      intervalP95Ms: percentile(gaps, 0.95), intervalP99Ms: percentile(gaps, 0.99), intervalsOver16ms: gaps.filter(x => x > 16).length, missed60Hz: gaps.filter(x => x > 16.7).length,
      gpuTimerQueries: gpuMs.length, gpuRenderP95Ms: percentile(gpuMs, 0.95), gpuRenderP99Ms: percentile(gpuMs, 0.99), gpuDisjoint: timer ? gl.getParameter(timer.GPU_DISJOINT_EXT) : null,
      cameraOnlyGeomHashSkips: h.graphGl.cameraOnlyGeomHashSkips || 0,
      geomHashNodesVisitedTotal: h.graphGl.geomHashNodesVisitedTotal || 0,
      lastGeomHashNodesVisited: h.graphGl.lastGeomHashNodesVisited || 0,
      glError: h.graphGl.gl?.getError?.() ?? null,
    };
  });
  console.log(`retained-camera-only-frames: ${JSON.stringify(retainedPan)}`);
  const gpuPasses = await page.evaluate(async () => {
    const h = window.__rendererBenchHook, gl = h.graphGl.gl;
    const timer = gl?.getExtension?.('EXT_disjoint_timer_query');
    if (!timer) return { available: false };
    const originals = { drawArrays: gl.drawArrays, drawElements: gl.drawElements };
    const queries = [];
    const textureIds = new WeakMap();
    let nextTextureId = 1;
    const textureId = texture => {
      if (!texture) return null;
      let id = textureIds.get(texture);
      if (!id) { id = nextTextureId++; textureIds.set(texture, id); }
      return id;
    };
    for (const method of ['drawArrays', 'drawElements']) {
      const original = originals[method];
      gl[method] = function (...args) {
        const query = timer.createQueryEXT();
        timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
        const result = original.apply(this, args);
        timer.endQueryEXT(timer.TIME_ELAPSED_EXT);
        queries.push({ pass: h.currentSegKey, vertices: method === 'drawElements' ? args[1] : args[2], indexed: method === 'drawElements', texture: ['node-quads', 'text'].includes(h.currentSegKey) ? textureId(gl.getParameter(gl.TEXTURE_BINDING_2D)) : null, query });
        return result;
      };
    }
    const baseCamera = h.currentCamera();
    const camera = { ...baseCamera, w: 1400, h: 1000, x: baseCamera.x + 0.37 };
    h.graphGlRender(camera, false);
    gl.drawArrays = originals.drawArrays;
    gl.drawElements = originals.drawElements;
    const deadline = performance.now() + 3000;
    const out = [];
    while (queries.length && performance.now() < deadline) {
      for (let i = queries.length - 1; i >= 0; i--) {
        const item = queries[i];
        if (timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_AVAILABLE_EXT)) {
          out.push({ pass: item.pass, vertices: item.vertices, indexed: item.indexed, texture: item.texture, gpuMs: +(timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_EXT) / 1e6).toFixed(2) });
          timer.deleteQueryEXT(item.query);
          queries.splice(i, 1);
        }
      }
      if (queries.length) await new Promise(resolve => setTimeout(resolve, 0));
    }
    for (const item of queries) timer.deleteQueryEXT(item.query);
    const passes = out.reverse();
    const texturePasses = Object.fromEntries(Array.from(passes.reduce((map, item) => {
      let pass = map.get(item.pass);
      if (!pass) { pass = { draws: 0, textureIds: new Set() }; map.set(item.pass, pass); }
      pass.draws++;
      if (item.texture != null) pass.textureIds.add(item.texture);
      return map;
    }, new Map())).map(([name, pass]) => [name, { draws: pass.draws, distinctTextures: pass.textureIds.size, textureIds: [...pass.textureIds] }]));
    const textCache = h.graphGl.textCache;
    const shapePages = h.shapeAtlas?.pages || [];
    const pageIds = pages => pages.map(page => textureId(page.tex));
    const textStats = (() => {
      const entries = Array.from(textCache.map.values()).filter(entry => entry.glyphComposite);
      const max = entries.reduce((m, e) => ({ w: Math.max(m.w, e.w), h: Math.max(m.h, e.h), fontPx: Math.max(m.fontPx, e.fontPx) }), { w: 0, h: 0, fontPx: 0 });
      const runLinearPageIds = pageIds(textCache.runLinearPages);
      const runNearestPageIds = pageIds(textCache.runNearestPages);
      const linearPageIds = pageIds(textCache.linearPages);
      const nearestPageIds = pageIds(textCache.nearestPages);
      const standaloneTextures = Array.from(textCache.map.values()).filter(entry => entry.standalone).length;
      return {
        maxTexSize: textCache.maxTexSize,
        runAtlasBytes: [...textCache.runLinearPages, ...textCache.runNearestPages].reduce((sum, page) => sum + page.size * page.size * 4, 0),
        persistentAtlasBytes: [...textCache.linearPages, ...textCache.nearestPages].reduce((sum, page) => sum + page.size * page.size * 4, 0),
        runPages: textCache.runLinearPages.length + textCache.runNearestPages.length,
        runLinearPageIds, runNearestPageIds,
        linearPages: textCache.linearPages.length, linearPageIds,
        nearestPages: textCache.nearestPages.length, nearestPageIds,
        standaloneTextures,
        activeBatchDraws: h.graphGl.lastTextBatches?.length || 0,
        activeBatchTextureIds: (h.graphGl.lastTextBatches || []).map(batch => textureId(batch.tex)),
        activeDistinctBatchTextures: new Set((h.graphGl.lastTextBatches || []).map(batch => batch.tex)).size,
        compositeEntries: entries.length, textSlots: h.graphGl.textPool?.slotCount,
        textVertices: h.graphGl.textSeg?.vertCount || 0,
        textVertexCpuBytes: h.graphGl.textSeg?.data?.byteLength || 0,
        textVertexGpuBytes: h.graphGl.textSeg?.gpuBytes || 0,
        textIndex32CpuBytes: h.graphGl.textIndex32Data?.byteLength || 0,
        textIndex32GpuBytes: h.graphGl.textIndex32Bytes || 0,
        labels: h.graphGl.textPool?.labelSlots?.size, max,
      };
    })();
    const textureStats = {
      shapeAtlas: { pages: shapePages.length, allocatedBytes: shapePages.length * (h.shapeAtlas?.pageSize || 0) ** 2 * 4, pageIds: pageIds(shapePages), entries: h.shapeAtlas?.map?.size || 0, usedNodeTextures: new Set((h.graphGl.lastQuadTexBySlot || []).filter(Boolean).map(textureId)).size },
      text: textStats,
      passes: texturePasses,
      distinctSampledTextures: new Set(passes.map(item => item.texture).filter(id => id != null)).size,
      adjacentTextureChanges: passes.slice(1).reduce((count, item, index) => count + (item.texture !== passes[index].texture ? 1 : 0), 0),
    };
    return { available: true, disjoint: gl.getParameter(timer.GPU_DISJOINT_EXT), passes, textureStats, textStats };
  });
  if (benchLongLabelLength >= 4096 && benchNodeCount > 1 && gpuPasses.textureStats?.passes?.text?.draws) {
    const textPass = gpuPasses.textureStats.passes.text;
    if (textPass.draws !== textPass.distinctTextures) {
      throw new Error(`Large-label text draw regression: ${textPass.draws} draws for ${textPass.distinctTextures} sampled textures`);
    }
  }
  console.log(`gpu-pass-breakdown: ${JSON.stringify(gpuPasses)}`);
  const retainedZoom = await page.evaluate(async () => {
    const h = window.__rendererBenchHook;
    const base = { ...h.currentCamera() };
    const gl = h.graphGl.gl;
    const timer = gl?.getExtension?.('EXT_disjoint_timer_query');
    const gpuQueries = [];
    const run = async (from, to) => {
      const gaps = [], renderMs = [];
      let last = 0;
      for (let i = 0; i < 60; i++) {
        await new Promise(resolve => requestAnimationFrame(ts => {
          if (last) gaps.push(ts - last);
          last = ts;
          const t = i / 59;
          const factor = from + (to - from) * t;
          const w = base.w / factor, height = base.h / factor;
          const camera = { ...base, x: base.x + (base.w - w) / 2, y: base.y + (base.h - height) / 2, w, h: height };
          const start = performance.now();
          const query = timer?.createQueryEXT?.();
          if (query) timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
          h.graphGlRender(camera, true);
          if (query) { timer.endQueryEXT(timer.TIME_ELAPSED_EXT); gpuQueries.push({ zoom: from < to ? 'zoomIn' : 'zoomOut', query }); }
          renderMs.push(performance.now() - start);
          resolve();
        }));
      }
      const sorted = a => a.slice().sort((x, y) => x - y);
      const p = (a, q) => { const v = sorted(a); return v.length ? +v[Math.min(v.length - 1, Math.floor((v.length - 1) * q))].toFixed(2) : 0; };
      return { frames: renderMs.length, renderMedianMs: p(renderMs, 0.5), renderP95Ms: p(renderMs, 0.95), renderP99Ms: p(renderMs, 0.99), renderOver16ms: renderMs.filter(x => x > 16).length, intervalP95Ms: p(gaps, 0.95), intervalsOver16ms: gaps.filter(x => x > 16).length, missed60Hz: gaps.filter(x => x > 16.7).length };
    };
    h.graphGl.cameraOnlyGeomHashSkips = 0;
    h.graphGl.geomHashNodesVisitedTotal = 0;
    const zoomIn = await run(1, 2.5);
    const zoomOut = await run(2.5, 1);
    const gpuByZoom = { zoomIn: [], zoomOut: [] };
    if (timer) {
      const deadline = performance.now() + 5000;
      while (gpuQueries.length && performance.now() < deadline) {
        for (let i = gpuQueries.length - 1; i >= 0; i--) {
          const item = gpuQueries[i];
          if (timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_AVAILABLE_EXT)) {
            gpuByZoom[item.zoom].push(timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_EXT) / 1e6);
            timer.deleteQueryEXT(item.query); gpuQueries.splice(i, 1);
          }
        }
        if (gpuQueries.length) await new Promise(resolve => setTimeout(resolve, 0));
      }
      for (const item of gpuQueries) timer.deleteQueryEXT(item.query);
    }
    const sortedGpu = values => values.slice().sort((a, b) => a - b);
    const gpuP = (values, p) => { const a = sortedGpu(values); return a.length ? +a[Math.min(a.length - 1, Math.floor((a.length - 1) * p))].toFixed(2) : 0; };
    zoomIn.gpuTimerQueries = gpuByZoom.zoomIn.length;
    zoomIn.gpuRenderP95Ms = gpuP(gpuByZoom.zoomIn, 0.95);
    zoomIn.gpuRenderP99Ms = gpuP(gpuByZoom.zoomIn, 0.99);
    zoomOut.gpuTimerQueries = gpuByZoom.zoomOut.length;
    zoomOut.gpuRenderP95Ms = gpuP(gpuByZoom.zoomOut, 0.95);
    zoomOut.gpuRenderP99Ms = gpuP(gpuByZoom.zoomOut, 0.99);
    const start = performance.now();
    h.graphGlRender(base, true);
    return { zoomIn, zoomOut, cameraOnlyGeomHashSkips: h.graphGl.cameraOnlyGeomHashSkips || 0, geomHashNodesVisitedTotal: h.graphGl.geomHashNodesVisitedTotal || 0, restoreMs: +(performance.now() - start).toFixed(2), glError: h.graphGl.gl?.getError?.() ?? null };
  });
  console.log(`retained-camera-zoom-frames: ${JSON.stringify(retainedZoom)}`);

  // Whole-frame camera workload: update the actual app camera and retained
  // WebGL grid from inside rAF, avoiding Playwright input dispatch latency.
  // rAF intervals are browser frame cadence, distinct from renderer CPU/GPU time.
  const wholeFrameCamera = await page.evaluate(async ({ frameCount, repeats }) => {
    const h = window.__rendererBenchHook;
    const base = { ...h.currentCamera() };
    const run = async (name, cameraAt) => {
      const glStatsStart = { ...window.__rendererBenchStats };
      const opacityStart = { calls: h.graphGl.opacityScanCalls || 0, vertices: h.graphGl.opacityScanVertices || 0 };
      const indexStart = { calls: h.graphGl.indexScanCalls || 0, entries: h.graphGl.indexScanEntries || 0 };
      const intervals = [], updateMs = [];
      let previous = 0, first = 0, last = 0, index = 0;
      await new Promise(resolve => {
        const tick = timestamp => {
          if (!first) first = timestamp;
          if (previous) intervals.push(timestamp - previous);
          previous = last = timestamp;
          const start = performance.now();
          h.applyPreviewCamera(cameraAt(index));
          updateMs.push(performance.now() - start);
          index++;
          if (index >= frameCount) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const percentile = (values, q) => {
        const a = values.slice().sort((x, y) => x - y);
        return a.length ? +a[Math.min(a.length - 1, Math.floor((a.length - 1) * q))].toFixed(2) : 0;
      };
      const elapsedMs = Math.max(0, last - first);
      const commitStart = performance.now();
      h.applyCameraTransform(base);
      const commitMs = performance.now() - commitStart;
      const postCommitIntervals = [];
      let priorPostCommit = 0;
      for (let i = 0; i < 12; i++) await new Promise(resolve => requestAnimationFrame(timestamp => {
        if (priorPostCommit) postCommitIntervals.push(timestamp - priorPostCommit);
        priorPostCommit = timestamp;
        resolve();
      }));
      return {
        name, frames: updateMs.length, elapsedMs: +elapsedMs.toFixed(2),
        averageFps: elapsedMs > 0 ? +(intervals.length * 1000 / elapsedMs).toFixed(2) : 0,
        intervalMedianMs: percentile(intervals, 0.5), intervalP95Ms: percentile(intervals, 0.95), intervalP99Ms: percentile(intervals, 0.99),
        intervalsOver16_7ms: intervals.filter(value => value > 16.7).length,
        updateMedianMs: percentile(updateMs, 0.5), updateP95Ms: percentile(updateMs, 0.95), updateMaxMs: percentile(updateMs, 0.99),
        commitMs: +commitMs.toFixed(2), postCommitIntervalP95Ms: percentile(postCommitIntervals, 0.95),
        postCommitIntervalMaxMs: percentile(postCommitIntervals, 0.99),
        gridVertices: h.graphGl.gridSeg?.vertCount || 0,
        glDrawCalls: window.__rendererBenchStats.draws - glStatsStart.draws,
        glBufferSubDataCalls: window.__rendererBenchStats.bufferSubDataCalls - glStatsStart.bufferSubDataCalls,
        opacityScan: {
          calls: h.graphGl.opacityScanCalls - opacityStart.calls,
          vertices: h.graphGl.opacityScanVertices - opacityStart.vertices,
        },
        indexScan: {
          calls: h.graphGl.indexScanCalls - indexStart.calls,
          entries: h.graphGl.indexScanEntries - indexStart.entries,
        },
        glError: h.graphGl.gl?.getError?.() ?? null,
      };
    };
    const panCamera = i => ({ ...base, x: base.x + i * 2.5, y: base.y + i * 1.25 });
    const zoomCamera = (i, factor) => {
      const scale = Math.pow(factor, i);
      const w = base.w * scale, hgt = base.h * scale;
      return { ...base, x: base.x + (base.w - w) / 2, y: base.y + (base.h - hgt) / 2, w, h: hgt };
    };
    const zoomInCamera = i => zoomCamera(i, 0.992);
    const zoomOutCamera = i => zoomCamera(i, 1.008);
    const rounds = [];
    for (let repeat = 0; repeat < repeats; repeat++) {
      rounds.push({
        pan: await run('pan', panCamera),
        zoomIn: await run('zoom-in', zoomInCamera),
        zoomOut: await run('zoom-out', zoomOutCamera),
      });
    }
    const canvas = document.getElementById('graphGlCanvas');
    const canvasVisibility = canvas?.style.visibility || '';
    if (canvas) canvas.style.visibility = 'hidden';
    const panWithoutVisibleCanvas = await run('pan-with-gl-canvas-hidden', panCamera);
    if (canvas) canvas.style.visibility = canvasVisibility;

    const blurNodes = [...document.querySelectorAll('.status-pill, .mode-fab, .sel-tools, .edge-tools, .gizmo-tools')];
    const blurStyles = blurNodes.map(node => [node.style.backdropFilter, node.style.webkitBackdropFilter]);
    for (const node of blurNodes) {
      node.style.backdropFilter = 'none';
      node.style.webkitBackdropFilter = 'none';
    }
    const panWithoutBackdropBlur = await run('pan-with-backdrop-blur-disabled', panCamera);
    blurNodes.forEach((node, index) => {
      [node.style.backdropFilter, node.style.webkitBackdropFilter] = blurStyles[index];
    });

    const toolbarSelectors = '.canvas-hud, .mode-fab, .sel-tools, .edge-tools, .gizmo-tools';
    const toolbarNodes = [...document.querySelectorAll(toolbarSelectors)];
    const toolbarDisplays = toolbarNodes.map(node => node.style.display);
    for (const node of toolbarNodes) node.style.display = 'none';
    let panWithoutToolbars;
    try {
      panWithoutToolbars = await run('pan-with-toolbars-hidden', panCamera);
    } finally {
      toolbarNodes.forEach((node, index) => { node.style.display = toolbarDisplays[index]; });
    }

    const median = values => {
      const sorted = values.slice().sort((a, b) => a - b);
      if (!sorted.length) return 0;
      const middle = Math.floor(sorted.length / 2);
      return +((sorted.length % 2) ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2).toFixed(2);
    };
    const summary = Object.fromEntries(['pan', 'zoomIn', 'zoomOut'].map(kind => {
      const samples = rounds.map(round => round[kind]);
      return [kind, {
        medianFps: median(samples.map(sample => sample.averageFps)),
        fpsSamples: samples.map(sample => sample.averageFps),
        medianIntervalP95Ms: median(samples.map(sample => sample.intervalP95Ms)),
      }];
    }));
    return {
      frameCount, repeats, summary, rounds,
      attributionPan: {
        visibleCanvas: rounds[0]?.pan,
        canvasHidden: panWithoutVisibleCanvas,
        backdropBlurDisabled: panWithoutBackdropBlur,
        toolbarsHidden: panWithoutToolbars,
      },
    };
  }, {
    frameCount: Number(process.env.BENCH_WHOLE_FRAME_COUNT || '120'),
    repeats: Math.max(1, Number.parseInt(process.env.BENCH_WHOLE_FRAME_REPEATS || '2', 10) || 2),
  });
  console.log(`whole-frame-camera-pan-zoom: ${JSON.stringify(wholeFrameCamera)}`);

  // Measure both topology transitions into point/line LOD and back to indexed
  // triangle meshes. This stays separate from ordinary same-LOD camera frames.
  const lodTransition = await page.evaluate(async () => {
    const h = window.__rendererBenchHook;
    const gl = h.graphGl.gl;
    const timer = gl?.getExtension?.('EXT_disjoint_timer_query');
    const base = { ...h.currentCamera() };
    const zoomOut = { ...base, w: base.w / 0.08, h: base.h / 0.08 };
    const cpu = { toPoints: [], backToMeshes: [] };
    const gpuQueries = [];
    const uploadsBefore = { ...window.__rendererBenchStats };
    const measure = (name, camera) => {
      const query = timer?.createQueryEXT?.();
      if (query) timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
      const start = performance.now();
      h.graphGlRender(camera, true);
      const elapsed = performance.now() - start;
      if (query) { timer.endQueryEXT(timer.TIME_ELAPSED_EXT); gpuQueries.push({ name, query }); }
      cpu[name].push(elapsed);
    };
    for (let i = 0; i < 8; i++) {
      measure('toPoints', zoomOut);
      measure('backToMeshes', base);
    }
    const gpu = { toPoints: [], backToMeshes: [] };
    if (timer) {
      const deadline = performance.now() + 5000;
      while (gpuQueries.length && performance.now() < deadline) {
        for (let i = gpuQueries.length - 1; i >= 0; i--) {
          const item = gpuQueries[i];
          if (timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_AVAILABLE_EXT)) {
            gpu[item.name].push(timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_EXT) / 1e6);
            timer.deleteQueryEXT(item.query); gpuQueries.splice(i, 1);
          }
        }
        if (gpuQueries.length) await new Promise(resolve => setTimeout(resolve, 0));
      }
      for (const item of gpuQueries) timer.deleteQueryEXT(item.query);
    }
    const percentile = values => {
      const a = values.slice().sort((x, y) => x - y);
      const p = q => a.length ? +a[Math.min(a.length - 1, Math.floor((a.length - 1) * q))].toFixed(2) : null;
      return { medianMs: p(0.5), p95Ms: p(0.95), maxMs: p(0.99) };
    };
    const uploadsAfter = window.__rendererBenchStats;
    return {
      toPointsCpu: percentile(cpu.toPoints), backToMeshesCpu: percentile(cpu.backToMeshes),
      toPointsGpu: percentile(gpu.toPoints), backToMeshesGpu: percentile(gpu.backToMeshes),
      uploadDelta: Object.fromEntries(['texImageCalls','texSubImageCalls','bufferDataCalls','bufferSubDataCalls','uploadedBytes','uploadedTexturePixels'].map(key => [key, uploadsAfter[key] - uploadsBefore[key]])),
      pointModeAfterReturn: h.graphGl.lastPointMode,
      glError: gl?.getError?.() ?? null,
    };
  });
  console.log(`lod-transition-frames: ${JSON.stringify(lodTransition)}`);

  // Exercise actual retained CRUD paths on a small dense scene. Time synchronous
  // command cost separately from rAF cadence and per-draw GPU timer samples.
  const crud = await page.evaluate(async iterations => {
    const h = window.__rendererBenchHook;
    const gl = h.graphGl.gl;
    const timer = gl?.getExtension?.('EXT_disjoint_timer_query');
    const originals = { drawArrays: gl.drawArrays, drawElements: gl.drawElements };
    const queries = [];
    let phase = 'idle';
    const opTimes = { create: [], update: [], delete: [] };
    const frameGaps = [];
    let lastFrame = performance.now();
    const wrapDraw = method => {
      const original = originals[method];
      gl[method] = function (...args) {
        const query = timer?.createQueryEXT?.();
        if (query) timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
        const result = original.apply(this, args);
        if (query) {
          timer.endQueryEXT(timer.TIME_ELAPSED_EXT);
          queries.push({ phase, pass: h.currentSegKey, vertices: method === 'drawElements' ? args[1] : args[2], query });
        }
        return result;
      };
    };
    wrapDraw('drawArrays'); wrapDraw('drawElements');
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(ts => { frameGaps.push(ts - lastFrame); lastFrame = ts; resolve(); }));
    const base = h.currentCamera();
    try {
      for (let i = 0; i < iterations; i++) {
        phase = 'create';
        let started = performance.now();
        h.addNode(base.x + base.w * (0.42 + (i % 3) * 0.015), base.y + base.h * (0.45 + (i % 3) * 0.015));
        opTimes.create.push(performance.now() - started);
        await nextFrame(); await nextFrame();

        phase = 'update';
        const node = h.state.nodes[h.state.nodes.length - 1];
        started = performance.now();
        if (node) { node.label = `Edited ${i}`; node.color = i % 2 ? '#f97316' : '#22c55e'; }
        h.queueRender(true);
        opTimes.update.push(performance.now() - started);
        await nextFrame(); await nextFrame();

        phase = 'delete';
        started = performance.now();
        h.deleteSelected();
        opTimes.delete.push(performance.now() - started);
        await nextFrame(); await nextFrame();
      }
    } finally {
      gl.drawArrays = originals.drawArrays;
      gl.drawElements = originals.drawElements;
    }
    const gpu = [];
    if (timer) {
      const deadline = performance.now() + 5000;
      while (queries.length && performance.now() < deadline) {
        for (let i = queries.length - 1; i >= 0; i--) {
          const item = queries[i];
          if (timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_AVAILABLE_EXT)) {
            gpu.push({ phase: item.phase, pass: item.pass, ms: timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_EXT) / 1e6 });
            timer.deleteQueryEXT(item.query); queries.splice(i, 1);
          }
        }
        if (queries.length) await new Promise(resolve => setTimeout(resolve, 0));
      }
      for (const item of queries) timer.deleteQueryEXT(item.query);
    }
    const summary = values => {
      const sorted = values.slice().sort((a, b) => a - b);
      const p = q => sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))].toFixed(2) : 0;
      return { count: sorted.length, medianMs: p(0.5), p95Ms: p(0.95), maxMs: p(0.99) };
    };
    const byPhase = {};
    for (const [name, values] of Object.entries(opTimes)) byPhase[name] = summary(values);
    const byGpu = {};
    for (const item of gpu) {
      const key = `${item.phase}:${item.pass}`;
      (byGpu[key] ||= []).push(item.ms);
    }
    return {
      iterations,
      operations: byPhase,
      gpuPasses: Object.fromEntries(Object.entries(byGpu).map(([key, values]) => [key, summary(values)])),
      frameIntervals: summary(frameGaps),
      framesOver16ms: frameGaps.filter(ms => ms > 16).length,
      finalNodes: h.state.nodes.length,
      finalEdges: h.state.edges.length,
      gpuTimerSamples: gpu.length,
      gpuDisjoint: timer ? gl.getParameter(timer.GPU_DISJOINT_EXT) : null,
      glError: gl?.getError?.() ?? null,
    };
  }, Number(process.env.BENCH_CRUD_ITERATIONS || '8'));
  console.log(`crud-pan-zoom: ${JSON.stringify(crud)}`);

  // Isolate text work as well: 240 distinct long labels across twelve raster
  // sizes, with the same face, colors, and tier-aware cache path as scene labels.
  // PROFILE_CPU=1 additionally captures a real Chromium DevTools CPU profile
  // of this cold text/raster workload (self time, not inclusive call time).
  let cpuProfileSession = null;
  if (process.env.PROFILE_CPU === '1') {
    cpuProfileSession = await page.context().newCDPSession(page);
    await cpuProfileSession.send('Profiler.enable');
    await cpuProfileSession.send('Profiler.setSamplingInterval', { interval: 100 });
    await cpuProfileSession.send('Profiler.start');
  }
  const useGlyphCache = process.env.BENCH_GLYPH_CACHE !== '0';
  const textWork = await page.evaluate(({ labels, useGlyphCache, fontFamily }) => {
    const { graphGl, glyphRasterStats } = window.__rendererBenchHook;
    const cache = graphGl.textCache;
    const before = glyphRasterStats.tessellated;
    const beforeGeometryBuilds = glyphRasterStats.geometryCacheBuilds;
    const beforeContourVerticesIn = glyphRasterStats.contourVerticesInput;
    const beforeContourVerticesOut = glyphRasterStats.contourVerticesOutput;
    const sizes = [14, 15, 16, 18, 20, 22, 24, 27, 30, 34, 38, 42];
    const started = performance.now();
    const tiers = new Set();
    for (const size of sizes) {
      for (const text of labels) {
        const entry = cache.make(`t:${text}|${size}|${fontFamily}|#ffffff|none|#020617|0`, text, size, fontFamily, '#ffffff', 'none', '#020617', 0, 400, true, useGlyphCache);
        if (entry) tiers.add(entry.fontPx);
      }
      cache.flush();
    }
    const contourVerticesIn = glyphRasterStats.contourVerticesInput - beforeContourVerticesIn;
    const contourVerticesOut = glyphRasterStats.contourVerticesOutput - beforeContourVerticesOut;
    return {
      labels: labels.length, zoomSizes: sizes.length, useGlyphCache,
      elapsedMs: +(performance.now() - started).toFixed(1),
      rasterizedLabels: glyphRasterStats.tessellated - before,
      geometryBuilds: glyphRasterStats.geometryCacheBuilds - beforeGeometryBuilds,
      contourVerticesIn, contourVerticesOut,
      contourVertexReduction: contourVerticesIn ? +((1 - contourVerticesOut / contourVerticesIn) * 100).toFixed(1) : 0,
      rasterTiers: [...tiers].sort((a, b) => a - b),
    };
  }, { labels: nodes.map(n => encodeLabel(n.order)), useGlyphCache, fontFamily: benchmarkFontFamily });
  if (cpuProfileSession) {
    const { profile } = await cpuProfileSession.send('Profiler.stop');
    const nodesById = new Map(profile.nodes.map(node => [node.id, node]));
    const parentById = new Map();
    for (const node of profile.nodes) for (const child of node.children || []) parentById.set(child, node.id);
    const selfUsByNode = new Map();
    for (let i = 0; i < profile.samples.length; i++) {
      const id = profile.samples[i];
      selfUsByNode.set(id, (selfUsByNode.get(id) || 0) + (profile.timeDeltas?.[i] || 0));
    }
    const top = [...selfUsByNode.entries()].map(([id, us]) => {
      const node = nodesById.get(id);
      const frame = node?.callFrame || {};
      const stack = [];
      let parentId = id;
      for (let depth = 0; depth < 5 && parentId != null; depth++) {
        const parent = nodesById.get(parentId);
        const parentFrame = parent?.callFrame || {};
        stack.push(parentFrame.functionName || '(anonymous)');
        parentId = parentById.get(parentId);
      }
      return { function: frame.functionName || '(anonymous)', url: frame.url?.split('/').at(-1) || '', line: frame.lineNumber == null ? null : frame.lineNumber + 1, selfMs: +(us / 1000).toFixed(2), samples: node?.hitCount || 0, stack };
    }).sort((a, b) => b.selfMs - a.selfMs).slice(0, 20);
    console.log(`devtools-cpu-profile-self-time: ${JSON.stringify({ durationMs: +((profile.endTime - profile.startTime) / 1000).toFixed(2), top })}`);
    await cpuProfileSession.detach();
  }
  textWork.glError = await page.evaluate(() => window.__rendererBenchHook.graphGl.gl?.getError?.() ?? null);
  console.log(`long-label-text-work: ${JSON.stringify(textWork)}`);
  if (benchLongLabelLength > 0 && benchNodeCount === 1) {
    const comparison = await page.evaluate(({ lengths, dpr, fontFamily }) => {
      const h = window.__rendererBenchHook;
      const cache = h.graphGl.textCache;
      const stats = window.__rendererBenchStats;
      const pattern = 'OBeAVI';
      const results = [];
      const fontPx = Math.max(6, Math.round(13 * dpr));
      for (const length of lengths) {
        const text = pattern.repeat(Math.ceil(length / pattern.length)).slice(0, length);
        for (const useGlyphCache of [false, true]) {
          cache.clear();
          cache.beginRunTier(`label-compare-${length}-${useGlyphCache}`);
          for (const key of Object.keys(stats)) stats[key] = 0;
          const tessBefore = h.glyphRasterStats.tessellated;
          const key = `single-node-label:${length}:${useGlyphCache}`;
          const started = performance.now();
          const entry = cache.make(key, text, fontPx, fontFamily, '#ffffff', 'none', '#020617', 0, 400, false, useGlyphCache);
          cache.flush();
          const elapsedMs = performance.now() - started;
          const pages = [...cache.linearPages, ...cache.nearestPages, ...cache.runLinearPages, ...cache.runNearestPages];
          const atlasBytes = pages.reduce((sum, page) => sum + page.size * page.size * 4, 0);
          const entries = [...cache.map.entries()];
          const glyphEntries = entries.filter(([entryKey]) => entryKey.startsWith('glyph:')).length;
          const standaloneEntries = entries.filter(([, value]) => value.standalone);
          const standaloneGpuBytes = standaloneEntries.reduce((sum, [, value]) => sum + value.w * value.h * 4, 0);
          const standaloneCanvasBytes = standaloneEntries.length ? (cache.standaloneCanvas?.width || 0) * (cache.standaloneCanvas?.height || 0) * 4 : 0;
          const visibleEntry = entry ? {
            width: entry.w, height: entry.h, standalone: Boolean(entry.standalone), glyphComposite: Boolean(entry.glyphComposite),
            cachedGlyphRefs: entry.glyphRefs?.length || 0, separateGlyphQuads: entry.glyphs?.length || 0,
          } : null;
          results.push({
            length, fontPx, maxTexSize: cache.maxTexSize, mode: useGlyphCache ? 'per-symbol-cache' : 'whole-label-texture',
            accepted: Boolean(entry), failure: entry ? null : (h.glyphRasterStats.fallbackReason || 'rejected'),
            elapsedMs: +elapsedMs.toFixed(2), tessellatedDelta: h.glyphRasterStats.tessellated - tessBefore,
            labelTexture: visibleEntry, cacheEntries: entries.length, glyphMaskEntries: glyphEntries,
            atlasPagePools: { linear: cache.linearPages.map(page => page.size), nearest: cache.nearestPages.map(page => page.size), runLinear: cache.runLinearPages.map(page => page.size), runNearest: cache.runNearestPages.map(page => page.size) },
            atlasPages: pages.map(page => page.size),
            cpuCanvasRgbaBytes: atlasBytes + standaloneCanvasBytes,
            gpuTextureRgbaBytes: atlasBytes + standaloneGpuBytes,
            gl: { texImageCalls: stats.texImageCalls, texSubImageCalls: stats.texSubImageCalls, uploadedTexturePixels: stats.uploadedTexturePixels, uploadedBytes: stats.uploadedBytes },
          });
        }
      }
      cache.clear();
      return { inputLimitBypassedForBenchmark: true, fontPx, results, glError: h.graphGl.gl?.getError?.() ?? null };
    }, {
      lengths: [...new Set([80, 160, 320, 640, 1024, benchLongLabelLength].filter(length => length <= benchLongLabelLength))].sort((a, b) => a - b),
      dpr: benchDpr,
    });
    console.log(`single-node-label-cache-comparison: ${JSON.stringify(comparison)}`);
  }
  await page.close();
} finally {
  await browser.close();
}
