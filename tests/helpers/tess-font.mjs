// Shared fixture for the tessellated glyph tests (unit + Chromium).
//
// opentype.js can *write* CFF (OTF) fonts, so the fixture font is generated at
// test time instead of committing a binary: it is deterministic, offline and
// licence-clean. The glyphs are chosen to exercise exactly what tessellation
// has to get right — curved outlines, counters/holes, an island inside a
// counter, straight outlines, and a kerning pair.
import opentype from 'opentype.js';

const UP = 1000;
const K = 0.5522847498;

function path() {
  return new opentype.Path();
}

/** Copy one opentype Path into another (both are command lists). */
function addPath(dst, src) {
  for (const c of src.commands) {
    if (c.type === 'M') dst.moveTo(c.x, c.y);
    else if (c.type === 'L') dst.lineTo(c.x, c.y);
    else if (c.type === 'Q') dst.quadraticCurveTo(c.x1, c.y1, c.x, c.y);
    else if (c.type === 'C') dst.curveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.type === 'Z') dst.close();
  }
}

/** Cubic-approximated ellipse; `clockwise` selects the winding direction. */
function ellipse(cx, cy, rx, ry, clockwise) {
  const p = path();
  p.moveTo(cx + rx, cy);
  const seg = clockwise
    ? [
        [cx + rx, cy + ry * K, cx + rx * K, cy + ry, cx, cy + ry],
        [cx - rx * K, cy + ry, cx - rx, cy + ry * K, cx - rx, cy],
        [cx - rx, cy - ry * K, cx - rx * K, cy - ry, cx, cy - ry],
        [cx + rx * K, cy - ry, cx + rx, cy - ry * K, cx + rx, cy],
      ]
    : [
        [cx + rx, cy - ry * K, cx + rx * K, cy - ry, cx, cy - ry],
        [cx - rx * K, cy - ry, cx - rx, cy - ry * K, cx - rx, cy],
        [cx - rx, cy + ry * K, cx - rx * K, cy + ry, cx, cy + ry],
        [cx + rx * K, cy + ry, cx + rx, cy + ry * K, cx + rx, cy],
      ];
  for (const s of seg) p.curveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
  p.close();
  return p;
}

function rect(x0, y0, x1, y1) {
  const p = path();
  p.moveTo(x0, y0);
  p.lineTo(x1, y0);
  p.lineTo(x1, y1);
  p.lineTo(x0, y1);
  p.close();
  return p;
}

/**
 * Build the fixture face. Glyph order fixes the indices the kerning injection
 * uses: 0 .notdef, 1 space, 2 A, 3 V, 4 I, 5 O, 6 B, 7 e.
 *   O — curved outer + one counter (hole)
 *   B — curved outer + two counters (holes)
 *   e — curved outer + counter + an island bar inside the counter (depth 2)
 *   A/V — straight outlines, kerned pair; I — straight bar (stroke measuring)
 */
function tessGlyphs() {
  const notdefPath = path();
  notdefPath.moveTo(50, 0);
  notdefPath.lineTo(450, 0);
  notdefPath.lineTo(450, 700);
  notdefPath.lineTo(50, 700);
  notdefPath.close();

  const oPath = path();
  addPath(oPath, ellipse(330, 360, 280, 330, true));
  addPath(oPath, ellipse(330, 360, 170, 220, false));

  const bPath = path();
  bPath.moveTo(120, 0);
  bPath.lineTo(120, 720);
  bPath.curveTo(360, 720, 470, 650, 470, 540);
  bPath.curveTo(470, 470, 420, 430, 360, 420);
  bPath.curveTo(440, 410, 490, 360, 490, 270);
  bPath.curveTo(490, 140, 400, 0, 120, 0);
  bPath.close();
  // Counters wind against the outer contour, as TrueType/CFF outlines must for
  // the non-zero fill rule to punch them out.
  bPath.moveTo(240, 600);
  bPath.curveTo(240, 530, 270, 500, 320, 500);
  bPath.curveTo(370, 500, 400, 520, 400, 570);
  bPath.curveTo(400, 610, 390, 660, 340, 660);
  bPath.curveTo(280, 660, 240, 650, 240, 600);
  bPath.close();
  bPath.moveTo(240, 340);
  bPath.curveTo(240, 270, 280, 240, 340, 240);
  bPath.curveTo(400, 240, 430, 270, 430, 330);
  bPath.curveTo(430, 380, 410, 420, 350, 420);
  bPath.curveTo(280, 420, 240, 400, 240, 340);
  bPath.close();

  const ePath = path();
  addPath(ePath, ellipse(280, 360, 250, 330, true));   // outer
  addPath(ePath, ellipse(280, 380, 155, 235, false));  // counter (hole)
  addPath(ePath, rect(160, 300, 400, 380));            // island inside the counter

  const aPath = path();
  aPath.moveTo(40, 0);
  aPath.lineTo(250, 700);
  aPath.lineTo(460, 0);
  aPath.lineTo(370, 0);
  aPath.lineTo(250, 400);
  aPath.lineTo(130, 0);
  aPath.close();
  aPath.moveTo(175, 270);
  aPath.lineTo(325, 270);
  aPath.lineTo(250, 500);
  aPath.close();

  const vPath = path();
  vPath.moveTo(40, 700);
  vPath.lineTo(140, 700);
  vPath.lineTo(250, 220);
  vPath.lineTo(360, 700);
  vPath.lineTo(460, 700);
  vPath.lineTo(310, 0);
  vPath.lineTo(190, 0);
  vPath.close();

  return [
    new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 500, path: notdefPath }),
    new opentype.Glyph({ name: 'space', unicode: 32, advanceWidth: 260, path: path() }),
    new opentype.Glyph({ name: 'A', unicode: 65, advanceWidth: 500, path: aPath }),
    new opentype.Glyph({ name: 'V', unicode: 86, advanceWidth: 500, path: vPath }),
    new opentype.Glyph({ name: 'I', unicode: 73, advanceWidth: 260, path: rect(90, 0, 170, 700) }),
    new opentype.Glyph({ name: 'O', unicode: 79, advanceWidth: 660, path: oPath }),
    new opentype.Glyph({ name: 'B', unicode: 66, advanceWidth: 620, path: bPath }),
    new opentype.Glyph({ name: 'e', unicode: 101, advanceWidth: 560, path: ePath }),
  ];
}

function tessFont(glyphs) {
  return new opentype.Font({
    familyName: 'TessQA',
    styleName: 'Regular',
    unitsPerEm: UP,
    ascender: 800,
    descender: -200,
    glyphs,
  });
}

export function buildTessFont() {
  const bytes = tessFont(tessGlyphs()).toArrayBuffer();
  return { bytes, byteLength: bytes.byteLength };
}

/** A → V kerning pair (glyph indices 2 and 3), as a real kern table would give. */
export function injectKerning(parsed) {
  parsed.kerningPairs = { ...(parsed.kerningPairs || {}), '2,3': -80 };
  return parsed;
}

/** Parse the fixture face (fresh copy, so tests can mutate independently). */
export function parsedTessFont({ kern = false } = {}) {
  const { bytes } = buildTessFont();
  const parsed = opentype.parse(bytes);
  if (kern) injectKerning(parsed);
  return parsed;
}

// --- Colour fixture (COLR/CPAL v0) -----------------------------------------
//
// The same glyph set plus an outline-less emoji-mapped glyph (index 8), with
// two colour tables appended: 'A' (index 2) is a COLR base glyph whose layers
// are O in red (palette 0), I in blue (palette 1) and V in the text foreground
// colour (palette index 0xFFFF). The empty-path glyph exists so the suite can
// pin the "no outline -> Canvas fallback" gate for bitmap-emoji faces.

function buildCpalTable() {
  const b = new Uint8Array(14 + 8);
  const v = new DataView(b.buffer);
  v.setUint16(0, 0);      // version 0
  v.setUint16(2, 2);      // numPaletteEntries
  v.setUint16(4, 1);      // numPalettes
  v.setUint16(6, 2);      // numColorRecords
  v.setUint32(8, 14);     // offsetFirstColorRecord
  v.setUint16(12, 0);     // colorRecordIndices[0] = 0
  b.set([0, 0, 255, 255], 14);   // entry 0: red   (BGRA)
  b.set([255, 0, 0, 255], 18);   // entry 1: blue  (BGRA)
  return b;
}

function buildColrTable() {
  const b = new Uint8Array(14 + 6 + 3 * 4);
  const v = new DataView(b.buffer);
  v.setUint16(0, 0);      // version 0
  v.setUint16(2, 1);      // numBaseGlyphRecords
  v.setUint32(4, 14);     // offsetBaseGlyphRecords
  v.setUint32(8, 20);     // offsetLayerRecords
  v.setUint16(12, 3);     // numLayerRecords
  v.setUint16(14, 2);     // base glyph: A
  v.setUint16(16, 0);     // firstLayerIndex
  v.setUint16(18, 3);     // numLayers
  v.setUint16(20, 5); v.setUint16(22, 0);       // O, palette 0 (red)
  v.setUint16(24, 4); v.setUint16(26, 1);       // I, palette 1 (blue)
  v.setUint16(28, 3); v.setUint16(30, 0xffff);  // V, foreground colour
  return b;
}

function tableChecksum(data, paddedLength) {
  let sum = 0;
  for (let i = 0; i < paddedLength; i += 4) {
    const b0 = i < data.length ? data[i] : 0;
    const b1 = i + 1 < data.length ? data[i + 1] : 0;
    const b2 = i + 2 < data.length ? data[i + 2] : 0;
    const b3 = i + 3 < data.length ? data[i + 3] : 0;
    sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
  }
  return sum;
}

/** Append tables to a built sfnt, rewriting the (tag-sorted) directory. */
function appendTables(bytes, additions) {
  const src = new Uint8Array(bytes);
  const dv = new DataView(bytes);
  const numTables = dv.getUint16(4);
  const entries = [];
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(src[rec], src[rec + 1], src[rec + 2], src[rec + 3]);
    entries.push({ tag, data: src.subarray(dv.getUint32(rec + 8), dv.getUint32(rec + 8) + dv.getUint32(rec + 12)) });
  }
  for (const [tag, data] of additions) entries.push({ tag, data });
  entries.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const n = entries.length;
  let end = 12 + 16 * n;
  const located = [];
  for (const e of entries) {
    end += (4 - (end % 4)) % 4;
    located.push({ ...e, off: end });
    end += e.data.length;
  }
  const out = new Uint8Array(end);
  const odv = new DataView(out.buffer);
  out.set(src.subarray(0, 4), 0); // scaler tag (OTTO)
  odv.setUint16(4, n);
  const pow2 = 1 << Math.floor(Math.log2(n));
  odv.setUint16(6, 16 * pow2);
  odv.setUint16(8, Math.log2(pow2));
  odv.setUint16(10, n * 16 - 16 * pow2);
  located.forEach((e, i) => {
    const rec = 12 + i * 16;
    for (let c = 0; c < 4; c++) out[rec + c] = e.tag.charCodeAt(c);
    odv.setUint32(rec + 4, tableChecksum(e.data, Math.ceil(e.data.length / 4) * 4));
    odv.setUint32(rec + 8, e.off);
    odv.setUint32(rec + 12, e.data.length);
    out.set(e.data, e.off);
  });
  // head.checkSumAdjustment over the finished file (spec-hygienic; parsers
  // ignore it, but the fixture should still be a well-formed sfnt).
  const head = located.find(e => e.tag === 'head');
  if (head) {
    odv.setUint32(head.off + 8, 0);
    const sum = tableChecksum(out, out.length);
    odv.setUint32(head.off + 8, (0xb1b0afba - sum) >>> 0);
  }
  return out.buffer;
}

/** Fixture face with COLR/CPAL colour layers and an outline-less emoji glyph. */
export function buildColorFont() {
  const glyphs = tessGlyphs();
  glyphs.push(new opentype.Glyph({ name: 'emoji', unicode: 0x1f600, advanceWidth: 500, path: path() }));
  const base = tessFont(glyphs).toArrayBuffer();
  const bytes = appendTables(base, [['COLR', buildColrTable()], ['CPAL', buildCpalTable()]]);
  return { bytes, byteLength: bytes.byteLength };
}

/**
 * COLR v1 fixture for foreground alpha: two base glyphs whose paints carry a
 * 0xFFFF (label colour) reference WITH a non-opaque alpha multiplier —
 *   gid2 ('A') -> PaintGlyph(PaintSolid fg, alpha 0.5,      shape 'O')
 *   gid3 ('V') -> PaintGlyph(PaintLinearGradient with one fg stop alpha 1.0,
 *                             shape 'O')
 * The v0 records are empty (numBaseGlyphRecords = 0); the paint graph sits
 * after an empty LayerList, with all offsets laid out by hand so the byte
 * layout stays inspectable:
 *   header 34 | layerList 4 | BaseGlyphList: count+2 records (16) |
 *   PaintGlyph(6) PaintSolid(5) PaintGlyph(6) PaintLinearGradient(16)
 *   ColorLine(9)
 */
function buildColrV1AlphaTable() {
  const be16 = v => [(v >> 8) & 255, v & 255];
  const be32 = v => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const off24 = v => [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  const HEADER = 34;
  const LAYER_LIST = HEADER;          // empty LayerList: uint32 0
  const BL = HEADER + 4;              // BaseGlyphList follows
  const paintSolidGid = 16, solid = 22, paintGradGid = 27, grad = 33, line = 49;
  const header = [
    ...be16(1), ...be16(0),          // version 1, numBaseGlyphRecords 0
    ...be32(0), ...be32(0), ...be16(0), // v0 base/layer offsets + count
    ...be32(BL), ...be32(LAYER_LIST),// baseGlyphList, layerList
    ...be32(0), ...be32(0), ...be32(0), // clipList, varIndexMap, itemVarStore
  ];
  const baseGlyphList = [
    ...be32(2),
    ...be16(2), ...be32(paintSolidGid), // 'A' -> solid paint
    ...be16(3), ...be32(paintGradGid),  // 'V' -> gradient paint
    // PaintGlyph -> PaintSolid(fg, alpha 0.5), shape glyph 5 ('O')
    0x0a, ...off24(solid - paintSolidGid), ...be16(5),
    0x02, 0xff, 0xff, ...be16(0x2000),
    // PaintGlyph -> PaintLinearGradient (p0..p2 = 0; one stop decides it)
    0x0a, ...off24(grad - paintGradGid), ...be16(5),
    0x04, ...off24(line - grad), ...new Array(12).fill(0),
    // ColorLine: PAD, 1 stop — offset 0, palette 0xFFFF (fg), alpha 1.0
    0x00, ...be16(1),
    ...be16(0), ...be16(0xffff), ...be16(0x4000),
  ];
  return Uint8Array.from([...header, ...be32(0), ...baseGlyphList]);
}

export function buildColorFontV1() {
  const glyphs = tessGlyphs();
  const base = tessFont(glyphs).toArrayBuffer();
  const bytes = appendTables(base, [['COLR', buildColrV1AlphaTable()], ['CPAL', buildCpalTable()]]);
  return { bytes, byteLength: bytes.byteLength };
}

// ---------------------------------------------------------------------------
// Independent reference implementations (deliberately not shared with the app):
// a dense-sampling curve flattener, a supersampled scanline rasteriser and a
// distance-field stroke. Anything the app gets wrong shows up as a difference
// against these.
// ---------------------------------------------------------------------------

/**
 * Flatten path commands by dense sampling rather than adaptive subdivision:
 * each curve is evaluated at fixed parameter steps until consecutive samples
 * are closer than `tolerance`. Returns the same flat-ring shape the app uses.
 */
export function flattenReference(commands, tolerance) {
  const tol = tolerance > 0 ? tolerance : 0.1;
  const contours = [];
  let current = null;
  let cx = 0, cy = 0;
  const push = (x, y) => {
    const n = current.length;
    if (n >= 2 && current[n - 2] === x && current[n - 1] === y) return;
    current.push(x, y);
  };
  const closeUp = () => {
    if (current && current.length >= 6) {
      if (current.length >= 8 && current[0] === current[current.length - 2] && current[1] === current[current.length - 1]) {
        current.splice(current.length - 2, 2);
      }
      contours.push(current);
    }
    current = null;
  };
  // Sample each curve on a parameter grid derived from its control-polygon
  // length: the chord sagitta of a smooth curve sampled every `2 * tolerance`
  // is ~tolerance^2 / (4r), far below the tolerance itself, so the reference is
  // materially denser than the app's adaptive flattening.
  const sample = (fn, polyLen) => {
    const steps = Math.min(512, Math.max(16, Math.ceil(polyLen / (2 * tol))));
    for (let i = 1; i <= steps; i++) {
      const p = fn(i / steps);
      push(p.x, p.y);
    }
  };
  for (const c of commands || []) {
    if (c.type === 'M') {
      closeUp();
      cx = c.x; cy = c.y;
      current = [cx, cy];
    } else if (c.type === 'L') {
      if (!current) continue;
      cx = c.x; cy = c.y;
      push(cx, cy);
    } else if (c.type === 'Q') {
      if (!current) continue;
      const x0 = cx, y0 = cy, x1 = c.x1, y1 = c.y1, x2 = c.x, y2 = c.y;
      sample(t => {
        const m = 1 - t;
        return { x: m * m * x0 + 2 * m * t * x1 + t * t * x2, y: m * m * y0 + 2 * m * t * y1 + t * t * y2 };
      }, Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1));
      cx = c.x; cy = c.y;
    } else if (c.type === 'C') {
      if (!current) continue;
      const x0 = cx, y0 = cy, x1 = c.x1, y1 = c.y1, x2 = c.x2, y2 = c.y2, x3 = c.x, y3 = c.y;
      sample(t => {
        const m = 1 - t;
        return {
          x: m * m * m * x0 + 3 * m * m * t * x1 + 3 * m * t * t * x2 + t * t * t * x3,
          y: m * m * m * y0 + 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t * y3,
        };
      }, Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2));
      cx = c.x; cy = c.y;
    } else if (c.type === 'Z') {
      closeUp();
      cx = 0; cy = 0;
    }
  }
  closeUp();
  return contours;
}

/** Place a string the way the app does: font advances + kerning, baseline y. */
export function placeReferenceContours(font, text, originX, baseline, fontPx) {
  const tolerance = fontPx * 0.01 < 0.05 ? 0.05 : (fontPx * 0.01 > 0.3 ? 0.3 : fontPx * 0.01);
  const contours = [];
  font.forEachGlyph(text, originX, baseline, fontPx, { kerning: true }, (glyph, gx, gy) => {
    const p = glyph.getPath(gx, gy, fontPx, undefined, font);
    for (const ring of flattenReference(p.commands, tolerance)) contours.push(ring);
  });
  return contours;
}

function ringBBox(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    if (points[i] < minX) minX = points[i];
    if (points[i] > maxX) maxX = points[i];
    if (points[i + 1] < minY) minY = points[i + 1];
    if (points[i + 1] > maxY) maxY = points[i + 1];
  }
  return [minX, minY, maxX, maxY];
}

function ringSegments(points) {
  // n segments of (x0, y0, x1, y1) for n points.
  const seg = new Float64Array(points.length * 2);
  const n = points.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    seg[i * 4] = points[i * 2];
    seg[i * 4 + 1] = points[i * 2 + 1];
    seg[i * 4 + 2] = points[j * 2];
    seg[i * 4 + 3] = points[j * 2 + 1];
  }
  return seg;
}

/** Non-zero winding test over a set of rings (the font fill rule). */
export function makeNonzeroTest(rings) {
  const boxes = rings.map(ringBBox);
  return (x, y) => {
    let winding = 0;
    for (let r = 0; r < rings.length; r++) {
      const box = boxes[r];
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      const pts = rings[r];
      const n = pts.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = pts[i * 2 + 1], yj = pts[j * 2 + 1];
        if ((yi > y) !== (yj > y)) {
          const xi = pts[i * 2], xj = pts[j * 2];
          const xint = xj + ((y - yj) * (xi - xj)) / ((yi - yj) || 1e-30);
          if (x < xint) winding += yj < yi ? 1 : -1;
        }
      }
    }
    return winding !== 0;
  };
}

/** Even-odd test (nesting parity) over a set of rings. */
export function makeEvenOddTest(rings) {
  const boxes = rings.map(ringBBox);
  return (x, y) => {
    let crossings = 0;
    for (let r = 0; r < rings.length; r++) {
      const box = boxes[r];
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      const pts = rings[r];
      const n = pts.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = pts[i * 2 + 1], yj = pts[j * 2 + 1];
        if ((yi > y) !== (yj > y)) {
          const xi = pts[i * 2], xj = pts[j * 2];
          const xint = xj + ((y - yj) * (xi - xj)) / ((yi - yj) || 1e-30);
          if (x < xint) crossings++;
        }
      }
    }
    return crossings % 2 === 1;
  };
}

/**
 * Supersampled reference coverage for a box:
 *   mode 'fill'   — non-zero winding of the rings
 *   mode 'stroke' — distance to the rings <= width/2 (round joins, both sides)
 * Pixels outside the rings' bounding box (+ stroke margin) stay zero, which is
 * both correct and what keeps an 8x8 supersample affordable in a unit test.
 */
export function referenceCoverage(rings, width, height, { supersample = 8, mode = 'fill', strokeWidth = 0 } = {}) {
  const cov = new Float32Array(width * height);
  if (!rings.length || width <= 0 || height <= 0) return cov;
  const margin = (mode === 'stroke' ? strokeWidth / 2 : 0) + 1;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const pts of rings) {
    const b = ringBBox(pts);
    if (b[0] < bx0) bx0 = b[0];
    if (b[1] < by0) by0 = b[1];
    if (b[2] > bx1) bx1 = b[2];
    if (b[3] > by1) by1 = b[3];
  }
  const x0 = Math.max(0, Math.floor(bx0 - margin));
  const y0 = Math.max(0, Math.floor(by0 - margin));
  const x1 = Math.min(width, Math.ceil(bx1 + margin));
  const y1 = Math.min(height, Math.ceil(by1 + margin));
  if (x1 <= x0 || y1 <= y0) return cov;

  const boxes = rings.map(ringBBox);
  const groups = mode === 'stroke' ? rings.map((pts, i) => ({ box: boxes[i], seg: ringSegments(pts) })) : null;
  const insideFill = makeNonzeroTest(rings);
  const half2 = (strokeWidth / 2) * (strokeWidth / 2);
  const step = 1 / supersample;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      let hits = 0;
      for (let sy = 0; sy < supersample; sy++) {
        const py = y + (sy + 0.5) * step;
        for (let sx = 0; sx < supersample; sx++) {
          const px = x + (sx + 0.5) * step;
          let inside;
          if (mode === 'stroke') {
            inside = false;
            for (const g of groups) {
              if (px < g.box[0] - margin || px > g.box[2] + margin || py < g.box[1] - margin || py > g.box[3] + margin) continue;
              const seg = g.seg;
              for (let i = 0; i < seg.length; i += 4) {
                const ax = seg[i], ay = seg[i + 1], dx = seg[i + 2] - ax, dy = seg[i + 3] - ay;
                const len2 = dx * dx + dy * dy;
                let t = len2 < 1e-12 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
                if (t < 0) t = 0; else if (t > 1) t = 1;
                const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
                if (ex * ex + ey * ey <= half2) { inside = true; break; }
              }
              if (inside) break;
            }
          } else {
            inside = insideFill(px, py);
          }
          if (inside) hits++;
        }
      }
      cov[y * width + x] = hits / (supersample * supersample);
    }
  }
  return cov;
}

export function coverageDiff(a, b) {
  let sum = 0, max = 0, big = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    sum += d;
    if (d > max) max = d;
    if (d > 0.5) big++;
  }
  return { mean: sum / a.length, max, big };
}

/**
 * Compose straight-alpha RGBA the way the app does: the outline layer sits
 * under the fill layer (Canvas stroke-then-fill). Colors are 0..255 RGBA.
 */
export function composeReference(fillCov, strokeCov, fill, stroke) {
  const n = fillCov.length;
  const out = new Uint8ClampedArray(n * 4);
  const fa = fill[3] / 255;
  const sa = stroke ? stroke[3] / 255 : 0;
  for (let i = 0; i < n; i++) {
    const cf = fillCov[i] * fa;
    const co = strokeCov ? strokeCov[i] * sa : 0;
    if (cf <= 0 && co <= 0) continue;
    const alpha = cf + co * (1 - cf);
    if (alpha <= 0) continue;
    const mix = co * (1 - cf);
    out[i * 4] = (fill[0] * cf + (stroke ? stroke[0] : 0) * mix) / alpha;
    out[i * 4 + 1] = (fill[1] * cf + (stroke ? stroke[1] : 0) * mix) / alpha;
    out[i * 4 + 2] = (fill[2] * cf + (stroke ? stroke[2] : 0) * mix) / alpha;
    out[i * 4 + 3] = alpha * 255;
  }
  return out;
}

/** Mean absolute RGBA difference in 0..255 units. */
export function rgbaDiff(a, b) {
  assertSameLength(a, b);
  let sum = 0, max = 0, big = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    sum += d;
    if (d > max) max = d;
    if (d > 64) big++;
  }
  return { mean: sum / a.length, max, big };
}

function assertSameLength(a, b) {
  if (a.length !== b.length) throw new Error(`pixel buffers differ: ${a.length} vs ${b.length}`);
}

/**
 * Count RGBA pixels whose error exceeds `threshold`, and how many of those sit
 * away from the reference's antialiased boundary. A non-zero `offEdge` count is
 * a structural mismatch (a missing counter, a shifted glyph), not antialiasing
 * noise from the two independent rasterisers disagreeing on one edge pixel.
 */
export function edgeBoundErrors(actual, expected, width, height, threshold = 64) {
  let total = 0, offEdge = 0;
  const partial = (x, y) => {
    const a = expected[(y * width + x) * 4 + 3];
    return a > 8 && a < 247;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const d = Math.max(Math.abs(actual[i] - expected[i]), Math.abs(actual[i + 1] - expected[i + 1]),
        Math.abs(actual[i + 2] - expected[i + 2]), Math.abs(actual[i + 3] - expected[i + 3]));
      if (d <= threshold) continue;
      total++;
      let onEdge = false;
      // +/-2: the tessellated outline may sit up to its flattening tolerance
      // (0.3px) off the reference, whose own boundary is quantised to the 1/8px
      // supersample grid, so genuine edge noise reaches two pixels out.
      for (let oy = -2; oy <= 2 && !onEdge; oy++) {
        for (let ox = -2; ox <= 2; ox++) {
          const nx = x + ox, ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (partial(nx, ny)) { onEdge = true; break; }
        }
      }
      if (!onEdge) offEdge++;
    }
  }
  return { total, offEdge };
}

/** Ink statistics for an RGBA buffer (alpha channel only). */
export function inkStats(data, width, height) {
  let ink = 0, minX = width, maxX = -1, minY = height, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        ink++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { ink, minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Layout of a tessellated label box, mirroring GlTextCache.make so a test can
 * recompute the exact box a reference rasterisation must match.
 */
export function labelBoxLayout(font, text, fontPx, outlineWidthPx = 0) {
  const textW = Math.ceil(Math.max(1, font.getAdvanceWidth(text, fontPx, { kerning: true })));
  const overhang = Math.ceil(fontPx * 0.35);
  const pad = Math.ceil(Math.max(2, overhang + outlineWidthPx * 1.5 + fontPx * 0.2));
  const w = Math.max(2, textW + pad * 2);
  const h = Math.max(2, Math.ceil(fontPx * 1.6 + pad * 2));
  const baseline = h / 2 + ((font.ascender + font.descender) / 2) * fontPx / font.unitsPerEm;
  return { textW, pad, w, h, baseline, originX: pad };
}
