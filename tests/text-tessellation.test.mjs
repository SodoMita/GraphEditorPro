// Tessellated glyph rendering regression suite (jsdom harness).
//
// The supported path (a parsed face whose outlines cover the text) must turn
// glyph contours into triangles and rasterise them itself: no fillText(),
// strokeText(), fill() or stroke() may produce those glyph pixels. This suite
// proves that end to end through GlTextCache.make, checks the geometry against
// independent reference implementations (dense curve sampling, supersampled
// scanline fill, distance-field stroke) and pins the explicit fallback.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import {
  buildTessFont,
  buildColorFont,
  buildColorFontV1,
  parsedTessFont,
  flattenReference,
  placeReferenceContours,
  referenceCoverage,
  coverageDiff,
  composeReference,
  rgbaDiff,
  edgeBoundErrors,
  inkStats,
  labelBoxLayout,
  makeNonzeroTest,
  makeEvenOddTest,
} from './helpers/tess-font.mjs';

const html = await readFile('index.html', 'utf8');
const FONT_FAMILY = 'TessQA';

const HOOK = `
globalThis.__tess = {
  flattenGlyphContours, tessellateGlyphContours, tessellateGlyphStroke,
  tessellateGlyphTraps, glyphWindingAt,
  rasterizeGlyphTriangles, rasterizeTessellatedGlyphText, glyphFlattenTolerance,
  glyphRasterStats, fontOutlineProblem, glyphFillRuleFor,
  bitmapFontStrikeSizes, selectBitmapFontStrike,
  GlTextCache, GlTextPool, makeGlSeg, sessionFonts, runtimeParsedFonts, runtimeFontResolution,
  ensureRuntimeFont, parseRuntimeFont, parseColorFont,
  glyphGradientAt, glyphColorLineAt, invertGlyphMatrix, transformGlyphCommands,
};`;

function instrumentedHtml() {
  const at = html.lastIndexOf('})();');
  assert.ok(at > 0, 'app script tail found');
  const head = html.slice(0, at);
  assert.ok(head.includes('init();'), 'test hook must land inside the app scope, after init()');
  return head + HOOK + '\n' + html.slice(at);
}

function cropRgba(data, width, height, x, y, cropWidth, cropHeight) {
  const out = new Uint8ClampedArray(cropWidth * cropHeight * 4);
  for (let row = 0; row < cropHeight; row++) {
    const from = ((y + row) * width + x) * 4;
    out.set(data.subarray(from, from + cropWidth * 4), row * cropWidth * 4);
  }
  return out;
}

function expectedForEntry(entry, fullPixels, width, height) {
  return cropRgba(fullPixels, width, height, entry.cropX || 0, entry.cropY || 0, entry.w, entry.h);
}

function make2dRecorder() {
  const calls = { fillText: 0, strokeText: 0, fill: 0, stroke: 0, measureText: 0, putImageData: [] };
  const make = canvas => ({
    canvas,
    font: '',
    textBaseline: 'middle',
    textAlign: 'left',
    lineJoin: 'round',
    miterLimit: 2,
    strokeStyle: '#000',
    fillStyle: '#fff',
    lineWidth: 1,
    globalAlpha: 1,
    measureText(text) {
      calls.measureText++;
      const width = String(text || '').length * 8;
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width };
    },
    clearRect() {}, fillRect() {}, strokeRect() {},
    fillText() { calls.fillText++; },
    strokeText() { calls.strokeText++; },
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, rect() {}, clip() {},
    arc() {}, arcTo() {}, save() {}, restore() {}, setTransform() {}, resetTransform() {},
    translate() {}, scale() {}, rotate() {}, setLineDash() {}, drawImage() {},
    getImageData() { return { data: new Uint8ClampedArray(4), width: 1, height: 1 }; },
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; },
    putImageData(img, dx, dy) {
      calls.putImageData.push({ width: img.width, height: img.height, dx, dy, data: Uint8ClampedArray.from(img.data) });
    },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
  });
  return { calls, make };
}

function makeFakeGl() {
  const calls = { texImage2D: 0, texSubImage2D: 0, createTexture: 0, deleteTexture: 0, boundAfterDelete: 0 };
  let deleted = new Set();
  let bound = null;
  const gl = {
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE_2D: 0x0de1,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    getParameter(p) { return p === 0x0d33 ? 2048 : 0; },
    createTexture() { calls.createTexture++; return { id: calls.createTexture }; },
    bindTexture(_t, tex) { bound = tex || null; if (tex && deleted.has(tex)) calls.boundAfterDelete++; },
    texParameteri() {},
    pixelStorei() {},
    texImage2D() { calls.texImage2D++; },
    texSubImage2D() { calls.texSubImage2D++; },
    deleteTexture(tex) { calls.deleteTexture++; if (tex) deleted.add(tex); },
    reset() { deleted = new Set(); bound = null; },
    get bound() { return bound; },
  };
  return { gl, calls };
}

async function boot() {
  const recorder = make2dRecorder();
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM(instrumentedHtml(), {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://offline.test/',
    virtualConsole,
    beforeParse(window) {
      window.matchMedia = () => ({
        media: '', matches: false, onchange: null,
        addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return true; },
      });
      window.alert = () => {};
      window.confirm = () => true;
      window.prompt = () => null;
      window.URL.createObjectURL = () => 'blob:offline-test';
      window.URL.revokeObjectURL = () => {};
      const rect = () => ({
        x: 0, y: 0, left: 0, top: 0, width: 1000, height: 660, right: 1000, bottom: 660, toJSON() { return this; },
      });
      const proto = window.Element.prototype;
      const originalRect = proto.getBoundingClientRect;
      proto.getBoundingClientRect = function () {
        const id = this.id;
        if (id === 'canvasWrap' || id === 'graphCanvas' || id === 'gridLayer' || id === 'graphGlCanvas') return rect();
        return originalRect.call(this);
      };
      window.HTMLCanvasElement.prototype.getContext = function (type) {
        if (type === '2d') return recorder.make(this);
        return null; // no WebGL in jsdom: the app stays on its SVG backend
      };
    },
  });
  const { window } = dom;
  await new Promise(resolve => window.setTimeout(resolve, 60));
  await new Promise(resolve => window.setTimeout(resolve, 60));
  assert.ok(window.__tess, 'test hook exposed by the app script');
  assert.deepEqual(errors, [], 'app boots cleanly in jsdom');
  const { __tess: hook } = window;
  hook.sessionFonts.push({ family: FONT_FAMILY, weight: 400, font: null, bytes: buildTessFont().bytes, nearest: false, fontFace: null });
  hook.runtimeParsedFonts.clear();
  hook.runtimeFontResolution.clear();
  const { gl, calls: glCalls } = makeFakeGl();
  const cache = new hook.GlTextCache(gl);
  return { dom, window, hook, cache, gl, glCalls, recorder, errors };
}

function rasterCalls(recorder) {
  const c = recorder.calls;
  return { fillText: c.fillText, strokeText: c.strokeText, fill: c.fill, stroke: c.stroke };
}

function resetRasterCalls(recorder) {
  const c = recorder.calls;
  c.fillText = 0;
  c.strokeText = 0;
  c.fill = 0;
  c.stroke = 0;
  c.putImageData.length = 0;
}

const key = name => `t:${name}|20|${FONT_FAMILY}|#ffffff|none|#000000|0|weight:400`;

test('curve flattening is adaptive and stays within the raster-size tolerance', async () => {
  const { window, hook, errors } = await boot();
  const font = parsedTessFont();
  const glyphs = { O: font.charToGlyph('O'), e: font.charToGlyph('e') };

  for (const size of [13, 40, 200]) {
    const tolerance = hook.glyphFlattenTolerance(size);
    assert.ok(tolerance >= 0.05 && tolerance <= 0.35, `tolerance stays sub-pixel at ${size}px (${tolerance})`);
    assert.ok(tolerance <= size * 0.012 + 1e-9, `tolerance scales with the raster size at ${size}px`);
    for (const [name, glyph] of Object.entries(glyphs)) {
      const commands = glyph.getPath(0, 0, size).commands;
      const rings = hook.flattenGlyphContours(commands, tolerance);
      assert.ok(rings.length >= 1, `${name}@${size} flattens to rings`);
      // Independent dense sampler of the same commands.
      const dense = flattenReference(commands, Math.min(tolerance, 0.01));
      assert.ok(dense.length >= 1);
      let worst = 0;
      for (const denseRing of dense) {
        for (let i = 0; i < denseRing.length; i += 2) {
          worst = Math.max(worst, distanceToRings(rings, denseRing[i], denseRing[i + 1]));
        }
      }
      assert.ok(worst <= tolerance + 1e-6, `${name}@${size} chord error ${worst.toFixed(4)} <= tolerance ${tolerance}`);
      // Adaptive: a bigger raster resolves more of the same curve.
      if (size === 13) window.__small = ringPoints(rings);
      if (size === 200) {
        assert.ok(ringPoints(rings) > window.__small * 2,
          `${name}: ${ringPoints(rings)} points at 200px vs ${window.__small} at 13px`);
      }
    }
  }
  assert.deepEqual(errors, []);
});

test('collinear contour vertices are removed before triangulation', async () => {
  const { hook, errors } = await boot();
  const commands = [{ type: 'M', x: 0, y: 0 }];
  for (let x = 1; x <= 20; x++) commands.push({ type: 'L', x, y: 0 });
  for (let y = 1; y <= 20; y++) commands.push({ type: 'L', x: 20, y });
  for (let x = 19; x >= 0; x--) commands.push({ type: 'L', x, y: 20 });
  for (let y = 19; y > 0; y--) commands.push({ type: 'L', x: 0, y });
  commands.push({ type: 'Z' });
  const inputVertices = (commands.length - 1);
  const contours = hook.flattenGlyphContours(commands, 0.1);
  assert.equal(ringPoints(contours), 4, 'the 80-point square contour simplifies to its four corners');
  const triangles = hook.tessellateGlyphContours(contours, 'nonzero');
  assert.equal(triangles.length / 6, 2, 'the simplified square triangulates to two triangles');
  assert.equal(hook.glyphRasterStats.contourVerticesInput, inputVertices);
  assert.equal(hook.glyphRasterStats.contourVerticesOutput, 4);
  assert.deepEqual(errors, []);
});

function ringPoints(rings) {
  let n = 0;
  for (const r of rings) n += r.length / 2;
  return n;
}

function distanceToRings(rings, x, y) {
  let best = Infinity;
  for (const pts of rings) {
    const n = pts.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = pts[i * 2], ay = pts[i * 2 + 1];
      const bx = pts[j * 2], by = pts[j * 2 + 1];
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 < 1e-12 ? 0 : ((x - ax) * dx + (y - ay) * dy) / len2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
      if (d < best) best = d;
    }
  }
  return best;
}

function ringArea(points) {
  let area = 0;
  const n = points.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) area += points[j * 2] * points[i * 2 + 1] - points[i * 2] * points[j * 2 + 1];
  return area / 2;
}

function triangleSoupArea(tris) {
  let area = 0;
  for (let i = 0; i + 5 < tris.length; i += 6) {
    area += Math.abs((tris[i + 2] - tris[i]) * (tris[i + 5] - tris[i + 1]) - (tris[i + 4] - tris[i]) * (tris[i + 3] - tris[i + 1])) / 2;
  }
  return area;
}

function centroidInRings(tris, rings) {
  let hits = 0;
  for (let i = 0; i + 5 < tris.length; i += 6) {
    const cx = (tris[i] + tris[i + 2] + tris[i + 4]) / 3;
    const cy = (tris[i + 1] + tris[i + 3] + tris[i + 5]) / 3;
    for (const ring of rings) if (makeNonzeroTest([ring])(cx, cy)) hits++;
  }
  return hits;
}

/** Triangulated centroids the nonzero fill rule calls empty (slivers skipped). */
function offInk(tris, rings) {
  const ink = makeNonzeroTest(rings);
  let n = 0;
  for (let i = 0; i + 5 < tris.length; i += 6) {
    const area = Math.abs((tris[i + 2] - tris[i]) * (tris[i + 5] - tris[i + 1]) - (tris[i + 4] - tris[i]) * (tris[i + 3] - tris[i + 1])) / 2;
    if (area < 1e-9) continue;
    const cx = (tris[i] + tris[i + 2] + tris[i + 4]) / 3;
    const cy = (tris[i + 1] + tris[i + 3] + tris[i + 5]) / 3;
    if (!ink(cx, cy)) n++;
  }
  return n;
}

test('counters, holes and islands survive triangulation (O, B, e)', async () => {
  const { hook, errors } = await boot();
  const font = parsedTessFont();
  const size = 60;
  const ringsFor = name => hook.flattenGlyphContours(font.charToGlyph(name).getPath(0, 0, size).commands, hook.glyphFlattenTolerance(size));

  // O: one counter — triangle area must equal outer minus counter, and no
  // triangle may sit inside the counter (a naïve per-contour fill fails here).
  const oRings = ringsFor('O');
  assert.equal(oRings.length, 2, 'O has an outer ring and one counter');
  const oTris = hook.tessellateGlyphContours(oRings, 'nonzero');
  const oExpected = Math.abs(ringArea(oRings[0])) - Math.abs(ringArea(oRings[1]));
  assert.ok(Math.abs(triangleSoupArea(oTris) - oExpected) / oExpected < 1e-3,
    `O area ${triangleSoupArea(oTris).toFixed(3)} ~= outer-counter ${oExpected.toFixed(3)}`);
  assert.equal(centroidInRings(oTris, [oRings[1]]), 0, 'no triangle centroid lies in the O counter');

  // B: two counters. earcut's hole bridging is heuristic and gets this shape
  // wrong (one bridge triangle clips a counter, another double-covers it —
  // reproduced with earcut 2.x and 3.x), so the validation above must route it
  // to the winding-rule trapezoid fill; either way the triangulated area has
  // to be the exact outer-minus-counters region.
  const bRings = ringsFor('B');
  assert.equal(bRings.length, 3, 'B has an outer ring and two counters');
  const bTris = hook.tessellateGlyphContours(bRings, 'nonzero');
  const bExpected = Math.abs(ringArea(bRings[0])) - Math.abs(ringArea(bRings[1])) - Math.abs(ringArea(bRings[2]));
  const bArea = triangleSoupArea(bTris);
  assert.ok(Math.abs(bArea - bExpected) / bExpected < 1e-3,
    `B area ${bArea.toFixed(3)} ~= outer-2 counters ${bExpected.toFixed(3)}`);
  // Every triangle has to sit on ink. A plain centroid-in-counter test is too
  // strict here: the flattened counter pokes ~0.15px past the flattened outer
  // near the concave waist, and the winding rule (correctly) keeps that sliver.
  assert.equal(offInk(bTris, bRings), 0, 'no B triangle centroid lands where the fill rule says empty');
  assert.ok(hook.glyphRasterStats.scanlineFallback >= 1, 'the guard re-triangulated the glyph earcut got wrong');

  // The trapezoid triangulator on its own: exact area, counters still holes.
  const bTraps = hook.tessellateGlyphTraps(bRings, 'nonzero');
  const bTrapArea = triangleSoupArea(bTraps);
  assert.ok(Math.abs(bTrapArea - bExpected) / bExpected < 1e-3,
    `trapezoid fill area ${bTrapArea.toFixed(3)} ~= ${bExpected.toFixed(3)}`);
  assert.equal(offInk(bTraps, bRings), 0, 'trapezoid triangles all sit on ink');
  assert.equal(centroidInRings(bTraps, [bRings[1]]), 0, 'trapezoid fill keeps the upper counter open');
  const lower = bRings[2];
  let lx0 = Infinity, ly0 = Infinity, lx1 = -Infinity, ly1 = -Infinity;
  for (let i = 0; i < lower.length; i += 2) {
    lx0 = Math.min(lx0, lower[i]); lx1 = Math.max(lx1, lower[i]);
    ly0 = Math.min(ly0, lower[i + 1]); ly1 = Math.max(ly1, lower[i + 1]);
  }
  assert.equal(hook.glyphWindingAt(bRings, 'nonzero', (lx0 + lx1) / 2, (ly0 + ly1) / 2), 0,
    'the winding rule calls the lower counter empty');
  assert.notEqual(hook.glyphWindingAt(bRings, 'nonzero', lx0 - 4, (ly0 + ly1) / 2), 0,
    'the winding rule calls the ink beside the counter filled');

  // Self-touching contour (GNU Unifont's shape): ONE ring that walks out to
  // the counter, around it and back, relying on the nonzero rule to punch the
  // hole. Ear clipping keeps the total area but relocates it — the spanning
  // ear fills the counter — so only the centroid winding check catches it.
  const P = [200, 0], X = [200, 100];
  const pinch = [
    P[0], P[1],
    400, 0, 400, 400, 0, 400, 0, 0, P[0], P[1],
    X[0], X[1], 150, 150, 250, 150, X[0], X[1],
  ];
  const pinchExpected = Math.abs(ringArea(pinch)); // outer square minus the counter
  const pinchTris = hook.tessellateGlyphContours([pinch], 'nonzero');
  const pinchArea = triangleSoupArea(pinchTris);
  assert.ok(Math.abs(pinchArea - pinchExpected) / pinchExpected < 1e-3,
    `pinched contour fills the nonzero region (${pinchArea.toFixed(1)} vs ${pinchExpected.toFixed(1)})`);
  assert.equal(centroidInRings(pinchTris, [[150, 150, 250, 150, 200, 100]]), 0,
    'the pinched contour\'s counter stays a hole');

  // e: counter plus an island bar inside the counter (depth 2).
  const eRings = ringsFor('e');
  assert.equal(eRings.length, 3, 'e has an outer ring, a counter and an island');
  const eTris = hook.tessellateGlyphContours(eRings, 'nonzero');
  const eExpected = Math.abs(ringArea(eRings[0])) - Math.abs(ringArea(eRings[1])) + Math.abs(ringArea(eRings[2]));
  assert.ok(Math.abs(triangleSoupArea(eTris) - eExpected) / eExpected < 1e-3,
    `e area ${triangleSoupArea(eTris).toFixed(3)} ~= outer-counter+island ${eExpected.toFixed(3)}`);

  // Fill rule: same-winding nesting is filled by non-zero and holed by even-odd.
  const outer = [0, 0, 400, 0, 400, 400, 0, 400];
  const innerSame = [100, 100, 300, 100, 300, 300, 100, 300]; // same direction as outer
  assert.equal(makeNonzeroTest([outer, innerSame])(200, 200), true, 'non-zero winding counts agreeing rings');
  assert.equal(makeEvenOddTest([outer, innerSame])(200, 200), false, 'even-odd parity empties agreeing rings');
  const nonzeroArea = triangleSoupArea(hook.tessellateGlyphContours([outer, innerSame], 'nonzero'));
  const evenoddArea = triangleSoupArea(hook.tessellateGlyphContours([innerSame, outer], 'evenodd'));
  assert.ok(Math.abs(nonzeroArea - 400 * 400) / (400 * 400) < 1e-6, 'nonzero fills the inner ring when windings agree');
  assert.ok(Math.abs(evenoddArea - (400 * 400 - 200 * 200)) / (400 * 400) < 1e-6, 'evenodd keeps it as a counter');
  assert.equal(hook.glyphFillRuleFor({}, {}), 'nonzero', 'fonts default to the non-zero winding rule');
  assert.equal(hook.glyphFillRuleFor({ fillRule: 'evenodd' }, {}), 'evenodd', 'an explicit face rule is honoured');
  assert.deepEqual(errors, []);
});

function bitmapStrikeFixtureBytes() {
  const eblc = new Uint8Array(8 + 3 * 48);
  const ev = new DataView(eblc.buffer);
  ev.setUint32(0, 0x00020000);
  ev.setUint32(4, 3);
  for (const [i, [px, py]] of [[12, 12], [24, 20], [48, 48]].entries()) {
    ev.setUint8(8 + i * 48 + 44, px);
    ev.setUint8(8 + i * 48 + 45, py);
  }
  const sbix = new Uint8Array(24);
  const sv = new DataView(sbix.buffer);
  sv.setUint16(0, 1);
  sv.setUint32(4, 2);
  sv.setUint32(8, 16);
  sv.setUint32(12, 20);
  sv.setUint16(16, 16);
  sv.setUint16(20, 32);
  const ebdt = new Uint8Array(4);
  const directoryLength = 12 + 3 * 16;
  const ebdtOffset = directoryLength;
  const eblcOffset = ebdtOffset + ebdt.byteLength;
  const sbixOffset = eblcOffset + eblc.byteLength;
  const bytes = new Uint8Array(sbixOffset + sbix.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, 3);
  const writeRecord = (at, tag, offset, length) => {
    for (let i = 0; i < 4; i++) bytes[at + i] = tag.charCodeAt(i);
    view.setUint32(at + 8, offset);
    view.setUint32(at + 12, length);
  };
  writeRecord(12, 'EBDT', ebdtOffset, ebdt.byteLength);
  writeRecord(28, 'EBLC', eblcOffset, eblc.byteLength);
  writeRecord(44, 'sbix', sbixOffset, sbix.byteLength);
  bytes.set(ebdt, ebdtOffset);
  bytes.set(eblc, eblcOffset);
  bytes.set(sbix, sbixOffset);
  return bytes.buffer;
}

test('bitmap strike metadata returns only real strikes and never selects below target', async () => {
  const { hook, errors } = await boot();
  const sizes = hook.bitmapFontStrikeSizes(bitmapStrikeFixtureBytes());
  assert.deepEqual(Array.from(sizes), [12, 16, 20, 32, 48], 'EBLC and sbix strike sizes are merged, conservatively normalized, and sorted');
  assert.equal(hook.selectBitmapFontStrike(sizes, 13), 16, 'choose the smallest supported strike at least as detailed as requested');
  assert.equal(hook.selectBitmapFontStrike(sizes, 32), 32, 'an exact strike is preferred');
  assert.equal(hook.selectBitmapFontStrike(sizes, 49), null, 'do not quietly select a lower-resolution strike');
  assert.deepEqual(Array.from(hook.bitmapFontStrikeSizes(new ArrayBuffer(6))), [], 'short malformed data safely has no strike metadata');
  assert.deepEqual(errors, []);
});

test('GlTextCache chooses a supported bitmap strike size for scene label rasters', async () => {
  const { hook, cache, errors } = await boot();
  const face = parsedTessFont();
  hook.sessionFonts.push({ family: 'StrikeQA', weight: 400, font: face, bytes: bitmapStrikeFixtureBytes(), nearest: true, fontFace: null });
  hook.runtimeParsedFonts.set('strikeqa:400', face);
  hook.runtimeFontResolution.clear();
  const entry = cache.make('t:OBe|13|StrikeQA|#ffffff|none|#020617|0', 'OBe', 13, 'StrikeQA', '#ffffff', 'none', '#020617', 0, 400, true);
  assert.ok(entry, 'strike-backed label raster is created');
  assert.equal(entry.fontPx, 16, 'cache uses the supported 16px strike, not the invented 13px request');
  assert.equal(entry.key, 't:OBe|16|StrikeQA|#ffffff|none|#020617|0|weight:400', 'cache key reflects selected metadata strike');
  assert.deepEqual(errors, []);
});

test('coverage rasterisation matches an independent supersampled reference', async () => {
  const { hook, errors } = await boot();
  const font = parsedTessFont();
  const width = 150, height = 80;
  const rings = placeReferenceContours(font, 'OBe', 6, 62, 40);
  const fillTris = hook.tessellateGlyphContours(rings, 'nonzero');
  const fillCov = hook.rasterizeGlyphTriangles(fillTris, width, height);
  const refFill = referenceCoverage(rings, width, height, { supersample: 8, mode: 'fill' });
  const fillDiff = coverageDiff(fillCov, refFill);
  assert.ok(fillDiff.mean < 0.01, `fill coverage mean error ${fillDiff.mean.toFixed(5)}`);
  assert.equal(fillDiff.big, 0, `no pixel may be wholly wrong (worst ${fillDiff.max.toFixed(3)})`);

  const strokeTris = hook.tessellateGlyphStroke(rings, 4, 0.4);
  assert.ok(strokeTris.length > 0, 'outline mode produces stroke triangles');
  const strokeCov = hook.rasterizeGlyphTriangles(strokeTris, width, height);
  const refStroke = referenceCoverage(rings, width, height, { supersample: 8, mode: 'stroke', strokeWidth: 4 });
  const strokeDiff = coverageDiff(strokeCov, refStroke);
  assert.ok(strokeDiff.mean < 0.01, `stroke coverage mean error ${strokeDiff.mean.toFixed(5)}`);
  assert.equal(strokeDiff.big, 0, `no pixel may be wholly wrong (worst ${strokeDiff.max.toFixed(3)})`);
  assert.deepEqual(errors, []);
});

test('GlTextCache rasterises supported text through tessellation, never Canvas text/path APIs', async () => {
  const { hook, cache, recorder, glCalls, errors } = await boot();
  const font = parsedTessFont();
  const text = 'OBe';
  const fontPx = 24;
  const box = labelBoxLayout(font, text, fontPx, 0);
  const fill = [255, 255, 255, 255];
  const stroke = [2, 6, 23, 255];

  resetRasterCalls(recorder);
  const entry = cache.make(key('tess'), text, fontPx, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(entry, 'atlas entry produced');
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 },
    'the supported path never calls Canvas text or path rasterisation');
  assert.equal(recorder.calls.putImageData.length, 1, 'pixels staged once with putImageData');
  const shot = recorder.calls.putImageData[0];
  assert.equal(entry.layoutW, box.w, 'layout width remains the complete text box');
  assert.equal(entry.layoutH, box.h, 'layout height remains the complete text box');
  assert.equal(shot.width, entry.w, 'staged mask is cropped to its ink bounds');
  assert.equal(shot.height, entry.h, 'staged mask is cropped to its ink bounds');
  assert.ok(shot.width < box.w && shot.height < box.h, 'transparent margins are omitted from the sprite');
  assert.equal(hook.glyphRasterStats.tessellated, 1, 'tessellated counter incremented');
  assert.equal(hook.glyphRasterStats.canvasFallback, 0, 'no fallback on the supported path');

  // Pixel comparison against the independent reference pipeline.
  const rings = placeReferenceContours(font, text, box.originX, box.baseline, fontPx);
  const refFill = referenceCoverage(rings, box.w, box.h, { supersample: 8 });
  const expectedFull = composeReference(refFill, null, fill, null);
  const expected = expectedForEntry(entry, expectedFull, box.w, box.h);
  const diff = rgbaDiff(shot.data, expected);
  assert.ok(diff.mean < 6, `cropped rendered pixels match the reference (mean ${diff.mean.toFixed(2)}/255, worst ${diff.max})`);
  const structural = edgeBoundErrors(shot.data, expected, shot.width, shot.height, 64);
  assert.equal(structural.offEdge, 0,
    `every large difference sits on an antialiased edge, none in the interior (${JSON.stringify(structural)})`);

  // Counters are really holes in the rendered pixels: the O counter centre is
  // transparent, the ring around it is solid.
  const o = inkStats(shot.data, shot.width, shot.height);
  assert.ok(o.ink > 300, `glyph ink present (${o.ink}px)`);
  const probe = (x, y) => shot.data[(y * shot.width + x) * 4 + 3];
  // Walk the first glyph's box: centre of the O counter is transparent while
  // the ring either side of it is opaque.
  const oCx = Math.round(box.originX + 330 / 1000 * fontPx) - (entry.cropX || 0);
  const oCy = Math.round(box.baseline - 360 / 1000 * fontPx) - (entry.cropY || 0);
  assert.ok(probe(oCx, oCy) < 30, `O counter centre is a hole (alpha ${probe(oCx, oCy)})`);
  let ringAlpha = 0;
  for (let dx = -1; dx <= 1; dx++) ringAlpha = Math.max(ringAlpha, probe(oCx + Math.round(0.22 * fontPx) + dx, oCy));
  assert.ok(ringAlpha > 200, `O ring is solid (alpha ${ringAlpha})`);

  // Texture upload: flush() pushes the atlas page to WebGL (a page that is
  // already resident is refreshed with texSubImage2D rather than texImage2D).
  const before = glCalls.texImage2D + glCalls.texSubImage2D;
  cache.flush();
  const after = glCalls.texImage2D + glCalls.texSubImage2D;
  assert.ok(after > before, `atlas flush uploads the staged pixels as a texture (+${after - before} uploads)`);
  assert.deepEqual(errors, []);
});

test('long outline labels reuse glyph rasters but retain one composited label sprite', async () => {
  const { hook, cache, errors } = await boot();
  const before = hook.glyphRasterStats.tessellated;
  const makeRun = text => cache.make(`run:${text}|24|${FONT_FAMILY}|#ffffff|none|#020617|0`, text, 24, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400, false, true);
  const firstText = 'OBeAVI OBeAVI';
  const nextText = 'OBeAVI OBeAV';
  const first = makeRun(firstText);
  const afterFirst = hook.glyphRasterStats.tessellated;
  const next = makeRun(nextText);
  assert.equal(first?.glyphCount, Array.from(firstText).length, 'composite records the source-code-point count');
  assert.ok(first?.glyphRefs?.length, 'composite retains references to its unique cached glyph masks');
  assert.ok(first.glyphRefs.length < first.glyphCount, 'repeated glyph references are compacted');
  assert.equal(next?.glyphCount, Array.from(nextText).length, 'distinct label also retains its full run count');
  assert.equal(first.glyphComposite, true, 'cached glyph masks are composed into one label atlas image');
  assert.ok(first.w < first.layoutW && first.h < first.layoutH,
    `transparent text padding is cropped from the sprite (${first.layoutW}x${first.layoutH} -> ${first.w}x${first.h})`);
  assert.ok(afterFirst > before, 'first label creates individual glyph rasters');
  assert.equal(hook.glyphRasterStats.tessellated, afterFirst, 'second distinct string reuses all matching glyph raster entries');

  const pool = new hook.GlTextPool();
  const seg = hook.makeGlSeg();
  pool.set(seg, 'node:long', first, 200, 100, 'middle', 'middle', 1);
  assert.equal(pool.slotCount, 1, 'composited label uses one retained GPU quad sprite');
  assert.equal(pool.labelSlots.get('node:long').length, 1, 'one label key owns exactly one GPU slot');
  pool.remove('node:long');
  assert.equal(pool.labelSlots.size, 0, 'removing a label removes its whole run');
  assert.equal(pool.deadSlots, 1, 'the whole label sprite is retired together');
  assert.ok(seg.data?.some(value => value !== 0), 'composited label sprite contains GPU data');
  assert.deepEqual(errors, []);
});

test('4096-character labels bypass the single-label texture width cap via cached glyph quads', async () => {
  const { hook, cache, errors } = await boot();
  const text = 'OBeAVI'.repeat(Math.ceil(4096 / 6)).slice(0, 4096);
  const entry = cache.make(`long-run:${text}|20|${FONT_FAMILY}|#ffffff|none|#020617|0`, text, 20, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400, false, true);

  assert.equal(cache.maxTexSize, 2048);
  assert.ok(entry, 'long run is retained even though its total advance exceeds one texture width');
  assert.ok(entry.textW > cache.maxTexSize, `run width ${entry.textW}px exceeds the texture limit`);
  assert.equal(entry.glyphs?.length, 4096, 'oversized run falls back to positioned glyph-mask parts');
  assert.equal(cache.map.size, 7, 'six repeated symbols are cached once, plus one long-run entry');
  assert.ok(cache.linearPages.length <= 1, 'glyph masks stay in one bounded atlas page');

  const pool = new hook.GlTextPool();
  const seg = hook.makeGlSeg();
  pool.set(seg, 'node:long-4096', entry, 200, 100, 'middle', 'middle', 1);
  assert.equal(pool.slotCount, 4096, 'the label is represented by bounded per-symbol quads instead of one oversized sprite');
  assert.ok(seg.data?.length >= 4096 * 24, 'four unique vertices per glyph fit the dynamically grown UV-color buffer');
  assert.deepEqual(errors, []);
});

test('run-atlas pages are retained and repacked across raster tiers', async () => {
  const { cache, glCalls, errors } = await boot();
  const makeRun = (text, size) => cache.make(`tier-run:${text}|${size}|${FONT_FAMILY}|#ffffff|none|#020617|0`, text, size, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400, false, true);
  cache.beginRunTier('tier:24');
  const first = makeRun('OBeAVI OBeAVI', 24);
  assert.ok(first?.glyphComposite);
  cache.flush();
  const firstPage = cache.runLinearPages[0];
  assert.ok(firstPage, 'the first tier allocates a run atlas page');
  const allocations = glCalls.texImage2D;
  cache.beginRunTier('tier:28');
  assert.equal(cache.runLinearPages[0], firstPage, 'the page object and texture stay resident');
  assert.equal(firstPage.x, 0, 'the shelf allocator resets for the next tier');
  const next = makeRun('OBeAVI OBeAVI', 28);
  assert.ok(next?.glyphComposite, 'new-tier label is composited into the retained page');
  assert.equal(next.tex, first.tex, 'the composite reuses the same GPU texture');
  cache.flush();
  assert.equal(glCalls.texImage2D, allocations, 'crossing tiers does not allocate a new full-size GPU texture');
  assert.ok(glCalls.texSubImage2D > 0, 'new-tier pixels are uploaded into the retained texture');
  const deletions = glCalls.deleteTexture;
  cache.clear();
  assert.ok(glCalls.deleteTexture > deletions, 'clear() still releases retained run-atlas textures');
  assert.equal(cache.runLinearPages.length, 0, 'cleared run pages are no longer reachable');
  assert.deepEqual(errors, []);
});

test('distinct strings reuse bounded glyph-local triangle geometry', async () => {
  const { hook, cache, errors } = await boot();
  const before = { ...hook.glyphRasterStats };
  cache.make(key('geometry-a'), 'OBe', 44, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  cache.make(key('geometry-b'), 'eBO', 44, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(hook.glyphRasterStats.geometryCacheBuilds > before.geometryCacheBuilds,
    `first uses build symbol triangles (${JSON.stringify(before)} -> ${JSON.stringify(hook.glyphRasterStats)})`);
  assert.ok(hook.glyphRasterStats.geometryCacheHits > before.geometryCacheHits,
    `shared symbols hit across distinct label strings (${JSON.stringify(before)} -> ${JSON.stringify(hook.glyphRasterStats)})`);
  cache.dispose();
  assert.deepEqual(errors, []);
});

test('advances, kerning and placement come from the face itself', async () => {
  const { hook, cache, recorder, errors } = await boot();
  const font = parsedTessFont();
  const text = 'AVI';
  const fontPx = 22;

  resetRasterCalls(recorder);
  const unkerned = cache.make(key('av1'), text, fontPx, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(unkerned);
  const parsed = hook.runtimeParsedFonts.get(`${FONT_FAMILY.toLowerCase()}:400`);
  assert.ok(parsed, 'the app parsed the fixture face');
  assert.equal(unkerned.textW, Math.ceil(parsed.getAdvanceWidth(text, fontPx, { kerning: true })),
    'text width is the kerning-aware advance');

  // Inject a real A→V kern pair into the face the app holds, then re-rasterise
  // under a fresh cache key: the box must shrink and the V must move left.
  parsed.kerningPairs = { '2,3': -80 };
  const kerned = cache.make(key('av2'), text, fontPx, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(kerned);
  assert.equal(kerned.textW, Math.ceil(parsed.getAdvanceWidth(text, fontPx, { kerning: true })));
  assert.ok(kerned.textW < unkerned.textW, `kerning narrows the run (${unkerned.textW} -> ${kerned.textW})`);

  const box = labelBoxLayout(parsed, text, fontPx, 0);
  const rings = placeReferenceContours(parsed, text, box.originX, box.baseline, fontPx);
  const expectedFull = composeReference(referenceCoverage(rings, box.w, box.h, { supersample: 8 }), null, [255, 255, 255, 255], null);
  const shot = recorder.calls.putImageData[recorder.calls.putImageData.length - 1];
  assert.equal(kerned.layoutW, box.w);
  const expected = expectedForEntry(kerned, expectedFull, box.w, box.h);
  const diff = rgbaDiff(shot.data, expected);
  assert.ok(diff.mean < 6, `kerned cropped placement matches the reference (mean ${diff.mean.toFixed(2)})`);
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 });
  assert.deepEqual(errors, []);
});

test('outline mode strokes from geometry without Canvas stroke APIs', async () => {
  const { hook, cache, recorder, errors } = await boot();
  const font = parsedTessFont();
  const text = 'OB';
  const fontPx = 26;
  const outlineWidth = 3;
  const box = labelBoxLayout(font, text, fontPx, outlineWidth);
  const fill = [248, 250, 252, 255];
  const outline = [2, 6, 23, 255];

  resetRasterCalls(recorder);
  const entry = cache.make(key('outline'), text, fontPx, FONT_FAMILY, '#f8fafc', 'outline', '#020617', outlineWidth, 400);
  assert.ok(entry);
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 },
    'outline mode never calls stroke()/strokeText()');
  const shot = recorder.calls.putImageData[0];
  assert.equal(entry.layoutW, box.w);
  assert.equal(entry.layoutH, box.h);
  assert.equal(shot.width, entry.w);
  assert.equal(shot.height, entry.h);

  const rings = placeReferenceContours(font, text, box.originX, box.baseline, fontPx);
  const refFill = referenceCoverage(rings, box.w, box.h, { supersample: 8 });
  const refStroke = referenceCoverage(rings, box.w, box.h, { supersample: 8, mode: 'stroke', strokeWidth: outlineWidth });
  const expectedFull = composeReference(refFill, refStroke, fill, outline);
  const expected = expectedForEntry(entry, expectedFull, box.w, box.h);
  const diff = rgbaDiff(shot.data, expected);
  assert.ok(diff.mean < 5, `outlined pixels match the reference (mean ${diff.mean.toFixed(2)}/255)`);
  const structural = edgeBoundErrors(shot.data, expected, shot.width, shot.height, 72);
  assert.equal(structural.offEdge, 0, `outlined differences are edge-only (${JSON.stringify(structural)})`);

  // The outline really surrounds the glyph: outline-coloured pixels exist
  // outside the bare fill silhouette, and the fill still covers the body.
  const alphaAt = (x, y) => shot.data[(y * shot.width + x) * 4 + 3];
  const rgbAt = (x, y) => [shot.data[(y * shot.width + x) * 4], shot.data[(y * shot.width + x) * 4 + 1], shot.data[(y * shot.width + x) * 4 + 2]];
  const bare = inkStats(composeReference(refFill, null, fill, null), box.w, box.h);
  const withOutline = inkStats(shot.data, shot.width, shot.height);
  assert.ok(withOutline.ink > bare.ink * 1.15, `outline adds ink (${bare.ink} -> ${withOutline.ink})`);
  const dark = { n: 0 };
  for (let i = 0; i < shot.data.length; i += 4) {
    if (shot.data[i + 3] > 120 && shot.data[i] < 60 && shot.data[i + 1] < 70) dark.n++;
  }
  assert.ok(dark.n > 100, `outline colour present (${dark.n}px)`);
  assert.ok(alphaAt(0, 0) === 0);
  assert.ok(rgbAt(0, 0)[0] === 0);
  assert.deepEqual(errors, []);
});

test('DPR and zoom scale the tessellated raster (sharper, larger geometry)', async () => {
  const { hook, cache, recorder, errors } = await boot();
  const font = parsedTessFont();
  const text = 'OI';
  resetRasterCalls(recorder);

  const small = cache.make(key('dpr1'), text, 14, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  const large = cache.make(key('dpr2'), text, 28, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(small && large);
  const [shotSmall, shotLarge] = recorder.calls.putImageData;
  const inkSmall = inkStats(shotSmall.data, shotSmall.width, shotSmall.height);
  const inkLarge = inkStats(shotLarge.data, shotLarge.width, shotLarge.height);

  // 2x device pixel ratio: the box, the ink and the glyph extents double.
  assert.ok(Math.abs(large.w - small.w * 2) <= 4, `box width scales with DPR (${small.w} -> ${large.w})`);
  assert.ok(Math.abs(large.h - small.h * 2) <= 4, `box height scales with DPR (${small.h} -> ${large.h})`);
  assert.ok(inkLarge.w > inkSmall.w * 1.8, `ink width scales (${inkSmall.w} -> ${inkLarge.w})`);
  assert.ok(inkLarge.ink > inkSmall.ink * 2.5, ` ink area scales with the square of DPR (${inkSmall.ink} -> ${inkLarge.ink})`);

  // Zoom: the same face at a larger raster size resolves the same shape.
  const zoomed = cache.make(key('zoom'), 'O', 64, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(zoomed);
  const shotZoom = recorder.calls.putImageData[recorder.calls.putImageData.length - 1];
  const inkZoom = inkStats(shotZoom.data, shotZoom.width, shotZoom.height);
  const zbox = labelBoxLayout(font, 'O', 64, 0);
  assert.equal(zoomed.layoutW, zbox.w);
  assert.equal(zoomed.layoutH, zbox.h);
  assert.equal(shotZoom.width, zoomed.w);
  assert.equal(shotZoom.height, zoomed.h);
  const oRing = placeReferenceContours(font, 'O', zbox.originX, zbox.baseline, 64);
  const refZoomFull = composeReference(referenceCoverage(oRing, zbox.w, zbox.h, { supersample: 8 }), null, [255, 255, 255, 255], null);
  const refZoom = expectedForEntry(zoomed, refZoomFull, zbox.w, zbox.h);
  const zoomDiff = rgbaDiff(shotZoom.data, refZoom);
  assert.ok(zoomDiff.mean < 4, `zoomed raster still matches the reference (mean ${zoomDiff.mean.toFixed(2)})`);
  assert.equal(edgeBoundErrors(shotZoom.data, refZoom, shotZoom.width, shotZoom.height, 64).offEdge, 0, 'zoomed differences are edge-only');
  assert.ok(inkZoom.ink > inkLarge.ink, 'zooming in grows the ink');
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 });
  assert.deepEqual(errors, []);
});

test('fallback is explicit and limited to faces without obtainable outlines', async () => {
  const { hook, cache, recorder, errors } = await boot();

  // 1. No session face for the family at all.
  resetRasterCalls(recorder);
  const unknown = cache.make(key('noface'), 'Hello', 18, 'Inter', '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(unknown, 'fallback still produces an atlas entry');
  assert.equal(recorder.calls.fillText, 1, 'Canvas fillText is the documented fallback');
  assert.deepEqual(recorder.calls.putImageData, [], 'no tessellated pixels on the fallback');
  assert.equal(hook.glyphRasterStats.canvasFallback, 1);
  assert.equal(hook.glyphRasterStats.fallbackReason, 'no-font-face');

  // 2. A face opentype.js cannot read (WOFF2-shaped bytes) falls back too.
  hook.sessionFonts.push({ family: 'BrokenQA', weight: 400, font: null, bytes: new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]).buffer, nearest: false, fontFace: null });
  resetRasterCalls(recorder);
  const broken = cache.make(key('broken'), 'Hello', 18, 'BrokenQA', '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(broken);
  assert.equal(recorder.calls.fillText, 1, 'unparseable face uses the Canvas fallback');
  assert.equal(hook.glyphRasterStats.fallbackReason, 'face-not-parseable');

  // 3. Glyphs the face does not cover (no .notdef substitution) fall back.
  resetRasterCalls(recorder);
  const missing = cache.make(key('coverage'), 'Ω', 18, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(missing);
  assert.equal(recorder.calls.fillText, 1, 'uncovered glyph uses the Canvas fallback');
  assert.ok(['no-font-face', 'glyph-coverage'].includes(hook.glyphRasterStats.fallbackReason));

  // The supported path is unaffected by any of this.
  resetRasterCalls(recorder);
  cache.make(key('after'), 'OBe', 18, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 });
  assert.equal(hook.glyphRasterStats.tessellated, 1);
  assert.deepEqual(errors, []);
});

test('atlas lifecycle: cached entries are reused, flushed, and cleaned up', async () => {
  const { hook, cache, recorder, glCalls, errors } = await boot();
  const k = key('lifecycle');

  resetRasterCalls(recorder);
  const first = cache.make(k, 'OBe', 20, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(first);
  assert.equal(recorder.calls.putImageData.length, 1);
  const generationAfterCreate = cache.generation;

  // Reuse: the same key returns the cached texture without re-rasterising.
  const second = cache.make(k, 'OBe', 20, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.equal(second, first, 'identical key returns the cached entry');
  assert.equal(recorder.calls.putImageData.length, 1, 'no re-raster for a cached key');
  assert.equal(cache.map.size, 1);

  // Flush uploads the dirty atlas page exactly once.
  cache.flush();
  assert.ok(glCalls.texImage2D >= 1, 'flush uploads the atlas page');
  const uploaded = glCalls.texImage2D;
  cache.flush();
  assert.equal(glCalls.texImage2D, uploaded, 'clean pages are not re-uploaded');

  // Cleanup: clear() deletes the GL textures and bumps the generation, and a
  // later make() re-rasterises into a fresh page.
  const textures = glCalls.createTexture;
  assert.ok(textures >= 1, 'atlas page texture exists');
  cache.clear();
  assert.equal(cache.map.size, 0, 'cache emptied');
  assert.ok(glCalls.deleteTexture >= textures, `page textures deleted (${glCalls.deleteTexture}/${textures})`);
  assert.ok(cache.generation > generationAfterCreate, 'generation bumps so label pools invalidate');
  assert.equal(glCalls.boundAfterDelete, 0, 'never binds a deleted texture');

  resetRasterCalls(recorder);
  const third = cache.make(k, 'OBe', 20, FONT_FAMILY, '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(third && third !== first, 'a new entry after cleanup');
  assert.equal(recorder.calls.putImageData.length, 1, 're-rasterised after cleanup');
  assert.equal(hook.glyphRasterStats.tessellated, 2);
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 });
  assert.deepEqual(errors, []);
});

test('COLR colour layers rasterise through the tessellator with palette colours', async () => {
  const { hook, cache, recorder, errors } = await boot();
  hook.sessionFonts.push({ family: 'TessColor', weight: 400, font: null, bytes: buildColorFont().bytes, nearest: false, fontFace: null });

  const size = 32;
  resetRasterCalls(recorder);
  const entry = cache.make(key('color'), 'A', size, 'TessColor', '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(entry, 'COLR face produces an atlas entry');
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 }, 'colour pixels come from the tessellator, never Canvas text');
  assert.equal(hook.glyphRasterStats.canvasFallback, 0, 'no fallback for a layered colour face');
  assert.equal(hook.glyphRasterStats.tessellated, 1);
  const shot = recorder.calls.putImageData.at(-1);

  // Independent expectation: the three layer outlines painted bottom-up (O in
  // palette red, I in palette blue, V in the 0xFFFF foreground colour) with
  // the supersampled reference coverage composited source-over.
  const font = parsedTessFont();
  const box = labelBoxLayout(font, 'A', size, 0);
  assert.equal(entry.layoutW, box.w, 'layout retains the base-glyph box width');
  assert.equal(entry.layoutH, box.h);
  assert.equal(shot.width, entry.w, 'staged colour mask is cropped to ink');
  assert.equal(shot.height, entry.h);
  const cov = ch => referenceCoverage(placeReferenceContours(font, ch, box.originX, box.baseline, size), box.w, box.h, { supersample: 8 });
  const layers = [
    [cov('O'), [255, 0, 0, 255]],
    [cov('I'), [0, 0, 255, 255]],
    [cov('V'), [255, 255, 255, 255]],
  ];
  const expected = new Uint8ClampedArray(box.w * box.h * 4);
  for (const [coverage, [r, g, b, a]] of layers) {
    const layerAlpha = a / 255;
    for (let i = 0; i < coverage.length; i++) {
      const cover = coverage[i] * layerAlpha;
      if (cover <= 0) continue;
      const o = i * 4;
      const dstAlpha = expected[o + 3] / 255;
      const outAlpha = cover + dstAlpha * (1 - cover);
      const keep = dstAlpha * (1 - cover);
      expected[o] = (r * cover + expected[o] * keep) / outAlpha;
      expected[o + 1] = (g * cover + expected[o + 1] * keep) / outAlpha;
      expected[o + 2] = (b * cover + expected[o + 2] * keep) / outAlpha;
      expected[o + 3] = outAlpha * 255;
    }
  }
  const expectedCropped = expectedForEntry(entry, expected, box.w, box.h);
  const diff = rgbaDiff(shot.data, expectedCropped);
  assert.ok(diff.mean < 6, `colour composite matches the reference (mean ${diff.mean.toFixed(2)})`);

  // Each palette colour really shows: this is layered colour, not one tint.
  let red = 0, blue = 0, white = 0;
  for (let i = 0; i < shot.data.length; i += 4) {
    const r = shot.data[i], g = shot.data[i + 1], b = shot.data[i + 2];
    if (r > 200 && g < 60 && b < 60) red++;
    if (b > 200 && r < 60 && g < 60) blue++;
    if (r > 200 && g > 200 && b > 200 && shot.data[i + 3] > 200) white++;
  }
  assert.ok(red > 50, `red layer present (${red}px)`);
  assert.ok(blue > 10, `blue layer present (${blue}px)`);
  assert.ok(white > 50, `foreground layer present (${white}px)`);
  assert.deepEqual(errors, []);
});

test('glyphs with no obtainable outline (bitmap-emoji faces) fall back instead of rendering blank', async () => {
  const { hook, cache, recorder, errors } = await boot();
  hook.sessionFonts.push({ family: 'TessBitmap', weight: 400, font: null, bytes: buildColorFont().bytes, nearest: false, fontFace: null });

  resetRasterCalls(recorder);
  const emoji = String.fromCodePoint(0x1f600);
  const entry = cache.make(key('bitmap'), emoji, 24, 'TessBitmap', '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(entry, 'fallback still produces an atlas entry');
  assert.equal(recorder.calls.fillText, 1, 'the outline-less glyph uses the Canvas fallback');
  assert.deepEqual(recorder.calls.putImageData, [], 'no blank tessellated pixels are staged');
  assert.equal(hook.glyphRasterStats.canvasFallback, 1);
  assert.equal(hook.glyphRasterStats.fallbackReason, 'glyph-coverage');
  assert.deepEqual(errors, []);
});

// COLRv1 end-to-end: the fontsource Noto Color Emoji subsets ship a v1 paint
// DAG (paint graph with transforms and gradients, empty base glyphs), and the
// package is a devDependency — so unlike the /tmp OpenMoji font below, this
// test runs in CI too.
const NOTO_V1_SUBSET = 'node_modules/@fontsource/noto-color-emoji/files/noto-color-emoji-9-400-normal.woff';
test('a real COLRv1 face (Noto Color Emoji subset) flattens its paint graph and triangulates it', { skip: !existsSync(NOTO_V1_SUBSET) }, async () => {
  const { hook, cache, recorder, errors } = await boot();
  const bytes = readFileSync(NOTO_V1_SUBSET);
  hook.sessionFonts.push({ family: 'NotoEmojiV1', weight: 400, font: null, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), nearest: false, fontFace: null });

  const emoji = String.fromCodePoint(0x1f600);
  resetRasterCalls(recorder);
  const entry = cache.make(key('notov1'), emoji, 48, 'NotoEmojiV1', '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(entry, 'v1 colour face produces an atlas entry');
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 }, 'paint graph rasterises through triangles');
  assert.equal(hook.glyphRasterStats.canvasFallback, 0, 'the empty base glyph passes the gate via its layer outlines');
  const shot = recorder.calls.putImageData.at(-1);
  assert.ok(shot && shot.width > 0, 'a rasterised label');

  const parsed = hook.runtimeParsedFonts.get('notoemojiv1:400');
  assert.ok(parsed, 'face parsed once');
  const map = parsed.__gepColor;
  assert.ok(map && typeof map.get === 'function' && map.size > 0, 'v1 paint graphs attached');
  const layers = map.get(parsed.charToGlyphIndex(emoji));
  assert.ok(layers && layers.length >= 5, `paint graph flattened to ${layers?.length ?? 0} layer items`);
  assert.ok(layers.some(l => l.grad), 'gradient paints survived flattening');
  assert.ok(layers.some(l => l.m), 'paint transforms survived flattening');

  // Multi-coloured ink, with at least one flat palette colour present
  // verbatim — layered colour, not one tint of the fill.
  let ink = 0, colourful = 0, yellow = 0;
  const solids = layers.filter(l => l.r !== undefined).slice(0, 6);
  const hits = solids.map(() => 0);
  for (let i = 0; i < shot.data.length; i += 4) {
    const r = shot.data[i], g = shot.data[i + 1], b = shot.data[i + 2];
    if (shot.data[i + 3] < 8) continue;
    ink++;
    if (Math.max(r, g, b) - Math.min(r, g, b) > 60) colourful++;
    // the radial-gradient face disc — the first layer, under a paint transform
    if (r > 190 && g > 130 && g < 220 && b < 90) yellow++;
    solids.forEach((l, k) => {
      if (Math.abs(r - l.r) < 40 && Math.abs(g - l.g) < 40 && Math.abs(b - l.b) < 40) hits[k]++;
    });
  }
  assert.ok(ink > 1500, `label has ink (${ink}px)`);
  assert.ok(yellow > 100, `the gradient face disc is in place (${yellow}px)`);
  assert.ok(colourful > ink * 0.3, `most ink is coloured (${colourful}/${ink})`);
  assert.ok(Math.max(...hits, 0) > 5, `a palette colour appears verbatim (${hits.join(',')})`);
  assert.deepEqual(errors, []);
});

// End-to-end proof against a real-world COLRv0 face (OpenMoji's colour font,
// 4565 base glyphs / 63447 layer records). The font lives outside the repo —
// a 2.7 MB fixture does not belong in git — so the test skips when it is not
// present; the synthetic buildColorFont suite above covers the same pipeline
// in CI.
const OPENMOJI_TTF = process.env.OPENMOJI_TTF || '/tmp/openmoji-colr0.ttf';
test('a real COLRv0 face rasterises its palette layers through the tessellator', { skip: !existsSync(OPENMOJI_TTF) }, async () => {
  const { hook, cache, recorder, errors } = await boot();
  const bytes = readFileSync(OPENMOJI_TTF);
  hook.sessionFonts.push({ family: 'OpenMojiColor', weight: 400, font: null, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), nearest: false, fontFace: null });

  const emoji = String.fromCodePoint(0x1f600);
  resetRasterCalls(recorder);
  const entry = cache.make(key('openmoji'), emoji, 48, 'OpenMojiColor', '#ffffff', 'none', '#020617', 0, 400);
  assert.ok(entry, 'real colour face produces an atlas entry');
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 }, 'layers come from triangles, never Canvas text');
  assert.equal(hook.glyphRasterStats.canvasFallback, 0, 'no fallback: the face parses and its glyphs are covered');
  const shot = recorder.calls.putImageData.at(-1);
  assert.ok(shot && shot.width > 0, 'a rasterised label');

  // The face carried its layers into the runtime map...
  const parsed = hook.runtimeParsedFonts.get('openmojicolor:400');
  assert.ok(parsed, 'face parsed once');
  // The map is built inside the jsdom realm, so compare structurally, not
  // with instanceof (a foreign realm's Map fails that check).
  const colorMap = parsed.__gepColor;
  assert.ok(colorMap && typeof colorMap.get === 'function' && colorMap.size > 0, 'COLR layers attached');
  const gid = parsed.charToGlyphIndex(emoji);
  const layers = colorMap.get(gid);
  assert.ok(layers && layers.length > 1, `emoji has ${layers?.length ?? 0} colour layers`);

  // ...and the pixels are genuinely multi-coloured, with at least one palette
  // colour actually present in the raster (not a monochrome tint of the fill).
  let ink = 0, colourful = 0;
  const wanted = layers.filter(l => !l.fg).slice(0, 6).map(l => [l.r, l.g, l.b]);
  const hits = wanted.map(() => 0);
  for (let i = 0; i < shot.data.length; i += 4) {
    const r = shot.data[i], g = shot.data[i + 1], b = shot.data[i + 2];
    if (shot.data[i + 3] < 8) continue;
    ink++;
    if (Math.max(r, g, b) - Math.min(r, g, b) > 60) colourful++;
    wanted.forEach(([wr, wg, wb], k) => {
      if (Math.abs(r - wr) < 40 && Math.abs(g - wg) < 40 && Math.abs(b - wb) < 40) hits[k]++;
    });
  }
  assert.ok(ink > 200, `label has ink (${ink}px)`);
  assert.ok(colourful > ink * 0.3, `most ink is coloured (${colourful}/${ink})`);
  assert.ok(Math.max(...hits) > 5, `a palette colour appears verbatim (hits ${hits.join(',')})`);
  assert.deepEqual(errors, []);
});



test('oversized labels fail fast instead of allocating unbounded raster buffers', async () => {
  const { hook, cache, recorder, errors } = await boot();

  // Direct call: a 100000x100000 box would be ~40 GB of Float32+RGBA if the
  // buffers were allocated — the guard must refuse before touching memory,
  // which the assertion itself proves (an allocation attempt would not
  // return).
  const huge = hook.rasterizeTessellatedGlyphText({
    font: parsedTessFont(),
    text: 'A',
    fontPx: 40,
    width: 100000,
    height: 100000,
    originX: 0,
    originY: 0,
    fill: [255, 255, 255, 255],
    outline: null,
    outlineWidth: 0,
  });
  assert.equal(huge, null, 'oversized raster box is refused');

  // Through the cache: a deep-zoom-sized font must be rejected before the
  // rasteriser and the standalone backing canvas are ever sized.
  resetRasterCalls(recorder);
  const entry = cache.make(key('huge'), 'A', 1e7, FONT_FAMILY, '#ffffff', 'none', '#000000', 0, 400);
  assert.equal(entry, null, 'oversized label produces no texture entry');
  assert.equal(hook.glyphRasterStats.fallbackReason, 'label-too-large');
  assert.deepEqual(rasterCalls(recorder), { fillText: 0, strokeText: 0, fill: 0, stroke: 0 }, 'nothing was painted');
  assert.deepEqual(recorder.calls.putImageData, [], 'no staging for the refused label');
  assert.deepEqual(errors, []);
});

test('COLRv1 foreground alpha survives: semi-transparent solid and gradient stops', async () => {
  const { hook, cache, recorder, errors } = await boot();
  const { bytes } = buildColorFontV1();
  hook.sessionFonts.push({ family: 'TessColorV1', weight: 400, font: null, bytes, nearest: false, fontFace: null });

  // Unit: parseColorFont keeps the paint alpha in the 0..255 convention for
  // both a foreground PaintSolid and a foreground gradient stop.
  const map = hook.parseColorFont(bytes);
  assert.ok(map && map.size >= 2, 'v1 graphs parsed');
  const solidLayers = map.get(2);
  assert.ok(solidLayers && solidLayers.length === 1 && solidLayers[0].fg, 'solid foreground layer');
  assert.ok(Math.abs(solidLayers[0].a - 127.5) < 1, `50% paint alpha stored (${solidLayers[0].a})`);
  const gradLayers = map.get(3);
  assert.ok(gradLayers && gradLayers.length === 1 && gradLayers[0].grad, 'gradient foreground layer');
  const stop = gradLayers[0].grad.s[0];
  assert.ok(stop.fg, 'stop is foreground');
  assert.ok(Math.abs(stop.a - 255) < 1, `opaque stop alpha stored as 255 (${stop.a})`);

  // Raster: the label fill is opaque white, so the rendered peak alpha must
  // be the paint's — half for the 0.5 solid, full for the 1.0 stop. The old
  // bugs rendered 255 (solid) and ~1 (stop) respectively.
  const peakAlpha = shot => {
    let peak = 0;
    for (let i = 3; i < shot.data.length; i += 4) if (shot.data[i] > peak) peak = shot.data[i];
    return peak;
  };
  resetRasterCalls(recorder);
  assert.ok(cache.make(key('v1solid'), 'A', 40, 'TessColorV1', '#ffffff', 'none', '#020617', 0, 400), 'solid glyph entry');
  const solidPeak = peakAlpha(recorder.calls.putImageData.at(-1));
  assert.ok(solidPeak >= 110 && solidPeak <= 145, `50% foreground solid renders at half alpha (peak ${solidPeak})`);

  resetRasterCalls(recorder);
  assert.ok(cache.make(key('v1grad'), 'V', 40, 'TessColorV1', '#ffffff', 'none', '#020617', 0, 400), 'gradient glyph entry');
  const gradPeak = peakAlpha(recorder.calls.putImageData.at(-1));
  assert.ok(gradPeak >= 230, `opaque foreground stop renders full alpha (peak ${gradPeak})`);
  assert.deepEqual(errors, []);
});
