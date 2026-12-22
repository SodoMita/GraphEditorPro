  // === Tessellated glyph rendering ==========================================
  // Converts parsed font outlines (opentype.js command lists) into real
  // triangle geometry and rasterises those triangles into pixels that the WebGL
  // text atlas uploads. Nothing here asks the browser to draw text or a path:
  // the 2D canvas is only ever a staging surface for pixels produced below
  // (putImageData), never the glyph rasteriser.
  //
  // Pipeline: commands -> adaptive curve flattening (tolerance tied to the
  // target raster size) -> nested rings -> earcut triangulation with counters /
  // holes, validated against the fill rule (area identity + centroid winding)
  // with a winding-rule trapezoid fill as the always-correct fallback ->
  // analytic per-pixel triangle coverage -> RGBA layer compositing (outline
  // under fill, matching Canvas stroke-then-fill).

  type GlyphFillRule = 'nonzero' | 'evenodd';
  type GlyphPathCommand = {
    type: string;
    x?: number; y?: number;
    x1?: number; y1?: number;
    x2?: number; y2?: number;
  };
  type GlyphRasterPixels = { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number };

  // Observability for the supported path vs. the explicit Canvas fallback.
  // `fallbackReason` names why the last fallback happened so the fallback stays
  // bounded and testable instead of silently swallowing unsupported faces.
  const glyphRasterStats = {
    tessellated: 0,
    canvasFallback: 0,
    geometryCacheHits: 0,
    geometryCacheBuilds: 0,
    contourVerticesInput: 0,
    contourVerticesOutput: 0,
    // Glyphs whose earcut output failed validation and were re-triangulated by
    // the winding-rule trapezoid fill instead (self-touching contours, bridge
    // artefacts). The pixels are correct either way; this only says which
    // triangulator produced them.
    scanlineFallback: 0,
    fallbackReason: '',
  };

  function glyphFallback(reason: string): null {
    glyphRasterStats.canvasFallback++;
    glyphRasterStats.fallbackReason = reason;
    return null;
  }

  // Flattening budget in *raster pixels*: a label rasterised at 13 px cannot
  // show sub-0.05 px chord error, while a 400 px label can, so the tolerance
  // scales with the target size and stays strictly sub-pixel.
  function glyphFlattenTolerance(fontPx: number): number {
    const t = fontPx * 0.012;
    return t < 0.05 ? 0.05 : (t > 0.35 ? 0.35 : t);
  }

  // Distance from a point to a segment. Used as the curve flatness bound: a
  // Bezier lies inside the convex hull of its control points, and distance to a
  // convex set is convex, so the hull's farthest vertex bounds every point of
  // the curve. Replacing the curve by its chord is then within `tolerance`.
  function glyphPointSegmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-12) return Math.sqrt((px - ax) * (px - ax) + (py - ay) * (py - ay));
    let t = ((px - ax) * dx + (py - ay) * dy) / len2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const cx = ax + t * dx, cy = ay + t * dy;
    return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
  }

  /**
   * Flatten glyph commands into closed polylines at the full, subpixel error
   * tolerance. As points are emitted, an online tail check removes only
   * collinear or floating-point-noise vertices—without allocating a dense
   * contour and then decimating it before triangulation.
   */
  function flattenGlyphContours(commands: readonly GlyphPathCommand[] | null | undefined, tolerance: number): number[][] {
    const tol = tolerance > 0 && Number.isFinite(tolerance) ? tolerance : 0.1;
    const flattenTolerance = tol;
    const simplifyErrorBudget = 0;
    const contours: number[][] = [];
    let current: number[] | null = null;
    let currentRawVertices = 0;
    let simplifyErrorUsed = 0;
    let cx = 0, cy = 0;      // current point
    let sx = 0, sy = 0;      // subpath start (returned to by 'Z')
    let budget = 24000;      // curve subdivisions; bounds pathological outlines

    const emit = (x: number, y: number) => {
      if (!current) return;
      let n = current.length;
      if (n >= 2 && current[n - 2] === x && current[n - 1] === y) return;
      currentRawVertices++;
      // Reduce a nearly straight tail immediately, before the next flattened
      // point is appended. Each accepted removal spends its local chord error
      // from one per-contour budget; summing these bounds prevents repeated
      // removals from accumulating beyond half the caller's pixel tolerance.
      while (n >= 4) {
        const ax = current[n - 4], ay = current[n - 3];
        const bx = current[n - 2], by = current[n - 1];
        const direction = (bx - ax) * (x - bx) + (by - ay) * (y - by);
        if (!(direction > 0)) break;
        const error = glyphPointSegmentDistance(bx, by, ax, ay, x, y);
        if (simplifyErrorUsed + error > simplifyErrorBudget + 1e-9) break;
        current.splice(n - 2, 2);
        simplifyErrorUsed += error;
        n -= 2;
      }
      current.push(x, y);
    };
    const finish = () => {
      if (current) {
        // Drop the duplicated closing point (a ring that ends where it began
        // would otherwise leave the first vertex with a zero-length incoming
        // edge, which skips its round join and opens a gap in the outline).
        if (current.length >= 8 && current[0] === current[current.length - 2] && current[1] === current[current.length - 1]) {
          current.splice(current.length - 2, 2);
          currentRawVertices = Math.max(0, currentRawVertices - 1);
        }
        glyphRasterStats.contourVerticesInput += currentRawVertices;
        glyphRasterStats.contourVerticesOutput += current.length >> 1;
        if (current.length >= 6) contours.push(current);
      }
      current = null;
      currentRawVertices = 0;
      simplifyErrorUsed = 0;
    };
    const flattenQuad = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, depth: number): void => {
      if (budget <= 0 || depth >= 16 || glyphPointSegmentDistance(x1, y1, x0, y0, x2, y2) <= flattenTolerance) {
        emit(x2, y2);
        return;
      }
      const ax = (x0 + x1) * 0.5, ay = (y0 + y1) * 0.5;
      const bx = (x1 + x2) * 0.5, by = (y1 + y2) * 0.5;
      const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
      budget--;
      flattenQuad(x0, y0, ax, ay, mx, my, depth + 1);
      flattenQuad(mx, my, bx, by, x2, y2, depth + 1);
    };
    const flattenCubic = (
      x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, depth: number,
    ): void => {
      const d1 = glyphPointSegmentDistance(x1, y1, x0, y0, x3, y3);
      const d2 = glyphPointSegmentDistance(x2, y2, x0, y0, x3, y3);
      if (budget <= 0 || depth >= 16 || (d1 <= flattenTolerance && d2 <= flattenTolerance)) {
        emit(x3, y3);
        return;
      }
      const ax = (x0 + x1) * 0.5, ay = (y0 + y1) * 0.5;
      const bx = (x1 + x2) * 0.5, by = (y1 + y2) * 0.5;
      const cx2 = (x2 + x3) * 0.5, cy2 = (y2 + y3) * 0.5;
      const dx = (ax + bx) * 0.5, dy = (ay + by) * 0.5;
      const ex = (bx + cx2) * 0.5, ey = (by + cy2) * 0.5;
      const mx = (dx + ex) * 0.5, my = (dy + ey) * 0.5;
      budget--;
      flattenCubic(x0, y0, ax, ay, dx, dy, mx, my, depth + 1);
      flattenCubic(mx, my, ex, ey, cx2, cy2, x3, y3, depth + 1);
    };

    for (const command of commands || []) {
      const type = command.type;
      if (type === 'M') {
        finish();
        cx = Number(command.x) || 0;
        cy = Number(command.y) || 0;
        sx = cx; sy = cy;
        current = [cx, cy];
        currentRawVertices = 1;
        simplifyErrorUsed = 0;
      } else if (type === 'L') {
        if (!current) continue;
        cx = Number(command.x) || 0;
        cy = Number(command.y) || 0;
        emit(cx, cy);
      } else if (type === 'Q') {
        if (!current) continue;
        flattenQuad(cx, cy, Number(command.x1) || 0, Number(command.y1) || 0, Number(command.x) || 0, Number(command.y) || 0, 0);
        cx = Number(command.x) || 0;
        cy = Number(command.y) || 0;
      } else if (type === 'C') {
        if (!current) continue;
        flattenCubic(
          cx, cy,
          Number(command.x1) || 0, Number(command.y1) || 0,
          Number(command.x2) || 0, Number(command.y2) || 0,
          Number(command.x) || 0, Number(command.y) || 0,
          0,
        );
        cx = Number(command.x) || 0;
        cy = Number(command.y) || 0;
      } else if (type === 'Z') {
        if (current) emit(sx, sy); // close through the same online simplifier
        finish();
        cx = sx; cy = sy;
      }
    }
    finish();
    return contours;
  }

  function glyphRingSignedArea(points: number[]): number {
    let area = 0;
    const n = points.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = points[i * 2], yi = points[i * 2 + 1];
      const xj = points[j * 2], yj = points[j * 2 + 1];
      area += xj * yi - xi * yj;
    }
    return area * 0.5;
  }

  function glyphRingContains(points: number[], x: number, y: number): boolean {
    let inside = false;
    const n = points.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = points[i * 2], yi = points[i * 2 + 1];
      const xj = points[j * 2], yj = points[j * 2 + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-30) + xi) inside = !inside;
    }
    return inside;
  }

  // Which fill rule applies. TrueType and CFF outlines are non-zero winding by
  // specification (outer contours one way, counters the other), which is also
  // what Canvas's default fill() uses; a face or glyph that explicitly declares
  // another rule (SVG-in-OT outlines) wins when present.
  function glyphFillRuleFor(font: any, glyph: any): GlyphFillRule {
    const declared = (glyph && glyph.fillRule) || (font && font.fillRule);
    return declared === 'evenodd' ? 'evenodd' : 'nonzero';
  }

  /**
   * Winding of a point against the flattened ring set: cast a ray to +x and
   * sum the crossing directions (evenodd returns the crossing parity as 0/1).
   * Zero means both fill rules leave the point empty. This is the ground truth
   * the triangulated output is verified against — a triangle whose centroid
   * lands on winding zero is filling a region the glyph does not have (the
   * classic hole-spanning ear), and a self-touching contour's spanning ear
   * keeps the total area while putting it in the wrong place, so area alone
   * cannot catch it.
   */
  function glyphWindingAt(rings: readonly number[][], fillRule: GlyphFillRule, x: number, y: number): number {
    let w = 0;
    for (const ring of rings) {
      const n = ring.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ay = ring[j * 2 + 1], by = ring[i * 2 + 1];
        if ((ay <= y) === (by <= y)) continue;
        const ax = ring[j * 2], bx = ring[i * 2];
        const xi = ax + ((y - ay) * (bx - ax)) / (by - ay);
        if (xi > x) w += by > ay ? 1 : -1;
      }
    }
    return fillRule === 'evenodd' ? (((w % 2) + 2) % 2) : w;
  }

  /**
   * Last-resort triangulator: an x-monotone trapezoid decomposition of the
   * whole ring set under the fill rule, two triangles per span. Sort the
   * vertex y values, walk the bands, sort each band's edge crossings and emit
   * the spans where the accumulated winding (nonzero) or crossing parity
   * (evenodd) says there is ink. No bridging, no ear finding: every band
   * boundary is a vertex y, so no vertex lies strictly inside a band, each
   * bounding edge spans the band exactly, and the trapezoid sides are the real
   * flattened outline. Adjacent spans and bands share their edges, so the
   * decomposition is exact — it cannot fail on any input, which is the point:
   * a glyph that defeats the ear clipper still gets correct geometry instead
   * of a hole-spanning ear.
   */
  function tessellateGlyphTraps(rings: readonly number[][], fillRule: GlyphFillRule): Float32Array {
    const eax: number[] = [], eay: number[] = [], ebx: number[] = [], eby: number[] = [], edir: number[] = [];
    const ys: number[] = [];
    for (const ring of rings) {
      const n = ring.length / 2;
      for (let i = 0; i < n; i++) {
        const ax = ring[i * 2], ay = ring[i * 2 + 1];
        const bx = ring[((i + 1) % n) * 2], by = ring[((i + 1) % n) * 2 + 1];
        ys.push(ay);
        if (Math.abs(by - ay) < 1e-12) continue; // horizontal: never a crossing
        eax.push(ax); eay.push(ay); ebx.push(bx); eby.push(by); edir.push(by > ay ? 1 : -1);
      }
    }
    if (!eax.length) return new Float32Array(0);
    // Band boundaries must include every place two edges cross: inside a band
    // that contains an intersection the two edges of a span swap places, the
    // trapezoid turns inside out and covers ink the winding rule leaves empty.
    // Flattened rings really do cross — a chord across a concave stretch of a
    // flattened outer can cut inside a flattened counter by a fraction of the
    // tolerance — so this is not hypothetical.
    for (let i = 0; i < eax.length; i++) {
      const ax0 = Math.min(eax[i], ebx[i]), ax1 = Math.max(eax[i], ebx[i]);
      const ay0 = Math.min(eay[i], eby[i]), ay1 = Math.max(eay[i], eby[i]);
      const rx = ebx[i] - eax[i], ry = eby[i] - eay[i];
      for (let j = i + 1; j < eax.length; j++) {
        if (Math.min(eax[j], ebx[j]) > ax1 || Math.max(eax[j], ebx[j]) < ax0) continue;
        if (Math.min(eay[j], eby[j]) > ay1 || Math.max(eay[j], eby[j]) < ay0) continue;
        const sx = ebx[j] - eax[j], sy = eby[j] - eay[j];
        const den = rx * sy - ry * sx;
        if (Math.abs(den) < 1e-12) continue; // parallel or collinear
        const t = ((eax[j] - eax[i]) * sy - (eay[j] - eay[i]) * sx) / den;
        const u = ((eax[j] - eax[i]) * ry - (eay[j] - eay[i]) * rx) / den;
        // Strictly inside both segments; shared endpoints are already vertices.
        if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
        ys.push(eay[i] + t * ry);
      }
    }
    ys.sort((a, b) => a - b);
    const bands: number[] = [];
    for (const y of ys) if (!bands.length || y - bands[bands.length - 1] > 1e-6) bands.push(y);
    const xAt = (e: number, y: number) => {
      const dy = eby[e] - eay[e];
      if (Math.abs(dy) < 1e-12) return eax[e];
      return eax[e] + ((y - eay[e]) * (ebx[e] - eax[e])) / dy;
    };
    const crossings: { x: number; dir: number; e: number }[] = [];
    const out: number[] = [];
    for (let b = 0; b + 1 < bands.length; b++) {
      const y0 = bands[b], y1 = bands[b + 1];
      if (y1 - y0 < 1e-6) continue;
      const ym = 0.5 * (y0 + y1);
      crossings.length = 0;
      for (let e = 0; e < eax.length; e++) {
        const lo = eay[e] < eby[e] ? eay[e] : eby[e];
        const hi = eay[e] < eby[e] ? eby[e] : eay[e];
        if (ym <= lo || ym >= hi) continue;
        crossings.push({ x: xAt(e, ym), dir: edir[e], e });
      }
      if (crossings.length < 2) continue;
      crossings.sort((a, b2) => a.x - b2.x);
      let w = 0, start = -1;
      for (let i = 0; i < crossings.length; i++) {
        if (w === 0) start = i;
        if (fillRule === 'evenodd') w ^= 1; else w += crossings[i].dir;
        if (w !== 0 || start < 0) continue;
        const el = crossings[start].e, er = crossings[i].e;
        const blx = xAt(el, y0), brx = xAt(er, y0), trx = xAt(er, y1), tlx = xAt(el, y1);
        // Each half of the trapezoid degenerates to a point where its own
        // boundary meets (the bowl of a B sits on a vertex); emit only the
        // halves that have area so no zero-area triangle carries a centroid
        // nobody can interpret.
        if (Math.abs(brx - blx) > 1e-9) out.push(blx, y0, brx, y0, trx, y1);
        if (Math.abs(trx - tlx) > 1e-9) out.push(blx, y0, trx, y1, tlx, y1);
        start = -1;
      }
    }
    return Float32Array.from(out);
  }

  /**
   * Triangulate flattened rings into a triangle soup (6 floats per triangle).
   *
   * Rings are nested by containment: a ring's region is filled when its winding
   * sum is non-zero (nonzero rule) or its depth is even (evenodd rule). Each
   * filled ring is emitted as a component together with its *direct* unfilled
   * children as earcut holes, so counters in `O`, `B`, `P`, `e` become holes
   * rather than filled disks, and an island inside a counter is a component of
   * its own. Assumes properly nested rings, which is what font outlines are.
   *
   * earcut's hole bridging is heuristic, so its output is validated before it
   * is trusted: every component's triangles must sum to the component's area
   * (outer minus its holes) and every triangle centroid must sit where the
   * fill rule says there is ink. A failure re-triangulates the whole glyph
   * with tessellateGlyphTraps, which is winding-rule correct by construction.
   */
  function tessellateGlyphContours(contours: readonly number[][], fillRule: GlyphFillRule): Float32Array {
    const rings: number[][] = [];
    for (const contour of contours) {
      if (contour && contour.length >= 6 && Math.abs(glyphRingSignedArea(contour)) > 1e-9) rings.push(contour);
    }
    const count = rings.length;
    if (!count) return new Float32Array(0);
    const areas = rings.map(ring => glyphRingSignedArea(ring));
    const magnitudes = areas.map(area => Math.abs(area));
    const parent = new Int32Array(count).fill(-1);
    const order = rings.map((_, i) => i).sort((a, b) => magnitudes[b] - magnitudes[a]);
    for (let oi = 0; oi < count; oi++) {
      const i = order[oi];
      // First (innermost) already-ordered ring that contains ring i is its
      // parent; ordered by descending area, so scanning backwards stops at the
      // smallest container.
      for (let oj = oi - 1; oj >= 0; oj--) {
        const j = order[oj];
        if (glyphRingContains(rings[j], rings[i][0], rings[i][1])) { parent[i] = j; break; }
      }
    }
    const depth = new Int32Array(count);
    const winding = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      let level = 0, sum = Math.sign(areas[i]), cur = parent[i], guard = 0;
      while (cur >= 0 && guard++ < count) { level++; sum += Math.sign(areas[cur]); cur = parent[cur]; }
      depth[i] = level;
      winding[i] = sum;
    }
    const filled = (i: number) => (fillRule === 'evenodd' ? depth[i] % 2 === 0 : winding[i] !== 0);

    const triangles: number[] = [];
    let valid = true;
    for (let i = 0; i < count && valid; i++) {
      if (!filled(i)) continue;
      // A filled ring whose parent is filled already sits inside the parent's
      // component (it is not one of its holes), so triangulating it again would
      // cover the same pixels twice; only islands inside holes need their own
      // component.
      if (parent[i] >= 0 && filled(parent[i])) continue;
      let flat: number[] = rings[i].slice();
      const holes: number[] = [];
      for (let j = 0; j < count; j++) {
        if (parent[j] !== i || filled(j)) continue;
        holes.push(flat.length / 2);
        flat = flat.concat(rings[j]);
      }
      let indices: number[] = [];
      try {
        indices = GepOpenTypeModule.earcut(flat, holes, 2) || [];
      } catch {
        indices = [];
      }
      // Area identity: a correct triangulation of (component outer minus its
      // holes) sums to exactly that area, so a bridge that clips a counter or
      // double-covers a region shows up here. A self-touching contour instead
      // keeps the total area while relocating it, which is what the centroid
      // check below is for.
      let expected = magnitudes[i];
      for (let j = 0; j < count; j++) if (parent[j] === i && !filled(j)) expected -= magnitudes[j];
      let actual = 0;
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const p = indices[t] * 2, q = indices[t + 1] * 2, r = indices[t + 2] * 2;
        actual += Math.abs((flat[q] - flat[p]) * (flat[r + 1] - flat[p + 1]) - (flat[r] - flat[p]) * (flat[q + 1] - flat[p + 1])) * 0.5;
        triangles.push(flat[p], flat[p + 1], flat[q], flat[q + 1], flat[r], flat[r + 1]);
      }
      if (!indices.length) { valid = false; break; }
      if (expected > 1e-9 && Math.abs(actual - expected) > 1e-4 * expected) { valid = false; break; }
    }
    if (valid) {
      for (let t = 0; t + 5 < triangles.length; t += 6) {
        const cx = (triangles[t] + triangles[t + 2] + triangles[t + 4]) / 3;
        const cy = (triangles[t + 1] + triangles[t + 3] + triangles[t + 5]) / 3;
        if (glyphWindingAt(rings, fillRule, cx, cy) === 0) { valid = false; break; }
      }
    }
    if (!valid) {
      glyphRasterStats.scanlineFallback++;
      return tessellateGlyphTraps(rings, fillRule);
    }
    return Float32Array.from(triangles);
  }

  /**
   * Stroke geometry for the outline text mode: a centred band of width `width`
   * around every flattened contour, built from per-edge quads plus round join
   * fans on the exterior side of each vertex (Canvas lineJoin:'round'). The
   * pieces meet only along shared edges, so summed coverage below is exact.
   */
  function tessellateGlyphStroke(contours: readonly number[][], width: number, tolerance: number): Float32Array {
    if (!(width > 0) || !Number.isFinite(width)) return new Float32Array(0);
    const half = width * 0.5;
    const tol = tolerance > 0 && Number.isFinite(tolerance) ? tolerance : 0.1;
    const out: number[] = [];
    const push = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
      out.push(ax, ay, bx, by, cx, cy);
    };
    for (const points of contours) {
      const n = points.length / 2;
      if (n < 2) continue;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const x0 = points[i * 2], y0 = points[i * 2 + 1];
        const x1 = points[j * 2], y1 = points[j * 2 + 1];
        const dx = x1 - x0, dy = y1 - y0;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len < 1e-9) continue;
        const nx = (-dy / len) * half, ny = (dx / len) * half;
        const ax = x0 - nx, ay = y0 - ny;
        const bx = x0 + nx, by = y0 + ny;
        const cx = x1 + nx, cy = y1 + ny;
        const ex = x1 - nx, ey = y1 - ny;
        push(ax, ay, bx, by, cx, cy);
        push(ax, ay, cx, cy, ex, ey);
      }
      for (let i = 0; i < n; i++) {
        const p = (i - 1 + n) % n, q = (i + 1) % n;
        const d0x = points[i * 2] - points[p * 2], d0y = points[i * 2 + 1] - points[p * 2 + 1];
        const d1x = points[q * 2] - points[i * 2], d1y = points[q * 2 + 1] - points[i * 2 + 1];
        if (d0x * d0x + d0y * d0y < 1e-18 || d1x * d1x + d1y * d1y < 1e-18) continue;
        const theta = Math.atan2(d0x * d1y - d0y * d1x, d0x * d1x + d0y * d1y);
        if (Math.abs(theta) < 1e-4) continue;
        // Exterior of the turn: the side the stroke has to wrap around. Sweep
        // from the matching normal of the incoming edge by the signed turn
        // angle, which also covers the half-disc a 180 degree reversal needs.
        const start = theta >= 0 ? Math.atan2(-d0x, d0y) : Math.atan2(d0x, -d0y);
        let maxStep = Math.PI;
        if (half > tol) {
          const c = 1 - tol / half;
          const step = 2 * Math.acos(c < -1 ? -1 : (c > 1 ? 1 : c));
          if (step > 1e-6 && Number.isFinite(step)) maxStep = step;
        }
        const steps = Math.max(1, Math.min(48, Math.ceil(Math.abs(theta) / maxStep)));
        const cx = points[i * 2], cy = points[i * 2 + 1];
        let px = cx + Math.cos(start) * half;
        let py = cy + Math.sin(start) * half;
        for (let s = 1; s <= steps; s++) {
          const angle = start + theta * (s / steps);
          const nx = cx + Math.cos(angle) * half;
          const ny = cy + Math.sin(angle) * half;
          push(cx, cy, px, py, nx, ny);
          px = nx; py = ny;
        }
      }
    }
    return Float32Array.from(out);
  }

  // Scratch for the analytic triangle/pixel clip (single threaded, never
  // re-entered: rasterizeGlyphTriangles does not call back into itself).
  const glyphClipA = new Float64Array(32);
  const glyphClipB = new Float64Array(32);
  // The current triangle's three edge halfplanes in general form: plane k is
  // inside where glyphPlaneK[3k] * x + glyphPlaneK[3k+1] * y +
  // glyphPlaneK[3k+2] >= 0 (the orientation sign folded in). rasterizeGlyphTriangles
  // sets them once per triangle; glyphPixelClip reads them.
  const glyphPlaneK = new Float64Array(9);
  // The four corner distances of the pixel square for the single-cut fast
  // path in glyphPixelClip (module scratch, same threading rules).
  const glyphCornerD = new Float64Array(4);

  /**
   * Exact area of the intersection between the unit pixel square
   * [px, px+1] x [py, py+1] and the current triangle, for the pixels the fast
   * tests in rasterizeGlyphTriangles could not decide. `cutMask` has bit k set
   * when edge halfplane k (the ones in glyphPlaneK) cuts the square: planes
   * that contain it whole contribute nothing and are skipped, a plane that
   * excludes it never reaches here.
   *
   * When a single edge cuts — the common case for the thin trap triangles that
   * outline glyphs are made of — the intersection is the unit square minus a
   * corner cap bounded by that one line, and the cap is a triangle or a quad
   * whose area follows algebraically from the four corner distances (the
   * affine values f1/f2/f3 the caller already evaluated): no polygon is built
   * at all. Otherwise a Sutherland–Hodgman clip of the square against the
   * cutting planes runs, starting from the four pixel corners, whose distances
   * cost one addition each; only vertices the clip itself creates need the
   * general form in glyphPlaneK. Summing these areas over interior-disjoint
   * triangles yields analytic antialiasing with no sampling grid and no
   * dependency on a GPU or a canvas.
   */
  function glyphPixelClip(f1: number, f2: number, f3: number, px: number, py: number, cutMask: number): number {
    if (cutMask === 1 || cutMask === 2 || cutMask === 4) {
      const plane = cutMask === 1 ? 0 : cutMask === 2 ? 1 : 2;
      const kx = glyphPlaneK[plane * 3];
      const ky = glyphPlaneK[plane * 3 + 1];
      const f = plane === 0 ? f1 : plane === 1 ? f2 : f3;
      // Corner distances of the pixel square, in cyclic order.
      const cd = glyphCornerD;
      cd[0] = f;
      cd[1] = f + kx;
      cd[2] = f + kx + ky;
      cd[3] = f + ky;
      const o0 = cd[0] < 0, o1 = cd[1] < 0, o2 = cd[2] < 0, o3 = cd[3] < 0;
      const nOut = (o0 ? 1 : 0) + (o1 ? 1 : 0) + (o2 ? 1 : 0) + (o3 ? 1 : 0);
      if (nOut === 1 || nOut === 3) {
        // A lone corner on one side of the line: the triangle between it and
        // the two crossing points has legs along two perpendicular unit edges,
        // so its area is half d^2 / ((dU - d)(dW - d)) over the neighbours.
        const v = nOut === 1
          ? (o0 ? 0 : o1 ? 1 : o2 ? 2 : 3)
          : (o0 ? (o1 ? (o2 ? 3 : 2) : 1) : 0);
        const dv = cd[v];
        const du = cd[(v + 3) & 3];
        const dw = cd[(v + 1) & 3];
        const tri = 0.5 * dv * dv / ((du - dv) * (dw - dv));
        const cov = nOut === 1 ? 1 - tri : tri;
        return cov < 0 ? 0 : cov > 1 ? 1 : cov;
      }
      if (nOut === 2) {
        // Two adjacent corners outside (a line always isolates a contiguous
        // run): the cap is the quad V1, V2, P2, P1 — in unit-edge parameters
        // t1 (from the inside neighbour to V1) and t2 (from V2 to its inside
        // neighbour) its area is (t2 + 1 - t1) / 2.
        for (let i = 0; i < 4; i++) {
          const oi = i === 0 ? o0 : i === 1 ? o1 : i === 2 ? o2 : o3;
          const nj = (i + 1) & 3;
          const oj = nj === 0 ? o0 : nj === 1 ? o1 : nj === 2 ? o2 : o3;
          if (oi && oj) {
            const dV1 = cd[i], dV2 = cd[nj];
            const dU1 = cd[(i + 3) & 3], dU2 = cd[(i + 2) & 3];
            const t1 = dU1 / (dU1 - dV1);
            const t2 = dV2 / (dV2 - dU2);
            const cov = 1 - 0.5 * (t2 + 1 - t1);
            return cov < 0 ? 0 : cov > 1 ? 1 : cov;
          }
        }
      } else if (nOut === 0) {
        return 1;
      } else if (nOut === 4) {
        return 0;
      }
      // Fall through to the generic clip for patterns no straight line can
      // produce; it answers correctly regardless.
    }
    let src = glyphClipA, dst = glyphClipB;
    src[0] = px; src[1] = py;
    src[2] = px + 1; src[3] = py;
    src[4] = px + 1; src[5] = py + 1;
    src[6] = px; src[7] = py + 1;
    let count = 4;
    let firstWalk = true;
    for (let plane = 0; plane < 3; plane++) {
      if ((cutMask & (1 << plane)) === 0) continue;
      const kx = glyphPlaneK[plane * 3];
      const ky = glyphPlaneK[plane * 3 + 1];
      const k0 = glyphPlaneK[plane * 3 + 2];
      const f = plane === 0 ? f1 : plane === 1 ? f2 : f3;
      // The first walked plane always sees the untouched pixel square, so its
      // corner distances are the affine offsets; later planes see the clipped
      // polygon and evaluate the general form.
      const fromSquare = firstWalk;
      firstWalk = false;
      let written = 0;
      let ix = src[0], iy = src[1];
      let id = fromSquare ? f : kx * ix + ky * iy + k0;
      for (let i = 0; i < count; i++) {
        const j = i + 1 === count ? 0 : i + 1;
        const jx = src[j * 2], jy = src[j * 2 + 1];
        const jd = fromSquare
          ? f + (j === 1 ? kx : j === 2 ? kx + ky : j === 3 ? ky : 0)
          : kx * jx + ky * jy + k0;
        const inPrev = id >= 0, inCur = jd >= 0;
        if (inPrev) { dst[written++] = ix; dst[written++] = iy; }
        if (inPrev !== inCur) {
          const t = id / (id - jd);
          dst[written++] = ix + (jx - ix) * t;
          dst[written++] = iy + (jy - iy) * t;
        }
        ix = jx; iy = jy; id = jd;
      }
      if (written < 6) return 0; // clipped away entirely
      count = written >> 1;
      const swap = src; src = dst; dst = swap;
    }
    let area = 0;
    for (let i = 0, j = count - 1; i < count; j = i++) {
      area += src[j * 2] * src[i * 2 + 1] - src[i * 2] * src[j * 2 + 1];
    }
    area = Math.abs(area) * 0.5;
    if (area > 1) area = 1;
    return area;
  }

  /**
   * Rasterise a triangle soup into a coverage buffer of `width * height`
   * values in [0, 1]. Contributions are summed and clamped: triangulated fill
   * regions are interior-disjoint, and stroke pieces only meet along shared
   * edges, so the sum is the exact covered area per pixel.
   *
   * Most pixels in a triangle's bounding box are decided without clipping:
   * the pixel square is convex, so if all four of its corners lie inside all
   * three edge halfplanes the square is inside the triangle (coverage 1), and
   * if all four corners lie outside any single edge halfplane the square is
   * disjoint from the triangle (coverage 0). The edge functions are affine in
   * (x, y), so each corner costs a couple of additions and the row step is one
   * subtraction per edge. Only pixels an edge actually cuts fall through to
   * the exact clip, which reuses those same distances. Both fast paths return
   * exactly what the clip returns (the unit square's shoelace area is exactly
   * 1), so output is unchanged.
   */
  function rasterizeGlyphTriangles(triangles: ArrayLike<number>, width: number, height: number): Float32Array {
    const w = Math.max(0, Math.floor(width));
    const h = Math.max(0, Math.floor(height));
    const coverage = new Float32Array(w * h);
    if (!w || !h) return coverage;
    const n = triangles.length;
    // Bounding box of every triangle actually visited: the final clamp only
    // has to walk the pixels that could have received a contribution.
    let clampMinX = w, clampMaxX = -1, clampMinY = h, clampMaxY = -1;
    for (let t = 0; t + 5 < n; t += 6) {
      const ax = triangles[t], ay = triangles[t + 1];
      const bx = triangles[t + 2], by = triangles[t + 3];
      const cx = triangles[t + 4], cy = triangles[t + 5];
      if (!(ax === ax && bx === bx && cx === cx && ay === ay && by === by && cy === cy)) continue;
      const e1x = bx - ax, e1y = by - ay;
      const e2x = cx - bx, e2y = cy - by;
      const e3x = ax - cx, e3y = ay - cy;
      const orient = e1x * (cy - ay) - e1y * (cx - ax);
      if (orient === 0) continue; // zero area contributes nothing
      // Edge function F(x, y) = ex * (y - Py) - ey * (x - Px) for the edge
      // starting at P; a point is inside iff sign(F) matches sign(orient).
      // Fold the sign in once so the corner tests are plain comparisons.
      const s = orient > 0 ? 1 : -1;
      const s1x = s * e1x, s1y = s * e1y, s1xy = s1x - s1y;
      const s2x = s * e2x, s2y = s * e2y, s2xy = s2x - s2y;
      const s3x = s * e3x, s3y = s * e3y, s3xy = s3x - s3y;
      // Same three halfplanes in general form for glyphPixelClip's crossings:
      // d(x, y) = kx * x + ky * y + k0, with kx = -ey, ky = ex.
      glyphPlaneK[0] = -s1y; glyphPlaneK[1] = s1x; glyphPlaneK[2] = s1y * ax - s1x * ay;
      glyphPlaneK[3] = -s2y; glyphPlaneK[4] = s2x; glyphPlaneK[5] = s2y * bx - s2x * by;
      glyphPlaneK[6] = -s3y; glyphPlaneK[7] = s3x; glyphPlaneK[8] = s3y * cx - s3x * cy;
      let minX = ax < bx ? ax : bx; if (cx < minX) minX = cx;
      let maxX = ax > bx ? ax : bx; if (cx > maxX) maxX = cx;
      let minY = ay < by ? ay : by; if (cy < minY) minY = cy;
      let maxY = ay > by ? ay : by; if (cy > maxY) maxY = cy;
      if (maxX < 0 || maxY < 0 || minX >= w || minY >= h) continue;
      const x0 = Math.max(0, Math.floor(minX));
      const y0 = Math.max(0, Math.floor(minY));
      const x1 = Math.min(w, Math.ceil(maxX));
      const y1 = Math.min(h, Math.ceil(maxY));
      if (x0 < clampMinX) clampMinX = x0;
      if (x1 - 1 > clampMaxX) clampMaxX = x1 - 1;
      if (y0 < clampMinY) clampMinY = y0;
      if (y1 - 1 > clampMaxY) clampMaxY = y1 - 1;
      // Per-edge inverse slope for the row x-span below. A horizontal edge
      // constrains y rather than x and yields NaN, which the comparisons
      // below ignore; at least two edges are non-horizontal (orient != 0), so
      // the band is always finite.
      const ix1 = e1y !== 0 ? e1x / e1y : NaN;
      const ix2 = e2y !== 0 ? e2x / e2y : NaN;
      const ix3 = e3y !== 0 ? e3x / e3y : NaN;
      for (let py = y0; py < y1; py++) {
        const row = py * w;
        // The triangle's cross-section over the row band [py, py + 1] lies
        // between its edge lines evaluated at the band's two ends, so a pixel
        // square outside [bandMin, bandMax] cannot overlap the triangle at
        // all. Fat triangles iterate their whole bounding box as before;
        // thin slivers — the trap fans that dominate outline glyphs — visit
        // only the few pixels they actually touch.
        let bandMin = Infinity, bandMax = -Infinity;
        let xa = ax + (py - ay) * ix1, xb = ax + (py + 1 - ay) * ix1;
        if (xa < bandMin) bandMin = xa; if (xa > bandMax) bandMax = xa;
        if (xb < bandMin) bandMin = xb; if (xb > bandMax) bandMax = xb;
        xa = bx + (py - by) * ix2; xb = bx + (py + 1 - by) * ix2;
        if (xa < bandMin) bandMin = xa; if (xa > bandMax) bandMax = xa;
        if (xb < bandMin) bandMin = xb; if (xb > bandMax) bandMax = xb;
        xa = cx + (py - cy) * ix3; xb = cx + (py + 1 - cy) * ix3;
        if (xa < bandMin) bandMin = xa; if (xa > bandMax) bandMax = xa;
        if (xb < bandMin) bandMin = xb; if (xb > bandMax) bandMax = xb;
        // A square [px, px+1] overlapping the band needs px >= floor(bandMin)
        // and px < ceil(bandMax); anything else has exactly zero area.
        let pxStart = Math.floor(bandMin); if (pxStart < x0) pxStart = x0;
        let pxEnd = Math.ceil(bandMax); if (pxEnd > x1) pxEnd = x1;
        if (pxStart >= pxEnd) continue;
        // Edge functions at the row's first visited pixel; each pixel steps by -ey.
        let f1 = s1x * (py - ay) - s1y * (pxStart - ax);
        let f2 = s2x * (py - by) - s2y * (pxStart - bx);
        let f3 = s3x * (py - cy) - s3y * (pxStart - cx);
        for (let px = pxStart; px < pxEnd; px++) {
          // Four corners of [px, px+1] x [py, py+1]: f, f-ey, f+ex, f+ex-ey.
          let area = -1;
          let a = f1, b = f1 - s1y, c = f1 + s1x, d = f1 + s1xy;
          if (a < 0 && b < 0 && c < 0 && d < 0) area = 0;
          else {
            const in1 = a >= 0 && b >= 0 && c >= 0 && d >= 0;
            a = f2; b = f2 - s2y; c = f2 + s2x; d = f2 + s2xy;
            if (a < 0 && b < 0 && c < 0 && d < 0) area = 0;
            else {
              const in2 = a >= 0 && b >= 0 && c >= 0 && d >= 0;
              a = f3; b = f3 - s3y; c = f3 + s3x; d = f3 + s3xy;
              if (a < 0 && b < 0 && c < 0 && d < 0) area = 0;
              else {
                const in3 = a >= 0 && b >= 0 && c >= 0 && d >= 0;
                if (in1 && in2 && in3) area = 1;
                else {
                  // Which edges cut the square (never: which exclude it —
                  // those returned 0 above): the clip walks only those.
                  area = glyphPixelClip(f1, f2, f3, px, py,
                    (in1 ? 0 : 1) | (in2 ? 0 : 2) | (in3 ? 0 : 4));
                }
              }
            }
          }
          coverage[row + px] += area;
          f1 -= s1y; f2 -= s2y; f3 -= s3y;
        }
      }
    }
    if (clampMaxX >= clampMinX) {
      for (let py = clampMinY; py <= clampMaxY; py++) {
        const row = py * w;
        for (let px = clampMinX; px <= clampMaxX; px++) if (coverage[row + px] > 1) coverage[row + px] = 1;
      }
    }
    return coverage;
  }

  /** Apply an affine to path commands in place (control points included —
   *  affine maps beziers to beziers, so flattening after is equivalent). */
  function transformGlyphCommands(commands: any[], a: number, b: number, c: number, d: number, e: number, f: number): any[] {
    for (const cmd of commands) {
      if (cmd.type === 'Z') continue;
      const x = cmd.x, y = cmd.y;
      cmd.x = a * x + c * y + e;
      cmd.y = b * x + d * y + f;
      if (cmd.x1 !== undefined) {
        const x1 = cmd.x1, y1 = cmd.y1;
        cmd.x1 = a * x1 + c * y1 + e;
        cmd.y1 = b * x1 + d * y1 + f;
      }
      if (cmd.x2 !== undefined) {
        const x2 = cmd.x2, y2 = cmd.y2;
        cmd.x2 = a * x2 + c * y2 + e;
        cmd.y2 = b * x2 + d * y2 + f;
      }
    }
    return commands;
  }

  /** Invert an affine [a,b,c,d,e,f] (x' = a·x + c·y + e, y' = b·x + d·y + f). */
  function invertGlyphMatrix(m: number[]): number[] {
    const a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5];
    const det = a * d - b * c;
    if (!det) return [1, 0, 0, 1, 0, 0];
    const id = 1 / det;
    return [d * id, -b * id, -c * id, a * id, (c * f - d * e) * id, (b * e - a * f) * id];
  }

  /** Sample a COLR colour line at t, honouring its PAD/REPEAT/REFLECT
   *  extension; foreground stops take the label colour. Returns 0..255 rgba. */
  function glyphColorLineAt(line: ColorGrad, t: number, fill: [number, number, number, number]): [number, number, number, number] {
    const stops = line.s;
    const stopRGBA = (s: ColorGrad['s'][number]): [number, number, number, number] =>
      // Foreground stops sample the label colour; the stop's alpha (0..255)
      // multiplies the label alpha so semi-transparent stops stay that way.
      s.fg
        ? [fill[0], fill[1], fill[2], (fill[3] * (s.a === undefined ? 255 : s.a)) / 255]
        : [s.r as number, s.g as number, s.b as number, s.a as number];
    if (!stops.length) return [0, 0, 0, 0];
    const first = stops[0], last = stops[stops.length - 1];
    const span = last.o - first.o;
    if (line.e === 1 && span > 0) {
      t = first.o + (((t - first.o) % span) + span) % span; // REPEAT
    } else if (line.e === 2 && span > 0) {
      let u = (((t - first.o) % (2 * span)) + 2 * span) % (2 * span); // REFLECT
      if (u > span) u = 2 * span - u;
      t = first.o + u;
    } else {
      if (t < first.o) t = first.o; // PAD
      else if (t > last.o) t = last.o;
    }
    if (stops.length === 1 || t <= stops[0].o) return stopRGBA(stops[0]);
    let idx = 0;
    while (idx < stops.length - 2 && t > stops[idx + 1].o) idx++;
    const s0 = stops[idx], s1 = stops[idx + 1];
    const seg = s1.o - s0.o;
    const u = seg > 0 ? Math.min(1, Math.max(0, (t - s0.o) / seg)) : 0;
    const c0 = stopRGBA(s0), c1 = stopRGBA(s1);
    return [
      c0[0] + (c1[0] - c0[0]) * u,
      c0[1] + (c1[1] - c0[1]) * u,
      c0[2] + (c1[2] - c0[2]) * u,
      c0[3] + (c1[3] - c0[3]) * u,
    ];
  }

  /** Evaluate a COLR v1 gradient (linear or radial, parameters in the layer
   *  glyph's local y-up font space) at a point, returning 0..255 rgba. */
  function glyphGradientAt(grad: ColorGrad, x: number, y: number, fill: [number, number, number, number]): [number, number, number, number] {
    const p = grad.p;
    let t: number;
    if (grad.k === 0) {
      // Linear: p0→p1 is the colour axis, p0→p2 the zero-shear direction.
      const d1x = p[2] - p[0], d1y = p[3] - p[1];
      const d2x = p[4] - p[0], d2y = p[5] - p[1];
      const det = d1x * d2y - d1y * d2x;
      const ux = x - p[0], uy = y - p[1];
      t = Math.abs(det) > 1e-8
        ? (ux * d2y - uy * d2x) / det
        : (d1x * ux + d1y * uy) / (d1x * d1x + d1y * d1y || 1);
    } else {
      // Radial between two circles: smallest non-negative root of
      // |u − t·dc| = r0 + t·dr (concentric circles fall out of the linear case).
      const dcx = p[3] - p[0], dcy = p[4] - p[1], dr = p[5] - p[2];
      const ux = x - p[0], uy = y - p[1];
      const A = dcx * dcx + dcy * dcy - dr * dr;
      const B = -2 * (ux * dcx + uy * dcy + p[2] * dr);
      const C = ux * ux + uy * uy - p[2] * p[2];
      if (Math.abs(A) < 1e-8) {
        t = Math.abs(B) > 1e-9 ? -C / B : (p[5] > p[2] ? (Math.sqrt(Math.max(C, 0)) - p[2]) / (p[5] - p[2]) : 0);
      } else {
        const disc = B * B - 4 * A * C;
        if (disc < 0) t = 0;
        else {
          const sq = Math.sqrt(disc);
          const t1 = (-B - sq) / (2 * A), t2 = (-B + sq) / (2 * A);
          t = t1 >= 0 && t2 >= 0 ? Math.min(t1, t2) : (t1 >= 0 ? t1 : (t2 >= 0 ? t2 : 0));
        }
      }
    }
    return glyphColorLineAt(grad, t, fill);
  }

  /**
   * Layer list from the face's COLR table for this glyph, if it has one. The
   * map is attached by parseColorFont when the face bytes carry COLR/CPAL;
   * absent or empty means the glyph paints through the monochrome path.
   */
  function glyphColorLayers(font: any, glyphIndex: number): GlyphColorLayer[] | null {
    const map = font && font.__gepColor;
    if (!map || typeof map.get !== 'function') return null;
    const layers = map.get(glyphIndex);
    return layers && layers.length ? layers : null;
  }

  /** Concatenate per-glyph triangle chunks with a single typed-array copy. */
  function glyphMergeTriangles(parts: Float32Array[], total: number): Float32Array {
    if (parts.length === 1) return parts[0];
    const out = new Float32Array(total);
    let off = 0;
    for (const part of parts) { out.set(part, off); off += part.length; }
    return out;
  }

  // Tessellation is glyph-local: labels that share letters at the same raster
  // size can reuse symbol geometry even when their complete strings differ.
  // Keep the cache per parsed face and bounded so zooming through many sizes
  // cannot turn it into an unbounded second font atlas.
  type GlyphGeometry = { fill: Float32Array; stroke: Float32Array };
  type GlyphGeometryCache = Map<string, GlyphGeometry> & { totalFloats: number };
  const glyphGeometryByFont = new WeakMap<object, GlyphGeometryCache>();
  const GLYPH_GEOMETRY_CACHE_LIMIT = 4096;
  const GLYPH_GEOMETRY_FLOAT_LIMIT = 524288; // 2 MiB per face

  function glyphGeometryFor(font: any, glyph: any, fontPx: number, outlineWidth: number, fillRule: GlyphFillRule): GlyphGeometry {
    let cache = glyphGeometryByFont.get(font as object);
    if (!cache) {
      cache = Object.assign(new Map<string, GlyphGeometry>(), { totalFloats: 0 }) as GlyphGeometryCache;
      glyphGeometryByFont.set(font as object, cache);
    }
    const key = `${glyph.index}|${fontPx}|${outlineWidth}|${fillRule}`;
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key); cache.set(key, cached);
      glyphRasterStats.geometryCacheHits++;
      return cached;
    }
    const path = glyph.getPath(0, 0, fontPx, undefined, font);
    const contours = flattenGlyphContours(path && path.commands, glyphFlattenTolerance(fontPx));
    const fill = contours.length ? tessellateGlyphContours(contours, fillRule) : new Float32Array(0);
    const stroke = outlineWidth > 0 && contours.length
      ? tessellateGlyphStroke(contours, outlineWidth, glyphFlattenTolerance(fontPx))
      : new Float32Array(0);
    const value = { fill, stroke };
    glyphRasterStats.geometryCacheBuilds++;
    const cost = fill.length + stroke.length;
    if (cost > 0 && cost <= GLYPH_GEOMETRY_FLOAT_LIMIT) {
      while (cache.size >= GLYPH_GEOMETRY_CACHE_LIMIT || cache.totalFloats + cost > GLYPH_GEOMETRY_FLOAT_LIMIT) {
        const first = cache.entries().next();
        if (first.done) break;
        cache.totalFloats -= first.value[1].fill.length + first.value[1].stroke.length;
        cache.delete(first.value[0]);
      }
      cache.set(key, value);
      cache.totalFloats += cost;
    }
    return value;
  }

  /**
   * Rasterise a whole placed string: advances and kerning come from the font's
   * own forEachGlyph walk (the same call the previous vector path used), each
   * glyph's outlines are flattened, triangulated and coverage-rasterised, and
   * the outline layer is composited under the fill layer to match Canvas
   * stroke-then-fill. Returns straight-alpha RGBA pixels for the w x h box.
   */
  function rasterizeTessellatedGlyphText(options: {
    font: any;
    text: string;
    fontPx: number;
    width: number;
    height: number;
    originX: number;
    originY: number;
    fill: [number, number, number, number];
    outline: [number, number, number, number] | null;
    outlineWidth: number;
    fillRule?: GlyphFillRule;
  }): GlyphRasterPixels | null {
    const font = options.font;
    const fontPx = options.fontPx;
    const w = Math.floor(options.width);
    const h = Math.floor(options.height);
    if (!font || !(fontPx > 0) || !(w > 0) || !(h > 0)) return null;
    if (!Number.isFinite(options.originX) || !Number.isFinite(options.originY)) return null;
    // Allocation bound: every buffer below is sized w*h (the coverage
    // Float32Array and the RGBA Uint8ClampedArray). The texture ceiling is
    // 2048², so refuse anything larger — including NaN, via the negated
    // comparison — before the first allocation: an oversized caller fails
    // fast instead of asking for gigabytes.
    if (!(w * h <= 4194304)) return null;
    const tolerance = glyphFlattenTolerance(fontPx);
    const wantOutline = Boolean(options.outline && options.outlineWidth > 0);
    // Per-glyph chunks are merged with one typed-array copy at the end; pushing
    // every coordinate into a JS array first would box and unbox them all.
    const fillParts: Float32Array[] = [];
    const strokeParts: Float32Array[] = [];
    // One entry per COLR layer, in paint order: each keeps its own triangles,
    // colour descriptor and placement for the source-over pass at the end.
    const colorLayersOut: Array<{ tris: Float32Array; layer: GlyphColorLayer; gx: number; gy: number }> = [];
    let fillLen = 0, strokeLen = 0;
    const appendAt = (parts: Float32Array[], triangles: Float32Array, gx: number, gy: number): number => {
      if (!triangles.length) return 0;
      const placed = new Float32Array(triangles.length);
      for (let i = 0; i < triangles.length; i += 2) {
        placed[i] = triangles[i] + gx;
        placed[i + 1] = triangles[i + 1] + gy;
      }
      parts.push(placed);
      return placed.length;
    };
    try {
      font.forEachGlyph(String(options.text || ''), options.originX, options.originY, fontPx, { kerning: true }, (glyph: any, gx: number, gy: number) => {
        const colorLayers = glyphColorLayers(font, glyph.index);
        if (!colorLayers) {
          const fillRule = options.fillRule || glyphFillRuleFor(font, glyph);
          const geometry = glyphGeometryFor(font, glyph, fontPx, wantOutline ? options.outlineWidth : 0, fillRule);
          fillLen += appendAt(fillParts, geometry.fill, gx, gy);
          if (wantOutline) strokeLen += appendAt(strokeParts, geometry.stroke, gx, gy);
        } else {
          // COLR layer transforms can vary by paint node, so keep their
          // placement-specific geometry on the existing path. Monochrome
          // symbols use the bounded face-local cache above.
          const path = glyph.getPath(gx, gy, fontPx, undefined, font);
          const contours = flattenGlyphContours(path && path.commands, tolerance);
          if (wantOutline && contours.length) {
            const stroke = tessellateGlyphStroke(contours, options.outlineWidth, tolerance);
            if (stroke.length) { strokeParts.push(stroke); strokeLen += stroke.length; }
          }
        }
        if (colorLayers) {
          // COLR glyph: paint the layer outlines in palette order instead of
          // the base silhouette (the spec's monochrome fallback). Geometry is
          // each layer glyph's own outline — at this glyph's placement, under
          // the paint graph's accumulated transform when the face is v1;
          // colour is the palette entry, a gradient, or the label colour for
          // 0xFFFF foreground.
          for (const layer of colorLayers) {
            const lg = layer.gid === glyph.index ? glyph : font.glyphs.get(layer.gid);
            if (!lg || typeof lg.getPath !== 'function') continue;
            let lcontours;
            const mm = layer.m;
            if (mm) {
              // Local outline (em-scaled by getPath(0,0,1)) through the
              // conjugated matrix, then placement, in one affine pass before
              // flattening. The matrix lives in raw font units, so its
              // translations scale by fontPx/upem, not by fontPx.
              const local = lg.getPath(0, 0, 1, undefined, font);
              const cmds = local && local.commands;
              if (!cmds || !cmds.length) continue;
              const k = fontPx / (font.unitsPerEm || 1000);
              lcontours = flattenGlyphContours(transformGlyphCommands(cmds,
                fontPx * mm[0], fontPx * -mm[1], fontPx * -mm[2], fontPx * mm[3],
                k * mm[4] + gx, -k * mm[5] + gy), tolerance);
            } else {
              const lpath = lg.getPath(gx, gy, fontPx, undefined, font);
              lcontours = flattenGlyphContours(lpath && lpath.commands, tolerance);
            }
            if (!lcontours.length) continue;
            const ltris = tessellateGlyphContours(lcontours, glyphFillRuleFor(font, lg));
            if (!ltris.length) continue;
            colorLayersOut.push({ tris: ltris, layer, gx, gy });
          }
        }
      });
    } catch {
      return null;
    }
    const fillCoverage = rasterizeGlyphTriangles(glyphMergeTriangles(fillParts, fillLen), w, h);
    const strokeCoverage = (wantOutline && strokeLen)
      ? rasterizeGlyphTriangles(glyphMergeTriangles(strokeParts, strokeLen), w, h)
      : null;
    const fill = options.fill;
    const outline = (strokeCoverage && options.outline) ? options.outline : null;
    const fillAlpha = fill[3] / 255;
    const outlineAlpha = outline ? outline[3] / 255 : 0;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const coverFill = fillCoverage[i] * fillAlpha;
      const coverStroke = strokeCoverage ? strokeCoverage[i] * outlineAlpha : 0;
      if (coverFill <= 0 && coverStroke <= 0) continue;
      const alpha = coverFill + coverStroke * (1 - coverFill);
      if (alpha <= 0) continue;
      const strokeMix = coverStroke * (1 - coverFill);
      const r = (fill[0] * coverFill + (outline ? outline[0] : 0) * strokeMix) / alpha;
      const g = (fill[1] * coverFill + (outline ? outline[1] : 0) * strokeMix) / alpha;
      const b = (fill[2] * coverFill + (outline ? outline[2] : 0) * strokeMix) / alpha;
      const o = i * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = alpha * 255;
    }
    // Colour layers composite source-over in paint order, over whatever the
    // monochrome pass left (usually nothing: a pure COLR label has no base
    // fill). Same coverage rasteriser; solids use their palette colour once
    // per layer, gradients are sampled per pixel by mapping the pixel back
    // through the inverse of the layer's paint transform.
    for (const entry of colorLayersOut) {
      const cov = rasterizeGlyphTriangles(entry.tris, w, h);
      const layer = entry.layer;
      const grad = layer.grad;
      const inv = grad ? invertGlyphMatrix(layer.m || [1, 0, 0, 1, 0, 0]) : null;
      const gradK = fontPx / (font.unitsPerEm || 1000); // pixel -> raw font units
      // A foreground solid is the label colour scaled by the paint's own
      // alpha (v0 layers carry none and keep the label alpha as-is).
      const flat: [number, number, number, number] | null = grad
        ? null
        : (layer.fg
          ? [fill[0], fill[1], fill[2], (fill[3] * (layer.a === undefined ? 255 : layer.a)) / 255]
          : [layer.r as number, layer.g as number, layer.b as number, layer.a as number]);
      if (flat && flat[3] <= 0) continue;
      for (let i = 0; i < w * h; i++) {
        const coverBase = cov[i];
        if (coverBase <= 0) continue;
        let rgba: [number, number, number, number];
        if (grad && inv) {
          const px = (i % w) + 0.5, py = ((i / w) | 0) + 0.5;
          const ux = (px - entry.gx) / gradK, uy = -((py - entry.gy) / gradK); // pixel -> raw y-up font units
          rgba = glyphGradientAt(grad,
            inv[0] * ux + inv[2] * uy + inv[4],
            inv[1] * ux + inv[3] * uy + inv[5], fill);
        } else {
          rgba = flat as [number, number, number, number];
        }
        const cover = coverBase * (rgba[3] / 255);
        if (cover <= 0) continue;
        const o = i * 4;
        const dstAlpha = data[o + 3] / 255;
        const outAlpha = cover + dstAlpha * (1 - cover);
        if (outAlpha <= 0) continue;
        const keep = dstAlpha * (1 - cover);
        data[o] = (rgba[0] * cover + data[o] * keep) / outAlpha;
        data[o + 1] = (rgba[1] * cover + data[o + 1] * keep) / outAlpha;
        data[o + 2] = (rgba[2] * cover + data[o + 2] * keep) / outAlpha;
        data[o + 3] = outAlpha * 255;
      }
    }
    return { data, width: w, height: h };
  }

  // Stage tessellated pixels for upload. createImageData keeps this working on
  // contexts without a global ImageData constructor; either way the pixels were
  // produced by the rasteriser above, not by the browser's text or path engine.
  function glyphImageData(ctx: CanvasRenderingContext2D, pixels: Uint8ClampedArray<ArrayBuffer>, w: number, h: number): ImageData | null {
    try {
      if (typeof ctx.createImageData === 'function') {
        const image = ctx.createImageData(w, h);
        if (image && image.data && image.data.length === pixels.length) {
          image.data.set(pixels);
          return image;
        }
      }
      if (typeof ImageData === 'function') return new ImageData(pixels, w, h);
    } catch {
      /* fall through to the caller's explicit fallback */
    }
    return null;
  }
