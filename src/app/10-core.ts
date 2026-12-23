  const NS = 'http://www.w3.org/2000/svg';
  const STORAGE_KEY = 'graph-editor-pro-v2';
  const AUTOSAVE_PREF_KEY = 'graph-editor-pro-autosave';
  const R = 25;
  // All connected edges follow a dragged node live while their count stays
  // under this budget; beyond it, edges stay frozen until release. Each live
  // edge costs an indexed lookup plus a path rebuild (≈1–2 µs), so the budget
  // bounds per-frame work at a few milliseconds.
  const DRAG_LIVE_EDGE_LIMIT = 2000;
  // Both ceilings are UTF-8 BYTES, not string length. The file picker can only
  // measure `file.size` in bytes, so a character budget made the two checks
  // disagree: a file of non-Latin text passed the picker and then failed the
  // text check (or — worse — the reverse, on a UTF-16-heavy document), and the
  // limit the user was shown depended on which path their file took. One unit
  // for both keeps the message and the behaviour identical.
  const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
  // CSV has its own, larger ceiling: an app-owned CSV spells the document out
  // twice (visible table + lossless appendix) in JSON cells, so the largest
  // documents the caps below allow need far more than 10 MiB — a 24-node
  // document with 1,000 definitions and 1,000-character values measured 72 MB.
  // The budget is deliberately generous because no fixed cap can cover every
  // wide document (2000 definitions x 3000 nodes has no meaningful upper
  // bound); it is a memory guard against a hostile file, not a statement about
  // what a graph may contain. Foreign formats keep MAX_IMPORT_BYTES. See
  // IMPORT_SIZE_LIMITS in 50-import-export.ts.
  const MAX_CSV_IMPORT_BYTES = 192 * 1024 * 1024;
  // sanitizeState keeps at most this many entities on load. Every path that
  // can append to the document (import, paste) must respect the same caps, or
  // the autosaved graph silently shrinks on the next reopen.
  const MAX_GRAPH_NODES = GraphPatchCore.MAX_GRAPH_NODES;
  const MAX_GRAPH_EDGES = GraphPatchCore.MAX_GRAPH_EDGES;
  // The adjacency matrix is an O(n²) grid of <input> elements, so its rendered
  // size is capped independently of the user-facing row limit. Every cell is a
  // form control: measured in Chromium on a 350-node document, a full render
  // costs ~0.9 s at 90 nodes, ~1.2 s at 120, ~1.6 s at 150 and ~5.8 s at 300.
  // 120 keeps the worst case near a second while leaving the matrix usable for
  // medium graphs. The matrixLimit setting (default 90) decides when the matrix
  // is hidden *below* this cap; it can never raise the cap itself.
  const MATRIX_MAX_CELLS = 14400;
  const MATRIX_MAX_NODES = Math.floor(Math.sqrt(MATRIX_MAX_CELLS));  // 120
  // Import ceilings. A pasted or dropped document is untrusted, and these bounds
  // are what keep a hostile payload from locking the tab up. Truncation is
  // reported by the importer rather than silently dropping entries.
  const MAX_IMPORT_NODES = 3000;
  const MAX_IMPORT_EDGES = 8000;
  // Set by the most recent sanitizeState: how many nodes/edges its ceilings cut.
  // Kept beside the caps rather than inside GraphState because it describes the
  // *import that just happened*, not the document — nothing should persist it or
  // undo it. sanitizeState is synchronous and its callers read this immediately.
  let lastImportDropped = {nodes: 0, edges: 0};
  function takeImportDropped(){ const dropped = lastImportDropped; lastImportDropped = {nodes: 0, edges: 0}; return dropped; }
  // Pair-interaction budget for the force layout (see layoutForce): bounds one
  // click to roughly a second on a mid-range machine instead of O(iter·n²).
  const FORCE_LAYOUT_PAIR_BUDGET = 17000000;

  /** Return a required DOM element or fail immediately with a useful error. */
  const $ = (selector: string, root: ParentNode = document): any => {
    // Plain "#id" lookups are common in render paths (camera inputs,
    // selection panel, status pills); getElementById is a hash lookup.
    if(root === document && typeof document.getElementById === 'function' && /^#[A-Za-z][A-Za-z0-9_-]*$/.test(selector)){
      const byId = document.getElementById(selector.slice(1));
      if(!byId) throw new Error(`Required DOM element not found: ${selector}`);
      return byId;
    }
    const element = root.querySelector(selector);
    if(!element) throw new Error(`Required DOM element not found: ${selector}`);
    return element;
  };
  const $$ = (selector: string, root: ParentNode = document): any[] => Array.from(root.querySelectorAll(selector));
  // "Can this control take keyboard focus right now?" In browsers that is
  // checkVisibility() (CSS display/visibility/inert aware). Engines without it
  // — jsdom, whose offsetParent is always null — fall back to the structural
  // checks instead of dropping every control from a focus trap.
  const isKeyboardVisible = (el: HTMLElement): boolean => {
    if(el.tabIndex < 0 || el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    const check = (el as any).checkVisibility;
    return typeof check === 'function' ? Boolean(check.call(el)) : true;
  };
  const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
  // SVG geometry/transform numbers are clamped by Chromium/Skia at ~2^25
  // (33,554,432): two nodes at 1,000,000,100 and 1,000,000,200 written as
  // absolute SVG coordinates both collapse to the same pixel. State keeps the
  // exact finite WORLD coordinates (never rewrite user data); only the numbers
  // written into SVG are rebased onto a floating render origin near the camera.
  // Keep every number written into SVG comfortably below Skia's ~2^25 clamp.
  // 3e7 still leaves room for grid aprons, long-edge clipping and gizmo arms.
  const RENDER_COORD_LIMIT = 3e7;
  const RENDER_ORIGIN_SNAP = 1e6;
  // Instead of capping the world camera to a fixed safe square, choose a
  // POWER-OF-TWO render-space scale for the whole scene. Every SVG number is
  // multiplied by this scale; the inverse scale is written as a product of
  // small SVG scale()s on the scene group, and the camera matrix stays in true
  // world units. A 1422x588 Fit of a 30,000,000-unit vertical span and a
  // 60,000,000-unit horizontal Fit therefore both keep their full size while
  // every path/transform number remains below Skia's coordinate limit. This is
  // not another camera clamp: camera.w/h, state, autosave and export keep the
  // exact world viewport.
  let renderScale = 1;
  let renderScaleDirty = true;
  let cameraViewportAspect = 1;
  function updateCameraViewportAspect(rect: any = null){
    const r = (rect && rect.width && rect.height) ? rect
      : (svg && typeof svg.getBoundingClientRect === 'function' ? svg.getBoundingClientRect() : null);
    if(!r || !(r.width > 0) || !(r.height > 0)) return;
    const aspect = r.width / r.height;
    if(Number.isFinite(aspect) && aspect > 0) cameraViewportAspect = aspect;
  }
  // The camera is not clamped to a display limit. Only sub-viewport minimums
  // keep gestures usable; huge finite spans are handled by shrinking
  // renderScale, never by rewriting the world camera or recentring it.
  function maxCameraWidth(){ return Infinity; }
  function maxCameraHeight(){ return Infinity; }
  const MIN_CAMERA_W = 100, MIN_CAMERA_H = 90;
  // Largest WORLD distance from the floating origin that can be written into
  // SVG after applying renderScale. Geometry is clamped in world units first,
  // then scaled, so no attribute can exceed RENDER_COORD_LIMIT.
  function renderCoordLimit(){ return RENDER_COORD_LIMIT / renderScale; }
  function rawRenderCoord(value: unknown): number {
    const L = renderCoordLimit();
    return clamp(finite(value, 0), -L, L);
  }
  function renderCoord(value: unknown): number { return renderScale * rawRenderCoord(value); }
  function renderSize(value: unknown): number { return finite(value, 0) * renderScale; }
  // Visible half-span of the camera in world units, including letterboxing.
  // Normalised to a viewport height of 1 so it works before layout and in the
  // inert VM used by the state-safety tests.
  function renderCameraHalfSpan(cam: ViewBox): number {
    const aspect = cameraViewportAspect > 0 ? cameraViewportAspect : 1;
    const w = Math.max(cam.w, MIN_CAMERA_W), h = Math.max(cam.h, MIN_CAMERA_H);
    const pitch = Math.min(aspect / w, 1 / h);
    const offX = (aspect - w * pitch) / 2, offY = (1 - h * pitch) / 2;
    if(!(pitch > 0) || !Number.isFinite(pitch)) return Math.max(w, h) / 2;
    return Math.max(w / 2 + offX / pitch, h / 2 + offY / pitch);
  }
  // Pick 2^-n <= limit/halfSpan. Powers of two make the inverse transform
  // exact and avoid float drift between the geometry, grid and camera.
  function safeRenderScale(cam: ViewBox): number {
    const halfSpan = renderCameraHalfSpan(cam) + RENDER_ORIGIN_SNAP;
    const ratio = RENDER_COORD_LIMIT / Math.max(1, halfSpan);
    if(!(ratio > 0) || !Number.isFinite(ratio) || ratio >= 1) return 1;
    const exponent = Math.max(-900, Math.floor(Math.log2(ratio)));
    return 2 ** exponent;
  }
  let renderOriginX = 0, renderOriginY = 0;
  // Set when the origin OR the render-space scale moves during a preview-only
  // camera update. Geometry must be rebased in the SAME task as the camera
  // matrix write; a queued rAF lets Chromium paint one frame with the new
  // matrix and old node positions.
  let renderOriginMoved = false;
  function rawRenderX(x: unknown): number { return finite(x, 0) - renderOriginX; }
  function rawRenderY(y: unknown): number { return finite(y, 0) - renderOriginY; }
  function renderX(x: unknown): number { return renderCoord(rawRenderX(x)); }
  function renderY(y: unknown): number { return renderCoord(rawRenderY(y)); }
  function clampRenderCoord(value: unknown): number { return renderCoord(value); }
  // Coordinates farther than the scaled safe window from the floating origin
  // would exceed Skia's coordinate limit if written into SVG at all. Skip the
  // node in the DOM, but keep it untouched in state/export/autosave; edges are
  // clipped instead of discarded, since a long edge can cross the viewport.
  function isRenderablePoint(x: unknown, y: unknown): boolean {
    const L = renderCoordLimit();
    return Math.abs(rawRenderX(x)) <= L && Math.abs(rawRenderY(y)) <= L;
  }
  function syncRenderScaleForCamera(cam: ViewBox){
    const next = safeRenderScale(cam);
    if(next !== renderScale){
      renderScale = next;
      renderScaleDirty = true;
      renderOriginMoved = true; // force same-task geometry repaint
      invalidateGridCache();
    }
  }
  // The inverse of renderScale is a power of two. Express it as a product of
  // small scale() operations (each <= 2^20) so even a 1e20-unit camera never
  // writes an SVG transform number above Skia's ~2^25 limit.
  function renderScaleInverseText(): string | null {
    if(renderScale >= 1) return null;
    let exponent = Math.round(-Math.log2(renderScale));
    const parts: string[] = [];
    while(exponent > 20){ parts.push('scale(1048576)'); exponent -= 20; }
    if(exponent > 0 || !parts.length) parts.push(`scale(${2 ** exponent})`);
    return parts.join(' ');
  }
  function syncRenderScaleDom(){
    if(!renderScaleDirty) return;
    renderScaleDirty = false;
    const text = renderScaleInverseText();
    if(sceneLayer){
      if(text === null){
        if(sceneLayer.hasAttribute('transform')) sceneLayer.removeAttribute('transform');
      } else if(sceneLayer.getAttribute('transform') !== text){
        sceneLayer.setAttribute('transform', text);
      }
      try { sceneLayer.style.setProperty('--render-scale', String(renderScale)); } catch { /* inert VM */ }
    }
    if(svg){
      const marker = String(renderScale);
      if(svg.getAttribute('data-render-scale') !== marker) svg.setAttribute('data-render-scale', marker);
    }
  }
  // Keep a camera finite and preserve its centre. There is NO upper display
  // clamp: the render-space scale adapts to the full world viewport instead of
  // truncating fitView or a loaded camera.
  function boundedCamera(camera: any): ViewBox {
    const x = finite(camera?.x, 0), y = finite(camera?.y, 0);
    const ow = finite(camera?.w, 1000), oh = finite(camera?.h, 660);
    const w = clamp(ow, MIN_CAMERA_W, maxCameraWidth());
    const h = clamp(oh, MIN_CAMERA_H, maxCameraHeight());
    const cam = { x: x + (ow - w) / 2, y: y + (oh - h) / 2, w, h };
    syncRenderScaleForCamera(cam);
    return cam;
  }
  // The box the *document* occupies: the union of every node's resolved shape,
  // not the viewport.
  //
  // These are different things and only the second belongs in a file. The camera
  // is where the user happens to be looking — zoom out and it grows without
  // limit, pan and it moves — so writing it as a graph's extent made every
  // export's bounds depend on the last scroll wheel, and a bounded graph could
  // export as arbitrarily large. This is the answer a consumer of the file
  // actually wants: where the content is, and how far it reaches.
  //
  // Size comes from the resolved visual so a node that inherits its width from
  // the type/defaults is measured at the size it is drawn, exactly like every
  // other exporter. An empty document has no extent; `w`/`h` are then 0 and
  // `x`/`y` are 0 rather than Infinity, so the value is still JSON-clean.
  function graphBounds(){
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for(const n of state.nodes){
      // Every node, including the ones the current camera cannot paint.
      //
      // isRenderablePoint is a *painting* concern: it is bounded by renderScale,
      // which the camera sets, so filtering on it made the exported extent depend
      // on where the user was looking — zoom in far enough and a far node fell
      // outside the safe window and vanished from the bounds, zoom back out and it
      // reappeared. The file has to describe the document, so it uses the
      // coordinates the document actually holds. They are finite by
      // sanitizeState, so an unrenderable node still has a real position to
      // include.
      if(!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
      const v = nodeVisual(n);
      const hw = (v.width != null ? v.width : 50) / 2, hh = (v.height != null ? v.height : 50) / 2;
      if(n.x - hw < minX) minX = n.x - hw;
      if(n.y - hh < minY) minY = n.y - hh;
      if(n.x + hw > maxX) maxX = n.x + hw;
      if(n.y + hh > maxY) maxY = n.y + hh;
    }
    if(!(maxX >= minX) || !(maxY >= minY)) return { x: 0, y: 0, w: 0, h: 0 };
    return boundedBox(minX, minY, maxX, maxY);
  }
  // A box that is safe to write into a file.
  //
  // `w` is `maxX - minX`, and two finite coordinates do not guarantee a finite
  // difference: nodes at -1e308 and 1e308 differ by 2e308, which is Infinity, and an
  // Infinity origin subtracted from a finite one is -Infinity. JSON writes those as
  // `null`, so a viewBox that was documented as numbers became unreadable while
  // every input was finite.
  //
  // The fix is confined to what is actually broken. A large-but-real extent is
  // legitimate — a graph spanning 50,000,000 units is a graph the user made, and
  // clamping it would repeat the original bug of describing something other than the
  // document — so finite values are passed through untouched. Only a non-finite one
  // is replaced: the box collapses to the part of the range that is representable,
  // which keeps the result numeric and keeps it inside coordinates that exist.
  function boundedBox(minX, minY, maxX, maxY){
    const span = (lo, hi) => {
      const w = hi - lo;
      // A FINITE span is reported as computed, including zero. Two coordinates can
      // be distinct in intent and equal in floating point — at x = 1e18 a 50-unit
      // node's left and right edges are the same double — and that is a zero-width
      // box, not an overflow. Conflating the two reported 1.7976931348623157e+308.
      if(Number.isFinite(w)) return w > 0 ? w : 0;
      // Only a non-finite span means the endpoints are beyond double precision of
      // each other. Report the largest extent a finite origin can still subtract
      // from, which is the full representable range.
      return Number.isFinite(lo) && Number.isFinite(hi) ? Number.MAX_VALUE - Math.abs(lo) : 0;
    };
    const origin = (value) => Number.isFinite(value) ? value : 0;
    return { x: origin(minX), y: origin(minY), w: span(minX, maxX), h: span(minY, maxY) };
  }
  // The visual value of every property, resolved from the element, its own type
  // style, the default type's style, and the plain default — in that order.
  //
  // This lives in the core rather than beside the renderer because it is the
  // definition of "what this element looks like", and more than one consumer needs
  // it: the renderer draws it, and append has to materialise it onto an imported
  // element before its own document's defaults disappear. Append resolving this
  // itself is how it came to copy raw defaults — and then only the *default*
  // type's style — while the renderer was doing something else.
  // A ladder step only counts when it is a value the editor can DRAW.
  //
  // The ladder used to test truthiness, so an element carrying `color:
  // 'not-a-color'` supplied its own colour and the renderer received a string that
  // is not a colour. Sanitisation usually removes those before they reach here,
  // which hid the problem — but the same resolver is what append calls to learn
  // what a foreign document drew, and that document's elements are raw. Both
  // callers must get the same answer to "what does this element look like", and
  // that answer has to be drawable, so validity is enforced here, once.
  const drawableColor = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '';
  // Shared zero-alloc size/shape resolver so nodeVisual() and graphWebglHitTest()
  // stay on the exact same precedence ladder (node -> nodeTypeStyles[n.type] ->
  // nodeTypeStyles[d.type] -> nodeDefaults). Neither reads legacy n.w/n.h.
  type NodeVisualBox = { width: any; height: any; shape: any };
  const _nvBox: NodeVisualBox = { width: undefined, height: undefined, shape: undefined };
  function applyNodeBoxFromStyles(n: any, ts: any, d: any, dts: any, out: NodeVisualBox): NodeVisualBox {
    const hasDefType = Boolean(d && d.type);
    const defW = (hasDefType && dts && dts.width != null) ? dts.width : (d ? d.width : undefined);
    const defH = (hasDefType && dts && dts.height != null) ? dts.height : (d ? d.height : undefined);
    const defShape = (hasDefType && dts && dts.shape) ? dts.shape : (d ? d.shape : undefined);
    out.width = n && n.width != null ? n.width : (ts && ts.width != null ? ts.width : defW);
    out.height = n && n.height != null ? n.height : (ts && ts.height != null ? ts.height : defH);
    out.shape = (n && n.shape) || (ts && ts.shape) || defShape;
    return out;
  }
  function nodeVisualBoxDefaults(settings = state.settings, out: NodeVisualBox = { width: undefined, height: undefined, shape: undefined }): NodeVisualBox {
    const s = settings || {};
    const d = s.nodeDefaults || {};
    const dts = d.type ? (getTypeStyle(s.nodeTypeStyles, d.type) || null) : null;
    return applyNodeBoxFromStyles(null, null, d, dts, out);
  }
  function nodeVisual(n, settings = state.settings){
    const s = settings || {};
    const d = s.nodeDefaults || {};
    const effectiveType = n.type || d.type || '';
    const ts = getTypeStyle(s.nodeTypeStyles, n.type) || {};
    const dts = getTypeStyle(s.nodeTypeStyles, d.type) || {};
    const box = applyNodeBoxFromStyles(n, ts, d, dts, _nvBox);
    return {
      shape: box.shape,
      color: drawableColor(n.color) || drawableColor(ts.color) || (d.type ? (drawableColor(dts.color) || drawableColor(d.color)) : drawableColor(d.color)),
      type: effectiveType,
      width: box.width,
      height: box.height,
      strokeColor: n.strokeColor || ts.strokeColor || (d.type ? (dts.strokeColor || d.strokeColor) : d.strokeColor),
      strokeSize: n.strokeSize != null ? n.strokeSize : (ts.strokeSize != null ? ts.strokeSize : (d.type && dts.strokeSize != null ? dts.strokeSize : d.strokeSize)),
      strokeStyle: n.strokeStyle || ts.strokeStyle || (d.type ? (dts.strokeStyle || d.strokeStyle) : d.strokeStyle),
      labelColor: n.labelColor || ts.labelColor || (d.type ? (dts.labelColor || d.labelColor) : d.labelColor),
      labelSize: n.labelSize != null ? n.labelSize : (ts.labelSize != null ? ts.labelSize : (d.type && dts.labelSize != null ? dts.labelSize : d.labelSize)),
      labelPosition: n.labelPosition || ts.labelPosition || (d.type ? (dts.labelPosition || d.labelPosition) : d.labelPosition),
      labelFont: n.labelFont || ts.labelFont || (d.type ? (dts.labelFont || d.labelFont) : d.labelFont)
    };
  }
  function edgeVisual(e, settings = state.settings){
    const s = settings || {};
    const d = s.edgeDefaults || {};
    const effectiveType = e.type || d.type || '';
    const ts = getTypeStyle(s.edgeTypeStyles, e.type) || {};
    const dts = getTypeStyle(s.edgeTypeStyles, d.type) || {};
    return {
      color: drawableColor(e.color) || drawableColor(ts.color) || (d.type ? (drawableColor(dts.color) || drawableColor(d.color)) : drawableColor(d.color)),
      type: effectiveType,
      strokeSize: e.strokeSize != null ? e.strokeSize : (ts.strokeSize != null ? ts.strokeSize : (d.type && dts.strokeSize != null ? dts.strokeSize : d.strokeSize)),
      strokeStyle: e.strokeStyle || ts.strokeStyle || (d.type ? (dts.strokeStyle || d.strokeStyle) : d.strokeStyle),
      arrowSize: e.arrowSize != null ? e.arrowSize : (ts.arrowSize != null ? ts.arrowSize : (d.type && dts.arrowSize != null ? dts.arrowSize : d.arrowSize ?? DEFAULT_ARROW_SIZE)),
      labelColor: e.labelColor || ts.labelColor || (d.type ? (dts.labelColor || d.labelColor) : d.labelColor),
      labelSize: e.labelSize != null ? e.labelSize : (ts.labelSize != null ? ts.labelSize : (d.type && dts.labelSize != null ? dts.labelSize : d.labelSize)),
      labelFont: e.labelFont || ts.labelFont || (d.type ? (dts.labelFont || d.labelFont) : d.labelFont)
    };
  }
  // One floating origin for every surface inside the scene. It changes only
  // when the camera centre moves past a 1e6 snap boundary, so ordinary
  // pans/zooms are still a single matrix write; crossing one forces a geometry
  // repaint. Snapping to the CENTRE keeps both ends of a huge Fit centred in
  // the scaled safe window.
  function ensureRenderOrigin(camera: any){
    const cam = boundedCamera(camera);
    const ox = Math.round((cam.x + cam.w / 2) / RENDER_ORIGIN_SNAP) * RENDER_ORIGIN_SNAP;
    const oy = Math.round((cam.y + cam.h / 2) / RENDER_ORIGIN_SNAP) * RENDER_ORIGIN_SNAP;
    if(ox !== renderOriginX || oy !== renderOriginY){
      renderOriginX = ox; renderOriginY = oy;
      setAttr(svg, 'data-render-origin', `${ox},${oy}`);
      renderOriginMoved = true;
      invalidateGridCache();
    }
    return cam;
  }
  // The camera as seen by the SVG: world position rebased onto the floating
  // origin. cameraDeltaMatrix()/updateGridBackground() consume this, while
  // state.viewBox, exports, hit tests and snapshots stay in world coordinates.
  function renderCamera(camera: any = currentCamera()): ViewBox {
    const cam = ensureRenderOrigin(camera);
    return { x: cam.x - renderOriginX, y: cam.y - renderOriginY, w: cam.w, h: cam.h };
  }
  const esc = (value: unknown): string => String(value ?? '').replace(/[&<>'"]/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[character]));
  // === In-app dialogs ===
  // Native prompt()/confirm()/alert() block the whole tab, cannot be themed,
  // ignore the document language and are suppressed in some embeds. These
  // helpers reuse the app's modal pattern instead: role=dialog, aria-modal,
  // a focus trap, Escape to cancel and focus restored to the trigger.
  type DialogOptions = {
    title: string;
    message?: string;
    input?: { value?: string; placeholder?: string; maxLength?: number; label?: string };
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
  };
  let dialogEl: HTMLElement | null = null;
  let dialogResolve: ((value: string | boolean | null) => void) | null = null;
  let dialogReturnFocus: HTMLElement | null = null;
  let dialogCleanup: (() => void) | null = null;
  function cycleDialogTab(dialog: HTMLElement, ev: KeyboardEvent){
    if(ev.key !== 'Tab') return;
    // Read the current stops: preset cards and toast dismiss buttons can be
    // added or removed while the dialog is open. The dialog itself isn't a stop.
    const stops = $$('button,input,select,textarea,a[href],[tabindex]', dialog).filter(isKeyboardVisible);
    const first = stops[0], last = stops[stops.length - 1];
    const active = document.activeElement;
    if(stops.includes(active) && active !== (ev.shiftKey ? first : last)) return;
    ev.preventDefault();
    (ev.shiftKey ? last : first)?.focus();
  }
  // A heading click can park focus on the dialog or body. Listen on the
  // document until close, and yield to any modal stacked above this one.
  function trapFallbackDialog(dialog: HTMLElement, isTop: () => boolean, primary: HTMLElement, cancel: () => void): () => void {
    const onKeyDown = (ev: KeyboardEvent) => {
      if(!isTop()) return;
      if(ev.key === 'Escape'){ ev.preventDefault(); ev.stopPropagation(); cancel(); }
      else cycleDialogTab(dialog, ev);
    };
    const onFocusIn = (ev: FocusEvent) => {
      if(isTop() && !dialog.contains(ev.target as Node)) primary.focus({preventScroll:true});
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }
  // While a modal dialog is open it owns the keyboard: the global shortcut
  // handlers (undo/redo/clipboard/delete/mode keys) must stay inert, or a
  // Ctrl+Z landing mid-confirm would revert history under the dialog and the
  // pending confirm would then apply itself to the reverted document.
  function uiDialogOpen(): boolean { return dialogEl !== null || presetsOpen(); }
  function closeDialog(result: string | boolean | null = null){
    if(!dialogEl) return;
    // Detach the document-level listeners *before* restoring focus: they pull
    // focus back into the dialog, which must not fight the hand-off.
    dialogCleanup?.();
    dialogCleanup = null;
    const resolve = dialogResolve;
    // A native modal must leave the top layer before its element is removed.
    const active = dialogEl as HTMLDialogElement;
    if(active.open && typeof active.close === 'function') active.close();
    dialogEl.remove();
    dialogEl = null;
    dialogResolve = null;
    if(dialogReturnFocus?.isConnected) dialogReturnFocus.focus({preventScroll:true});
    dialogReturnFocus = null;
    resolve?.(result);
  }
  function showDialog(options: DialogOptions): Promise<string | boolean | null> {
    closeDialog(null); // only one dialog at a time
    return new Promise(resolve => {
      dialogResolve = resolve;
      dialogReturnFocus = document.activeElement as HTMLElement;
      const wantsInput = Boolean(options.input);
      // Native <dialog> provides inert background, focus containment, top-layer
      // rendering and platform dismissal. The div path is only a fallback for
      // environments without showModal() (notably jsdom in our tests).
      const nativeDialog = typeof (window as any).HTMLDialogElement === 'function'
        && typeof (window as any).HTMLDialogElement.prototype.showModal === 'function';
      const dialog = document.createElement(nativeDialog ? 'dialog' : 'div') as HTMLElement;
      dialog.className = 'app-dialog';
      if(!nativeDialog){
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
      }
      dialog.setAttribute('aria-labelledby', 'appDialogTitle');
      if(options.message) dialog.setAttribute('aria-describedby', 'appDialogMessage');
      const inputId = 'appDialogInput';
      dialog.innerHTML = `
        <form class="app-dialog-card">
          <h2 id="appDialogTitle" class="app-dialog-title">${esc(options.title)}</h2>
          ${options.message ? `<p id="appDialogMessage" class="app-dialog-message">${esc(options.message)}</p>` : ''}
          ${wantsInput ? `<div class="app-dialog-field"><input id="${inputId}" class="app-dialog-input" type="text" autocomplete="off" spellcheck="false" aria-label="${esc(options.input?.label || options.title)}" maxlength="${Number(options.input?.maxLength) || 200}" placeholder="${esc(options.input?.placeholder || '')}" value="${esc(options.input?.value || '')}"></div>` : ''}
          <div class="app-dialog-actions">
            <button type="button" class="btn small" data-dialog-cancel>${esc(options.cancelLabel || I18N.t('dialog_cancel'))}</button>
            <button type="submit" class="btn small ${options.danger ? 'danger' : 'good'}" data-dialog-ok>${esc(options.confirmLabel || I18N.t('dialog_ok'))}</button>
          </div>
        </form>`;
      document.body.appendChild(dialog);
      dialogEl = dialog;
      if(nativeDialog) (dialog as HTMLDialogElement).showModal();
      const input = dialog.querySelector<HTMLInputElement>('#' + inputId);
      const form = dialog.querySelector('form');
      const primary: HTMLElement = input || $('[data-dialog-ok]', dialog);
      const finish = (result: string | boolean | null) => closeDialog(result);
      const cancel = () => finish(wantsInput ? null : false);
      form?.addEventListener('submit', ev => {
        ev.preventDefault();
        finish(wantsInput ? (input?.value ?? '') : true);
      });
      dialog.querySelector('[data-dialog-cancel]')?.addEventListener('click', cancel);
      dialog.addEventListener('pointerdown', ev => { if(ev.target === dialog) cancel(); });
      if(nativeDialog){
        // Esc and the platform's back gesture fire `cancel`; let the shared
        // close path resolve the promise and restore focus exactly once.
        dialog.addEventListener('cancel', ev => { ev.preventDefault(); cancel(); });
      } else {
        dialogCleanup = trapFallbackDialog(dialog, () => dialogEl === dialog, primary, cancel);
      }
      // The dialog is already open. A deferred focus could undo the user's
      // first Tab (showModal may have focused the input synchronously).
      primary.focus();
      input?.select();
    });
  }
  /** Replace window.confirm with an in-app, translated, focus-trapped dialog. */
  async function uiConfirm(message: string, options: { title?: string; confirmLabel?: string; danger?: boolean } = {}): Promise<boolean> {
    return (await showDialog({
      title: options.title || I18N.t('dialog_confirm_title'),
      message,
      confirmLabel: options.confirmLabel,
      danger: options.danger
    })) === true;
  }
  /** Replace window.prompt: resolves to the text, or null when cancelled. */
  async function uiPrompt(title: string, message: string, value = '', maxLength = 80): Promise<string | null> {
    const result = await showDialog({ title, message, input: { value, maxLength } });
    return typeof result === 'string' ? result : null;
  }

  const canvasWrap = $('#canvasWrap');
  const svg = $('#graphCanvas');
  const gridLayer = $('#gridLayer');
  const gridLines = $('#gridLines');
  const gridMinorLines = $('#gridMinorLines');
  const gridMajorLines = $('#gridMajorLines');
  let viewportObserverActive = false;
  updateCameraViewportAspect();
  if(typeof window !== 'undefined' && typeof window.addEventListener === 'function'){
    window.addEventListener('resize', () => { if(typeof invalidateViewportRect === 'function') invalidateViewportRect(); updateCameraViewportAspect(); }, { passive: true });
    window.addEventListener('scroll', () => { if(typeof invalidateViewportRect === 'function') invalidateViewportRect(); }, { passive: true });
  }
  if(typeof ResizeObserver !== 'undefined' && svg && typeof svg.getBoundingClientRect === 'function'){
    try {
      new ResizeObserver(() => { if(typeof invalidateViewportRect === 'function') invalidateViewportRect(); updateCameraViewportAspect(); }).observe(svg);
      viewportObserverActive = true;
    } catch { /* non-DOM test context */ }
  }
  function isCanvasOverlayControl(target: any){
    return Boolean(target?.closest?.('.canvas-hud, .zoom-controls, .mode-fab, .edge-tools, .sel-tools, .gizmo-tools'));
  }
  // #cameraLayer is the ONE camera surface: an SVG <g> inside the canvas. Both
  // gesture previews and committed cameras write the same matrix here, so there
  // is no second surface, no compositor handoff and no clipped world content.
  const cameraLayer = $('#cameraLayer');
  const sceneLayer = $('#sceneLayer');
  const edgesLayer = $('#edgesLayer');
  const nodesLayer = $('#nodesLayer');
  const dragLine = $('#dragLine');
  const selectionOverlayLayer = $('#selectionOverlayLayer');
  const gizmoLayer = $('#gizmoLayer');

  const NODE_SHAPES = GraphPatchCore.NODE_SHAPES;
  // QVGE-compatible stroke styles: must match CUtils::textToPenStyle mapping
  // none=NoPen, solid=SolidLine, dashed=DashLine, dotted=DotLine, dashdot=DashDotLine, dashdotdot=DashDotDotLine
  const STROKE_STYLES = GraphPatchCore.STROKE_STYLES;
  const LABEL_POSITIONS = GraphPatchCore.LABEL_POSITIONS;
  const LABEL_POLICIES = ['auto','on','off'];
  // Maximum number of custom attribute definitions the editor will hold.
  const CUSTOM_DEFINITIONS_MAX = 2000;
  // Finds the first free "<base>_<n>" id for a re-created definition. No id is
  // reserved in the editor (the exporter marks its own definitions, so a name
  // like `direction` cannot collide with a built-in key) — the only constraint
  // is uniqueness against the ids already in play.
  function uniqueCustomAttributeId(base: string, taken: Set<string>): string {
    for(let n = 1; n < 1000; n++){
      const candidate = `${base.slice(0, 120)}_${n}`;
      if(!taken.has(candidate)){
        taken.add(candidate);
        return candidate;
      }
    }
    const fallback = `${base.slice(0, 110)}_${Math.floor(Math.random() * 1e6)}`;
    taken.add(fallback);
    return fallback;
  }
  // Identity for an origin that may be arbitrarily long. Capping it (any
  // finite cap) conflates foreign keys that differ only past the cap, so a
  // long origin is stored as a deterministic fingerprint of the FULL string
  // instead. Origins at or below ORIGIN_IDENTITY_MAX pass through verbatim,
  // so ordinary documents are byte-identical to before.
  //
  // Two identities may never coincide, so the wire must distinguish them:
  // Fingerprints are tagged with U+0001 (XML cannot express it), and every
  // origin that crosses a document boundary travels in exactly one of two
  // unambiguous spellings: 'h106:' + 28 hex is a token (a long key's
  // fingerprint), 'l106:' + percent-encoding is a literal. Ordinary literal
  // origins stay verbatim unless their own spelling would be ambiguous, so
  // existing exports are byte-stable; anything else is escaped. A LITERAL
  // can therefore never decode as a token, and vice versa.
  //
  // Trusted storage (localStorage, our own undo snapshots) keeps the raw
  // token spelling and passes it through verbatim (originIdentity below).
  // Foreign input (files, pastes, clipboard payloads) goes through
  // originFromForeign, which never stores a raw marker-shaped string —
  // JSON admits U+0001, so a foreign payload may not mint a token by
  // carrying one (an earlier hole); non-token markers are re-tagged instead.
  const ORIGIN_IDENTITY_MAX = 256;
  const FP_MARK = '\u0001';
  const FP_HEX_RE = /^[0-9a-f]{28}$/;
  const isFpToken = (s: string): boolean => s.length === 29 && s.charAt(0) === FP_MARK && FP_HEX_RE.test(s.substring(1));
  const fp106 = (str: string): string =>
    FP_MARK + cyrb53(str, 0).toString(16).padStart(14, '0') + cyrb53(str, 0x9e3779b9).toString(16).padStart(14, '0');
  function cyrb53(str: string, seed: number): number {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }
  // Trusted ingresses (our own persisted state): token-shaped strings are our
  // fingerprints and pass through verbatim (idempotent); any other marker-
  // shaped residue is re-tagged deterministically. Idempotent on stored state.
  function originIdentity(value: unknown): string {
    const s = String(value ?? '').trim();
    if(s.charAt(0) === FP_MARK) return isFpToken(s) ? s : fp106(s);
    if(s.length <= ORIGIN_IDENTITY_MAX) return s;
    return fp106(s);
  }
  const WIRE_TOKEN_RE = /^h106:[0-9a-f]{28}$/;
  const WIRE_AMBIGUOUS_LITERAL_RE = /^(h106:[0-9a-f]{28}|l106:)/;
  const pctDecode = (s: string): string | null => {
    try { return decodeURIComponent(s); } catch { return null; }
  };
  // Identity of a foreign KEY ID — never a wire claim: verbatim within the
  // bound, a fingerprint past it, and any marker-shaped input is re-tagged
  // (a JSON payload may not mint a token by carrying one).
  const literalForeignIdentity = (value: unknown): string => {
    const s = String(value ?? '').trim();
    if(s.charAt(0) === FP_MARK || s.length > ORIGIN_IDENTITY_MAX) return fp106(s);
    return s;
  };
  // Decode the wire spelling back to a stored identity. Token spellings mint
  // tokens (the designed identity channel); escaped literals round-trip to the
  // exact stored string; anything unrecognized returns null.
  function decodeOriginWire(s: string): string | null {
    if(WIRE_TOKEN_RE.test(s)) return FP_MARK + s.substring(5);
    if(s.startsWith('l106:')){
      const decoded = pctDecode(s.substring(5));
      if(decoded === null) return null;
      return literalForeignIdentity(decoded);
    }
    return null;
  }
  // Foreign ingresses (files, pastes, clipboard): the wire spelling decodes,
  // raw marker-shaped input is re-tagged (JSON admits U+0001 — a foreign
  // payload may not mint a token), and anything else follows the verbatim /
  // fingerprint rule for literals.
  function originFromForeign(value: unknown): string {
    const s = String(value ?? '').trim();
    const wire = decodeOriginWire(s);
    if(wire !== null) return wire;
    return literalForeignIdentity(s);
  }
  // Export spelling (GraphML qvge:origin and JSON origin fields): total and
  // injective — a token is h106:+hex, an ordinary literal stays verbatim, and
  // any literal whose spelling would decode as a token (or as another escape)
  // is percent-escaped. Raw marker-shaped leftovers are escaped too — U+0001
  // is never emitted.
  function originForWire(origin: unknown): string {
    const s = String(origin ?? '');
    if(isFpToken(s)) return 'h106:' + s.substring(1);
    if(s.charAt(0) === FP_MARK) return 'l106:' + encodeURIComponent(s);
    if(s.length <= ORIGIN_IDENTITY_MAX && !WIRE_AMBIGUOUS_LITERAL_RE.test(s)) return s;
    return 'l106:' + encodeURIComponent(s);
  }

  // Custom-value maps must carry their keys as OWN properties: a user-chosen
  // id like "__proto__" must never mutate a prototype or shadow inherited
  // members. Everything the app creates is already null-prototyped; this copies
  // legacy ordinary objects (e.g. from JSON.parse) into safe maps.
  function ownKeyRecord(value: unknown): AnyRecord {
    if(isRecord(value) && Object.getPrototypeOf(value) === null) return value;
    const out: AnyRecord = Object.create(null);
    if(isRecord(value)) for(const key of Object.keys(value)) out[key] = value[key];
    return out;
  }
  const EDGE_DIRECTIONS = ['directed','mutual','undirected'];
  const DEFAULT_ARROW_SIZE = 12;
  const ARROW_SIZE_MIN = 4, ARROW_SIZE_MAX = 40;
  function normalizeDirection(raw: any): string {
    if(raw === true || raw === 'true' || raw === 1 || raw === '1') return 'directed';
    if(raw === false || raw === 'false' || raw === 0 || raw === '0') return 'undirected';
    const s = String(raw ?? '').trim().toLowerCase();
    if(!s) return 'directed';
    if(s === 'directed' || s === 'forward' || s === 'true' || s === '1' || s === 'directed (one end)') return 'directed';
    if(s === 'mutual' || s === 'both' || s === 'bidirected' || s === 'bidirectional' || s === 'mutual (both ends)') return 'mutual';
    if(s === 'undirected' || s === 'none' || s === 'false' || s === '0' || s === 'undirected (no ends)') return 'undirected';
    if(['directed','mutual','undirected'].includes(s)) return s;
    if(s.startsWith('bi')) return 'mutual';
    return 'directed';
  }
  function edgeDirection(e: any): string {
    // Canonical field is e.direction, legacy is e.directed (boolean or string)
    const raw = (e && (e.direction ?? e.directed));
    return normalizeDirection(raw);
  }
  function edgeHasEndArrow(e: any): boolean {
    const d = edgeDirection(e);
    return d === 'directed' || d === 'mutual';
  }
  function edgeHasStartArrow(e: any): boolean {
    return edgeDirection(e) === 'mutual';
  }
  function edgeIsUndirected(e: any): boolean {
    return edgeDirection(e) === 'undirected';
  }
  // ---- GraphML keys: the importer's own read surface ----
  //
  // Two rounds of review asked for opposite answers on the same <key>
  // (id="fillcolor" attr.name="fillcolor" for="node"):
  //   * a definition the user made, exported by us, must come back;
  //   * a foreign key with that name must not appear as a definition, because
  //     the importer reads `fillcolor` as the node colour.
  // The bytes are identical, so no rule over (id, name, scope) can decide it.
  // Only the writer knows, so the exporter marks its own definitions
  // (qvge:custom) and everything unmarked is classified by the one question
  // left: does the importer read this attr.name as a built-in for this scope?
  // If it does, the key feeds a built-in field and cannot be a definition.
  let graphmlSchemaSource: (() => GraphmlSchema) | null = null;
  function registerGraphmlSchema(source: () => GraphmlSchema): void {
    graphmlSchemaSource = source;
  }
  function graphmlSchema(): GraphmlSchema {
    return graphmlSchemaSource ? graphmlSchemaSource() : {readNames: []};
  }
  // Could an unmarked key bind to one of our built-in fields? A key declared
  // without `for` (GraphML's default is "all") may apply to any scope, so it is
  // built-in when the name is read on *any* scope — otherwise a foreign key
  // named `label` would be reported as a definition while still setting labels.
  function isBuiltinGraphmlKey(name: string, scope: string): boolean {
    const wanted = String(name || '').toLowerCase();
    const anyScope = scope === 'all';
    return graphmlSchema().readNames.some(([readName, readScope]) =>
      readName === wanted && (anyScope || readScope === scope));
  }

  const FONT_FAMILIES = ['Inter','ui-sans-serif','ui-serif','ui-monospace','Arial','Helvetica','Times New Roman','Courier New'];

  const defaultState = (): GraphState => ({
    title: 'untitled', mode: 'select', selectTool: 'single', selectCombine: 'replace', nextNode: 1, nextEdge: 1,
    nodes: [], edges: [], customAttributes: [], graphCustom: Object.create(null),
    selected: null, selection: {nodes: [], edges: []},
    settings: {
      // Edit-tab node placement (primary for newly added nodes)
      nodeShape:'circle', nodeColor:'#0ea5e9',
      nodeWidth:50, nodeHeight:50,
      nodeStrokeColor:'#e2e8f0', nodeStrokeSize:2.2, nodeStrokeStyle:'solid',
      nodeType:'', nodeLabelColor:'#f8fafc', nodeLabelFont:'Inter', nodeLabelSize:13, nodeLabelPosition:'center',
      // Edit-tab edge defaults (primary for newly added edges) — QVGE uses direction string
      directed:true, direction:'directed', edgeWeight:'1', edgeLabel:'',
      edgeType:'', edgeColor:'#94a3b8', edgeStrokeSize:2.4, edgeStrokeStyle:'solid',
      edgeArrowSize: DEFAULT_ARROW_SIZE,
      edgeLabelColor:'#dbeafe', edgeLabelFont:'Inter', edgeLabelSize:12,
      // Pending custom property values applied to newly created nodes/edges
      // (Edit-tab "Node placement" / "New edge defaults" sections).
      nodeCustom: Object.create(null), edgeCustom: Object.create(null),
      snap:false, snapX:false, snapY:false, gridSize:40, gridSizeX:40, gridSizeY:40,
      autosave:true, matrixLimit:90, edgeListPageSize:250, matrixDimension:0, brushDiameter:80,
      // Rendering backend. 'svg' is the default and always-available DOM/SVG
      // renderer. 'webgl' opts into the canvas/WebGL renderer for the graph
      // canvas, adjacency matrix, and edge list; it falls back to 'svg' when
      // WebGL is unavailable or fails at runtime.
      renderBackend: 'svg',
      // Hit-testing for selection: 'any' selects nodes/edges by any part of
      // them; 'center' selects only at the exact centre of a node/edge.
      hitTestMode: 'any',
      inheritDefaults: true,
      noLabel: false, // when true, new nodes are created with empty labels
      // Copy/paste: when true, pasting preserves edges that have only one endpoint in the clipboard if the other endpoint exists in the graph
      copyPreserveExternal: true,
      // Visible range: filters matrix, edge list, and graph canvas to nodes within [start, end] by order.
      // -1 end means "to last". -1 start means "show all".
      visibleRange: {start: -1, end: -1},
      // Canvas background and grid colors
      canvasBgColor:'#020617', gridMinorColor:'#94a3b8', gridMajorColor:'#94a3b8', gridMinorAlpha:0.105, gridMajorAlpha:0.16,
      graphDefaults: {
        labelsPolicy: 'auto',
        // Label halo: 'outline' = paint-order stroke around glyphs,
        // 'plate' = rounded background rect behind the text, 'none' = bare text.
        labelOutline: 'outline',
        labelOutlineColor: '#020617',
        labelOutlineWidth: 4,
        edgeWeightMode: 'number', // 'none' | 'number' | 'color' | 'width'
        edgeWeightMin: 1, edgeWeightMax: 10,
        edgeWeightCorr: 'linear', // 'linear' | 'log' | 'exp' | 'sqrt'
        edgeWidthMin: 1, edgeWidthMax: 8,
        edgeWeightColorLow: '#22d3ee', edgeWeightColorHigh: '#f59e0b'
      },
      nodeDefaults: {
        type:'', color:'#0ea5e9', labelColor:'#f8fafc', labelFont:'Inter', labelSize:13,
        labelPosition:'center', shape:'circle', width:50, height:50,
        strokeColor:'#e2e8f0', strokeSize:2.2, strokeStyle:'solid'
      },
      edgeDefaults: {
        type:'', color:'#94a3b8', labelColor:'#dbeafe', labelFont:'Inter', labelSize:12,
        strokeSize:2.4, strokeStyle:'solid', arrowSize: DEFAULT_ARROW_SIZE
      },
      // Per-type style overrides: { 'typeName': { color, shape, width, height, ... }, ... }
      nodeTypeStyles: Object.create(null),
      edgeTypeStyles: Object.create(null),
      // Style presets: saved visual styles that can be applied to selection.
      // Each preset: { name, node?: {...style}, edge?: {...style} }
      stylePresets: []
    },
    viewBox: { x:-500, y:-330, w:1000, h:660 }
  });
  let state: GraphState = defaultState();
  interface HistoryEntry {
    nodes: GraphNode[];
    nodeKc: Int32Array;
    nodeBytes: Int32Array;
    nodesBytes: number;
    edges: GraphEdge[];
    edgeKc: Int32Array;
    edgeBytes: Int32Array;
    edgesBytes: number;
    ctrlMeta: string;
    dynMeta: string;
    bytes: number;
  }
  let appHistory: HistoryEntry[] = [], appHistoryIndex = -1;
  // Edit generation, not a history index: in-progress form/gesture edits and
  // snapshot restores invalidate async work without creating an undo entry.
  let documentRev = 0;
  let renderQueued = false, matrixTimer = null, saveTimer = null, edgeOffsetCache = null;
  let drag = null, pan = null, edgeDraft = null, pendingEdgeFrom = null, pendingNodeTap = null, pinch = null, selectDraft = null, spaceDown = false;
  const activePointers = new Map();
  // Clipboard for copy/paste of nodes+edges
  // The clipboard payload carries the definitions of every custom attribute
  // it references, so pasting into a document that lacks them can re-create
  // them. Existing definitions win on id conflicts.
  let clipboardData: { nodes: GraphNode[]; edges: GraphEdge[]; externalEdges: GraphEdge[]; customAttributes?: { id: string; scope: 'graph' | 'node' | 'edge' | 'all'; type: string; name?: string; origin?: string }[] } | null = null;
  let pasteOffsetCount = 0;
  // UI hook installed by the UI layer (80-ui.ts). Renderers that rebuild
  // controls call it instead of reaching for a global, so modules stay
  // decoupled without leaking implementation state onto `window`.
  let syncUiHooks: (() => void) | null = null;

  function snapshot(){
    const vb = currentCamera(); // persist active camera without forcing a mid-gesture SVG commit
    return JSON.stringify({
      title:state.title, mode:state.mode, selectTool:state.selectTool, selectCombine:state.selectCombine, nextNode:state.nextNode, nextEdge:state.nextEdge,
      nodes:state.nodes, edges:state.edges, customAttributes:state.customAttributes, graphCustom:state.graphCustom, settings:state.settings, viewBox:vb,
      // Preserve user focus across undo/redo so editing the same object stays ergonomic
      selected:state.selected, selection:state.selection
    });
  }
  // Invalidate at the document write, even if history waits for blur (e.g. a
  // title or colour edit). DOM input and autosave also serve camera drafts and
  // other UI state, so neither is itself evidence of an edit.
  function saveLiveDocumentEdit(){
    documentRev++;
    saveSoon();
  }
  function applySnapshot(raw){
    cancelZoomPreview();
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const data = isRecord(parsed) ? parsed : {};
    documentRev++;
    const sane = sanitizeState(data);
    // Restore selection if it survives sanitization (nodes/edges still exist)
    const savedSel = data.selected, savedSelection = data.selection;
    state = {...state, ...sane, selected:null, selection:{nodes:[], edges:[]}};
    if(isRecord(savedSel) && isRecord(savedSelection)){
      const nodeIdSet = new Set(state.nodes.map(n => n.id));
      const edgeIdSet = new Set(state.edges.map(e => e.id));
      const validNodes = (Array.isArray(savedSelection.nodes) ? savedSelection.nodes : []).filter(id => nodeIdSet.has(id));
      const validEdges = (Array.isArray(savedSelection.edges) ? savedSelection.edges : []).filter(id => edgeIdSet.has(id));
      state.selection = {nodes: validNodes, edges: validEdges};
      if(savedSel.type === 'node' && nodeIdSet.has(savedSel.id)) state.selected = {type:'node', id:String(savedSel.id)};
      else if(savedSel.type === 'edge' && edgeIdSet.has(savedSel.id)) state.selected = {type:'edge', id:String(savedSel.id)};
      else if(validNodes.length) state.selected = {type:'node', id:validNodes[0]};
      else if(validEdges.length) state.selected = {type:'edge', id:validEdges[0]};
    }
    // Selection cache lives in 30-graph-editing.ts; bump it if present so
    // selectedNodeIds/selectedEdgeIds don't return stale Sets after undo/redo/import.
    try { if(typeof invalidateSelectionCache === 'function') invalidateSelectionCache(); } catch {}
    try { if(typeof selCacheRev !== 'undefined') selCacheRev++; } catch {}
    syncControls();
    persistAutosavePreference(Boolean(state.settings.autosave));
    queueRender(true, true);
    saveSoon();
  }
  // History is bounded both by entry count and by total serialized size:
  // snapshots of large graphs can be megabytes each, and a byte cap keeps
  // memory and eviction cost predictable where an entry cap alone would not.
  const HISTORY_MAX_ENTRIES = 100;
  const HISTORY_MAX_BYTES = 48 * 1024 * 1024;
  // History entries store immutable clones of nodes/edges so consecutive edits
  // share unchanged objects structurally instead of JSON.stringify'ing the
  // entire graph on every edit (and undo/redo restores without JSON.parse +
  // sanitizeState). `bytes` tracks estimated serialized UTF-16 byte size so
  // HISTORY_MAX_BYTES keeps the same eviction budget.
  const _hasOwn = Object.prototype.hasOwnProperty;
  const _KNOWN_NODE_KEYS = new Set(['id','label','x','y','shape','color','type','order','width','height','w','h','strokeColor','strokeSize','strokeStyle','labelColor','labelSize','labelPosition','labelFont','custom','hidden']);
  const _KNOWN_EDGE_KEYS = new Set(['id','from','to','label','directed','direction','type','weight','color','strokeSize','strokeStyle','arrowSize','labelColor','labelSize','labelFont','custom','order','hidden']);
  function sameHistoryCustom(a: any, b: any): boolean {
    if(a === b) return true;
    if(!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    if(ka.length !== kb.length) return false;
    for(let i = 0; i < ka.length; i++){
      const k = ka[i];
      if(!_hasOwn.call(b, k) || a[k] !== b[k]) return false;
    }
    return true;
  }
  function cloneHistoryRecord(src: any, isNode: boolean): { dst: any; kc: number; bytes: number } {
    const known = isNode ? _KNOWN_NODE_KEYS : _KNOWN_EDGE_KEYS;
    const dst: any = {};
    let kc = 0, bytes = 2, knownOnly = true;
    for(const k in src){
      if(!_hasOwn.call(src, k)) continue;
      const v = src[k];
      if(v === undefined) continue;
      if(!known.has(k)) knownOnly = false;
      kc++;
      bytes += k.length * 2 + 6;
      if(k === 'custom' && v && typeof v === 'object'){
        const c: any = Object.create(null);
        const ks = Object.keys(v);
        for(let i = 0; i < ks.length; i++){
          const ck = ks[i], cv = v[ck];
          c[ck] = cv;
          bytes += ck.length * 2 + (typeof cv === 'string' ? cv.length * 2 + 8 : 16);
        }
        dst.custom = c;
      } else if(v && typeof v === 'object'){
        const s = JSON.stringify(v);
        dst[k] = JSON.parse(s);
        bytes += s.length * 2;
      } else {
        dst[k] = v;
        bytes += typeof v === 'string' ? v.length * 2 + 4 : 12;
      }
    }
    if(isNode){
      // Match sanitizeState's always-present base fields on restore/export.
      if(dst.label === undefined){ dst.label = ''; kc++; bytes += 16; }
      if(dst.shape === undefined){ dst.shape = ''; kc++; bytes += 16; }
      if(dst.color === undefined){ dst.color = ''; kc++; bytes += 16; }
      if(dst.type === undefined){ dst.type = ''; kc++; bytes += 14; }
    } else {
      if(dst.label === undefined){ dst.label = ''; kc++; bytes += 16; }
      if(dst.type === undefined){ dst.type = ''; kc++; bytes += 14; }
      if(dst.direction === undefined){
        const hadDirected = dst.directed !== undefined;
        const dir = normalizeDirection(dst.directed);
        dst.direction = dir; dst.directed = dir !== 'undirected';
        kc += hadDirected ? 1 : 2; bytes += hadDirected ? 24 : 44;
      }
    }
    // Negative key count flags presence of an extra/non-standard key so equality
    // falls back to the generic property loop.
    return { dst, kc: knownOnly ? kc : -kc, bytes };
  }
  function sameHistoryRecordGeneric(live: any, snap: any, snapKcRaw: number): boolean {
    const snapKc = snapKcRaw < 0 ? -snapKcRaw : snapKcRaw;
    let n = 0;
    for(const k in live){
      if(!_hasOwn.call(live, k)) continue;
      const v = live[k];
      if(v === undefined) continue;
      n++;
      if(n > snapKc) return false;
      const sv = snap[k];
      if(v === sv && _hasOwn.call(snap, k)) continue;
      if(k === 'custom') { if(!sameHistoryCustom(v, sv)) return false; continue; }
      if(v && sv && typeof v === 'object'){ if(JSON.stringify(v) !== JSON.stringify(sv)) return false; continue; }
      if(typeof v === 'number' && typeof sv === 'number' && v !== v && sv !== sv) continue;
      return false;
    }
    return n === snapKc;
  }
  function sameHistoryNode(a: any, b: any, bKc: number, exact = false): boolean {
    if(bKc < 0) return sameHistoryRecordGeneric(a, b, bKc);
    if(a.id !== b.id || a.x !== b.x || a.y !== b.y
      || (exact ? (a.label !== b.label || a.shape !== b.shape || a.color !== b.color || a.type !== b.type)
        : ((a.label ?? '') !== (b.label ?? '') || (a.shape ?? '') !== (b.shape ?? '') || (a.color ?? '') !== (b.color ?? '') || (a.type ?? '') !== (b.type ?? '')))
      || a.order !== b.order || a.width !== b.width || a.height !== b.height
      || a.w !== b.w || a.h !== b.h || a.strokeColor !== b.strokeColor || a.strokeSize !== b.strokeSize
      || a.strokeStyle !== b.strokeStyle || a.labelColor !== b.labelColor || a.labelSize !== b.labelSize
      || a.labelPosition !== b.labelPosition || a.labelFont !== b.labelFont || a.hidden !== b.hidden) return false;
    if(a.custom !== undefined || b.custom !== undefined) return sameHistoryCustom(a.custom, b.custom);
    return true;
  }
  function sameHistoryEdge(a: any, b: any, bKc: number, exact = false): boolean {
    if(bKc < 0) return sameHistoryRecordGeneric(a, b, bKc);
    if(a.id !== b.id || a.from !== b.from || a.to !== b.to || a.directed !== b.directed
      || a.direction !== b.direction
      || (exact ? (a.label !== b.label || a.type !== b.type)
        : ((a.label ?? '') !== (b.label ?? '') || (a.type ?? '') !== (b.type ?? '')))
      || a.weight !== b.weight || a.color !== b.color
      || a.strokeSize !== b.strokeSize || a.strokeStyle !== b.strokeStyle || a.arrowSize !== b.arrowSize
      || a.labelColor !== b.labelColor || a.labelSize !== b.labelSize || a.labelFont !== b.labelFont
      || a.order !== b.order || a.hidden !== b.hidden) return false;
    if(a.custom !== undefined || b.custom !== undefined) return sameHistoryCustom(a.custom, b.custom);
    return true;
  }
  function captureHistoryArray<T>(
    live: T[], prev: T[] | null, prevKc: Int32Array | null, prevBytes: Int32Array | null, prevTotal: number, isNode: boolean
  ): { items: T[]; kc: Int32Array; bytes: Int32Array; total: number; allSame: boolean } {
    const len = live.length;
    const sameFn = isNode ? sameHistoryNode : sameHistoryEdge;
    if(prev && prevKc && prevBytes && prev.length === len){
      let diffAt = -1;
      for(let i = 0; i < len; i++){
        if(!sameFn(live[i], prev[i], prevKc[i])){ diffAt = i; break; }
      }
      if(diffAt < 0) return { items: prev, kc: prevKc, bytes: prevBytes, total: prevTotal, allSame: true };
    }
    const items = new Array<T>(len);
    const kc = new Int32Array(len);
    const bytes = new Int32Array(len);
    let total = 2;
    let prevMap: Map<string, number> | null = null;
    const pLen = prev ? prev.length : 0;
    let shift = 0;
    for(let i = 0; i < len; i++){
      const cur: any = live[i];
      let matched = -1;
      if(prev && prevKc && prevBytes){
        const pi = i + shift;
        if(pi >= 0 && pi < pLen && (prev[pi] as any).id === cur.id){
          matched = pi;
        } else if(pi + 1 >= 0 && pi + 1 < pLen && (prev[pi + 1] as any).id === cur.id){
          shift++; matched = pi + 1;
        } else if(pi - 1 >= 0 && pi - 1 < pLen && (prev[pi - 1] as any).id === cur.id){
          shift--; matched = pi - 1;
        } else if(pLen > 0){
          if(!prevMap){
            prevMap = new Map();
            for(let j = 0; j < pLen; j++) prevMap.set((prev[j] as any).id, j);
          }
          const mi = prevMap.get(cur.id);
          if(mi !== undefined) matched = mi;
        }
        if(matched >= 0 && sameFn(cur, prev[matched], prevKc[matched])){
          items[i] = prev[matched];
          kc[i] = prevKc[matched];
          const b = prevBytes[matched];
          bytes[i] = b;
          total += b + 2;
          continue;
        }
      }
      const c = cloneHistoryRecord(cur, isNode);
      items[i] = c.dst;
      kc[i] = c.kc;
      bytes[i] = c.bytes;
      total += c.bytes + 2;
    }
    return { items, kc, bytes, total, allSame: false };
  }
  function historyCtrlMeta(): string {
    return JSON.stringify({
      title: state.title, mode: state.mode, selectTool: state.selectTool, selectCombine: state.selectCombine,
      customAttributes: state.customAttributes, graphCustom: state.graphCustom, settings: state.settings
    });
  }
  function captureHistoryEntry(prev: HistoryEntry | null): { entry: HistoryEntry; unchanged: boolean } {
    const ctrlMeta = historyCtrlMeta();
    const dynMeta = JSON.stringify({
      nextNode: state.nextNode, nextEdge: state.nextEdge, viewBox: currentCamera(),
      selected: state.selected, selection: state.selection
    });
    const na = captureHistoryArray(state.nodes, prev ? prev.nodes : null, prev ? prev.nodeKc : null, prev ? prev.nodeBytes : null, prev ? prev.nodesBytes : 0, true);
    const ea = captureHistoryArray(state.edges, prev ? prev.edges : null, prev ? prev.edgeKc : null, prev ? prev.edgeBytes : null, prev ? prev.edgesBytes : 0, false);
    const unchanged = Boolean(prev && ctrlMeta === prev.ctrlMeta && dynMeta === prev.dynMeta && na.allSame && ea.allSame);
    if(unchanged && prev) return { entry: prev, unchanged: true };
    const bytes = (ctrlMeta.length + dynMeta.length) * 2 + na.total + ea.total;
    return {
      entry: { nodes: na.items, nodeKc: na.kc, nodeBytes: na.bytes, nodesBytes: na.total, edges: ea.items, edgeKc: ea.kc, edgeBytes: ea.bytes, edgesBytes: ea.total, ctrlMeta, dynMeta, bytes },
      unchanged: false
    };
  }
  function restoreHistoryArray<T>(snap: T[], snapKc: Int32Array, live: T[], isNode: boolean): { items: T[]; changed: boolean; typeChanged: boolean } {
    const len = snap.length;
    const lLen = live.length;
    const sameFn = isNode ? sameHistoryNode : sameHistoryEdge;
    const items = new Array<T>(len);
    let changed = len !== lLen;
    let typeChanged = changed;
    let shift = 0;
    let liveMap: Map<string, number> | null = null;
    for(let i = 0; i < len; i++){
      const s: any = snap[i];
      let matched = -1;
      const li = i + shift;
      if(li >= 0 && li < lLen && (live[li] as any).id === s.id){
        matched = li;
      } else if(li + 1 >= 0 && li + 1 < lLen && (live[li + 1] as any).id === s.id){
        shift++; matched = li + 1;
      } else if(li - 1 >= 0 && li - 1 < lLen && (live[li - 1] as any).id === s.id){
        shift--; matched = li - 1;
      } else if(lLen > 0){
        if(!liveMap){
          liveMap = new Map();
          for(let j = 0; j < lLen; j++) liveMap.set((live[j] as any).id, j);
        }
        const mi = liveMap.get(s.id);
        if(mi !== undefined) matched = mi;
      }
      if(matched >= 0){
        const cur: any = live[matched];
        // Reuse the existing live mutable object when all fields match (keeps
        // listeners bound to unchanged entities valid and avoids cloning).
        if(cur !== s && sameFn(cur, s, snapKc[i], true)){
          items[i] = cur;
          if(matched !== i) changed = true;
          continue;
        }
        if(cur.type !== s.type) typeChanged = true;
      } else {
        typeChanged = true;
      }
      changed = true;
      items[i] = cloneHistoryRecord(s, isNode).dst;
    }
    return { items, changed, typeChanged };
  }
  function restoreHistoryEntry(entry: HistoryEntry){
    cancelZoomPreview();
    const prevCtrlMeta = historyCtrlMeta();
    const prevAutosave = Boolean(state.settings.autosave);
    documentRev++;
    const ctrl = JSON.parse(entry.ctrlMeta);
    const dyn = JSON.parse(entry.dynMeta);
    const rn = restoreHistoryArray(entry.nodes, entry.nodeKc, state.nodes, true);
    const re = restoreHistoryArray(entry.edges, entry.edgeKc, state.edges, false);
    const nextSettings = ctrl.settings;
    state = {
      ...state,
      title: ctrl.title, mode: ctrl.mode, selectTool: ctrl.selectTool, selectCombine: ctrl.selectCombine,
      customAttributes: ctrl.customAttributes, graphCustom: ctrl.graphCustom, settings: nextSettings,
      nextNode: dyn.nextNode, nextEdge: dyn.nextEdge, viewBox: dyn.viewBox,
      nodes: rn.items, edges: re.items, selected: null, selection: { nodes: [], edges: [] }
    };
    if(rn.changed || re.changed || entry.ctrlMeta !== prevCtrlMeta){
      try { if(typeof invalidateGraphIndex === 'function') invalidateGraphIndex(); } catch {}
    }
    if(rn.typeChanged || re.typeChanged || entry.ctrlMeta !== prevCtrlMeta){
      try { if(typeof invalidateTypeLists === 'function') invalidateTypeLists(); } catch {}
    }
    const savedSel = dyn.selected, savedSelection = dyn.selection;
    if(isRecord(savedSel) && isRecord(savedSelection)){
      const rawNodes = Array.isArray(savedSelection.nodes) ? savedSelection.nodes : [];
      const rawEdges = Array.isArray(savedSelection.edges) ? savedSelection.edges : [];
      const nMap = (rawNodes.length || savedSel.type === 'node') ? indexFor(nodeIndex, state.nodes) : null;
      const eMap = (rawEdges.length || savedSel.type === 'edge') ? indexFor(edgeIndex, state.edges) : null;
      const validNodes = nMap ? rawNodes.filter(id => nMap.has(id)) : [];
      const validEdges = eMap ? rawEdges.filter(id => eMap.has(id)) : [];
      state.selection = { nodes: validNodes, edges: validEdges };
      if(savedSel.type === 'node' && nMap && nMap.has(savedSel.id)) state.selected = { type: 'node', id: String(savedSel.id) };
      else if(savedSel.type === 'edge' && eMap && eMap.has(savedSel.id)) state.selected = { type: 'edge', id: String(savedSel.id) };
      else if(validNodes.length) state.selected = { type: 'node', id: validNodes[0] };
      else if(validEdges.length) state.selected = { type: 'edge', id: validEdges[0] };
    }
    try { if(typeof invalidateSelectionCache === 'function') invalidateSelectionCache(); } catch {}
    try { if(typeof selCacheRev !== 'undefined') selCacheRev++; } catch {}
    const vr = nextSettings?.visibleRange;
    const rangeActive = Boolean(vr && (vr.start >= 0 || vr.end >= 0));
    const ctrlUnchanged = entry.ctrlMeta === prevCtrlMeta && !rangeActive
      && typeof lastSyncControlsI18n !== 'undefined' && lastSyncControlsI18n === I18N.current;
    if(ctrlUnchanged){
      try { if(typeof syncEditTypeLists === 'function') syncEditTypeLists(); } catch {}
      try { if(typeof syncGizmoControls === 'function') syncGizmoControls(); } catch {}
    } else {
      syncControls();
    }
    if(Boolean(nextSettings.autosave) !== prevAutosave) persistAutosavePreference(Boolean(nextSettings.autosave));
    queueRender(true, true);
    saveSoon();
  }
  let historyBytes = 0;
  // === Deferred history entries ===
  // A history entry is a full serialisation of the document, so on a large
  // graph it is the single most expensive step of a gesture release — and it
  // buys nothing *at that moment*: the release paints the geometry the drag
  // already wrote, and the entry is only observed by the next interaction.
  // Gesture ends therefore schedule the push for idle time (after the release
  // frame is painted) and every input that could edit the document flushes it
  // first, so an entry always captures the state it belongs to.
  let pendingHistoryLabel: string | null = null;
  let pendingHistoryIdle: any = null;
  let pendingHistoryTimer: any = null;
  function pushHistorySoon(label: string){
    // The newest label wins: only the state at flush time is captured, and the
    // label is documentation of what moved.
    documentRev++; // the gesture is complete even if its snapshot is deferred
    pendingHistoryLabel = label;
    if(pendingHistoryIdle != null || pendingHistoryTimer != null) return;
    const flush = () => flushPendingHistory();
    if(typeof (window as any).requestIdleCallback === 'function'){
      pendingHistoryIdle = (window as any).requestIdleCallback(flush, {timeout: 250});
    } else {
      // jsdom and any browser without idle callbacks: one turn later is still
      // off the release path, and tests advance timers before they read it.
      pendingHistoryTimer = setTimeout(flush, 0);
    }
  }
  function flushPendingHistory(){
    const label = pendingHistoryLabel;
    // Cleared before the push (pushHistory flushes too) and unconditionally, so
    // a cancelled schedule can never leave a handle behind that would block the
    // next release from scheduling its own entry.
    pendingHistoryLabel = null;
    const idle = pendingHistoryIdle, timer = pendingHistoryTimer;
    pendingHistoryIdle = null;
    pendingHistoryTimer = null;
    if(idle != null){ try { (window as any).cancelIdleCallback?.(idle); } catch {} }
    if(timer != null) clearTimeout(timer);
    if(label == null) return;
    pushHistory(label);
  }
  function pushHistory(_label='change'){  // labels are kept for call-site intent/documentation
    // Never reorder history: a deferred entry from a gesture release belongs
    // before whatever the current caller is about to record.
    flushPendingHistory();
    documentRev++; // an explicit edit supersedes a running layout even if it is a no-op
    const prev = appHistoryIndex >= 0 ? appHistory[appHistoryIndex] : null;
    const { entry, unchanged } = captureHistoryEntry(prev);
    if(unchanged) return;
    if(appHistoryIndex < appHistory.length - 1){
      for(let i = appHistoryIndex + 1; i < appHistory.length; i++) historyBytes -= appHistory[i].bytes;
      appHistory.length = appHistoryIndex + 1;
    }
    appHistory.push(entry);
    historyBytes += entry.bytes;
    appHistoryIndex = appHistory.length - 1;
    while(appHistory.length > 1 && (appHistory.length > HISTORY_MAX_ENTRIES || historyBytes > HISTORY_MAX_BYTES)){
      historyBytes -= appHistory[0].bytes;
      appHistory.shift();
      appHistoryIndex--;
    }
    updateUndoRedo();
    saveSoon();
  }
  // Replace the newest entry with the CURRENT document. Used when a caller
  // finishes producing the state an entry should describe after the entry was
  // already recorded (a patch import restores the camera and selection after the
  // graph is committed, and those are part of a snapshot).
  function amendHistoryEntry(){
    if(!appHistory.length) return;
    flushPendingHistory();
    const cur = appHistory[appHistoryIndex];
    const { entry } = captureHistoryEntry(cur);
    historyBytes -= cur.bytes;
    appHistory[appHistoryIndex] = entry;
    historyBytes += entry.bytes;
    updateUndoRedo();
    saveSoon();
  }
  function resetHistory(){
    pendingHistoryLabel = null; // a fresh history invalidates any pending entry
    documentRev++;
    const { entry } = captureHistoryEntry(null);
    appHistory = [entry];
    appHistoryIndex = 0;
    historyBytes = entry.bytes;
    updateUndoRedo();
  }
  // Undo/redo must see the entry a release deferred; flushing first keeps the
  // step available immediately instead of after the idle callback.
  function undo(){ flushPendingHistory(); if(appHistoryIndex <= 0) return; appHistoryIndex--; restoreHistoryEntry(appHistory[appHistoryIndex]); toast(I18N.t('undone')); }
  function redo(){ flushPendingHistory(); if(appHistoryIndex >= appHistory.length - 1) return; appHistoryIndex++; restoreHistoryEntry(appHistory[appHistoryIndex]); toast(I18N.t('redone')); }
  function updateCommandStates(){
    const selEdges = state.selection?.edges || [];
    const hasSelection = Boolean(state.selected || state.selection?.nodes?.length || selEdges.length);
    $('#btnDelete').disabled = !hasSelection;
    let canFlip = false;
    if(selEdges.length){
      const eMap = indexFor(edgeIndex, state.edges);
      for(let i = 0; i < selEdges.length; i++){
        const e = eMap.get(selEdges[i]);
        if(e && edgeDirection(e) !== 'undirected'){ canFlip = true; break; }
      }
    }
    $('#btnFlipEdges').disabled = !canFlip;
    $('#btnClear').disabled = !state.nodes.length && !state.edges.length;
    $('#btnMatrixClear').disabled = !state.edges.length;
    const hasClipboard = Boolean(clipboardData && (clipboardData.nodes.length || clipboardData.edges.length || clipboardData.externalEdges.length));
    const pasteBtn = document.getElementById('btnPaste') as HTMLButtonElement | null;
    const pasteExtBtn = document.getElementById('btnPasteWithExternal') as HTMLButtonElement | null;
    if(pasteBtn) pasteBtn.disabled = !hasClipboard;
    // Paste in place stays clickable: a fresh tab may have a valid system
    // clipboard and no in-memory payload to enable the button from.
    if(pasteExtBtn) pasteExtBtn.disabled = !hasClipboard;
    const copyBtn = document.getElementById('btnCopy') as HTMLButtonElement | null;
    const cutBtn = document.getElementById('btnCut') as HTMLButtonElement | null;
    const dupBtn = document.getElementById('btnDuplicate') as HTMLButtonElement | null;
    if(copyBtn) copyBtn.disabled = !hasSelection;
    if(cutBtn) cutBtn.disabled = !hasSelection;
    if(dupBtn) dupBtn.disabled = !hasSelection;
  }
  function updateUndoRedo(){
    $('#btnUndo').disabled = appHistoryIndex <= 0;
    $('#btnRedo').disabled = appHistoryIndex >= appHistory.length - 1;
    updateCommandStates();
  }


  // === Custom property values (values of user-defined custom attributes) ===
  // A custom property target is the graph, a node/edge, or one of the two
  // pseudo-targets for values pending application to newly created nodes/edges
  // (kept in settings so they ride defaults/undo like every other new-element
  // default). The pseudo-targets share the same set/unset plumbing.
  type CustomPropTarget = 'graph' | GraphNode | GraphEdge | 'node-defaults' | 'edge-defaults';
  function customStoreOf(target: CustomPropTarget): AnyRecord | undefined {
    if(target === 'graph') return state.graphCustom;
    if(target === 'node-defaults') return isRecord(state.settings) ? state.settings.nodeCustom : undefined;
    if(target === 'edge-defaults') return isRecord(state.settings) ? state.settings.edgeCustom : undefined;
    return target.custom;
  }
  function isPendingDefaultsTarget(target: CustomPropTarget): target is 'node-defaults' | 'edge-defaults' {
    return target === 'node-defaults' || target === 'edge-defaults';
  }
  // Definitions live in state.customAttributes; values live next to the entity
  // they describe: state.graphCustom for scope 'graph', node.custom / edge.custom
  // (flat id -> scalar maps) otherwise. Values are only kept while their
  // attribute is defined — deleting a definition strips its values — and are
  // always stored as plain string|number|boolean scalars with capped sizes, so a
  // hand-edited file cannot smuggle objects, prototype pollution or huge blobs
  // into the document.
  const CUSTOM_VALUE_MAX = GraphPatchCore.CUSTOM_VALUE_MAX;
  const CUSTOM_VALUE_KEYS_MAX = CUSTOM_DEFINITIONS_MAX; // one value per definition, never more
  // Rendering every row of a 2000-definition section costs hundreds of
  // milliseconds and several hundred kilobytes of innerHTML parsing, every
  // time the selection changes. Rows are paginated instead: only the visible
  // page is built, and the rest are one click or arrow-key away.
  const CUSTOM_PROPS_PAGE_SIZE = 100;
  const customPropsPages = new Map<string, number>(); // surface cacheKey → current page
  function customAttributeTypeMap(definitions: readonly { id: string; type: string }[]): Map<string, string> {
    const map = new Map<string, string>();
    for(const attribute of definitions) map.set(attribute.id, attribute.type);
    return map;
  }
  // Shared with server patch validation so reload and patch semantics agree.
  const { parseIntegerText, coerceCustomValue } = GraphPatchCore;
  // Migrates stored values of one attribute to a new type. A stated empty is
  // a stated value for every target type and survives migration verbatim
  // (never becomes 0). Unlike coerceCustomValue (the import path, which keeps
  // unrepresentable text), this returns undefined for values that are not
  // stated empties and cannot be represented in the target type, so the
  // caller can drop them explicitly.
  function coerceCustomValueForType(value: CustomAttributeValue, type: string): CustomAttributeValue | undefined {
    if(type === 'string') return String(value).slice(0, CUSTOM_VALUE_MAX);
    // A value that is empty or all-whitespace is a stated empty — it migrates
    // to the SAME stored string (never to '', and never to 0/false).
    const statedEmpty = (): string => String(value ?? '').slice(0, CUSTOM_VALUE_MAX);
    if(type === 'boolean'){
      if(typeof value === 'boolean') return value;
      const text = String(value ?? '').trim();
      if(text === '') return statedEmpty(); // a stated empty survives verbatim
      if(/^(true|1|yes|on)$/i.test(text)) return true;
      if(/^(false|0|no|off)$/i.test(text)) return false;
      return undefined;
    }
    if(type === 'int' || type === 'long'){
      if(typeof value === 'boolean') return undefined; // a truthy flag is not a number
      const text = String(value ?? '').trim();
      if(text === '') return statedEmpty(); // a stated empty survives verbatim, never 0
      const parsed = parseIntegerText(text, type); // text is non-empty, so 'empty' is unreachable here
      if(parsed.kind === 'empty') return ''; // unreachable, but keeps the types honest
      if(parsed.kind === 'invalid') return undefined; // not a stated empty and not representable — drop as before
      // A stated fraction cannot be represented as an int/long, and an
      // out-of-range one is not either — both are kept as the exact text,
      // mirroring the input and import paths.
      if(parsed.kind === 'verbatim') return parsed.text.slice(0, CUSTOM_VALUE_MAX);
      return parsed.value;
    }
    if(type === 'float' || type === 'double'){
      if(typeof value === 'boolean') return undefined;
      const text = String(value ?? '').trim();
      if(text === '') return statedEmpty(); // a stated empty survives verbatim, never Number('')===0
      const numeric = Number(text);
      return Number.isFinite(numeric) ? numeric : undefined;
    }
    return String(value).slice(0, CUSTOM_VALUE_MAX);
  }
  // Rewrites every stored value of one attribute id to a new type, dropping
  // values that cannot be represented. Returns how many were dropped. Undo
  // restores the pre-migration state as one history entry.
  function migrateCustomValuesForType(id: string, newType: string): number {
    let dropped = 0;
    for(const { store, write } of customValueStoreRefs()){
      if(!isRecord(store)) continue;
      if(!Object.prototype.hasOwnProperty.call(store, id)) continue;
      const safe = ownKeyRecord(store);
      if(safe !== store) write(safe);
      const migrated = coerceCustomValueForType(safe[id], newType);
      if(migrated === undefined){ delete safe[id]; dropped++; }
      else safe[id] = migrated;
    }
    return dropped;
  }
  function sanitizeCustomValues(input: unknown, typeById: Map<string, string>, keepOrphaned?: Map<string, string>): Record<string, CustomAttributeValue> | undefined {
    if(!isRecord(input)) return undefined;
    const out: Record<string, CustomAttributeValue> = Object.create(null);
    let count = 0;
    for(const rawKey of Object.keys(input)){
      if(count >= CUSTOM_VALUE_KEYS_MAX) break;
      const key = String(rawKey).slice(0, 128);
      if(!key) continue;
      const raw = Object.prototype.hasOwnProperty.call(input, rawKey) ? input[rawKey] : undefined;
      const type = typeById.get(key);
      if(type === undefined){
        // A value whose definition was collapsed away (same id survives in
        // another scope; the load path drops the loser first-wins) is user
        // data, not garbage — keep it verbatim so load never destroys it.
        // A value with no definition anywhere is dropped, not trusted.
        if(keepOrphaned && keepOrphaned.has(key)){
          if(typeof raw === 'string'){ out[key] = raw.slice(0, CUSTOM_VALUE_MAX); count++; }
          else if(typeof raw === 'number' && Number.isFinite(raw)){ out[key] = raw; count++; }
          else if(typeof raw === 'boolean'){ out[key] = raw; count++; }
        }
        continue;
      }
      if(raw == null) continue;
      out[key] = coerceCustomValue(raw, type);
      count++;
    }
    return count ? out : undefined;
  }
  function formatCustomValue(value: CustomAttributeValue): string {
    return typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
  }
  // A definition applies to a scope when it is registered for exactly that
  // scope — or for 'all', the mirror of GraphML for="all": one definition
  // covering graph, node and edge, whose values are stored per scope under
  // the same id. Every scope-filtered reader of definitions goes through
  // this helper so an 'all' definition cannot be forgotten somewhere.
  function defAppliesTo(attribute: { scope: string } | null | undefined, scope: 'graph' | 'node' | 'edge'): boolean {
    return attribute?.scope === scope || attribute?.scope === 'all';
  }
  function definedCustomAttributes(scope: 'graph' | 'node' | 'edge'){
    return state.customAttributes.filter(attribute => defAppliesTo(attribute, scope));
  }
  function customValueOf(target: CustomPropTarget, id: string): CustomAttributeValue | undefined {
    const store = customStoreOf(target);
    return isRecord(store) && Object.prototype.hasOwnProperty.call(store, id) ? store[id] : undefined;
  }
  function setCustomValue(target: CustomPropTarget, id: string, value: CustomAttributeValue): void {
    if(target === 'graph'){
      state.graphCustom = ownKeyRecord(state.graphCustom);
      state.graphCustom[id] = value;
      return;
    }
    if(isPendingDefaultsTarget(target)){
      const key = target === 'node-defaults' ? 'nodeCustom' : 'edgeCustom';
      if(!isRecord(state.settings)) state.settings = {};
      state.settings[key] = ownKeyRecord(state.settings[key]);
      state.settings[key][id] = value;
      return;
    }
    target.custom = ownKeyRecord(target.custom);
    target.custom[id] = value;
  }
  function unsetCustomValue(target: CustomPropTarget, id: string): void {
    const store = customStoreOf(target);
    if(isRecord(store)){
      delete store[id];
      // Entities drop their empty map so exported documents stay clean; the
      // graph and the pending-defaults maps keep their (possibly empty) shape.
      if(!isPendingDefaultsTarget(target) && target !== 'graph' && !Object.keys(store).length) delete target.custom;
    }
  }
  // Removing an attribute definition drops its values everywhere (they have no
  // meaning, and no UI to show them, without the definition). Undo restores both.
  function stripCustomAttributeValues(id: string): void {
    unsetCustomValue('graph', id);
    unsetCustomValue('node-defaults', id);
    unsetCustomValue('edge-defaults', id);
    for(const node of state.nodes) unsetCustomValue(node, id);
    for(const edge of state.edges) unsetCustomValue(edge, id);
  }
  // Enumerates every map that can hold custom-property values together with a
  // write-back for when it must be replaced by a safe (null-prototype) copy.
  function customValueStoreRefs(): { store: unknown; write: (safe: AnyRecord) => void }[] {
    const refs: { store: unknown; write: (safe: AnyRecord) => void }[] = [
      { store: state.graphCustom, write: safe => { state.graphCustom = safe; } },
      { store: isRecord(state.settings) ? state.settings.nodeCustom : undefined, write: safe => { if(isRecord(state.settings)) state.settings.nodeCustom = safe; } },
      { store: isRecord(state.settings) ? state.settings.edgeCustom : undefined, write: safe => { if(isRecord(state.settings)) state.settings.edgeCustom = safe; } },
    ];
    for(const n of state.nodes) refs.push({ store: n.custom, write: safe => { n.custom = Object.keys(safe).length ? safe : undefined; } });
    for(const e of state.edges) refs.push({ store: e.custom, write: safe => { e.custom = Object.keys(safe).length ? safe : undefined; } });
    return refs;
  }
  // ---- Scope changes -------------------------------------------------------
  // Scope decides WHERE values may live: graph scope keeps one value in
  // state.graphCustom; node/edge scope keeps per-entity values (entity.custom)
  // and a pending new-element default (settings.nodeCustom/edgeCustom). A
  // scope change therefore relocates one of:
  //   graph -> node/edge : lossless — the single graph value is promoted to
  //                        every entity lacking one (plus the pending default);
  //   node/edge -> graph : N values cannot collapse to 1 — the values are
  //                        discarded after explicit confirmation;
  //   node <-> edge      : values belong to the old entity type — same
  //                        confirmed-discard treatment;
  //   any scope -> 'all'  : grow-only — the existing values stay where they
  //                        are (each store keyed by the same id), nothing is
  //                        moved or discarded, no confirmation;
  //   'all' -> scope      : narrowing — the stores of the scopes that lose
  //                        the definition hold values with nowhere to show;
  //                        they are discarded after explicit confirmation.
  //                        (Values are always one undo step with the edit.)
  // 'all' = every scope holds its own values under the same id — the count is
  // the sum. Callers pass the exact scope to count/discard; the UI passes the
  // lost scopes of a narrowing edit one at a time.
  function countCustomAttributeValues(id: string, scope: 'graph' | 'node' | 'edge' | 'all'): number {
    if(scope === 'all'){
      return countCustomAttributeValues(id, 'graph') + countCustomAttributeValues(id, 'node') + countCustomAttributeValues(id, 'edge');
    }
    let count = 0;
    if(scope === 'graph'){
      if(isRecord(state.graphCustom) && Object.prototype.hasOwnProperty.call(state.graphCustom, id)) count++;
      return count;
    }
    const defaults = isRecord(state.settings) ? (scope === 'node' ? state.settings.nodeCustom : state.settings.edgeCustom) : undefined;
    if(isRecord(defaults) && Object.prototype.hasOwnProperty.call(defaults, id)) count++;
    for(const entity of (scope === 'node' ? state.nodes : state.edges)){
      if(isRecord(entity.custom) && Object.prototype.hasOwnProperty.call(entity.custom, id)) count++;
    }
    return count;
  }
  function promoteGraphCustomAttribute(id: string, scope: 'node' | 'edge'): void {
    if(!isRecord(state.graphCustom) || !Object.prototype.hasOwnProperty.call(state.graphCustom, id)) return;
    const value = state.graphCustom[id];
    const entities = scope === 'node' ? state.nodes : state.edges;
    for(const entity of entities){
      // Existing per-entity values are the oldest user data — keep them; the
      // graph value is promoted only to entities that lack one.
      if(isRecord(entity.custom) && Object.prototype.hasOwnProperty.call(entity.custom, id)) continue;
      const store = ownKeyRecord(entity.custom);
      store[id] = value;
      entity.custom = store;
    }
    if(!isRecord(state.settings)) state.settings = {};
    const key = scope === 'node' ? 'nodeCustom' : 'edgeCustom';
    const pending = ownKeyRecord(state.settings[key]);
    if(!Object.prototype.hasOwnProperty.call(pending, id)) pending[id] = value;
    state.settings[key] = pending;
    delete state.graphCustom[id];
  }
  function discardCustomAttributeValues(id: string, scope: 'graph' | 'node' | 'edge' | 'all'): void {
    if(scope === 'all'){ for(const s of ['graph','node','edge'] as const) discardCustomAttributeValues(id, s); return; }
    if(scope === 'graph'){ unsetCustomValue('graph', id); return; }
    const entities = scope === 'node' ? state.nodes : state.edges;
    for(const entity of entities) unsetCustomValue(entity, id);
    unsetCustomValue(scope === 'node' ? 'node-defaults' : 'edge-defaults', id);
  }
  // Renaming an attribute id moves its values with it, so the user does not
  // silently lose what they already typed.
  function renameCustomAttributeValues(oldId: string, newId: string): void {
    for(const { store, write } of customValueStoreRefs()){
      if(!isRecord(store)) continue;
      if(!Object.prototype.hasOwnProperty.call(store, oldId)) continue;
      const safe = ownKeyRecord(store);
      if(safe !== store) write(safe);
      safe[newId] = safe[oldId];
      delete safe[oldId];
    }
  }
  // Reads one entity-or-graph target and applies a raw control value to every
  // target. Returns 'ok' | 'noop' | 'invalid'. Empty text/number input unsets in
  // single mode and is a no-op in multi mode (so a blanked field cannot wipe a
  // whole selection); the boolean '__unset__' option unsets in multi mode.
  function applyCustomPropValue(def: { id: string; type: string }, targets: CustomPropTarget[], raw: string, multi: boolean): 'ok' | 'noop' | 'invalid' {
    const unsetAll = () => { for(const target of targets) unsetCustomValue(target, def.id); };
    const setAll = (value: CustomAttributeValue) => { for(const target of targets) setCustomValue(target, def.id, value); };
    if(def.type === 'boolean'){
      if(raw === ''){ if(multi) return 'noop'; unsetAll(); return 'ok'; }
      if(raw === '__unset__'){ unsetAll(); return 'ok'; }
      if(raw !== 'true' && raw !== 'false') return 'invalid';
      setAll(raw === 'true');
      return 'ok';
    }
    const text = raw.trim();
    if(text === ''){ if(multi) return 'noop'; unsetAll(); return 'ok'; }
    // String values are user data and round-trip verbatim — ' keep ' is the
    // value the user sees stored, and re-submitting the field must not
    // silently change it. Only the blank-means-unset rule trims.
    if(def.type === 'string'){ setAll(raw.slice(0, CUSTOM_VALUE_MAX)); return 'ok'; }
    // Same exact-integer policy as import and migration — '1.0000000000000001'
    // typed into an integer field is stored as the text, never rounded to 1.
    if(def.type === 'int' || def.type === 'long'){
      const parsed = parseIntegerText(text, def.type);
      if(parsed.kind === 'invalid') return 'invalid';
      if(parsed.kind === 'empty') return 'noop'; // text is non-empty here, so 'empty' cannot occur
      if(parsed.kind === 'verbatim'){ setAll(parsed.text.slice(0, CUSTOM_VALUE_MAX)); return 'ok'; }
      setAll(parsed.value);
      return 'ok';
    }
    const numeric = Number(text);
    if(!Number.isFinite(numeric)) return 'invalid';
    setAll(numeric); // float / double
    return 'ok';
  }
  // Whether every target holds the identical value (used to prefill single
  // controls and to detect "mixed" multi selections).
  function sharedCustomPropValue(targets: CustomPropTarget[], id: string): { value?: CustomAttributeValue; mixed: boolean } {
    const first = targets.length ? customValueOf(targets[0], id) : undefined;
    for(let i = 1; i < targets.length; i++){
      if(customValueOf(targets[i], id) !== first) return { value: undefined, mixed: true };
    }
    return { value: first, mixed: false };
  }
  // Batched counterpart of sharedCustomPropValue: one pass over the targets'
  // stores for every definition at once. Asking one definition at a time is
  // O(definitions x targets) — quadratic for a multi-selection at
  // CUSTOM_DEFINITIONS_MAX — and this is the same result either way.
  function sharedCustomPropValues(targets: readonly CustomPropTarget[], defs: readonly { id: string }[]): Map<string, { value?: CustomAttributeValue; mixed: boolean }> {
    const acc = new Map<string, { first: CustomAttributeValue | undefined; count: number; mixed: boolean }>();
    for(const def of defs) acc.set(def.id, { first: undefined, count: 0, mixed: false });
    for(const target of targets){
      const store = customStoreOf(target);
      if(!isRecord(store)) continue;
      for(const key of Object.keys(store)){
        const a = acc.get(key);
        if(!a) continue;
        if(a.count === 0){ a.first = store[key]; a.count = 1; continue; }
        a.count++;
        if(!a.mixed && store[key] !== a.first) a.mixed = true;
      }
    }
    const total = targets.length;
    const out = new Map<string, { value?: CustomAttributeValue; mixed: boolean }>();
    for(const [id, a] of acc){
      // A target without the key stores undefined; a stored scalar (never
      // undefined) differing from that makes the set mixed.
      if(a.count < total && a.first !== undefined) a.mixed = true;
      out.set(id, a.mixed ? { mixed: true } : { value: a.first, mixed: false });
    }
    return out;
  }
  // One row per attribute: an escaped label (id + type badge) and the typed
  // control. All user-visible text goes through esc()/I18N — attribute ids are
  // user input. The loop invariants (title, placeholder, option markup) are
  // built once per section, not once per definition.
  function customPropControlHtml(attr: { id: string; type: string }, shown: { value?: CustomAttributeValue; mixed: boolean }, invariants: { propTitle: string; keepPlaceholder: string; boolKeepOption: string; boolUnsetOption: string }): string {
    const { value, mixed } = shown;
    const safeId = esc(attr.id);
    const common = `class="custom-prop-input" data-custom-attribute="${safeId}" data-custom-type="${esc(attr.type)}" title="${invariants.propTitle}"`;
    if(attr.type === 'boolean'){
      const trueSel = value === true && !mixed ? ' selected' : '';
      const falseSel = value === false && !mixed ? ' selected' : '';
      return `<select ${common}>${invariants.boolKeepOption}${invariants.boolUnsetOption}<option value="true"${trueSel}>true</option><option value="false"${falseSel}>false</option></select>`;
    }
    // Text inputs with a decimal/numeric inputmode, not type=number: a browser
    // number field silently reports "" for anything it cannot parse, which
    // would turn "clear the field" and "typed garbage" into the same action.
    // This way garbage reaches the handler, is rejected with a toast, and the
    // field reverts to the stored value.
    const isNumeric = attr.type !== 'string';
    const integer = attr.type === 'int' || attr.type === 'long';
    const shownText = !mixed && value !== undefined ? esc(formatCustomValue(value)) : '';
    const maxlength = isNumeric ? ' maxlength="32"' : ` maxlength="${CUSTOM_VALUE_MAX}"`;
    return `<input type="text"${maxlength} ${common} value="${shownText}" ${invariants.keepPlaceholder} inputmode="${integer ? 'numeric' : isNumeric ? 'decimal' : 'text'}" autocomplete="off" spellcheck="false">`;
  }
  // A live custom-property section. Rendering the rows at
  // CUSTOM_DEFINITIONS_MAX costs hundreds of milliseconds and several hundred
  // kilobytes of innerHTML parsing, and the parser is the disproportionate
  // part — so each surface caches its section by a content key and moves the
  // SAME element between renders. When the key is unchanged (same language,
  // same definitions, same targets, same stored values) the live element —
  // its listeners, its focus, its in-progress edits — is reused untouched.
  const customPropSections = new Map<string, { key: string; element: HTMLElement }>();
  let customPropTargetUid = 1;
  const customPropTargetUids = new WeakMap<object, number>();
  function customPropTargetKey(target: CustomPropTarget): string {
    if(target === 'graph') return 'g';
    if(target === 'node-defaults') return 'nd';
    if(target === 'edge-defaults') return 'ed';
    let uid = customPropTargetUids.get(target);
    if(uid === undefined){ uid = customPropTargetUid++; customPropTargetUids.set(target, uid); }
    return 'e' + uid;
  }
  // Length-framed, total framing: one JSON array per entry. Plain
  // concatenation made '{a: "x;b=y"}' and '{a: "x", b: "y"}' produce the
  // same bytes, so a replace-import could keep a cached section showing the
  // previous document's values. JSON framing is unambiguous by construction.
  function customStoreSignature(store: AnyRecord | undefined): string {
    if(!isRecord(store)) return '';
    const keys = Object.keys(store).sort();
    let out = '';
    for(const key of keys) out += JSON.stringify([key, store[key]]) + ',';
    return out;
  }
  // One framed, unambiguous key — no hashing. A 32-bit FNV hash of an
  // unambiguous signature still let two different documents collide into the
  // same cache slot (item-201ey9 vs item-1leqr9t), reusing a section whose
  // controls showed the previous document's values. Every part here is
  // either an internal enum or one JSON array per definition, so two
  // different states can never produce the same string — comparison is
  // exact, collision impossible.
  function customPropsSectionKey(scope: 'graph' | 'node' | 'edge', defs: readonly { id: string; type: string; scope: string }[], targets: readonly CustomPropTarget[], multi: boolean): string {
    // Scope and multi are internal enums; an id is user input and may itself
    // contain the separators — one JSON array per definition keeps the
    // definition sequence unambiguous, exactly like the store framing below.
    let out = I18N.current + '|' + scope + '|' + (multi ? '1' : '0') + '|';
    for(const def of defs) out += JSON.stringify([def.scope, def.type, def.id]) + ';';
    out += '#';
    for(const target of targets) out += customPropTargetKey(target) + '{' + customStoreSignature(customStoreOf(target)) + '}';
    return out;
  }
  // Some custom-property hosts live in panels the user cannot see right now:
  // an inactive sidebar tab, or a <details> the user closed. Building rows for
  // a hidden panel is wasted work, so the mount is deferred until the panel
  // reveals itself; the latest request for a host wins. Mounting is idempotent
  // (the section element is cached), so opening a panel always shows current
  // values.
  const pendingCustomPropHosts: { host: HTMLElement; placeholder: string | null; cacheKey: string; scope: 'graph' | 'node' | 'edge'; targets: readonly CustomPropTarget[]; multi: boolean }[] = [];
  let lazyFlushArmed = false;
  function customPropHostHidden(host: HTMLElement): boolean {
    const panel = host.closest ? host.closest('.tab-panel') : null;
    if(panel && !panel.classList.contains('active')) return true;
    const details = host.closest ? host.closest('details.section') as HTMLDetailsElement | null : null;
    if(details && !details.open) return true;
    return false;
  }
  function flushPendingCustomPropHosts(): void {
    if(!pendingCustomPropHosts.length) return;
    // Identity sets of the entities the document holds right now. A deferred
    // request targets object references; undo/import replaces them, so a
    // pending request whose targets are no longer live would edit a detached
    // object — it is dropped instead.
    const liveNodes = new Set(state.nodes);
    const liveEdges = new Set(state.edges);
    for(let index = pendingCustomPropHosts.length - 1; index >= 0; index--){
      const pending = pendingCustomPropHosts[index];
      if(!pending.host.isConnected){ pendingCustomPropHosts.splice(index, 1); continue; }
      if(customPropHostHidden(pending.host)) continue;
      const targetsAlive = pending.targets.every(target =>
        target === 'graph' || target === 'node-defaults' || target === 'edge-defaults'
        || liveNodes.has(target as any) || liveEdges.has(target as any));
      if(!targetsAlive){ pendingCustomPropHosts.splice(index, 1); continue; }
      pendingCustomPropHosts.splice(index, 1);
      mountCustomProps(pending.host, pending.placeholder, pending.cacheKey, pending.scope, pending.targets as CustomPropTarget[], pending.multi);
    }
  }
  function armLazyFlush(): void {
    if(lazyFlushArmed) return;
    lazyFlushArmed = true;
    // 'toggle' fires on <details> open/close; the click fallback dispatches the
    // flush after activation handlers have run, which keeps the mechanism
    // working where toggle semantics are uncertain (jsdom).
    document.addEventListener('toggle', () => flushPendingCustomPropHosts(), true);
    document.addEventListener('click', () => { setTimeout(flushPendingCustomPropHosts, 0); });
  }
  // Returns the live section element for one surface. cacheKey identifies the
  // surface (one cache entry per mounted placeholder/host); the content key
  // decides whether the element can be reused or must be rebuilt.
  function customPropsSection(cacheKey: string, scope: 'graph' | 'node' | 'edge', targets: CustomPropTarget[], multi: boolean): HTMLElement {
    const defs = definedCustomAttributes(scope);
    const key = customPropsSectionKey(scope, defs, targets, multi);
    const cached = customPropSections.get(cacheKey);
    if(cached && cached.key === key) return cached.element;
    const element = document.createElement('div');
    if(!defs.length){
      element.className = 'custom-props custom-props-empty tiny muted';
      element.dataset.scope = scope;
      element.textContent = I18N.t(scope === 'graph' ? 'graph_values_none' : 'custom_prop_none');
    }else{
      const i18nKeep = esc(I18N.t('keep'));
      const invariants = {
        propTitle: esc(I18N.t('custom_prop_title')),
        keepPlaceholder: multi ? `placeholder="${i18nKeep}" data-i18n-placeholder="keep"` : '',
        boolKeepOption: multi ? `<option value="">${i18nKeep}</option>` : `<option value="">${esc(I18N.t('custom_prop_unset'))}</option>`,
        boolUnsetOption: multi ? `<option value="__unset__">${esc(I18N.t('custom_prop_unset'))}</option>` : '',
      };
      element.className = 'custom-props';
      element.dataset.scope = scope;
      const rowsHost = document.createElement('div');
      rowsHost.className = 'custom-props-rows';
      element.appendChild(rowsHost);
      const pageCount = Math.max(1, Math.ceil(defs.length / CUSTOM_PROPS_PAGE_SIZE));
      const needsPager = pageCount > 1;
      let pager: HTMLElement | null = null;
      if(needsPager){
        pager = document.createElement('div');
        pager.className = 'custom-props-pager';
        pager.setAttribute('role', 'navigation');
        pager.setAttribute('aria-label', esc(I18N.t('custom_props_pager_label')));
        pager.innerHTML = `<button type="button" class="btn small" data-cp-page="prev" aria-label="${esc(I18N.t('custom_props_prev_page'))}">${esc(I18N.t('custom_props_prev_page'))}</button><span class="custom-props-page-status tiny" role="status" aria-live="polite"></span><button type="button" class="btn small" data-cp-page="next" aria-label="${esc(I18N.t('custom_props_next_page'))}">${esc(I18N.t('custom_props_next_page'))}</button>`;
        element.appendChild(pager);
      }
      // Rows are rebuilt per page change — the pager buttons and their
      // listeners persist, so focus never jumps and the user's place survives
      // a page flip. The enabled/disabled state tracks the page bounds. The
      // displayed values are re-read from the CURRENT store on every render:
      // a section built before an edit would otherwise page back to stale
      // values.
      const renderPage = (page: number): void => {
        const clamped = Math.min(Math.max(0, page), pageCount - 1);
        customPropsPages.set(cacheKey, clamped);
        const start = clamped * CUSTOM_PROPS_PAGE_SIZE;
        const slice = defs.slice(start, start + CUSTOM_PROPS_PAGE_SIZE);
        const shared = sharedCustomPropValues(targets, defs);
        rowsHost.innerHTML = slice.map(attr => {
          const shown = shared.get(attr.id) || { mixed: false };
          return `<label class="field custom-prop-row"><span class="custom-prop-label"><span class="custom-prop-id">${esc(attr.id)}</span> <span class="custom-prop-type">${esc(attr.type)}</span></span>${customPropControlHtml(attr, shown, invariants)}</label>`;
        }).join('');
        wireCustomProps(element, scope, targets, multi);
        if(pager){
          const status = pager.querySelector('.custom-props-page-status');
          if(status) status.textContent = I18N.t('custom_props_page_status', { from: start + 1, to: start + slice.length, n: defs.length });
          const prev = pager.querySelector<HTMLButtonElement>('[data-cp-page="prev"]');
          const next = pager.querySelector<HTMLButtonElement>('[data-cp-page="next"]');
          if(prev) prev.disabled = clamped === 0;
          if(next) next.disabled = clamped === pageCount - 1;
        }
      };
      if(pager){
        pager.addEventListener('click', ev => {
          const btn = (ev.target as HTMLElement)?.closest?.('[data-cp-page]') as HTMLButtonElement | null;
          if(!btn || btn.disabled) return;
          const dir = btn.dataset.cpPage === 'prev' ? -1 : 1;
          renderPage((customPropsPages.get(cacheKey) ?? 0) + dir);
        });
        // Arrow keys and Home/End page without leaving the control; the
        // buttons stay in place, so keyboard focus is never lost.
        pager.addEventListener('keydown', ev => {
          const current = customPropsPages.get(cacheKey) ?? 0;
          let page: number | null = null;
          if(ev.key === 'ArrowLeft') page = current - 1;
          else if(ev.key === 'ArrowRight') page = current + 1;
          else if(ev.key === 'Home') page = 0;
          else if(ev.key === 'End') page = pageCount - 1;
          if(page == null) return;
          ev.preventDefault();
          renderPage(page);
        });
      }
      renderPage(customPropsPages.get(cacheKey) ?? 0);
    }
    customPropSections.set(cacheKey, { key, element });
    return element;
  }
  // Skip path of the selection panel: the outer panel was reused byte-for-byte,
  // so nothing needs re-wiring — only the cached custom sections can have
  // changed underneath it (definition edits, value migration at import time).
  // Swap in the rebuilt element when their content key moved on; otherwise
  // this is a no-op.
  function refreshSelectionCustomSection(host: HTMLElement, cacheKey: string, scope: 'graph' | 'node' | 'edge', targets: CustomPropTarget[], multi: boolean): void {
    if(customPropHostHidden(host)){
      mountCustomProps(host, cacheKey, cacheKey, scope, targets, multi);
      return;
    }
    const element = customPropsSection(cacheKey, scope, targets, multi);
    if(element.parentNode === host) return; // still mounted and current
    const current = host.querySelector(`.custom-props[data-scope="${scope}"]`);
    if(current && current !== element) current.replaceWith(element);
  }
  // Mounts the section into a host. With a placeholder (selection panel), the
  // freshly built outer HTML carries a [data-cp-ph] marker that gets swapped
  // for the live element; without one (standalone graph/defaults hosts), the
  // host's whole content becomes the section element — unless it already is.
  function mountCustomProps(host: HTMLElement, placeholder: string | null, cacheKey: string, scope: 'graph' | 'node' | 'edge', targets: CustomPropTarget[], multi: boolean): void {
    if(customPropHostHidden(host)){
      // Defer until the host's panel becomes visible; keep only the latest
      // request per (host, cacheKey) so a hidden panel never accumulates work.
      const pending = { host, placeholder, cacheKey, scope, targets, multi };
      const index = pendingCustomPropHosts.findIndex(entry => entry.host === host && entry.cacheKey === cacheKey);
      if(index >= 0) pendingCustomPropHosts[index] = pending;
      else pendingCustomPropHosts.push(pending);
      armLazyFlush();
      return;
    }
    const element = customPropsSection(cacheKey, scope, targets, multi);
    if(placeholder){
      const marker = host.querySelector(`[data-cp-ph="${placeholder}"]`);
      if(marker){ marker.replaceWith(element); return; }
      const current = host.querySelector(`.custom-props[data-scope="${scope}"]`);
      if(current){ if(current !== element) current.replaceWith(element); return; }
      // The placeholder vanished since the request was made (e.g. the
      // selection was cleared): the request is stale and must not clobber
      // whatever the host shows now — least of all "Nothing selected.".
      return;
    }
    if(host.childElementCount === 1 && host.firstElementChild === element) return;
    host.replaceChildren(element);
  }

  // Wires the custom property controls of one freshly built section. The
  // cached sections created by customPropsSection are wired exactly once —
  // when their DOM is built — not on every mount.
  function wireCustomProps(host: ParentNode, scope: 'graph' | 'node' | 'edge', targets: CustomPropTarget[], multi: boolean){
    host.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`.custom-props[data-scope="${scope}"] .custom-prop-input`).forEach(input => {
      input.addEventListener('change', () => {
        const id = input.getAttribute('data-custom-attribute') || '';
        const def = state.customAttributes.find(attribute => attribute.id === id && defAppliesTo(attribute, scope));
        if(!def) return;
        const result = applyCustomPropValue(def, targets, String(input.value ?? ''), multi);
        if(result === 'invalid'){
          toast(I18N.t('attribute_invalid_number'));
          // Revert the field to the stored value in place — never rebuild
          // here: the section element is cached and the input may hold focus.
          const stored = sharedCustomPropValue(targets, def.id);
          input.value = !stored.mixed && stored.value !== undefined ? formatCustomValue(stored.value) : '';
          return;
        }
        if(result === 'noop') return;
        // Reflect what was actually stored — '042' commits to 42, and a
        // stated fraction on an integer-typed property is stored verbatim
        // as text. The field must not keep showing what was never stored.
        const shown = sharedCustomPropValue(targets, def.id);
        if(!shown.mixed && shown.value !== undefined){
          const formatted = formatCustomValue(shown.value);
          if(input.value !== formatted) input.value = formatted;
        }
        pushHistory('custom property'); queueRender(false); saveSoon();
      });
    });
  }
  // Repaint every surface that shows custom property values. With the section
  // cache this is a cheap no-op when nothing shown changed; it rebuilds only
  // what actually differs (def edits, value migration at import/paste time).
  function renderCustomPropHosts(){
    renderGraphCustomProps();
    renderNewElementCustomProps();
    renderSelectionPanel();
  }


  // `externalNodeIds` lets a caller say "these ids exist even though they are not
  // in this payload". Append needs it: an incoming edge may end on a node the host
  // graph already has. They are treated as *known* endpoints only — never as an id
  // to resolve a colliding node onto, which is what merging the host's nodes into
  // the payload used to cause.
  // The settings a document is read with, without reading the document.
  //
  // `sanitizeState` merges whatever the payload carries over the defaults, so a
  // document that carries no `settings` at all is still drawn with them. Append
  // resolves an incoming element against the defaults its source document was
  // opened with; passing the payload's raw `settings` object instead (empty when it
  // omits them) resolved against nothing, and the element arrived at whatever the
  // HOST's defaults said — a visible restyle on an append that changed nothing.
  function effectiveDefaults(inputSettings: unknown): AnyRecord {
    const base = defaultState();
    const input = isRecord(inputSettings) ? inputSettings : {};
    return {
      nodeDefaults: { ...base.settings.nodeDefaults, ...(isRecord(input.nodeDefaults) ? input.nodeDefaults : {}) },
      edgeDefaults: { ...base.settings.edgeDefaults, ...(isRecord(input.edgeDefaults) ? input.edgeDefaults : {}) },
      nodeTypeStyles: isRecord(input.nodeTypeStyles) ? input.nodeTypeStyles : {},
      edgeTypeStyles: isRecord(input.edgeTypeStyles) ? input.edgeTypeStyles : {},
      inheritDefaults: input.inheritDefaults !== false
    };
  }
  // `trace` is how a caller learns which payload entry each survivor came from.
  //
  // Positions in the inputs and positions in the output are different questions once
  // entries can be rejected, and re-deriving the correspondence afterwards by
  // comparing ids and endpoints is guesswork: an id that was normalised, omitted or
  // collided compares wrong, and a parallel edge matches its twin. The sanitizer is
  // the only place that knows, so it records it. Off by default — it allocates.
  // A plan must be able to see EVERY incoming identity, or it is not a plan.
  //
  // The sanitizer is told a ceiling so it can stop reading; that is right for the
  // authoritative pass, which only needs what fits. For the planning pass it is
  // wrong: an entry past the ceiling is an id the plan never learned, and an id the
  // plan never learned is indistinguishable from a host node of the same name — so an
  // edge naming it re-points at the host's node. Rather than let that happen
  // silently, `complete` says whether the ceiling was reached at all, and append
  // refuses a payload it could not read whole instead of guessing about the rest.
  type SanitizeTrace = { nodes: number[], edges: number[], complete?: boolean };
  type SanitizeOptions = { externalNodeIds?: Set<string> | null, recordDropped?: boolean, limits?: {nodes: number, edges: number}, trace?: SanitizeTrace | null };
  function sanitizeState(input: unknown, options: SanitizeOptions = {}): GraphState {
    const externalNodeIds = options.externalNodeIds ?? null;
    const recordDropped = options.recordDropped !== false;
    const limits = options.limits ?? { nodes: MAX_IMPORT_NODES, edges: MAX_IMPORT_EDGES };
    const trace = options.trace ?? null;
    const base = defaultState();
    lastImportDropped = {nodes: 0, edges: 0};
    if(!isRecord(input)) return base;
    const source = input;
    const validShape = (value: unknown) => NODE_SHAPES.includes(String(value)) ? String(value) : '';  // '' = unset, falls back to default at render
    const validStroke = (value: unknown) => STROKE_STYLES.includes(String(value)) ? String(value) : '';
    const validLabelPos = (value: unknown) => LABEL_POSITIONS.includes(String(value)) ? String(value) : '';
    const validPolicy = (value: unknown) => LABEL_POLICIES.includes(String(value)) ? String(value) : 'auto';
    const validColor = (value: unknown) => /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : null;

    const customAttributeTypes = ['boolean','int','long','float','double','string'];
    // Pre-scan: every id present in the input — as a definition or as a key of
    // Definition ids are stable in the editor, so graphs match properties by
    // them across imports and reloads. Two definitions cannot share an id —
    // values are keyed by id alone — so duplicates in a saved document are
    // collapsed first-wins, whatever scope they claim. (The import paths, not
    // the load path, handle id conflicts from files with separate namespaces.)
    const customAttributeIds = new Set<string>();
    const customAttributes = (Array.isArray(source.customAttributes) ? source.customAttributes : [])
      .slice(0, CUSTOM_DEFINITIONS_MAX).filter(isRecord).map(attribute => {
        const id = String(attribute.id ?? '').trim().slice(0, 128);
        const scope = ['graph','node','edge','all'].includes(String(attribute.scope)) ? attribute.scope : null;
        const type = customAttributeTypes.includes(String(attribute.type)) ? String(attribute.type) : 'string';
        if(!id || !scope) return null;
        if(customAttributeIds.has(id)) return null; // first wins
        customAttributeIds.add(id);
        // Keep the attr.name the importer recorded (original spelling) so a
        // re-created definition still exports under the property name it was
        // read with. Keep `origin` for the same reason: it is the carried key
        // id the definition was minted from, which re-imports match against.
        // The name is a display heuristic (capped); the origin is identity —
        // stored bounded but lossless: full text up to the identity bound, a
        // deterministic fingerprint beyond it, so two foreign keys differing
        // only past the bound never conflate and the state stays small
        // enough to persist.
        const rawName = String((attribute as AnyRecord).name ?? '').trim().slice(0, 128);
        const rawOrigin = originIdentity(attribute.origin);
        const out: AnyRecord = {id, scope, type};
        if(rawName && rawName !== id) out.name = rawName;
        if(rawOrigin) out.origin = rawOrigin;
        return out as GraphState['customAttributes'][number];
      }).filter(Boolean) as GraphState['customAttributes'];
    // Values sanitize against the definitions applicable to their scope —
    // which includes 'all' definitions. A same-id definition that survived in
    // another scope marks the value as a collapsed orphan (kept verbatim, not
    // destroyed); an id with no surviving definition anywhere is dropped.
    const allSurvivingTypeById = customAttributeTypeMap(customAttributes);
    const graphCustomTypeById = customAttributeTypeMap(customAttributes.filter(a => defAppliesTo(a, 'graph')));
    const nodeDefaultTypeById = customAttributeTypeMap(customAttributes.filter(a => defAppliesTo(a, 'node')));
    const edgeDefaultTypeById = customAttributeTypeMap(customAttributes.filter(a => defAppliesTo(a, 'edge')));

    // Ids that belong to the HOST start out reserved.
    //
    // `uniqueSafeId` only avoids ids already handed out, so an incoming entry
    // whose normalised id happened to equal a host node's id took that id from
    // the host's side of the namespace: host `a-2`, incoming `a!` and `a`, and the
    // edge from `a!` to `a-2` attached to the incoming `a-2` — a node it has no
    // relation to. Reserving the host's ids first makes the collision visible at
    // allocation time, so the incoming node is named around them and the edge's
    // `a-2` can only mean the host's node.
    const usedNodeIds: UsedIds = new Set<string>();
    if(externalNodeIds) for(const id of externalNodeIds) usedNodeIds.add(id);
    const nodeReferences = new Map<string, string>();
    // Which ids the PAYLOAD itself defines, as allocated — distinct from ids a
    // host node happens to share. An endpoint naming a payload node maps through
    // `nodeReferences`; an endpoint naming only an external id is the host's node.
    const payloadNodeIds = new Set<string>();
    // How many entries the ceilings cut, so an importer can tell the user instead
    // of appearing to succeed. Counted against the raw list, before the record
    // filter, because that filter is a per-entry concern and already silent.
    const nodeOverflow = Array.isArray(source.nodes) ? Math.max(0, source.nodes.length - limits.nodes) : 0;
    const edgeOverflow = Array.isArray(source.edges) ? Math.max(0, source.edges.length - limits.edges) : 0;
    // A dry run answers "what ids would these entries get", not "what did this
    // import lose" — the caller counts the loss itself.
    if(recordDropped) lastImportDropped = {nodes: nodeOverflow, edges: edgeOverflow};
    // Did the ceiling cut anything at all? See SanitizeTrace['complete'].
    if(trace) trace.complete = nodeOverflow === 0 && edgeOverflow === 0;
    // Valid entries first, THEN the ceiling. Slicing first let malformed entries spend
    // the budget: 200,000 invalid records ahead of a real node filled the planning
    // window, so the real node's id was unknown and an edge naming it resolved to a
    // host node of the same name. A record that is not an object is not an entry, at
    // any layer.
    const validSourceNodes = (Array.isArray(source.nodes) ? source.nodes : []).filter(isRecord);
    const rawNodes = validSourceNodes.slice(0, limits.nodes);
    // The source position of each valid entry, so a trace can name the payload entry a
    // survivor came from rather than its position among the survivors.
    const rawNodeIndex = (Array.isArray(source.nodes) ? source.nodes : [])
      .map((entry, index) => isRecord(entry) ? index : -1).filter(index => index >= 0);
    const nodes: GraphNode[] = rawNodes.map((n, i) => {
      const rawId = String(n.id || ('n' + (i + 1)));
      if(trace) trace.nodes.push(rawNodeIndex[i] ?? i);
      const id = uniqueSafeId(rawId, 'n', usedNodeIds);
      payloadNodeIds.add(id);
      // Ambiguous duplicate source IDs deliberately resolve to the first node.
      if(!nodeReferences.has(rawId)) nodeReferences.set(rawId, id);
      const node: GraphNode = {
        id,
        label: String(n.label ?? '').slice(0,80),
        x: finite(n.x, i*35), y: finite(n.y, i*35),
        shape: n.shape ? validShape(n.shape) : '',  // empty = unset
        color: validColor(n.color) || '',            // empty = unset
        type: sanitizeEntityType(n.type),
        order: clamp(Math.trunc(finite(n.order, i)), 0, 2147483647)
      };
      // Optional per-node overrides — only set if present in input
      if(n.width != null) node.width = clamp(finite(n.width, 50), 10, 300);
      if(n.height != null) node.height = clamp(finite(n.height, 50), 10, 300);
      if(n.strokeColor) node.strokeColor = validColor(n.strokeColor) || '';
      if(n.strokeSize != null) node.strokeSize = clamp(finite(n.strokeSize, 2.2), 0, 20);
      if(n.strokeStyle) node.strokeStyle = validStroke(n.strokeStyle);
      if(n.labelColor) node.labelColor = validColor(n.labelColor) || '';
      if(n.labelSize != null) node.labelSize = clamp(finite(n.labelSize, 13), 4, 72);
      if(n.labelPosition) node.labelPosition = validLabelPos(n.labelPosition);
      if(n.labelFont) node.labelFont = String(n.labelFont).slice(0, 60);
      const customValues = sanitizeCustomValues(n.custom, nodeDefaultTypeById, allSurvivingTypeById);
      if(customValues) node.custom = customValues;
      return node;
    });

    const nodeIds = new Set(nodes.map(node => node.id));
    const usedEdgeIds = new Set<string>();
    const validSourceEdges = (Array.isArray(source.edges) ? source.edges : []).filter(isRecord);
    const rawEdges = validSourceEdges.slice(0, limits.edges);
    const rawEdgeIndex = (Array.isArray(source.edges) ? source.edges : [])
      .map((entry, index) => isRecord(entry) ? index : -1).filter(index => index >= 0);
    const edges: GraphEdge[] = [];
    rawEdges.forEach((e, i) => {
      const resolveEndpoint = (raw: unknown): string => {
        // Three questions, asked in this order and no other:
        //   1. does the payload name this id? then it is the payload's node, whose
        //      allocated id the mapping holds;
        //   2. does a node THIS pass allocated carry the id? (an endpoint written in
        //      the *allocated* namespace rather than the payload's);
        //   3. otherwise is it the host's? The host is the last resort on purpose:
        //      an id the payload defines must never fall through to a host node
        //      that shares the name.
        const key = String(raw);
        const mapped = nodeReferences.get(key);
        if(mapped) return mapped;
        if(nodeIds.has(key)) return key;
        if(externalNodeIds?.has(key)) return key;
        return '';
      };
      const from = resolveEndpoint(e.from);
      const to = resolveEndpoint(e.to);
      if(!from || !to) return; // Drop dangling edges before they reach render/algorithm code.
      const dir = normalizeDirection((e as any).direction ?? (e as any).directed);
      const edge: GraphEdge = {
        id: uniqueSafeId(e.id || ('e' + (i + 1)), 'e', usedEdgeIds),
        from, to,
        label: String(e.label ?? '').slice(0,80),
        directed: dir as any, // legacy boolean compat: keep truthy for directed/mutual
        direction: dir,
        type: sanitizeEntityType(e.type)
      };
      // Keep legacy directed boolean in sync (true = directed/mutual, false = undirected) for old exports
      (edge as any).directed = dir !== 'undirected';
      if(e.weight != null && e.weight !== '') edge.weight = String(e.weight).slice(0,50);
      if(e.color) edge.color = validColor(e.color) || '';
      if(e.strokeSize != null) edge.strokeSize = clamp(finite(e.strokeSize, 2.4), 0, 20);
      if(e.strokeStyle) edge.strokeStyle = validStroke(e.strokeStyle);
      if(e.arrowSize != null) edge.arrowSize = clamp(finite(e.arrowSize, DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX);
      if(e.labelColor) edge.labelColor = validColor(e.labelColor) || '';
      if(e.labelSize != null) edge.labelSize = clamp(finite(e.labelSize, 12), 4, 72);
      if(e.labelFont) edge.labelFont = String(e.labelFont).slice(0, 60);
      const customValues = sanitizeCustomValues(e.custom, edgeDefaultTypeById, allSurvivingTypeById);
      if(customValues) edge.custom = customValues;
      if(trace) trace.edges.push(rawEdgeIndex[i] ?? i);
      edges.push(edge);
    });
    const inputSettings = isRecord(source.settings) ? source.settings : {};
    const settings: AnyRecord = {...base.settings, ...inputSettings};
    // Edit-tab placement values — primary for newly added nodes/edges.
    settings.nodeShape = NODE_SHAPES.includes(settings.nodeShape) ? settings.nodeShape : 'circle';
    settings.nodeColor = validColor(settings.nodeColor) || '#0ea5e9';
    settings.nodeWidth = clamp(finite(settings.nodeWidth, 50), 10, 300);
    settings.nodeHeight = clamp(finite(settings.nodeHeight, 50), 10, 300);
    settings.nodeStrokeColor = validColor(settings.nodeStrokeColor) || '#e2e8f0';
    settings.nodeStrokeSize = clamp(finite(settings.nodeStrokeSize, 2.2), 0, 20);
    settings.nodeStrokeStyle = STROKE_STYLES.includes(settings.nodeStrokeStyle) ? settings.nodeStrokeStyle : 'solid';
    settings.nodeType = sanitizeEntityType(settings.nodeType);
    settings.nodeLabelColor = validColor(settings.nodeLabelColor) || '#f8fafc';
    settings.nodeLabelFont = String(settings.nodeLabelFont || 'Inter').slice(0, 60);
    settings.nodeLabelSize = clamp(finite(settings.nodeLabelSize, 13), 4, 72);
    settings.nodeLabelPosition = LABEL_POSITIONS.includes(settings.nodeLabelPosition) ? settings.nodeLabelPosition : 'center';
    settings.edgeType = sanitizeEntityType(settings.edgeType);
    settings.edgeColor = validColor(settings.edgeColor) || '#94a3b8';
    settings.edgeStrokeSize = clamp(finite(settings.edgeStrokeSize, 2.4), 0, 20);
    settings.edgeStrokeStyle = STROKE_STYLES.includes(settings.edgeStrokeStyle) ? settings.edgeStrokeStyle : 'solid';
    settings.edgeLabelColor = validColor(settings.edgeLabelColor) || '#dbeafe';
    settings.edgeArrowSize = clamp(finite(settings.edgeArrowSize, DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX);
    settings.edgeLabelFont = String(settings.edgeLabelFont || 'Inter').slice(0, 60);
    settings.edgeLabelSize = clamp(finite(settings.edgeLabelSize, 12), 4, 72);
    settings.hitTestMode = ['any','center'].includes(settings.hitTestMode) ? settings.hitTestMode : 'any';
    settings.renderBackend = settings.renderBackend === 'webgl' ? 'webgl' : 'svg';
    // Merge nested defaults objects
    settings.graphDefaults = {
      ...base.settings.graphDefaults,
      ...(isRecord(inputSettings.graphDefaults) ? inputSettings.graphDefaults : {})
    };
    settings.graphDefaults.labelsPolicy = validPolicy(settings.graphDefaults.labelsPolicy);
    // Label outline / background plate settings
    const los = ['outline','plate','none'];
    settings.graphDefaults.labelOutline = los.includes(settings.graphDefaults.labelOutline) ? settings.graphDefaults.labelOutline : 'outline';
    settings.graphDefaults.labelOutlineColor = validColor(settings.graphDefaults.labelOutlineColor) || '#020617';
    settings.graphDefaults.labelOutlineWidth = clamp(finite(settings.graphDefaults.labelOutlineWidth, 4), 0, 10);
    // Migrate old showEdgeWeights → edgeWeightMode
    if(settings.graphDefaults.showEdgeWeights != null && !settings.graphDefaults.edgeWeightMode){
      settings.graphDefaults.edgeWeightMode = settings.graphDefaults.showEdgeWeights === false ? 'none' : 'number';
    }
    delete settings.graphDefaults.showEdgeWeights;
    const ewm = ['none','number','color','width'];
    settings.graphDefaults.edgeWeightMode = ewm.includes(settings.graphDefaults.edgeWeightMode) ? settings.graphDefaults.edgeWeightMode : 'number';
    const ewCorr = ['linear','log','exp','sqrt'];
    settings.graphDefaults.edgeWeightCorr = ewCorr.includes(settings.graphDefaults.edgeWeightCorr) ? settings.graphDefaults.edgeWeightCorr : 'linear';
    settings.graphDefaults.edgeWeightMin = finite(settings.graphDefaults.edgeWeightMin, 1);
    settings.graphDefaults.edgeWeightMax = finite(settings.graphDefaults.edgeWeightMax, 10);
    settings.graphDefaults.edgeWidthMin = clamp(finite(settings.graphDefaults.edgeWidthMin, 1), 0.1, 50);
    settings.graphDefaults.edgeWidthMax = clamp(finite(settings.graphDefaults.edgeWidthMax, 8), 0.1, 50);
    settings.graphDefaults.edgeWeightColorLow = validColor(settings.graphDefaults.edgeWeightColorLow) || '#22d3ee';
    settings.graphDefaults.edgeWeightColorHigh = validColor(settings.graphDefaults.edgeWeightColorHigh) || '#f59e0b';
    settings.nodeDefaults = {
      ...base.settings.nodeDefaults,
      ...(isRecord(inputSettings.nodeDefaults) ? inputSettings.nodeDefaults : {})
    };
    const nd = settings.nodeDefaults;
    nd.shape = NODE_SHAPES.includes(nd.shape) ? nd.shape : 'circle';
    nd.color = validColor(nd.color) || '#0ea5e9';
    nd.labelColor = validColor(nd.labelColor) || '#f8fafc';
    nd.labelPosition = validLabelPos(nd.labelPosition) || 'center';
    nd.strokeStyle = validStroke(nd.strokeStyle) || 'solid';
    nd.strokeColor = validColor(nd.strokeColor) || '#e2e8f0';
    nd.width = clamp(finite(nd.width, 50), 10, 300);
    nd.height = clamp(finite(nd.height, 50), 10, 300);
    nd.strokeSize = clamp(finite(nd.strokeSize, 2.2), 0, 20);
    nd.labelSize = clamp(finite(nd.labelSize, 13), 4, 72);
    nd.labelFont = String(nd.labelFont || 'Inter').slice(0, 60);
    nd.type = sanitizeEntityType(nd.type);
    settings.edgeDefaults = {
      ...base.settings.edgeDefaults,
      ...(isRecord(inputSettings.edgeDefaults) ? inputSettings.edgeDefaults : {})
    };
    const ed = settings.edgeDefaults;
    ed.color = validColor(ed.color) || '#94a3b8';
    ed.labelColor = validColor(ed.labelColor) || '#dbeafe';
    ed.strokeStyle = validStroke(ed.strokeStyle) || 'solid';
    ed.strokeSize = clamp(finite(ed.strokeSize, 2.4), 0, 20);
    ed.arrowSize = clamp(finite(ed.arrowSize, DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX);
    ed.labelSize = clamp(finite(ed.labelSize, 12), 4, 72);
    ed.labelFont = String(ed.labelFont || 'Inter').slice(0, 60);
    ed.type = sanitizeEntityType(ed.type);
    settings.inheritDefaults = settings.inheritDefaults !== false; // default true
    settings.noLabel = Boolean(settings.noLabel);
    // Sanitize type style maps
    const sanitizeTypeStyle = (ts: unknown, isNode: boolean): AnyRecord | undefined => {
      if(!isRecord(ts)) return undefined;
      const out: AnyRecord = {};
      if(validColor(ts.color)) out.color = ts.color;
      if(isNode){
        if(ts.shape && NODE_SHAPES.includes(ts.shape)) out.shape = ts.shape;
        if(ts.width != null) out.width = clamp(finite(ts.width, 50), 10, 300);
        if(ts.height != null) out.height = clamp(finite(ts.height, 50), 10, 300);
        if(validColor(ts.strokeColor)) out.strokeColor = ts.strokeColor;
        if(ts.strokeSize != null) out.strokeSize = clamp(finite(ts.strokeSize, 2.2), 0, 20);
        if(ts.strokeStyle && STROKE_STYLES.includes(ts.strokeStyle)) out.strokeStyle = ts.strokeStyle;
        if(validColor(ts.labelColor)) out.labelColor = ts.labelColor;
        if(ts.labelSize != null) out.labelSize = clamp(finite(ts.labelSize, 13), 4, 72);
        if(ts.labelPosition && LABEL_POSITIONS.includes(ts.labelPosition)) out.labelPosition = ts.labelPosition;
        if(ts.labelFont) out.labelFont = String(ts.labelFont).slice(0, 60);
      } else {
        if(ts.strokeSize != null) out.strokeSize = clamp(finite(ts.strokeSize, 2.4), 0, 20);
        if(ts.strokeStyle && STROKE_STYLES.includes(ts.strokeStyle)) out.strokeStyle = ts.strokeStyle;
        if(ts.arrowSize != null) out.arrowSize = clamp(finite(ts.arrowSize, DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX);
        if(validColor(ts.labelColor)) out.labelColor = ts.labelColor;
        if(ts.labelSize != null) out.labelSize = clamp(finite(ts.labelSize, 12), 4, 72);
        if(ts.labelFont) out.labelFont = String(ts.labelFont).slice(0, 60);
      }
      return Object.keys(out).length ? out : undefined;
    };
    if(isRecord(settings.nodeTypeStyles)){
      const cleaned: AnyRecord = Object.create(null);
      for(const [key, value] of Object.entries(settings.nodeTypeStyles)){
        const name = String(key).slice(0,40);
        const style = name.trim() ? sanitizeTypeStyle(value, true) : undefined;
        if(style) cleaned[name] = style;
      }
      settings.nodeTypeStyles = cleaned;
    } else { settings.nodeTypeStyles = Object.create(null); }
    if(isRecord(settings.edgeTypeStyles)){
      const cleaned: AnyRecord = Object.create(null);
      for(const [key, value] of Object.entries(settings.edgeTypeStyles)){
        const name = String(key).slice(0,40);
        const style = name.trim() ? sanitizeTypeStyle(value, false) : undefined;
        if(style) cleaned[name] = style;
      }
      settings.edgeTypeStyles = cleaned;
    } else { settings.edgeTypeStyles = Object.create(null); }
    const legacyGrid = parseInt(settings.gridSize,10) || 40;
    settings.gridSizeX = clamp(parseInt(settings.gridSizeX,10) || legacyGrid, 5, 300);
    settings.gridSizeY = clamp(parseInt(settings.gridSizeY,10) || legacyGrid, 5, 300);
    settings.gridSize = settings.gridSizeX;
    settings.matrixLimit = positiveInteger(settings.matrixLimit, 90);
    settings.edgeListPageSize = positiveInteger(settings.edgeListPageSize, 250);
    settings.matrixDimension = clamp(parseInt(settings.matrixDimension,10) || 0, 0, MATRIX_MAX_NODES);
    settings.brushDiameter = clamp(parseInt(settings.brushDiameter,10) || 80, 10, 400);
    // QVGE: edge direction default is directed/mutual/undirected (string); keep boolean legacy
    // Prefer explicit inputSettings values over merged defaults so legacy
    // documents like { directed:false } (without direction) are not masked by
    // the base default direction='directed'.
    const dirRawInput = (inputSettings as any).direction ?? (inputSettings as any).directed;
    const dirRaw = dirRawInput !== undefined ? dirRawInput : ((settings as any).direction ?? settings.directed);
    const dirNorm = normalizeDirection(dirRaw);
    settings.direction = dirNorm;
    settings.directed = dirNorm !== 'undirected';
    settings.snap = Boolean(settings.snap); settings.snapX = Boolean(settings.snapX); settings.snapY = Boolean(settings.snapY); settings.autosave = settings.autosave !== false;
    settings.copyPreserveExternal = settings.copyPreserveExternal !== false;
    // Gizmo tool/visibility migrated to a local UI preference (45-gizmo.ts);
    // strip the legacy document field so imports/exports cannot resurrect it.
    delete settings.gizmoEnabled;
    // Canvas background and grid colors
    settings.canvasBgColor = validColor(settings.canvasBgColor) || '#020617';
    settings.gridMinorColor = validColor(settings.gridMinorColor) || '#94a3b8';
    settings.gridMajorColor = validColor(settings.gridMajorColor) || '#94a3b8';
    settings.gridMinorAlpha = clamp(finite(settings.gridMinorAlpha, 0.105), 0, 1);
    settings.gridMajorAlpha = clamp(finite(settings.gridMajorAlpha, 0.16), 0, 1);
    // Visible range: sanitize start/end (-1 = unset)
    const visibleRange = isRecord(settings.visibleRange) ? settings.visibleRange : {};
    settings.visibleRange = {
      start: safeRangeEndpoint(visibleRange.start),
      end: safeRangeEndpoint(visibleRange.end)
    };
    // Sanitize style presets
    if(Array.isArray(settings.stylePresets)){
      settings.stylePresets = settings.stylePresets.slice(0, 100).map(p => {
        if(!isRecord(p)) return null;
        const out: AnyRecord = { name: String(p.name || 'preset').slice(0, 40) };
        if(isRecord(p.node)){
          out.node = {};
          const sn = p.node;
          if(sn.shape && NODE_SHAPES.includes(sn.shape)) out.node.shape = sn.shape;
          if(validColor(sn.color)) out.node.color = sn.color;
          if(sn.width != null) out.node.width = clamp(finite(sn.width, 50), 10, 300);
          if(sn.height != null) out.node.height = clamp(finite(sn.height, 50), 10, 300);
          if(validColor(sn.strokeColor)) out.node.strokeColor = sn.strokeColor;
          if(sn.strokeSize != null) out.node.strokeSize = clamp(finite(sn.strokeSize, 2.2), 0, 20);
          if(sn.strokeStyle && STROKE_STYLES.includes(sn.strokeStyle)) out.node.strokeStyle = sn.strokeStyle;
          if(validColor(sn.labelColor)) out.node.labelColor = sn.labelColor;
          if(sn.labelSize != null) out.node.labelSize = clamp(finite(sn.labelSize, 13), 4, 72);
          if(sn.labelPosition && LABEL_POSITIONS.includes(sn.labelPosition)) out.node.labelPosition = sn.labelPosition;
          if(sn.labelFont) out.node.labelFont = String(sn.labelFont).slice(0, 60);
        }
        if(isRecord(p.edge)){
          out.edge = {};
          const se = p.edge;
          if(validColor(se.color)) out.edge.color = se.color;
          if(se.strokeSize != null) out.edge.strokeSize = clamp(finite(se.strokeSize, 2.4), 0, 20);
          if(se.strokeStyle && STROKE_STYLES.includes(se.strokeStyle)) out.edge.strokeStyle = se.strokeStyle;
          if(se.arrowSize != null) out.edge.arrowSize = clamp(finite(se.arrowSize, DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX);
          if(validColor(se.labelColor)) out.edge.labelColor = se.labelColor;
          if(se.labelSize != null) out.edge.labelSize = clamp(finite(se.labelSize, 12), 4, 72);
          if(se.labelFont) out.edge.labelFont = String(se.labelFont).slice(0, 60);
        }
        return out;
      }).filter(Boolean);
    } else { settings.stylePresets = []; }
    const graphCustom = sanitizeCustomValues(source.graphCustom, graphCustomTypeById, allSurvivingTypeById) || Object.create(null);
    settings.nodeCustom = sanitizeCustomValues(inputSettings.nodeCustom, nodeDefaultTypeById) || Object.create(null);
    settings.edgeCustom = sanitizeCustomValues(inputSettings.edgeCustom, edgeDefaultTypeById) || Object.create(null);
    const vb = isRecord(source.viewBox) ? source.viewBox : base.viewBox;
    // Reduce instead of spreading potentially large import plans, while
    // keeping every counter safe even for maximum-suffix identities.
    const maxIdSuffix = (items: {id: string}[]) => {
      let max = 0;
      for(const item of items){
        const num = Number((item.id.match(/\d+$/) || [0])[0]);
        if(Number.isSafeInteger(num)) max = Math.max(max, num);
      }
      return max;
    };
    const maxN = Math.max(maxIdSuffix(nodes), safeGraphCounter(source.nextNode, 1) - 1, nodes.length);
    const maxE = Math.max(maxIdSuffix(edges), safeGraphCounter(source.nextEdge, 1) - 1, edges.length);
    const nextCounter = (max: number) => max >= Number.MAX_SAFE_INTEGER ? 1 : max + 1;
    return {
      ...base,
      title: String(source.title || 'untitled').slice(0,80),
      mode: ['select','move','node','edge'].includes(source.mode) ? source.mode : 'select',
      selectTool: ['single','rect','brush','lasso','line','polygon'].includes(source.selectTool) ? source.selectTool : 'single',
      selectCombine: ['replace','add','subtract'].includes(source.selectCombine) ? source.selectCombine : 'replace',
      selection: {nodes: [], edges: []},
      nextNode: nextCounter(maxN),
      nextEdge: nextCounter(maxE),
      nodes, edges, customAttributes, graphCustom, settings,
      viewBox: boundedCamera({ x:finite(vb.x,-500), y:finite(vb.y,-330), w:finite(vb.w,1000), h:finite(vb.h,660) })
    };
  }
  function isRecord(value: unknown): value is AnyRecord {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
  function finite(value: unknown, fallback: number): number {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
  }
  // Counters derived from ids must stay exactly representable: an unsafe
  // integer cannot be incremented, which would make id allocation loop.
  function safeGraphCounter(value: unknown, fallback = 1): number {
    return GraphPatchCore.safeCounter(value, fallback);
  }
  function positiveInteger(value: unknown, fallback: number): number {
    const numeric = Math.trunc(finite(value, fallback));
    return numeric > 0 ? numeric : fallback;
  }
  // IDs keep letters and digits of ANY script. GraphML, JSON and the editor's
  // own model treat an id as an opaque string, and the places an id reaches —
  // `g.id`, `dataset.id`, the lists built with `esc()` — are text, not CSS
  // selectors. Stripping non-ASCII turned `"ключ"` into an empty string and
  // then into a RANDOM id (`n80jmqx` one import, `nu1qtab` the next), so a file
  // could not identify its own nodes. Only characters that break markup or
  // selectors are removed, and DOT export maps the rest to a stable alias.
  // The pattern is inline, not a module constant: `tests/dot-core-harness.mjs`
  // pulls this function out verbatim and evaluates it alone, so it must not
  // reference anything from this module's scope.
  function safeId(value: unknown, prefix: string): string {
    const id = String(value ?? '').replace(/[\s"`'<>&\\/?#()[\]{}*+.,;:!@$%^=|~\u0000-\u001f\u007f]/g,'').slice(0,40);
    // A random fallback is a last resort for genuinely unusable input; a real
    // name must survive, including one written in a non-Latin script.
    return id || (prefix + Math.random().toString(36).slice(2,8));
  }
  // `used` carries a resume hint per base name, so a run of duplicates costs one step
  // each instead of rescanning from 2 every time.
  //
  // The suffix scan restarted at 2 for every entry, which is O(k) for the k-th
  // duplicate and O(n²) for a payload where n entries share a name: 12,000 identically
  // named nodes blocked the page for 35 seconds. Remembering where the last search
  // stopped makes the whole run linear. The hint is stored on the set itself so the
  // function stays a pure "give me an id not in here" and every caller benefits — the
  // `Set` is only ever used for membership, so the extra property is invisible to it.
  type UsedIds = Set<string> & { resume?: Map<string, number> };
  function uniqueSafeId(value: unknown, prefix: string, used: UsedIds): string {
    const base = String(value ?? '').replace(/[\s"`'<>&\\/?#()[\]{}*+.,;:!@$%^=|~\u0000-\u001f\u007f]/g,'').slice(0,40) || prefix;
    let id = base;
    if(used.has(id)){
      const resume = used.resume ?? (used.resume = new Map());
      let suffix = Math.max(2, resume.get(base) ?? 2);
      for(;; suffix++){
        const ending = `-${suffix}`;
        const candidate = base.slice(0, Math.max(1, 40 - ending.length)) + ending;
        if(!used.has(candidate)){ id = candidate; resume.set(base, suffix); break; }
      }
    }
    used.add(id);
    return id;
  }
  function safeRangeEndpoint(value: unknown): number {
    if(value == null || value === '') return -1;
    const parsed = Number.parseInt(String(value), 10);
    return Number.isFinite(parsed) ? clamp(parsed, -1, 2147483647) : -1;
  }
  function labelFromNumber(num){
    let n = Math.max(1, Number(num)||1), out = '';
    while(n > 0){ n--; out = String.fromCharCode(65 + (n % 26)) + out; n = Math.floor(n / 26); }
    return out;
  }
  // === Indexed id lookups ===
  // Id→object hash indexes behind nodeById/edgeById. These sit on every hot
  // path (selection sync, drag geometry, algorithms), so they must stay O(1)
  // regardless of graph size. The index rebuilds lazily, and only when the
  // array identity, its length, or an explicit invalidation (in-place id
  // rewrite or edge reordering) says the mapping changed.
  let graphRev = 0;
  function invalidateGraphIndex(){ graphRev++; }
  let nodeIndex = { arr: null, len: -1, rev: -1, map: new Map() };
  let edgeIndex = { arr: null, len: -1, rev: -1, map: new Map() };
  function indexFor(index, arr){
    if(index.arr !== arr || index.len !== arr.length || index.rev !== graphRev){
      const map = new Map();
      for(let i = 0; i < arr.length; i++) map.set(arr[i].id, arr[i]);
      index.arr = arr; index.len = arr.length; index.rev = graphRev; index.map = map;
    }
    return index.map;
  }
  function nodeById(id){ return indexFor(nodeIndex, state.nodes).get(id); }
  function edgeById(id){ return indexFor(edgeIndex, state.edges).get(id); }
  function sanitizeEntityType(value: unknown): string {
    if(!value || typeof value === 'symbol') return '';
    if(typeof value === 'string') return value.slice(0, 40);
    try { return String(value).slice(0, 40); } catch { return ''; }
  }
  function getTypeStyle(styles: AnyRecord | null | undefined, type: unknown): AnyRecord | undefined {
    const key = sanitizeEntityType(type);
    return key && styles && Object.prototype.hasOwnProperty.call(styles, key) ? styles[key] : undefined;
  }

  // === Visual resolution: merge per-item overrides → type styles → defaults ===
