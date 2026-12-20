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
    const t = fontPx * 0.01;
    return t < 0.05 ? 0.05 : (t > 0.3 ? 0.3 : t);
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
   * Flatten glyph path commands into closed polylines (flat number arrays,
   * x0 y0 x1 y1 ...). Quadratic and cubic segments are subdivided with an
   * adaptive midpoint split until every control point is within `tolerance` of
   * the chord that replaces it, so segment count follows curvature and raster
   * size instead of a fixed step count.
   */
  function flattenGlyphContours(commands: readonly GlyphPathCommand[] | null | undefined, tolerance: number): number[][] {
    const tol = tolerance > 0 && Number.isFinite(tolerance) ? tolerance : 0.1;
    const contours: number[][] = [];
    let current: number[] | null = null;
    let cx = 0, cy = 0;      // current point
    let sx = 0, sy = 0;      // subpath start (returned to by 'Z')
    let budget = 24000;      // emitted points; bounds pathological outlines

    const emit = (x: number, y: number) => {
      if (!current) return;
      const n = current.length;
      if (n >= 2 && current[n - 2] === x && current[n - 1] === y) return;
      current.push(x, y);
    };
    const finish = () => {
      if (current) {
        // Drop the duplicated closing point (a ring that ends where it began
        // would otherwise leave the first vertex with a zero-length incoming
        // edge, which skips its round join and opens a gap in the outline).
        if (current.length >= 8 && current[0] === current[current.length - 2] && current[1] === current[current.length - 1]) {
          current.splice(current.length - 2, 2);
        }
        if (current.length >= 6) contours.push(current);
      }
      current = null;
    };
    const flattenQuad = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, depth: number): void => {
      if (budget <= 0 || depth >= 16 || glyphPointSegmentDistance(x1, y1, x0, y0, x2, y2) <= tol) {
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
      if (budget <= 0 || depth >= 16 || (d1 <= tol && d2 <= tol)) {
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

  // Exact area of the intersection between a triangle and the unit pixel square
  // [px, px+1] x [py, py+1], by convex polygon clipping. Summing these areas
  // over interior-disjoint triangles yields analytic antialiasing with no
  // sampling grid and no dependency on a GPU or a canvas.
  function glyphTrianglePixelCoverage(
    ax: number, ay: number, bx: number, by: number, cx: number, cy: number, px: number, py: number,
  ): number {
    let src = glyphClipA, dst = glyphClipB;
    src[0] = ax; src[1] = ay; src[2] = bx; src[3] = by; src[4] = cx; src[5] = cy;
    let count = 3;
    const minX = px, maxX = px + 1, minY = py, maxY = py + 1;
    for (let plane = 0; plane < 4 && count > 0; plane++) {
      let written = 0;
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const x0 = src[i * 2], y0 = src[i * 2 + 1];
        const x1 = src[j * 2], y1 = src[j * 2 + 1];
        const d0 = plane === 0 ? x0 - minX : plane === 1 ? maxX - x0 : plane === 2 ? y0 - minY : maxY - y0;
        const d1 = plane === 0 ? x1 - minX : plane === 1 ? maxX - x1 : plane === 2 ? y1 - minY : maxY - y1;
        const in0 = d0 >= 0, in1 = d1 >= 0;
        if (in0) { dst[written++] = x0; dst[written++] = y0; }
        if (in0 !== in1) {
          const t = d0 / (d0 - d1);
          dst[written++] = x0 + (x1 - x0) * t;
          dst[written++] = y0 + (y1 - y0) * t;
        }
      }
      count = written / 2;
      const swap = src; src = dst; dst = swap;
    }
    if (count < 3) return 0;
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
   */
  function rasterizeGlyphTriangles(triangles: ArrayLike<number>, width: number, height: number): Float32Array {
    const w = Math.max(0, Math.floor(width));
    const h = Math.max(0, Math.floor(height));
    const coverage = new Float32Array(w * h);
    if (!w || !h) return coverage;
    const n = triangles.length;
    for (let t = 0; t + 5 < n; t += 6) {
      const ax = triangles[t], ay = triangles[t + 1];
      const bx = triangles[t + 2], by = triangles[t + 3];
      const cx = triangles[t + 4], cy = triangles[t + 5];
      if (!(ax === ax && bx === bx && cx === cx && ay === ay && by === by && cy === cy)) continue;
      let minX = ax < bx ? ax : bx; if (cx < minX) minX = cx;
      let maxX = ax > bx ? ax : bx; if (cx > maxX) maxX = cx;
      let minY = ay < by ? ay : by; if (cy < minY) minY = cy;
      let maxY = ay > by ? ay : by; if (cy > maxY) maxY = cy;
      if (maxX < 0 || maxY < 0 || minX >= w || minY >= h) continue;
      const x0 = Math.max(0, Math.floor(minX));
      const y0 = Math.max(0, Math.floor(minY));
      const x1 = Math.min(w, Math.ceil(maxX));
      const y1 = Math.min(h, Math.ceil(maxY));
      for (let py = y0; py < y1; py++) {
        const row = py * w;
        for (let px = x0; px < x1; px++) {
          const area = glyphTrianglePixelCoverage(ax, ay, bx, by, cx, cy, px, py);
          if (area > 0) coverage[row + px] += area;
        }
      }
    }
    for (let i = 0; i < coverage.length; i++) if (coverage[i] > 1) coverage[i] = 1;
    return coverage;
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
    const tolerance = glyphFlattenTolerance(fontPx);
    const wantOutline = Boolean(options.outline && options.outlineWidth > 0);
    const fillTris: number[] = [];
    const strokeTris: number[] = [];
    try {
      font.forEachGlyph(String(options.text || ''), options.originX, options.originY, fontPx, { kerning: true }, (glyph: any, gx: number, gy: number) => {
        const path = glyph.getPath(gx, gy, fontPx, undefined, font);
        const contours = flattenGlyphContours(path && path.commands, tolerance);
        if (!contours.length) return;
        const triangles = tessellateGlyphContours(contours, options.fillRule || glyphFillRuleFor(font, glyph));
        for (let i = 0; i < triangles.length; i++) fillTris.push(triangles[i]);
        if (wantOutline) {
          const stroke = tessellateGlyphStroke(contours, options.outlineWidth, tolerance);
          for (let i = 0; i < stroke.length; i++) strokeTris.push(stroke[i]);
        }
      });
    } catch {
      return null;
    }
    const fillCoverage = rasterizeGlyphTriangles(Float32Array.from(fillTris), w, h);
    const strokeCoverage = (wantOutline && strokeTris.length)
      ? rasterizeGlyphTriangles(Float32Array.from(strokeTris), w, h)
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
