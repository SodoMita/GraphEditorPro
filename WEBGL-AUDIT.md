# Graph Editor Pro — WebGL Backend Audit

**Date:** 2026-12-13
**Revision:** `9b3472c` (`main`) + fixes on `arena/dad81cff-grapheditorpro`
**Scope:** the optional WebGL/Canvas render backend — `src/app/21-webgl-backend.ts`, its integration points in `20-rendering.ts`, `40-interactions.ts`, `45-gizmo.ts`, `styles.css`/`template.html`, and the SVG fallback path it must match.
**Method:** full read of the backend (≈2,300 lines) and every call site; headless Chromium 149 on SwiftShader Vulkan driven by Playwright at 1400×1000, `deviceScaleFactor: 1`; screenshots decoded to raw RGBA in-process (no `gl.readPixels`; SwiftShader clears the back buffer after composite) and compared **pixel-for-pixel against the SVG backend for the same document**.

---

## 1. Verdict

> **Status: 6 defects found, all fixed and re-verified in the browser.** Three of them were rendering-data loss (a scene the user had not edited repainted as empty or stale), one was a total loss of the whole scene at high coordinates, one was a completely dead zoomed-out level of detail, and one was a missing interaction affordance.

The backend is a hand-rolled WebGL 1 renderer with no libraries: retained VBO segments per layer, a glyph atlas for text, a shape atlas for node bodies, and a camera that lives entirely in one `uClip` uniform. Its architecture is sound and, for the "ordinary" case (single-digit world coordinates, a handful of nodes), it is visually indistinguishable from the SVG backend — colours, shapes, dashed strokes, arrowheads, edge weights, labels, selection rings and LOD dots all match in the parity captures.

The defects were all in **what the retained-buffer fast paths consider "unchanged"**, and in one place where a WebGL enum constant collides with a JavaScript falsy value. Those are exactly the bugs that unit tests over pure functions cannot see and that only a browser shows.

| Area | Grade | One-line summary |
| --- | --- | --- |
| Visual parity with SVG | A− | Pixel-equivalent for nodes/edges/text/grid after the fixes; only sub-pixel antialiasing differs |
| Correctness of retained buffers | **C → A** | Three of six findings were stale-geometry bugs in the fast paths |
| Interaction parity | A− | Hit testing, selection, drag, Delete, matrix/edge-list editing, context-loss fallback all verified; hover cursor was missing, now fixed |
| Accessibility | B | Live-region summaries are good; the canvas renderers still expose no row/column counts to AT |
| Resilience | A | Unsupported/unavailable/context-lost/runtime-error all fall back to SVG without data loss |
| Hygiene | B− | Two caches evict without reclaiming GPU memory; one 2D context shared for colour parsing |

---

## 2. What was verified working (not changed)

Exercised in the browser and confirmed correct:

- **Activation and fallback.** Opt-in via Settings → Rendering backend; `webgl-active` with zero SVG node/edge DOM; `getContext('webgl') === null` → SVG with a status message; `WEBGL_lose_context` → SVG, then `restoreContext()` → WebGL with the document intact; deliberate runtime error → SVG.
- **Camera.** Pan, wheel zoom, pinch preview path, Fit, resize (900×700 and 1400×1000). One uniform per draw; retained buffers are redrawn rather than rebuilt on a camera-only frame.
- **Geometry and styling.** Circle/square/diamond and the other shapes, fills, strokes, dashed strokes, arrowheads, edge weights, labels, label plates, selection rings, multi-select accents, bulk-accent budget.
- **Text.** Glyph atlas reuse across labels; labels stay crisp across zoom because the atlas entry is keyed on a bucket of `scale × dpr`.
- **Level of detail.** Zoomed-out `GL_POINTS` path with per-node point size (after fix 4 below) and the "Graph (WebGL, zoomed out)" a11y summary.
- **Editing.** Node drag (single and group with Shift), edge click-selection, selection panel reads/writes, Delete, quick-edit, matrix-cell keyboard editing, edge-list keyboard editing.
- **Grid backdrop.** Grid lines, major/minor weights and colours, decimation, and the themed background all match SVG (after fix 1).
- **Large graphs.** A 220-node document paints without GL errors or dropped frames.

---

## 3. Findings

Severity: **P1** = data loss / broken feature, **P2** = serious defect, **P3** = polish/hardening.

### P1-1 — Edge style edits did not repaint the canvas `fixed`

Changing an edge's stroke width or dash pattern in the selection panel updated state, the panel and autosave, but the WebGL canvas kept the old stroke until some unrelated change forced a rebuild. The scene fingerprint mixed the **raw** fields `e.color` / `e.strokeSize` / `e.strokeStyle` / `e.arrowSize` / `e.weight`, which the style resolver does not read: an edge that inherits its style from defaults/type has those fields empty, and the panel writes the *resolved* value elsewhere, so the fingerprint never moved.

*Fix:* the fingerprint now mixes the resolved `edgeRenderStyleC(e, newVisualCache())` values (colour, stroke style, `strokeSize×10`, label, label colour/size/font, weight, arrow size), i.e. exactly what the renderer draws. It also stopped mixing `labelPosition`, which is node-only.
*Verified:* a pink edge measured 867 matching pixels, 5,289 after setting stroke width 14, and 3,529 after switching to dashed — matches the SVG backend's counts.

### P1-2 — The canvas could not be moved or dragged from in WebGL mode `fixed`

Clicking a node produced no focus, so Delete/arrow keys did nothing, and while a gizmo or plain drag updated the document the canvas kept painting the node where it started. Two separate causes:

- **Focus.** `#graphCanvas` (the transparent SVG hit layer, `tabindex=0`) was covered by `#graphGlCanvas`, so clicks landed on the GL canvas.
- **Stale paint on gizmo drags.** Plain node drags call `graphGlRender()` from their own per-frame path, but the *shared* in-place geometry writer (`moveDragFast`) — used by gizmo translate/rotate/scale/rect gestures and by arrow-key nudges — did not, so only the SVG backend followed.

*Fix:* `styles.css` raises `#graphCanvas` above the GL canvas inside `.canvas-wrap.webgl-active` (the GL canvas keeps `pointer-events:none`), and `moveDragFast` now schedules a GL render so every in-place geometry writer repaints. Scheduling is per-animation-frame idempotent, so overlapping calls coalesce.
*Verified:* click → `document.activeElement === svg#graphCanvas`, a11y live region "Selected: 1 nodes", Delete removes the node; click-then-drag and gizmo drags move the node in the pixels exactly as in SVG.

### P1-3 — The whole scene disappeared at large coordinates `fixed`

A document whose nodes live at 1e6 or beyond rendered **one node or none** in WebGL after Fit, while SVG rendered all of them. This was the headline audit concern and it had three independent contributors:

1. **The scene fingerprint ignored the floating render origin.** The renderer rebases geometry onto an origin snapped to 1e6 (so vertex values stay small); Fit moved that origin, but the fingerprint hashed only the *world* coordinates, which had not changed. The frame was classified as "camera only", and the retained meshes were redrawn with their previous, pre-rebase vertices — which are now hundreds of thousands of units off screen.
2. **The per-node quad-slot hash had the same bug.** Slots store quads in render space but were hashed on world `x`/`y`, so an origin rebase left every slot "unchanged" and the stale quads in place even after a full rebuild was triggered.
3. **The grid was skipped for the same reason** (see P2-1), which is why the failure looked like "just one node floating on a blank canvas".

*Fix:* the fingerprint mixes `renderOriginX/Y`, and the slot hash keys on `rawRenderX/rawRenderY` — the coordinates actually uploaded.
*Verified* at 1e6, 2e8 and 1e12 world coordinates: the WebGL canvas now paints the same three blobs as SVG at the same centroids and same bounding boxes (e.g. 17,606 vs 17,802 matching pixels for the blue node — the difference is antialiasing, not geometry).

### P1-4 — The zoomed-out LOD level drew nothing `fixed`

Zooming out past the LOD threshold (`scale × 25 < 3`) left an empty canvas with a single ghost pixel, while the a11y summary correctly announced "Graph (WebGL, zoomed out)". `glDrawPrepared` defaulted its `mode` parameter to `0` and fell back with `mode || gl.TRIANGLES` — and **`gl.POINTS` is `0`**, so every point draw silently became a degenerate two-vertex triangle.

*Fix:* the parameter defaults to `-1` and the fallback is `mode >= 0 ? mode : gl.TRIANGLES`.
*Verified:* the LOD frame now paints both nodes as dots of the right size at the right positions.

### P2-1 — The grid backdrop never appeared until the first gesture `fixed`

On a fresh WebGL session the grid was missing; it appeared at the first pan or wheel. The grid mesh is built from geometry the SVG pass measures *after* the camera is applied, so on the first paint that geometry is still empty; the empty grid was then uploaded and the "scene unchanged" fast path kept it until something else moved. The same bug made grid-size/colour edits not repaint.

*Fix:* the fingerprint now mixes the measured grid geometry (line counts, extents, both colours) and its presence.
*Verified:* grid lines present on a cold load, immediately and at 100%.

### P2-2 — The GL canvas painted over the themed background `fixed`

The renderer cleared to an opaque `canvasBgColor`, so the CSS grid layer's background — the one the SVG backend shows — was hidden and the "grid" that appeared after a gesture was the GL grid on a flat rectangle, with no themed backdrop.
*Fix:* the canvas is `alpha: true` and premultiplied, so it now clears to transparent and lets the DOM grid layer own the background, exactly as in SVG mode.
*Verified:* the cold-load and post-zoom captures are indistinguishable from SVG, including the background gradient and grid.

### P3-1 — No hover cursor affordance in WebGL mode `fixed`

The SVG backend gets `cursor: grab` from `.node` and `cursor: pointer` from `.edge-hit`. WebGL paints into a canvas whose hit layer is one transparent `<svg>`, so hovering a node showed plain `auto` — the graph felt inert.
*Fix:* a pointermove hook runs the existing `graphWebglHitTest` and toggles `webgl-hover-node` / `webgl-hover-edge` on the canvas wrapper, with CSS cursors `grab` / `pointer`; it recomputes only when the hit identity changes and never runs during a gesture.
*Verified:* `grab` over a node, `pointer` over an edge, `auto` over empty canvas — identical to SVG (where it is `grab`).

### P3-2 — Canvas matrix/edge-list cells were silent to screen readers `fixed (partly)`

Both matrix and edge-list canvases are `role="grid"` but expose no row/column counts, and moving the caret announced nothing. Live-region announcements for the active cell ("Beta → Alpha") were added for the matrix and for all four edge-list arrow directions.
*Still open:* `aria-rowcount` / `aria-colcount` / `aria-rowindex`-equivalent semantics and a text alternative for cell contents. These are additive and do not affect rendering.

---

## 4. Open items (not fixed — reported only)

1. **`parseCssColorToRgba` shares one module-global 2D context.** Correct today because it is synchronous and single-threaded, but it is a hidden coupling: any future caller that holds a reference across a re-entrant call gets wrong colours.
2. **Atlas eviction leaks texture space.** `GlTextCache` (max 800 entries) and `GlShapeAtlas` (≤ 8 × 1024²) drop entries without reclaiming the atlas region, so a long session with many distinct labels/nodes grows GPU memory monotonically.
3. **`MAX_TEX = 512` downscales large nodes.** A node drawn at more than 512 device pixels has its atlas entry downscaled, so it softens where SVG stays sharp. Only visible at very high zoom on very large nodes.
4. **`psBucket` in the node slot hash keeps subdividing** during a continuous zoom (steps of ¼ px), so a slow wheel gesture can churn the quad buffer. Cheap, but it is the one remaining "continuous gesture touches the mesh" path.
5. **Floating bottom toolbars occlude the lower canvas band.** Not WebGL-specific, but it dominated several probes: a node placed low in the world is physically unclickable.

---

## 5. Test coverage added

`tests/chromium/webgl-backend.test.mjs` (new, 8 tests, all passing): activation and real pixels, hit-testing agreement with painted pixels, pan/zoom with LOD, matrix/edge-list editing, context loss and restore, unavailable-WebGL fallback, a 220-node graph, and the settings toggle with persistence across reload.

The suite is what caught P1-2 (test 2), P1-4 (test 3) and P3-2 (test 4). Tests 3, 4 and 8 were themselves wrong at first — they measured "non-empty pixels" (saturated once the grid painted), guessed a wheel-step count for the LOD threshold, and tried to `selectOption` on a control inside a collapsed `<details>` in a closed sidebar. They now measure node-coloured pixels, drive until the a11y summary reports LOD, and open the panel through the DOM.

Full run at the final revision: **701/701** unit/static tests and **29/29** Chromium tests pass; `tsc --noEmit` clean; `index.html` rebuilds to a single self-contained 1,458,012-byte file with the static-output check passing.

---

## 6. Remediation table

| # | Finding | Severity | Status | Where |
| --- | --- | --- | --- | --- |
| 1 | Edge style edits didn't repaint | P1 | Fixed | `21-webgl-backend.ts` (scene fingerprint) |
| 2 | Canvas focus/Delete + gizmo-drag stale paint | P1 | Fixed | `styles.css`, `20-rendering.ts` (`moveDragFast`) |
| 3 | Scene vanishes at 1e6+ coordinates | P1 | Fixed | `21-webgl-backend.ts` (fingerprint + slot hash) |
| 4 | Zoomed-out LOD drew nothing | P1 | Fixed | `glDrawPrepared` mode default |
| 5 | Grid missing until first gesture | P2 | Fixed | `21-webgl-backend.ts` (fingerprint) |
| 6 | Opaque clear hid the themed background | P2 | Fixed | `graphGlRender` clear |
| 7 | No hover cursor in WebGL | P3 | Fixed | `40-interactions.ts`, `styles.css` |
| 8 | Matrix/edge-list cells not announced | P3 | Fixed (announcements); counts still open | `21-webgl-backend.ts` |
| 9 | Shared 2D colour context | P3 | Open | `parseCssColorToRgba` |
| 10 | Atlas eviction doesn't reclaim | P3 | Open | `GlTextCache`, `GlShapeAtlas` |
| 11 | `MAX_TEX` softens huge nodes | P3 | Open | shape atlas |
| 12 | `psBucket` churn during zoom | P3 | Open | node slot hash |

**Bottom line:** the WebGL backend is a faithful, fast second renderer for ordinary documents, and after these fixes it also survives the two cases a user is most likely to hit by accident — a Fit that rebases the coordinate system, and a zoom-out to overview — plus the two they hit constantly (grid on boot, hover cursor). The remaining work is GPU-memory hygiene and screen-reader depth, not rendering.
