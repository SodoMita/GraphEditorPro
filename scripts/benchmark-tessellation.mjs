// CPU-only benchmark for glyph contour flattening and triangulation.
// Run `npm run build && node scripts/benchmark-tessellation.mjs`.
// Uses the same parsed fixture face at fixed raster sizes; no WebGL/GPU timings.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { JSDOM, VirtualConsole } from 'jsdom';
import { buildTessFont } from '../tests/helpers/tess-font.mjs';

const family = 'TessBenchmark';
const source = readFileSync('index.html', 'utf8');
const closeAt = source.lastIndexOf('})();');
if (closeAt < 0) throw new Error('Could not find application closure');
const hook = `
globalThis.__tessBench = {
  flattenGlyphContours, tessellateGlyphContours, glyphFlattenTolerance,
  glyphFillRuleFor, glyphRasterStats, sessionFonts, runtimeParsedFonts,
  runtimeFontResolution, ensureRuntimeFont, parseRuntimeFont,
};
`;
const html = source.slice(0, closeAt) + hook + source.slice(closeAt);

const makeContext = canvas => ({
  canvas, font: '', textBaseline: 'middle', textAlign: 'left', fillStyle: '#fff',
  strokeStyle: '#000', lineWidth: 1, lineJoin: 'round', miterLimit: 2,
  measureText(text) { return { width: String(text || '').length * 8, actualBoundingBoxLeft: 0, actualBoundingBoxRight: String(text || '').length * 8 }; },
  clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {}, strokeText() {},
  beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, rect() {}, clip() {},
  arc() {}, arcTo() {}, save() {}, restore() {}, setTransform() {}, resetTransform() {},
  translate() {}, scale() {}, rotate() {}, setLineDash() {}, drawImage() {},
  getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; },
  createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; },
  putImageData() {}, createLinearGradient() { return { addColorStop() {} }; },
  createRadialGradient() { return { addColorStop() {} }; },
});
const dom = new JSDOM(html, {
  runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://tess-bench.invalid/',
  virtualConsole: new VirtualConsole(),
  beforeParse(window) {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    window.alert = () => {}; window.confirm = () => true; window.prompt = () => null;
    window.URL.createObjectURL = () => 'blob:tess-bench'; window.URL.revokeObjectURL = () => {};
    window.Element.prototype.getBoundingClientRect = function () {
      return { x: 0, y: 0, left: 0, top: 0, width: 1000, height: 660, right: 1000, bottom: 660 };
    };
    window.HTMLCanvasElement.prototype.getContext = function (type) {
      return type === '2d' ? makeContext(this) : null;
    };
  },
});
await new Promise(resolve => dom.window.setTimeout(resolve, 100));
const app = dom.window.__tessBench;
if (!app) throw new Error('Application tessellation hook did not initialize');
const fixture = buildTessFont();
app.sessionFonts.push({ family, weight: 400, font: null, bytes: fixture.bytes, nearest: false, fontFace: null });
app.runtimeParsedFonts.clear(); app.runtimeFontResolution.clear();
const record = app.ensureRuntimeFont(family, 400, 'OBeAVI');
const font = record && app.parseRuntimeFont(record);
if (!font) throw new Error('Could not parse benchmark fixture font');

const sizes = [15, 19, 23, 29, 36, 45];
const chars = Array.from('OBeAVI');
function measureCorpus() {
  let triangles = 0, contourVertices = 0;
  for (const fontPx of sizes) for (const char of chars) {
    const glyph = font.charToGlyph(char);
    const path = glyph.getPath(0, 0, fontPx, undefined, font);
    const contours = app.flattenGlyphContours(path?.commands, app.glyphFlattenTolerance(fontPx));
    for (const contour of contours) contourVertices += contour.length / 2;
    const mesh = app.tessellateGlyphContours(contours, app.glyphFillRuleFor(font, glyph));
    triangles += mesh.length / 6;
  }
  return { triangles, contourVertices };
}

for (let i = 0; i < 3; i++) measureCorpus(); // JIT warmup, excluded
const timings = [], results = [];
for (let i = 0; i < 41; i++) {
  const started = performance.now();
  results.push(measureCorpus());
  timings.push(performance.now() - started);
}
timings.sort((a, b) => a - b);
const median = values => values[Math.floor(values.length / 2)];
const stats = app.glyphRasterStats;
console.log(JSON.stringify({
  renderer: 'Node.js CPU (no browser/GPU)', font: family, glyphsPerSize: chars.length,
  rasterSizes: sizes, repetitions: timings.length,
  medianMs: +median(timings).toFixed(3), p95Ms: +timings[Math.ceil(timings.length * 0.95) - 1].toFixed(3),
  contourVerticesMedian: median(results.map(row => row.contourVertices)),
  triangleCountMedian: median(results.map(row => row.triangles)),
  contourVerticesInput: stats.contourVerticesInput,
  contourVerticesOutput: stats.contourVerticesOutput,
  contourEmissionReduction: stats.contourVerticesInput
    ? +((1 - stats.contourVerticesOutput / stats.contourVerticesInput) * 100).toFixed(2) : 0,
}, null, 2));
dom.window.close();
