// Informational real-browser interaction benchmark for the WebGL renderer.
// Run after `npm run build` with BROWSER_DIR pointing at a Chromium runtime, e.g.
// BROWSER_DIR=/tmp/browser-runtime node scripts/benchmark-renderer.mjs
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { buildTessFont } from '../tests/helpers/tess-font.mjs';

const browserDir = process.env.BROWSER_DIR;
const launchOptions = browserDir ? {
  executablePath: join(browserDir, 'chromium'),
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  env: { ...process.env, LD_LIBRARY_PATH: [browserDir, join(browserDir, 'lib')].join(':'), FONTCONFIG_FILE: join(browserDir, 'fonts.conf') },
} : { channel: 'chrome', args: ['--enable-unsafe-swiftshader'] };
const browser = await chromium.launch(launchOptions);
const benchNodeCount = Math.max(1, Number.parseInt(process.env.BENCH_NODES || '240', 10) || 240);
const benchLabels = process.env.BENCH_LABELS !== 'off';
const fixtureDir = mkdtempSync(join(tmpdir(), 'renderer-bench-font-'));
const fixtureFont = join(fixtureDir, 'BenchmarkTess.otf');
const benchmarkHtml = join(fixtureDir, 'index.html');
writeFileSync(fixtureFont, Buffer.from(buildTessFont().bytes));
const sourceHtml = readFileSync(resolve('index.html'), 'utf8');
const closureAt = sourceHtml.lastIndexOf('})();');
if (closureAt < 0) throw new Error('Could not find app closure for benchmark counters');
writeFileSync(benchmarkHtml, sourceHtml.slice(0, closureAt) +
  '\n globalThis.__rendererBenchHook = { glyphRasterStats, graphGl, sessionFonts, runtimeParsedFonts, runtimeFontResolution, state, currentCamera, ensureRuntimeFont, parseRuntimeFont, graphGlRender, get currentSegKey() { return currentSegKey; }, get webglGridGeom() { return webglGridGeom; } };\n' +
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
    label: benchLabels ? encodeLabel(i) : '',
    x: ((i % 24) - 11.5) * 78,
    y: (Math.floor(i / 24) - 7) * 78,
    order: i,
    shape: 'circle', color: i % 2 ? '#0ea5e9' : '#22c55e', width: 54, height: 42,
    labelFont: 'BenchmarkTess', labelSize: 13,
  }));
  const graph = {
    version: 2, title: 'renderer-interaction-benchmark', mode: 'select', nodes, edges: [],
    customAttributes: [], graphCustom: {}, settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: benchLabels ? 'on' : 'off' } },
  };
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
  await page.addInitScript(() => {
    const stats = { draws: 0, indexedDraws: 0, indexedVertices: 0, texImageCalls: 0, texSubImageCalls: 0, uploadedTexturePixels: 0, bufferDataCalls: 0, bufferSubDataCalls: 0, uploadedBytes: 0 };
    window.__rendererBenchStats = stats;
    const p = WebGLRenderingContext.prototype;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      const ctx = getContext.apply(this, args);
      if (ctx && (args[0] === 'webgl' || args[0] === 'experimental-webgl')) window.__rendererBenchGl = ctx;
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
  });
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
  await page.locator('#sessionFontFamily').fill('BenchmarkTess');
  await page.locator('#sessionFontFile').setInputFiles(fixtureFont);
  await page.waitForFunction(() => document.getElementById('sessionFontStatus')?.textContent.includes('BenchmarkTess'));
  await page.waitForFunction(() => Array.from(document.fonts).some(f => f.family.replace(/^[\"']|[\"']$/g, '') === 'BenchmarkTess' && f.status === 'loaded'));
  await page.locator('#btnMenu').click();
  await page.evaluate(() => {
    window.__rendererBenchHook.graphGlRender();
    return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const fontState = await page.evaluate(() => {
    const h = window.__rendererBenchHook;
    const rec = h.ensureRuntimeFont('BenchmarkTess', 400, h.state.nodes[0]?.label || 'OBe');
    const gl = h.graphGl.gl;
    const debug = gl?.getExtension?.('WEBGL_debug_renderer_info');
    const timer = gl?.getExtension?.('EXT_disjoint_timer_query');
    return { nodes: h.state.nodes.length, sampleFont: h.state.nodes[0]?.labelFont, registeredFaces: h.sessionFonts.length, resolved: Boolean(rec), parsed: Boolean(rec && h.parseRuntimeFont(rec)), tessellated: h.glyphRasterStats.tessellated, fallbackReason: h.glyphRasterStats.fallbackReason, renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : 'unavailable', gpuTimer: Boolean(timer), grid: { vMinor: h.webglGridGeom?.vMinor?.length || 0, hMinor: h.webglGridGeom?.hMinor?.length || 0, vMajor: h.webglGridGeom?.vMajor?.length || 0, hMajor: h.webglGridGeom?.hMajor?.length || 0 } };
  });
  console.log(`scene: ${JSON.stringify(fontState)}`);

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
    await act();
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
    for (const method of ['drawArrays', 'drawElements']) {
      const original = originals[method];
      gl[method] = function (...args) {
        const query = timer.createQueryEXT();
        timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
        const result = original.apply(this, args);
        timer.endQueryEXT(timer.TIME_ELAPSED_EXT);
        queries.push({ pass: h.currentSegKey, vertices: method === 'drawElements' ? args[1] : args[2], indexed: method === 'drawElements', query });
        return result;
      };
    }
    const camera = { ...h.currentCamera(), x: h.currentCamera().x + 0.37 };
    h.graphGlRender(camera, true);
    gl.drawArrays = originals.drawArrays;
    gl.drawElements = originals.drawElements;
    const deadline = performance.now() + 3000;
    const out = [];
    while (queries.length && performance.now() < deadline) {
      for (let i = queries.length - 1; i >= 0; i--) {
        const item = queries[i];
        if (timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_AVAILABLE_EXT)) {
          out.push({ pass: item.pass, vertices: item.vertices, indexed: item.indexed, gpuMs: +(timer.getQueryObjectEXT(item.query, timer.QUERY_RESULT_EXT) / 1e6).toFixed(2) });
          timer.deleteQueryEXT(item.query);
          queries.splice(i, 1);
        }
      }
      if (queries.length) await new Promise(resolve => setTimeout(resolve, 0));
    }
    for (const item of queries) timer.deleteQueryEXT(item.query);
    return { available: true, disjoint: gl.getParameter(timer.GPU_DISJOINT_EXT), passes: out.reverse(), textStats: (() => { const entries = Array.from(h.graphGl.textCache.map.values()).filter(entry => entry.glyphComposite); const max = entries.reduce((m, e) => ({ w: Math.max(m.w, e.w), h: Math.max(m.h, e.h), fontPx: Math.max(m.fontPx, e.fontPx) }), { w: 0, h: 0, fontPx: 0 }); return { runPages: h.graphGl.textCache.runLinearPages.length, compositeEntries: entries.length, textSlots: h.graphGl.textPool?.slotCount, labels: h.graphGl.textPool?.labelSlots?.size, max }; })() };
  });
  console.log(`gpu-pass-breakdown: ${JSON.stringify(gpuPasses)}`);
  const retainedZoom = await page.evaluate(async () => {
    const h = window.__rendererBenchHook;
    const base = { ...h.currentCamera() };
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
          h.graphGlRender(camera, true);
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
    const start = performance.now();
    h.graphGlRender(base, true);
    return { zoomIn, zoomOut, cameraOnlyGeomHashSkips: h.graphGl.cameraOnlyGeomHashSkips || 0, geomHashNodesVisitedTotal: h.graphGl.geomHashNodesVisitedTotal || 0, restoreMs: +(performance.now() - start).toFixed(2), glError: h.graphGl.gl?.getError?.() ?? null };
  });
  console.log(`retained-camera-zoom-frames: ${JSON.stringify(retainedZoom)}`);

  // Isolate text work as well: 240 distinct long labels across twelve raster
  // sizes, with the same face, colors, and tier-aware cache path as scene labels.
  const textWork = await page.evaluate(labels => {
    const { graphGl, glyphRasterStats } = window.__rendererBenchHook;
    const cache = graphGl.textCache;
    const before = glyphRasterStats.tessellated;
    const sizes = [14, 15, 16, 18, 20, 22, 24, 27, 30, 34, 38, 42];
    const started = performance.now();
    const tiers = new Set();
    for (const size of sizes) {
      for (const text of labels) {
        const entry = cache.make(`t:${text}|${size}|BenchmarkTess|#ffffff|none|#020617|0`, text, size, 'BenchmarkTess', '#ffffff', 'none', '#020617', 0, 400, true, true);
        if (entry) tiers.add(entry.fontPx);
      }
      cache.flush();
    }
    return { labels: labels.length, zoomSizes: sizes.length, elapsedMs: +(performance.now() - started).toFixed(1), rasterizedLabels: glyphRasterStats.tessellated - before, rasterTiers: [...tiers].sort((a, b) => a - b), glError: graphGl.gl?.getError?.() ?? null };
  }, nodes.map(n => encodeLabel(n.order)));
  console.log(`long-label-text-work: ${JSON.stringify(textWork)}`);
  await page.close();
} finally {
  await browser.close();
}
