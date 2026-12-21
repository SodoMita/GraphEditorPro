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
const fixtureDir = mkdtempSync(join(tmpdir(), 'renderer-bench-font-'));
const fixtureFont = join(fixtureDir, 'BenchmarkTess.otf');
const benchmarkHtml = join(fixtureDir, 'index.html');
writeFileSync(fixtureFont, Buffer.from(buildTessFont().bytes));
const sourceHtml = readFileSync(resolve('index.html'), 'utf8');
const closureAt = sourceHtml.lastIndexOf('})();');
if (closureAt < 0) throw new Error('Could not find app closure for benchmark counters');
writeFileSync(benchmarkHtml, sourceHtml.slice(0, closureAt) +
  '\n globalThis.__rendererBenchHook = { glyphRasterStats, graphGl, sessionFonts, runtimeParsedFonts, runtimeFontResolution, state, ensureRuntimeFont, parseRuntimeFont, graphGlRender };\n' +
  sourceHtml.slice(closureAt));
try {
  const alphabet = 'OBeAVI';
  const encodeLabel = n => {
    let code = n, out = '';
    for (let j = 0; j < 6; j++) { out = alphabet[code % alphabet.length] + out; code = Math.floor(code / alphabet.length); }
    return `OBeAVI ${out} AVI OBe`;
  };
  const nodes = Array.from({ length: 240 }, (_, i) => ({
    id: `n${i}`,
    label: encodeLabel(i),
    x: ((i % 24) - 11.5) * 78,
    y: (Math.floor(i / 24) - 7) * 78,
    order: i,
    shape: 'circle', color: i % 2 ? '#0ea5e9' : '#22c55e', width: 54, height: 42,
    labelFont: 'BenchmarkTess', labelSize: 13,
  }));
  const graph = {
    version: 2, title: 'renderer-interaction-benchmark', mode: 'select', nodes, edges: [],
    customAttributes: [], graphCustom: {}, settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' } },
  };
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
  await page.addInitScript(() => {
    const stats = { draws: 0, texImageCalls: 0, texSubImageCalls: 0, uploadedTexturePixels: 0, bufferDataCalls: 0, bufferSubDataCalls: 0, uploadedBytes: 0 };
    window.__rendererBenchStats = stats;
    const p = WebGLRenderingContext.prototype;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      const ctx = getContext.apply(this, args);
      if (ctx && (args[0] === 'webgl' || args[0] === 'experimental-webgl')) window.__rendererBenchGl = ctx;
      return ctx;
    };
    for (const name of ['drawArrays', 'texImage2D', 'texSubImage2D', 'bufferData', 'bufferSubData']) {
      const original = p[name];
      p[name] = function (...args) {
        if (name === 'drawArrays') stats.draws++;
        else if (name === 'texImage2D' || name === 'texSubImage2D') {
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
    return { nodes: h.state.nodes.length, sampleFont: h.state.nodes[0]?.labelFont, registeredFaces: h.sessionFonts.length, resolved: Boolean(rec), parsed: Boolean(rec && h.parseRuntimeFont(rec)), tessellated: h.glyphRasterStats.tessellated, fallbackReason: h.glyphRasterStats.fallbackReason };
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
        over16_7ms: a.filter(x => x > 16.7).length,
        over33_3ms: a.filter(x => x > 33.3).length,
        gl: { ...window.__rendererBenchStats },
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
    await page.mouse.down();
    await page.mouse.move(x + 260, y + 150, { steps: 50 });
    await page.mouse.up();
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
  }, nodes.map(n => n.label));
  console.log(`long-label-text-work: ${JSON.stringify(textWork)}`);
  await page.close();
} finally {
  await browser.close();
}
