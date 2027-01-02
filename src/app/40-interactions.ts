  let pointerRect = null; // viewport rect captured at pointerdown, reused for the whole gesture
  // True while a node/edge drag, pan, or pinch is in progress. Suppresses
  // background deselection so an active gesture never clears the current
  // selection — e.g. releasing a dragged node over empty canvas keeps it
  // selected instead of wiping it.
  let gestureActive = false;
  // Single (click) select tool: pressing on empty canvas arms a sweep. On
  // release, if the cursor is over a node/edge it is selected; releasing on
  // empty deselects. This makes press-empty → drag → release-on-node select
  // that node, while a plain empty click still clears the selection.
  let singleSweep: { pointerId:number; startClientX:number; startClientY:number; moved:boolean } | null = null;
  // A gesture release defers its history entry to idle time (pushHistorySoon).
  // Any input that could edit the document flushes it first — in the capture
  // phase, i.e. before the app's own handlers mutate anything — so the entry
  // always captures the state of the release it belongs to and undo can never
  // see a stale history.
  if(typeof window !== 'undefined' && typeof (window as any).addEventListener === 'function'){
    for(const type of ['pointerdown','keydown','wheel','touchstart'] as const){
      window.addEventListener(type, () => flushPendingHistory(), {capture: true, passive: true});
    }
  }
  function registerPointer(ev){
    // Adopt any pending wheel-zoom before new gesture math runs, and capture
    // the viewport rect once per gesture for clientToWorld.
    flushZoomPreview();
    activePointers.set(ev.pointerId, {id:ev.pointerId, type:ev.pointerType || 'mouse', clientX:ev.clientX, clientY:ev.clientY});
    if(!pointerRect) pointerRect = canvasViewportRect(null, true);
  }
  function updatePointer(ev){ const p = activePointers.get(ev.pointerId); if(p){ p.clientX = ev.clientX; p.clientY = ev.clientY; } }
  function unregisterPointer(ev){ activePointers.delete(ev.pointerId); if(!activePointers.size) pointerRect = null; }
  function touchPointers(){ return [...activePointers.values()].filter(p => p.type === 'touch'); }
  function distClient(a,b){ return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1; }
  function centerClient(a,b){ return {clientX:(a.clientX + b.clientX) / 2, clientY:(a.clientY + b.clientY) / 2}; }
  function currentCamera(): ViewBox {
    // The SVG displays the newest in-flight gesture, so ALL previews — wheel
    // zoom, pan and pinch — are the active camera for hit tests, exports, the
    // camera inputs and grid repaints. Using only state.viewBox here let a
    // style change during a preview recompute the grid for the stale,
    // committed camera. boundedCamera() keeps the viewport finite and its
    // centre stable; the floating render origin keeps SVG numbers small.
    const active = zoomPreview ? zoomPreview.preview
      : pinch ? pinch.previewViewBox
      : pan ? pan.previewViewBox
      : state.viewBox;
    return boundedCamera(active);
  }
  function hasActiveCanvasGesture(){
    return Boolean(singleSweep || pinch || selectDraft || pendingNodeTap || edgeDraft || gizmoDrag || drag || pan);
  }
  function clientToWorld(clientX, clientY, viewBox=currentCamera(), rect=null){
    const r = canvasViewportRect(rect || pointerRect);
    // Match SVG preserveAspectRatio="xMidYMid meet" exactly, otherwise cursor-based
    // gestures drift when the canvas aspect ratio differs from the viewBox.
    const scale = Math.min(r.width / viewBox.w, r.height / viewBox.h);
    const offsetX = (r.width - viewBox.w * scale) / 2;
    const offsetY = (r.height - viewBox.h * scale) / 2;
    // Rebase onto the floating origin so a world camera at 1e9 still keeps
    // sub-pixel cursor precision (1e9 + 0.5 is exact; 1e20 + 0.5 is not).
    const rcx = finite(viewBox.x, 0) - renderOriginX;
    const rcy = finite(viewBox.y, 0) - renderOriginY;
    return {
      x: renderOriginX + rcx + (clientX - r.left - offsetX) / scale,
      y: renderOriginY + rcy + (clientY - r.top - offsetY) / scale
    };
  }
  function worldAtClient(clientX, clientY, viewBox=currentCamera()){ return clientToWorld(clientX, clientY, viewBox); }
  function maybeStartPinch(){
    const pts = touchPointers();
    if(pts.length < 2) return false;
    beginPinch(pts[0], pts[1]);
    return true;
  }
  function beginPinch(a,b){
    if(pinch) return;
    gestureActive = true;
    if(edgeDraft){ edgeDraft = null; dragLine.style.display = 'none'; dragLine.setAttribute('d',''); if(typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender(); }
    if(gizmoDrag) endGizmoDrag(true);
    if(drag){
      if(drag.fastNodeId) moveNodeFast(drag.fastNodeId);
      if(drag.moved) pushHistorySoon('move node');
      const dragNodes = drag.nodes || (drag.node ? [drag.node] : []);
      for(const dn of dragNodes){ const el = nodeEl(dn.id); if(el) toggleClass(el, 'dragging', false); }
      drag = null;
      syncSelectionDom();
    }
    if(pan){
      // The camera matrix already shows the pinch's preview; adopting it keeps
      // a following wheel or pan continuous without an intermediate commit.
      state.viewBox = {...pan.previewViewBox};
      pan = null;
    }
    if(selectDraft) finishSelectionDraft(true);
    pendingEdgeFrom = null; pendingNodeTap = null; singleSweep = null;
    const c = centerClient(a,b);
    pinch = { startDistance:distClient(a,b), startViewBox:{...state.viewBox}, startWorld:null, rect:canvasViewportRect(null, true), previewViewBox:{...state.viewBox}, frame:false };
    pinch.startWorld = clientToWorld(c.clientX, c.clientY, state.viewBox, pinch.rect);
    $('#canvasWrap').classList.add('panning');
    $('#canvasWrap').classList.add('fast-interaction');
    setStatusOnly();
  }
  function updatePinch(){
    const pts = touchPointers();
    if(!pinch || pts.length < 2) return;
    const a = pts[0], b = pts[1], c = centerClient(a,b), r = canvasViewportRect(pinch.rect);
    const scale = clamp(pinch.startDistance / distClient(a,b), 0.05, 20);
    const nw = clamp(pinch.startViewBox.w * scale, 120, maxCameraWidth());
    const nh = clamp(pinch.startViewBox.h * scale, 90, maxCameraHeight());
    const previewScale = Math.min(r.width / nw, r.height / nh);
    const offsetX = (r.width - nw * previewScale) / 2;
    const offsetY = (r.height - nh * previewScale) / 2;
    pinch.previewViewBox = boundedCamera({
      x: pinch.startWorld.x - (c.clientX - r.left - offsetX) / previewScale,
      y: pinch.startWorld.y - (c.clientY - r.top - offsetY) / previewScale,
      w:nw,
      h:nh
    });
    if(!pinch.frame){
      pinch.frame = true;
      requestAnimationFrame(() => { if(pinch){ pinch.frame = false; applyPreviewCamera(pinch.previewViewBox, pinch.rect); } });
    }
  }
  function endPinch(){
    if(!pinch) return;
    const done = pinch;
    state.viewBox = {...done.previewViewBox};
    pinch = null;
    // Pinch release ends the zoom gesture: settled, so WebGL re-rasterizes
    // label textures at the final scale (see commitZoomPreview).
    applyCamera(false, true);
    $('#canvasWrap').classList.remove('panning'); $('#canvasWrap').classList.remove('fast-interaction');
    gestureActive = false;
    saveSoon();
    setStatusOnly();
  }

  function selectionToolNeedsDrag(){ return state.mode === 'select' && ['rect','brush','lasso','line'].includes(state.selectTool); }
  function polygonToolActive(){ return state.mode === 'select' && state.selectTool === 'polygon'; }
  // Spatial hash of the stroke points, brush only. Every point pushed into
  // points must also land in the hash — including the initial press point,
  // or a hit test that consults the hash can no longer see the stroke's
  // start (a node pressed at the origin of the gesture went unselected).
  function insertStrokeCell(draft, p){
    const cell = Math.max(1, (state.settings.brushDiameter || 80) / 2);
    if(!draft.strokeCells) draft.strokeCells = new Map();
    const key = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
    const entry = {x:p.x, y:p.y, i: draft.points.length - 1};
    const bucket = draft.strokeCells.get(key);
    if(bucket) bucket.push(entry); else draft.strokeCells.set(key, [entry]);
  }
  function beginSelectionDraft(ev){
    ev.preventDefault();
    try{ canvasWrap.setPointerCapture(ev.pointerId); }catch{}
    const p = pointFromEvent(ev);
    selectDraft = { tool:state.selectTool, pointerId:ev.pointerId, start:p, end:p, points:[p], combine:effectiveSelectCombine(ev), moved:false };
    if(selectDraft.tool === 'brush') insertStrokeCell(selectDraft, p);
    $('#canvasWrap').classList.add('fast-interaction');
    renderSelectionDraft();
    renderGizmo(); // hidden while a selection draft is live
    setStatusOnly();
  }
  function sampleSelectionDraftPoint(p){
    // Stroke sampling runs on every pointermove: brush and lasso geometry
    // must not skip input samples.
    if(!selectDraft) return;
    selectDraft.end = p;
    if(Math.hypot(p.x - selectDraft.start.x, p.y - selectDraft.start.y) > 3) selectDraft.moved = true;
    if(['brush','lasso'].includes(selectDraft.tool)){
      const last = selectDraft.points[selectDraft.points.length - 1];
      if(!last || Math.hypot(p.x-last.x, p.y-last.y) > 6){
        selectDraft.points.push(p);
        // The brush hit test probes the stroke for every graph element on
        // every frame. A spatial hash keeps that probe local, so the test
        // cost per frame grows with the points near each element, not with
        // the length of the whole stroke.
        if(selectDraft.tool === 'brush') insertStrokeCell(selectDraft, p);
      }
    }
  }
  function applySelectionDraft(){
    if(!selectDraft) return;
    if(selectDraft.tool === 'brush'){
      const hit = hitTestSelection(selectDraft, true);
      setSelectionLive(hit.nodes, hit.edges, selectDraft.combine || 'add');
    }
    renderSelectionDraft();
  }
  function updateSelectionDraft(p){
    if(!selectDraft) return;
    sampleSelectionDraftPoint(p);
    applySelectionDraft();
  }
  // The expensive part of a draft update — the O(V+E) brush hit test and the
  // overlay redraw — is coalesced to one per animation frame. pointermove
  // fires far above display rate (trackpads, high-Hz mice); only the latest
  // sampled state per frame matters visually.
  let selectDraftFrame = false;
  function scheduleSelectionDraftUpdate(p){
    if(!selectDraft) return;
    sampleSelectionDraftPoint(p);
    if(selectDraftFrame) return;
    selectDraftFrame = true;
    requestAnimationFrame(() => {
      selectDraftFrame = false;
      applySelectionDraft();
    });
  }
  function finishSelectionDraft(cancel=false){
    if(!selectDraft) return;
    const draft = selectDraft;
    selectDraft = null;
    selectionOverlayLayer.textContent = '';
    $('#canvasWrap').classList.remove('fast-interaction');
    if(!cancel){
      const hit = hitTestSelection(draft, false);
      setSelection(hit.nodes, hit.edges, null, draft.combine || 'replace');
      if(hit.nodes.length || hit.edges.length) toast(I18N.t('selected_n_m', {n: hit.nodes.length, m: hit.edges.length}));
    } else {
      // Brush strokes apply their selection live with the sidebar deferred;
      // make sure the panel catches up even when the gesture is cancelled.
      markSidebarDirty();
      queueRender(false);
    }
    if(typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender();
  }
  function polygonCloseThreshold(){ return Math.max(10, state.viewBox.w / 160); }
  function handlePolygonPointerDown(ev){
    if(ev.button !== 0) return false;
    ev.preventDefault();
    const p = pointFromEvent(ev);
    if(!selectDraft || selectDraft.tool !== 'polygon'){
      selectDraft = { tool:'polygon', points:[p], start:p, end:p, combine:effectiveSelectCombine(ev), moved:false };
      $('#canvasWrap').classList.add('fast-interaction');
      renderSelectionDraft();
      renderGizmo();
      setStatusOnly();
      return true;
    }
    const pts = selectDraft.points;
    const first = pts[0];
    if(pts.length >= 3 && Math.hypot(p.x-first.x, p.y-first.y) <= polygonCloseThreshold()){
      finishPolygonSelection(false);
      return true;
    }
    const last = pts[pts.length-1];
    if(!last || Math.hypot(p.x-last.x, p.y-last.y) > 2) pts.push(p);
    selectDraft.end = p;
    renderSelectionDraft();
    return true;
  }
  function updatePolygonPreview(ev){
    if(!selectDraft || selectDraft.tool !== 'polygon') return false;
    selectDraft.end = pointFromEvent(ev);
    renderSelectionDraft();
    return true;
  }
  function finishPolygonSelection(cancel=false){
    if(!selectDraft || selectDraft.tool !== 'polygon') return;
    const draft = selectDraft;
    selectDraft = null;
    selectionOverlayLayer.textContent = '';
    $('#canvasWrap').classList.remove('fast-interaction');
    if(!cancel && draft.points.length >= 3){
      draft.end = draft.points[draft.points.length-1];
      const hit = hitTestSelection(draft, false);
      setSelection(hit.nodes, hit.edges, null, draft.combine || 'replace');
      toast(I18N.t('polygon_selected', {n: hit.nodes.length, m: hit.edges.length}));
    } else if(!cancel) toast(I18N.t('polygon_needs_3'));
    setStatusOnly();
    if(typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender();
  }

  function renderSelectionDraft(){
    if(!selectDraft) return;
    selectionOverlayLayer.textContent = '';
    const d = selectDraft, pts = d.points;
    let el;
    if(d.tool === 'rect'){
      el = document.createElementNS(NS,'rect');
      const x = Math.min(d.start.x,d.end.x), y = Math.min(d.start.y,d.end.y), w = Math.abs(d.end.x-d.start.x), h = Math.abs(d.end.y-d.start.y);
      el.setAttribute('x', renderX(x)); el.setAttribute('y', renderY(y)); el.setAttribute('width', renderSize(w)); el.setAttribute('height', renderSize(h));
    } else if(d.tool === 'line'){
      el = document.createElementNS(NS,'line');
      el.setAttribute('x1', renderX(d.start.x)); el.setAttribute('y1', renderY(d.start.y)); el.setAttribute('x2', renderX(d.end.x)); el.setAttribute('y2', renderY(d.end.y));
    } else if(d.tool === 'brush'){
      el = document.createElementNS(NS,'circle');
      el.setAttribute('cx', renderX(d.end.x)); el.setAttribute('cy', renderY(d.end.y)); el.setAttribute('r', renderSize((state.settings.brushDiameter || 80) / 2));
    } else if(d.tool === 'polygon'){
      const pathEl = document.createElementNS(NS,'path');
      const previewPts = [...pts];
      if(d.end && pts.length) previewPts.push(d.end);
      const path = previewPts.length ? 'M ' + previewPts.map(q => `${renderX(q.x)} ${renderY(q.y)}`).join(' L ') + (pts.length > 2 ? ` L ${renderX(pts[0].x)} ${renderY(pts[0].y)}` : '') : '';
      pathEl.setAttribute('d', path);
      pathEl.setAttribute('class', 'selection-draft fill-soft');
      selectionOverlayLayer.appendChild(pathEl);
      if(pts.length){
        const start = document.createElementNS(NS,'circle');
        start.setAttribute('cx', String(renderX(pts[0].x))); start.setAttribute('cy', String(renderY(pts[0].y))); start.setAttribute('r', String(renderSize(Math.max(5, state.viewBox.w / 220))));
        start.setAttribute('class','selection-draft');
        selectionOverlayLayer.appendChild(start);
      }
      if(typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender();
      return;
    } else {
      el = document.createElementNS(NS,'path');
      const path = pts.length ? 'M ' + pts.map(q => `${renderX(q.x)} ${renderY(q.y)}`).join(' L ') + (d.tool === 'lasso' && pts.length > 2 ? ' Z' : '') : '';
      el.setAttribute('d', path);
      el.classList.add('fill-soft');
    }
    el.setAttribute('class', (el.getAttribute('class') || '') + ' selection-draft');
    selectionOverlayLayer.appendChild(el);
    if(typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender();
  }
  function hitTestSelection(draft, _liveBrush=false){
    const nodes = [], edges = [];
    const tool = draft.tool;
    const minX = Math.min(draft.start.x,draft.end.x), maxX = Math.max(draft.start.x,draft.end.x), minY = Math.min(draft.start.y,draft.end.y), maxY = Math.max(draft.start.y,draft.end.y);
    const pts = draft.points.length ? draft.points : [draft.start, draft.end];
    const inRect = p => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
    const nearLine = p => distToSegment(p, draft.start, draft.end) <= Math.max(22, state.viewBox.w / 220);
    const brushRadius = (state.settings.brushDiameter || 80) / 2;
    // Bounds of the lasso polygon, hoisted out of the per-element loops: an
    // element outside the polygon's box cannot be inside it.
    let polyBounds = null;
    if(pts.length > 2){
      let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
      for(const q of pts){ if(q.x < pMinX) pMinX = q.x; if(q.x > pMaxX) pMaxX = q.x; if(q.y < pMinY) pMinY = q.y; if(q.y > pMaxY) pMaxY = q.y; }
      polyBounds = { minX: pMinX, maxX: pMaxX, minY: pMinY, maxY: pMaxY };
    }
    // Brush stroke bounds (expanded by radius) to reject obviously distant candidates.
    let brushBounds = null;
    if(tool === 'brush' && pts.length){
      let bMinX=Infinity,bMaxX=-Infinity,bMinY=Infinity,bMaxY=-Infinity;
      for(const q of pts){ if(q.x<bMinX)bMinX=q.x; if(q.x>bMaxX)bMaxX=q.x; if(q.y<bMinY)bMinY=q.y; if(q.y>bMaxY)bMaxY=q.y; }
      const br = brushRadius;
      brushBounds = { minX:bMinX-br, maxX:bMaxX+br, minY:bMinY-br, maxY:bMaxY+br };
    }
    // Squared-distance probe against the stroke's spatial hash (brush only);
    // falls back to a plain scan on an empty stroke. Squared comparisons
    // avoid a square root per probe, which was the bulk of a long brush
    // sweep's hit-test cost.
    const strokeCells = draft.strokeCells || null;
    const strokeCell = Math.max(1, brushRadius);
    const dist2 = (px, py, qx, qy) => { const dx = px - qx, dy = py - qy; return dx * dx + dy * dy; };
    const nearStroke = (p, extra) => {
      const R = brushRadius + extra;
      const R2 = R * R;
      if(!strokeCells) return pts.some(q => dist2(p.x, p.y, q.x, q.y) <= R2);
      // A node much larger than the brush reaches past the 2-cell ring; a
      // whole-stroke scan is cheaper than covering its radius in cells.
      const cr = Math.ceil(R / strokeCell);
      if(cr > 4) return pts.some(q => dist2(p.x, p.y, q.x, q.y) <= R2);
      const cx = Math.floor(p.x / strokeCell), cy = Math.floor(p.y / strokeCell);
      for(let dy = -cr; dy <= cr; dy++){
        for(let dx = -cr; dx <= cr; dx++){
          const bucket = strokeCells.get((cx + dx) + ',' + (cy + dy));
          if(!bucket) continue;
          for(const q of bucket) if(dist2(p.x, p.y, q.x, q.y) <= R2) return true;
        }
      }
      return false;
    };
    // Exact capsule-vs-stroke test for edges: check stroke polyline segments
    // (not just sampled points) so a crossing between samples is detected.
    // Use the spatial hash to limit which stroke segments are tested.
    const segNearStroke = (ax, ay, bx, by) => {
      const R2 = brushRadius * brushRadius;
      if(pts.length < 2) return pts.some(q => distToSegment(q, {x: ax, y: ay}, {x: bx, y: by}) <= brushRadius);
      if(!strokeCells){
        for(let i=1;i<pts.length;i++){ const p1=pts[i-1], p2=pts[i]; if(segmentSegDist2(ax,ay,bx,by,p1.x,p1.y,p2.x,p2.y) <= R2) return true; }
        return false;
      }
      const minCX = Math.floor((Math.min(ax, bx) - brushRadius) / strokeCell), maxCX = Math.floor((Math.max(ax, bx) + brushRadius) / strokeCell);
      const minCY = Math.floor((Math.min(ay, by) - brushRadius) / strokeCell), maxCY = Math.floor((Math.max(ay, by) + brushRadius) / strokeCell);
      if((maxCX - minCX + 1) * (maxCY - minCY + 1) > 512){
        for(let i=1;i<pts.length;i++){ const p1=pts[i-1], p2=pts[i]; if(segmentSegDist2(ax,ay,bx,by,p1.x,p1.y,p2.x,p2.y) <= R2) return true; }
        return false;
      }
      for(let cy = minCY; cy <= maxCY; cy++){
        for(let cx = minCX; cx <= maxCX; cx++){
          const bucket = strokeCells.get(cx + ',' + cy);
          if(!bucket) continue;
          for(const q of bucket){
            const i = q.i;
            if(i > 0){ const p1=pts[i-1], p2=pts[i]; if(segmentSegDist2(ax,ay,bx,by,p1.x,p1.y,p2.x,p2.y) <= R2) return true; }
            if(i < pts.length-1){ const p1=pts[i], p2=pts[i+1]; if(segmentSegDist2(ax,ay,bx,by,p1.x,p1.y,p2.x,p2.y) <= R2) return true; }
          }
        }
      }
      return false;
    };
    const nearBrush = p => nearStroke(p, 0);
    const inPoly = p => polyBounds && p.x >= polyBounds.minX && p.x <= polyBounds.maxX && p.y >= polyBounds.minY && p.y <= polyBounds.maxY && pts.length > 2 && pointInPolygon(p, pts);
    const test = p => tool === 'rect' ? inRect(p) : tool === 'line' ? nearLine(p) : tool === 'brush' ? nearBrush(p) : inPoly(p);
    const hitMode = state.settings.hitTestMode === 'center' ? 'center' : 'any';
    // --- 'any' mode helper geometry ---
    // A node is treated as a circle of its radius; an edge as a thick line
    // segment between its endpoints. 'any' selects when the region overlaps
    // any part of that body; 'center' only when the centre point is hit.
    const circleRectIntersect = (cx, cy, r, x0, y0, x1, y1) => {
      const nx = clamp(cx, x0, x1), ny = clamp(cy, y0, y1);
      return Math.hypot(cx - nx, cy - ny) <= r;
    };
    const lineThresh = Math.max(22, state.viewBox.w / 220);

    for(const n of state.nodes){
      const r = nodeSelectionRadius(n);
      // Centre-point test always counts (and is the only test in 'center' mode).
      if(test(n)){ nodes.push(n.id); continue; }
      if(hitMode !== 'any') continue;
      let hit = false;
      if(tool === 'rect'){
        hit = circleRectIntersect(n.x, n.y, r, minX, minY, maxX, maxY);
      } else if(tool === 'brush'){
        if(brushBounds && (n.x + r < brushBounds.minX || n.x - r > brushBounds.maxX || n.y + r < brushBounds.minY || n.y - r > brushBounds.maxY)) hit = false;
        else hit = nearStroke(n, r);
      } else if(tool === 'line'){
        hit = distToSegment(n, draft.start, draft.end) <= r + lineThresh;
      } else if(polyBounds){
        // Exact circle-vs-polygon: center inside, any polygon vertex inside the
        // node circle, or any polygon edge crossing the node circle.
        hit = circleIntersectsPoly(n.x, n.y, r, pts, polyBounds);
      }
      if(hit) nodes.push(n.id);
    }

    for(const e of state.edges){
      const a = nodeById(e.from), b = nodeById(e.to); if(!a || !b) continue;
      const mid = {x:(a.x+b.x)/2, y:(a.y+b.y)/2};
      if(hitMode === 'center'){
        // Edge is selected only when its midpoint falls in the region.
        if(test(mid)) edges.push(e.id);
        continue;
      }
      // 'any': the edge is selected when any part of its line overlaps the region.
      let hit = test(mid);
      if(!hit){
        if(tool === 'brush'){
          if(!brushBounds || (Math.min(a.x,b.x) <= brushBounds.maxX && Math.max(a.x,b.x) >= brushBounds.minX && Math.min(a.y,b.y) <= brushBounds.maxY && Math.max(a.y,b.y) >= brushBounds.minY)){
            hit = segNearStroke(a.x, a.y, b.x, b.y);
          }
        } else if(tool === 'line'){
          // Exact segment-segment distance (catches crossing segments).
          hit = segmentNearSegment(draft.start, draft.end, a, b, 20);
        } else if(tool === 'rect'){
          hit = segmentIntersectsRect(a.x, a.y, b.x, b.y, minX, minY, maxX, maxY);
        } else if(polyBounds){
          const sMinX = Math.min(a.x, b.x), sMaxX = Math.max(a.x, b.x), sMinY = Math.min(a.y, b.y), sMaxY = Math.max(a.y, b.y);
          if(sMaxX >= polyBounds.minX && sMinX <= polyBounds.maxX && sMaxY >= polyBounds.minY && sMinY <= polyBounds.maxY){
            hit = segIntersectsPoly(a.x, a.y, b.x, b.y, pts);
          }
        }
      }
      if(hit) edges.push(e.id);
    }
    return {nodes, edges};
  }
  function distToSegment(p,a,b){
    const dx=b.x-a.x, dy=b.y-a.y, len2=dx*dx+dy*dy || 1;
    const t=clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/len2,0,1);
    const x=a.x+t*dx, y=a.y+t*dy;
    return Math.hypot(p.x-x,p.y-y);
  }
  function segmentSegDist2(ax,ay,bx,by,cx,cy,dx,dy){
    const ux=bx-ax, uy=by-ay, vx=dx-cx, vy=dy-cy, wx=ax-cx, wy=ay-cy;
    const a=ux*ux+uy*uy, b=ux*vx+uy*vy, c=vx*vx+vy*vy, d=ux*wx+uy*wy, e=vx*wx+vy*wy;
    const D=a*c-b*b;
    let sN, sD=D, tN, tD=D;
    if(D < 1e-9){ sN=0; sD=1; tN=e; tD=c; }
    else { sN=(b*e-c*d); tN=(a*e-b*d); if(sN<0){sN=0; tN=e; tD=c;} else if(sN>sD){sN=sD; tN=e+b; tD=c;} }
    if(tN<0){ tN=0; if(-d<0) sN=0; else if(-d>a) sN=sD; else {sN=-d; sD=a;} }
    else if(tN>tD){ tN=tD; if((-d+b)<0) sN=0; else if((-d+b)>a) sN=sD; else {sN=(-d+b); sD=a;} }
    const sc = Math.abs(sN) < 1e-9 ? 0 : sN/sD;
    const tc = Math.abs(tN) < 1e-9 ? 0 : tN/tD;
    const dx0 = wx + sc*ux - tc*vx;
    const dy0 = wy + sc*uy - tc*vy;
    return dx0*dx0 + dy0*dy0;
  }
  function segmentNearSegment(a,b,c,d,threshold){
    return segmentSegDist2(a.x,a.y,b.x,b.y,c.x,c.y,d.x,d.y) <= threshold*threshold;
  }
  function orient(ax,ay,bx,by,cx,cy){ return (bx-ax)*(cy-ay) - (by-ay)*(cx-ax); }
  function segmentsIntersect(ax,ay,bx,by,cx,cy,dx,dy){
    const o1=orient(ax,ay,bx,by,cx,cy), o2=orient(ax,ay,bx,by,dx,dy), o3=orient(cx,cy,dx,dy,ax,ay), o4=orient(cx,cy,dx,dy,bx,by);
    if(((o1>0 && o2<0) || (o1<0 && o2>0)) && ((o3>0 && o4<0) || (o3<0 && o4>0))) return true;
    const onSeg=(px,py,qx,qy,rx,ry)=> Math.min(px,qx)-1e-9<=rx && rx<=Math.max(px,qx)+1e-9 && Math.min(py,qy)-1e-9<=ry && ry<=Math.max(py,qy)+1e-9;
    if(Math.abs(o1)<1e-9 && onSeg(ax,ay,bx,by,cx,cy)) return true;
    if(Math.abs(o2)<1e-9 && onSeg(ax,ay,bx,by,dx,dy)) return true;
    if(Math.abs(o3)<1e-9 && onSeg(cx,cy,dx,dy,ax,ay)) return true;
    if(Math.abs(o4)<1e-9 && onSeg(cx,cy,dx,dy,bx,by)) return true;
    return false;
  }
  function pointInPolygon(p, poly){
    let inside=false;
    for(let i=0,j=poly.length-1;i<poly.length;j=i++){
      const xi=poly[i].x, yi=poly[i].y, xj=poly[j].x, yj=poly[j].y;
      const intersect=((yi>p.y)!==(yj>p.y)) && (p.x < (xj-xi)*(p.y-yi)/((yj-yi)||1e-9)+xi);
      if(intersect) inside=!inside;
    }
    return inside;
  }
  function segmentIntersectsRect(ax,ay,bx,by,x0,y0,x1,y1){
    if((ax>=x0&&ax<=x1&&ay>=y0&&ay<=y1) || (bx>=x0&&bx<=x1&&by>=y0&&by<=y1)) return true;
    return segmentsIntersect(ax,ay,bx,by,x0,y0,x1,y0) || segmentsIntersect(ax,ay,bx,by,x1,y0,x1,y1)
        || segmentsIntersect(ax,ay,bx,by,x1,y1,x0,y1) || segmentsIntersect(ax,ay,bx,by,x0,y1,x0,y0);
  }
  function segIntersectsPoly(ax,ay,bx,by,pts){
    if(pointInPolygon({x:ax,y:ay}, pts) || pointInPolygon({x:bx,y:by}, pts)) return true;
    for(let i=0,j=pts.length-1;i<pts.length;j=i++){
      if(segmentsIntersect(ax,ay,bx,by, pts[j].x,pts[j].y, pts[i].x,pts[i].y)) return true;
    }
    return false;
  }
  function circleIntersectsPoly(cx,cy,r,pts,polyBounds){
    if(polyBounds){
      if(cx+r < polyBounds.minX || cx-r > polyBounds.maxX || cy+r < polyBounds.minY || cy-r > polyBounds.maxY) return false;
    }
    if(pointInPolygon({x:cx,y:cy}, pts)) return true;
    const r2=r*r;
    for(let i=0,j=pts.length-1;i<pts.length;j=i++){
      const vx=pts[i].x-cx, vy=pts[i].y-cy;
      if(vx*vx+vy*vy <= r2) return true;
      const ax=pts[j].x, ay=pts[j].y, bx=pts[i].x, by=pts[i].y;
      const abx=bx-ax, aby=by-ay;
      const len2=abx*abx+aby*aby;
      let t = len2 ? ((cx-ax)*abx + (cy-ay)*aby) / len2 : 0;
      if(t<0) t=0; else if(t>1) t=1;
      const px=ax+t*abx-cx, py=ay+t*aby-cy;
      if(px*px+py*py <= r2) return true;
    }
    return false;
  }

  function pointFromEvent(ev){ return clientToWorld(ev.clientX, ev.clientY, currentCamera()); }
  function isEmptyCanvasTarget(el: Element | null){
    // Pointer capture retargets pointerup to #canvasWrap even over toolbars or
    // outside the canvas, so use the actual element under the pointer.
    return Boolean(el && canvasWrap.contains(el) && !isCanvasOverlayControl(el) && !el.closest('.node,.edge'));
  }
  // What the last press landed on, so a dblclick that pointer capture retargeted
  // to the canvas can still be attributed. Cleared on release so a stale value
  // cannot make an unrelated double click edit something.
  let lastPressed: {kind: 'node' | 'edge'; id: string} | null = null;
  function notePress(kind: 'node' | 'edge', id: string){ lastPressed = {kind, id}; }
  // Resolve which element a dblclick means. Prefer the event target (works when
  // capture is not involved); otherwise look up what is actually under the
  // pointer, then fall back to the element the press began on.
  //
  // Editor chrome (the gizmo's hit shapes, selection accents) sits above the
  // document and swallows presses: the gizmo owns the press for a selected node
  // and stops propagation, so no node press is ever recorded. Resolving from the
  // topmost element alone would therefore find chrome and give up. Walk the hit
  // stack instead and take the first document element in it, so a double click
  // on a selected node reaches the node whether or not a handle covers it.
  function documentHitAt(x: number, y: number){
    const stack = typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(x, y)
      : [typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null];
    for(const el of stack){
      const hit = (el as Element | null)?.closest?.('.node, .edge') as HTMLElement | null;
      if(hit?.dataset?.id) return {kind: hit.classList.contains('node') ? 'node' as const : 'edge' as const, id: hit.dataset.id};
    }
    return null;
  }
  function doubleClickTarget(ev){
    const direct = (ev.target as Element | null)?.closest?.('.node, .edge') as HTMLElement | null;
    if(direct?.dataset?.id) return {kind: direct.classList.contains('node') ? 'node' as const : 'edge' as const, id: direct.dataset.id};
    const domHit = documentHitAt(ev.clientX, ev.clientY);
    if(domHit) return domHit;
    if (typeof isWebglBackendActive === 'function' && isWebglBackendActive()) {
      const p = clientToWorld(ev.clientX, ev.clientY, currentCamera());
      const gh = graphWebglHitTest(p);
      if (gh) return { kind: gh.type, id: gh.id };
    }
    return lastPressed;
  }
  function editQuickByHit(hit: {kind: 'node' | 'edge'; id: string}){
    // Only in the tools where a double click is unambiguous. In the drag-select
    // tools a double click is two sweeps, and in edge/node modes it is drawing.
    if(state.mode !== 'select' || state.selectTool !== 'single') return;
    if(hit.kind === 'node') editNodeQuick(hit.id);
    else editEdgeQuick(hit.id);
  }
  function onNodePointerDown(ev, id){
    notePress('node', id);
    ev.preventDefault(); ev.stopPropagation(); try{ canvasWrap.setPointerCapture(ev.pointerId); }catch{}
    registerPointer(ev);
    if(ev.button === 1 || ev.button === 2){
      pendingEdgeFrom = null;
      startPan(ev);
      return;
    }
    if(ev.button !== 0) return;
    if(maybeStartPinch()) return;
    if(state.mode === 'move'){
      pendingEdgeFrom = null;
      startPan(ev);
      return;
    }
    if(polygonToolActive()){
      pendingEdgeFrom = null;
      handlePolygonPointerDown(ev);
      return;
    }
    if(selectionToolNeedsDrag()){
      pendingEdgeFrom = null;
      beginSelectionDraft(ev);
      return;
    }
    const p = pointFromEvent(ev);
    if(state.mode === 'edge'){
      if(pendingEdgeFrom && pendingEdgeFrom !== id){
        const from = pendingEdgeFrom; pendingEdgeFrom = null; addEdge(from, id); return;
      }
      pendingEdgeFrom = null;
      // Same release-free press as a node drag: the panel may follow a frame
      // later, the drag line must start under the pointer now.
      setSelection([id], [], {type:'node', id}, false, true);
      edgeDraft = { pointerId:ev.pointerId, from:id, x:p.x, y:p.y, startClientX:ev.clientX, startClientY:ev.clientY, moved:false };
      gestureActive = true;
      updateDragLine(p, ev.clientX, ev.clientY); setStatusOnly(); return;
    }
    if(state.mode !== 'select' && state.mode !== 'node'){
      selectItem('node', id);
      return;
    }
    const combine = effectiveSelectCombine(ev);
    const wasSelected = isNodeSelected(id);

    if(combine === 'subtract'){
      setSelection([id], [], null, 'subtract');
      return;
    }

    const n = nodeById(id);

    // In centre-hit mode, a node is only selected when the click lands near
    // its centre, not anywhere on its body. Otherwise treat as a background
    // click (deselect, no drag).
    if(n && state.settings.hitTestMode === 'center'){
      // At extreme zoom-outs the visible/hit dot is much larger in WORLD units
      // than the original node body. Use the same effective radius, or a click
      // on that dot is routed to background by the old world-sized centre test.
      const centerR = nodeCentreHitRadius(n);
      if(Math.hypot(p.x - n.x, p.y - n.y) > centerR){ deselect(); return; }
    }
    // === ROBUST GROUP DRAG FIX ===
    // When the clicked node is already in the current multi-selection,
    // do NOT call setSelection (which would collapse it in Override mode).
    // Instead, keep the existing selection and start dragging the whole group.
    // Either way the panel is rebuilt on the next frame (deferSidebar): the
    // press is the frame that decides how quickly the node starts following the
    // pointer, and the selection panel is not part of the gesture.
    if (!wasSelected) {
      setSelection([id], [], {type:'node', id}, combine, true);
    } else {
      // Already selected → preserve the group. Only update primary if needed.
      if (!state.selected || state.selected.id !== id) {
        state.selected = {type:'node', id};
        syncSelectionDom();
        scheduleSidebarRender();
      }
    }

    // Build the list of nodes that will actually be dragged
    const selectedIds = selectedNodeIds();
    let dragNodes = [...selectedIds].map(nodeById).filter(Boolean);
    if (!dragNodes.length) {
      dragNodes = [n];
    }

    const dragStarts = new Map(dragNodes.map(node => [node.id, {x:node.x, y:node.y}]));
    const dragIdSet = new Set(dragNodes.map(node => node.id));
    const affectedEdges = state.edges.filter(e => dragIdSet.has(e.from) || dragIdSet.has(e.to));
    drag = { nodeId:id, node:n, nodes:dragNodes, starts:dragStarts, ignoreIds:dragIdSet, startX:n.x, startY:n.y, offsetX:p.x-n.x, offsetY:p.y-n.y, moved:false, affectedEdges, liveEdges: affectedEdges.length <= DRAG_LIVE_EDGE_LIMIT, fastFrame:false, fastNodeId:null, vc:null };
    gestureActive = true;
    for(const dn of dragNodes){ const el = nodeEl(dn.id); if(el) toggleClass(el, 'dragging', true); }
    $('#canvasWrap').classList.add('fast-interaction');
    setStatusOnly();
  }
  function pointToSegDist(px,py,ax,ay,bx,by){
    const dx=bx-ax, dy=by-ay;
    const len2=dx*dx+dy*dy;
    if(len2===0) return Math.hypot(px-ax,py-ay);
    let t=((px-ax)*dx + (py-ay)*dy)/len2;
    t=Math.max(0,Math.min(1,t));
    return Math.hypot(px-(ax+t*dx), py-(ay+t*dy));
  }

  const _hitDefBox: { width: any; height: any; shape: any } = { width: undefined, height: undefined, shape: undefined };
  const _hitBox: { width: any; height: any; shape: any } = { width: undefined, height: undefined, shape: undefined };
  function graphWebglHitTest(p, nodeOnly = false): { type: 'node' | 'edge'; id: string } | null {
    if(!p) return null;
    // Hoist viewport/camera/default-style lookups out of the per-node and
    // per-edge loops (nodeHitGeometry() otherwise re-measures getBoundingClientRect
    // and nodeVisualC() allocates a fresh visual object on every element when
    // passVisuals is inactive).
    const rect = canvasViewportRect(pointerRect);
    const cam = currentCamera();
    const hasRect = !!(rect.width && rect.height);
    const ppu = hasRect ? Math.min(rect.width / cam.w, rect.height / cam.h) : 1;
    let pScale = ppu;
    if (typeof updateCameraViewportAspect === 'function' && typeof boundedCamera === 'function') {
      updateCameraViewportAspect(rect);
      const bc = boundedCamera(cam);
      const p0 = hasRect ? Math.min(rect.width / bc.w, rect.height / bc.h) : 0;
      pScale = p0 > 0 ? p0 : 0.001;
    } else {
      pScale = hasRect && ppu > 0 ? ppu : 0.001;
    }
    const coordLim = typeof renderCoordLimit === 'function' ? renderCoordLimit() : 1e7;
    const dotRadius = Math.min(coordLim / 2, 7 / pScale);
    const dotRadiusSq = dotRadius * dotRadius;
    const nodeTypeStyles = state.settings && state.settings.nodeTypeStyles;
    const defBox = typeof nodeVisualBoxDefaults === 'function'
      ? nodeVisualBoxDefaults(state.settings, _hitDefBox)
      : (() => {
          const d = (state.settings && state.settings.nodeDefaults) || ({} as any);
          _hitDefBox.width = d.width; _hitDefBox.height = d.height; _hitDefBox.shape = d.shape;
          return _hitDefBox;
        })();
    defBox.width = defBox.width != null ? Number(defBox.width) : 100;
    defBox.height = defBox.height != null ? Number(defBox.height) : 60;
    defBox.shape = String(defBox.shape || 'rect');
    const px = p.x, py = p.y;
    const nodes = state.nodes;
    // Nodes on top (rendered last -> check from end)
    for(let i = nodes.length - 1; i >= 0; i--){
      const n = nodes[i];
      if(!n || (n as any).hidden) continue;
      let ts: any = null;
      if (n.type && (n.width == null || n.height == null || !n.shape) && typeof getTypeStyle === 'function') {
        ts = getTypeStyle(nodeTypeStyles, n.type) || null;
      }
      const box = typeof applyNodeBoxFromStyles === 'function'
        ? applyNodeBoxFromStyles(n, ts, defBox, null, _hitBox)
        : ((_hitBox.width = n.width != null ? n.width : defBox.width, _hitBox.height = n.height != null ? n.height : defBox.height, _hitBox.shape = n.shape || defBox.shape, _hitBox));
      const w = box.width;
      const h = box.height;
      const hw = w > 2 ? w * 0.5 : 1;
      const hh = h > 2 ? h * 0.5 : 1;
      const dx = px - n.x, dy = py - n.y;
      if ((hw > hh ? hw : hh) * pScale < 3) {
        if (dx >= -dotRadius && dx <= dotRadius && dy >= -dotRadius && dy <= dotRadius && (dx*dx + dy*dy <= dotRadiusSq)) {
          return { type:'node' as const, id:String(n.id) };
        }
        continue;
      }
      if (dx < -hw || dx > hw || dy < -hh || dy > hh) continue;
      const shape = String(box.shape || 'rect');
      let inside = true;
      if (shape === 'circle' || shape === 'ellipse' || shape === 'database' || shape === 'cylinder') {
        inside = ((dx*dx)/(hw*hw) + (dy*dy)/(hh*hh)) <= 1;
      } else if (shape === 'diamond') {
        inside = (Math.abs(dx)/hw + Math.abs(dy)/hh) <= 1;
      }
      if (inside) return { type:'node' as const, id:String(n.id) };
    }
    if (nodeOnly) return null;
    // Edges (hit-test by distance to rendered path)
    const edges = state.edges;
    if (!edges.length || typeof edgePath !== 'function') return null;
    if (typeof buildEdgeOffsetCache === 'function') buildEdgeOffsetCache();
    const hasParallel = typeof edgeOffsetHasParallel !== 'undefined' ? edgeOffsetHasParallel : true;
    const maxLaneOffset = hasParallel ? (typeof edgeOffsetMaxAbs === 'number' ? edgeOffsetMaxAbs : Infinity) : 0;
    const thresholdWorld = Math.max(6, 10 / Math.max(0.001, ppu));
    const rs = (typeof renderScale === 'number' && renderScale) ? renderScale : 1;
    const ox = typeof renderOriginX === 'number' ? renderOriginX : 0;
    const oy = typeof renderOriginY === 'number' ? renderOriginY : 0;
    const prx = (typeof renderX === 'function') ? renderX(px) : (px - ox) * rs;
    const pry = (typeof renderY === 'function') ? renderY(py) : (py - oy) * rs;
    const rThreshold = thresholdWorld * rs;
    let baseMaxSize = Math.max(50, defBox.width, defBox.height);
    if (nodeTypeStyles) {
      for (const k in nodeTypeStyles) {
        const ts = nodeTypeStyles[k];
        if (!ts) continue;
        if (ts.width != null && ts.width > baseMaxSize) baseMaxSize = Number(ts.width) || baseMaxSize;
        if (ts.height != null && ts.height > baseMaxSize) baseMaxSize = Number(ts.height) || baseMaxSize;
      }
    }
    const arrowPad = (typeof ARROW_SIZE_MAX === 'number' ? ARROW_SIZE_MAX : 40) + 8;
    const vc = typeof newVisualCache === 'function' ? newVisualCache() : null;
    const nodeMap = (typeof indexFor === 'function' && typeof nodeIndex !== 'undefined') ? indexFor(nodeIndex, nodes) : null;
    for(let i = edges.length - 1; i >= 0; i--){
      const e = edges[i];
      if(!e || (e as any).hidden) continue;
      const a = nodeMap ? nodeMap.get(e.from) : nodeById(e.from);
      const b = nodeMap ? nodeMap.get(e.to) : nodeById(e.to);
      if(!a || !b) continue;
      // Reject distant ordinary edges before tessellating. A self-loop needs
      // its own bound: its fixed world-space bulge can exceed this estimate on
      // tiny nodes. Parallel-edge lanes also add to the curve's reach.
      if (a.id !== b.id) {
        let rax = (Number.isFinite(a.x) ? a.x : 0) - ox;
        let ray = (Number.isFinite(a.y) ? a.y : 0) - oy;
        let rbx = (Number.isFinite(b.x) ? b.x : 0) - ox;
        let rby = (Number.isFinite(b.y) ? b.y : 0) - oy;
        if (rax > coordLim) rax = coordLim; else if (rax < -coordLim) rax = -coordLim;
        if (ray > coordLim) ray = coordLim; else if (ray < -coordLim) ray = -coordLim;
        if (rbx > coordLim) rbx = coordLim; else if (rbx < -coordLim) rbx = -coordLim;
        if (rby > coordLim) rby = coordLim; else if (rby < -coordLim) rby = -coordLim;
        const ax = rax * rs, ay = ray * rs, bx = rbx * rs, by = rby * rs;
        const aw = a.width != null ? Number(a.width) : 0;
        const ah = a.height != null ? Number(a.height) : 0;
        const bw = b.width != null ? Number(b.width) : 0;
        const bh = b.height != null ? Number(b.height) : 0;
        let maxSize = baseMaxSize;
        if (aw > maxSize) maxSize = aw;
        if (ah > maxSize) maxSize = ah;
        if (bw > maxSize) maxSize = bw;
        if (bh > maxSize) maxSize = bh;
        const sizeMargin = rThreshold + (maxSize * 0.75 + arrowPad) * rs;
        const coarseMargin = sizeMargin + maxLaneOffset * rs;
        const minX = ax < bx ? ax : bx, maxX = ax > bx ? ax : bx;
        if (prx < minX - coarseMargin || prx > maxX + coarseMargin) continue;
        const minY = ay < by ? ay : by, maxY = ay > by ? ay : by;
        if (pry < minY - coarseMargin || pry > maxY + coarseMargin) continue;
        const laneReach = hasParallel && typeof edgeSiblingOffset === 'function' ? Math.abs(edgeSiblingOffset(e)) * rs : 0;
        const margin = sizeMargin + laneReach;
        if (prx < minX - margin || prx > maxX + margin || pry < minY - margin || pry > maxY + margin) continue;
        if (pointToSegDist(prx, pry, ax, ay, bx, by) > margin) continue;
      }
      const d = edgePath(a, b, e, vc, true);
      if (!d) continue;
      let hit = false;
      if (d.kind === 'quad' && d.cx != null) {
        let prev = {x:d.sx, y:d.sy};
        for(let t=1;t<=14;t++){
          const tt=t/14, mt=1-tt;
          const x = mt*mt*d.sx + 2*mt*tt*d.cx + tt*tt*d.ex;
          const y = mt*mt*d.sy + 2*mt*tt*d.cy + tt*tt*d.ey;
          if (pointToSegDist(prx,pry,prev.x,prev.y,x,y) <= rThreshold) { hit = true; break; }
          prev = {x,y};
        }
      } else if (d.kind === 'cubic' && d.c1x != null) {
        let prev = {x:d.sx, y:d.sy};
        for(let t=1;t<=18;t++){
          const tt=t/18, mt=1-tt;
          const x = mt*mt*mt*d.sx + 3*mt*mt*tt*d.c1x + 3*mt*tt*tt*d.c2x + tt*tt*tt*d.ex;
          const y = mt*mt*mt*d.sy + 3*mt*mt*tt*d.c1y + 3*mt*tt*tt*d.c2y + tt*tt*tt*d.ey;
          if (pointToSegDist(prx,pry,prev.x,prev.y,x,y) <= rThreshold) { hit = true; break; }
          prev = {x,y};
        }
      } else {
        hit = pointToSegDist(prx,pry,d.sx,d.sy,d.ex,d.ey) <= rThreshold;
      }
      if (hit) return { type:'edge' as const, id:String(e.id) };
    }
    return null;
  }

  function handleWebglEdgePointerDown(ev, edgeId){
    const e = edgeById(edgeId);
    if(!e) return;
    ev.stopPropagation();
    flushZoomPreview();
    notePress('edge', edgeId);
    if(ev.button === 1 || ev.button === 2){ registerPointer(ev); pendingEdgeFrom = null; startPan(ev); return; }
    if(ev.button !== 0) return;
    if(polygonToolActive()){ registerPointer(ev); handlePolygonPointerDown(ev); return; }
    if(state.mode === 'move'){ centerOnFurthestNodeOfEdge(e); return; }
    if(state.settings.hitTestMode === 'center'){
      const pa = nodeById(e.from), pb = nodeById(e.to);
      if(pa && pb){
        const p = clientToWorld(ev.clientX, ev.clientY, currentCamera());
        const mx=(pa.x+pb.x)/2, my=(pa.y+pb.y)/2;
        const len = Math.hypot(pb.x-pa.x, pb.y-pa.y) || 1;
        if(Math.hypot(p.x-mx, p.y-my) > Math.max(10, len*0.18)){ deselect(); return; }
      }
    }
    const combine = effectiveSelectCombine(ev);
    setSelection([], [edgeId], {type:'edge', id:edgeId}, combine);
  }

  // Attach canvas pointer/wheel listeners to the stable, viewport-sized
  // #canvasWrap rather than the <svg> it contains, so input over every pixel of
  // the canvas viewport is always received.
  canvasWrap.addEventListener('pointerdown', ev => {
    // A press on the canvas itself (empty space) means the double click was not
    // about any element; drop the previous attribution so a stale one cannot
    // make it edit something.
    lastPressed = null;
    if(isCanvasOverlayControl(ev.target)) return;
    svg.focus();
    registerPointer(ev);
    if(maybeStartPinch()) return;
    if(ev.button === 1 || ev.button === 2 || spaceDown || state.mode === 'move'){
      pendingEdgeFrom = null;
      startPan(ev);
      return;
    }
    if(ev.button !== 0) return;
    if(ev.target.closest && ev.target.closest('.node,.edge')) return;
    // WebGL mode: no SVG node/edge DOM, so hit-test graph geometry here.
    if (typeof isWebglBackendActive === 'function' && isWebglBackendActive()) {
      // Don't hijack gizmo interactions (gizmo is SVG overlay).
      const inGizmo = ev.target && ev.target.closest && ev.target.closest('#gizmoLayer, .gizmo, [data-gizmo]');
      if (inGizmo) return;
      const hit = graphWebglHitTest(pointFromEvent(ev));
      if (hit && hit.type === 'node') { onNodePointerDown(ev, hit.id); return; }
      if (hit && hit.type === 'edge') { handleWebglEdgePointerDown(ev, hit.id); return; }
      // no graph hit -> continue to empty-space handling below
    }
    if(polygonToolActive()){
      pendingEdgeFrom = null;
      handlePolygonPointerDown(ev);
      return;
    }
    if(selectionToolNeedsDrag()){
      pendingEdgeFrom = null;
      beginSelectionDraft(ev);
      return;
    }
    if(state.mode === 'edge' && pendingEdgeFrom){
      const from = pendingEdgeFrom;
      pendingEdgeFrom = null;
      const p = pointFromEvent(ev);
      pendingNodeTap = { mode:'edge', from, pointerId:ev.pointerId, startClientX:ev.clientX, startClientY:ev.clientY, x:p.x, y:p.y, moved:false };
      try{ canvasWrap.setPointerCapture(ev.pointerId); }catch{}
      return;
    }
    if(state.mode === 'node'){
      pendingEdgeFrom = null;
      const p = pointFromEvent(ev);
      if(ev.pointerType === 'touch'){
        pendingNodeTap = { mode:'node', pointerId:ev.pointerId, startClientX:ev.clientX, startClientY:ev.clientY, x:p.x, y:p.y, moved:false };
      } else addNode(p.x, p.y);
      return;
    }
    if(state.mode === 'select' && !gestureActive){
      if(state.selectTool === 'single'){
        // Defer deselection: arm a sweep so releasing over a node/edge selects
        // it. A plain click on empty still deselects on release.
        singleSweep = { pointerId:ev.pointerId, startClientX:ev.clientX, startClientY:ev.clientY, moved:false };
        gestureActive = true;
        try{ canvasWrap.setPointerCapture(ev.pointerId); }catch{}
      } else {
        deselect();
      }
    }
  });
  canvasWrap.addEventListener('dblclick', ev => {
    if(isCanvasOverlayControl(ev.target)) return;
    if(polygonToolActive() && selectDraft?.tool === 'polygon'){
      ev.preventDefault();
      finishPolygonSelection(false);
      return;
    }
    // Quick edit, resolved here rather than on the node/edge element itself.
    //
    // A node press calls setPointerCapture on the canvas so a drag keeps tracking
    // outside the element. While the canvas holds capture, the browser retargets
    // the events of that pointer to the capturing element — so the second click
    // of a double click lands on #canvasWrap, and a dblclick listener on the node
    // group never fires at all. Naming the element on press and resolving the hit
    // here works with capture instead of against it.
    const hit = doubleClickTarget(ev);
    if(hit) editQuickByHit(hit);
    // Node creation is intentionally handled only by Node-mode pointerdown/tap.
    // This avoids accidental nodes from double-clicks in selection tools or edge mode.
  });
  // Cursor affordance for the WebGL backend. Node/edge DOM supplies the SVG
  // backend's `grab`/`pointer` cursors, but WebGL paints into a canvas and the
  // hit layer is one transparent <svg>, so hovering a node used to look exactly
  // like hovering empty canvas. The classes are toggled only when the hit
  // identity changes, so a plain hover costs one hit test per moved cell.
  // Coalesced to one hit test per animation frame: pointermove can fire much
  // faster than frames, and each hit test walks the graph geometry.
  let webglHoverKey = '';
  let webglHoverPoint = null;
  let webglHoverFrame = 0;
  function updateWebglHoverCursor(ev){
    if(typeof isWebglBackendActive !== 'function' || !isWebglBackendActive()) return;
    if(drag || gizmoDrag || pan || pinch || edgeDraft || selectDraft) return;
    webglHoverPoint = pointFromEvent(ev);
    if(webglHoverFrame) return;
    webglHoverFrame = requestAnimationFrame(() => {
      webglHoverFrame = 0;
      const p = webglHoverPoint;
      if(!p) return;
      // A gesture may have started since the move was queued.
      if(drag || gizmoDrag || pan || pinch || edgeDraft || selectDraft) return;
      const hit = graphWebglHitTest(p);
      const key = hit ? `${hit.type}:${hit.id}` : '';
      if(key === webglHoverKey) return;
      webglHoverKey = key;
      toggleClass(canvasWrap, 'webgl-hover-node', !!hit && hit.type === 'node');
      toggleClass(canvasWrap, 'webgl-hover-edge', !!hit && hit.type === 'edge');
    });
  }
  canvasWrap.addEventListener('pointermove', ev => {
    updatePointer(ev);
    updateWebglHoverCursor(ev);
    if(!pinch && !pan && !selectDraft && !pendingNodeTap && !singleSweep && !edgeDraft && !gizmoDrag && !drag) return;
    // A pending wheel-zoom distorts clientToWorld (the device camera is the
    // preview, not state.viewBox). Commit it before active gesture math.
    if(zoomPreview) flushZoomPreview();
    if(pinch){ updatePinch(); return; }
    if(pan){
      // Pan only moves the logical camera: the single matrix on #cameraLayer
      // (an SVG group) is re-applied, with no second surface to hand off.
      const rect = canvasViewportRect(pan.rect);
      const start = pan.startViewBox;
      const scale = Math.min(rect.width / start.w, rect.height / start.h);
      const dx = (ev.clientX - pan.startClientX) / scale;
      const dy = (ev.clientY - pan.startClientY) / scale;
      pan.previewViewBox = boundedCamera({...start, x:start.x - dx, y:start.y - dy});
      if(!pan.frame){
        pan.frame = true;
        requestAnimationFrame(() => {
          if(pan){
            pan.frame = false;
            applyPreviewCamera(pan.previewViewBox, pan.rect);
          }
        });
      }
      return;
    }
    const p = pointFromEvent(ev);
    if(selectDraft?.tool === 'polygon'){ updatePolygonPreview(ev); return; }
    if(selectDraft && ev.pointerId === selectDraft.pointerId){ scheduleSelectionDraftUpdate(p); return; }
    if(pendingNodeTap && ev.pointerId === pendingNodeTap.pointerId){
      if(Math.hypot(ev.clientX - pendingNodeTap.startClientX, ev.clientY - pendingNodeTap.startClientY) > 10) pendingNodeTap.moved = true;
      pendingNodeTap.x = p.x; pendingNodeTap.y = p.y;
    }
    if(singleSweep && ev.pointerId === singleSweep.pointerId){
      if(Math.hypot(ev.clientX - singleSweep.startClientX, ev.clientY - singleSweep.startClientY) > 4) singleSweep.moved = true;
    }
    if(edgeDraft){
      edgeDraft.x = p.x; edgeDraft.y = p.y;
      if(Math.hypot(ev.clientX - edgeDraft.startClientX, ev.clientY - edgeDraft.startClientY) > 8) edgeDraft.moved = true;
      updateDragLine(p, ev.clientX, ev.clientY); return;
    }
    if(gizmoDrag && ev.pointerId === gizmoDrag.pointerId){ updateGizmoDrag(p, ev); return; }
    if(drag){
      const n = drag.node; if(!n) return;
      let x = p.x - drag.offsetX, y = p.y - drag.offsetY;
      ({x, y} = snapPointToEnabled(x, y, drag.ignoreIds || n.id));
      const dx = x - drag.startX, dy = y - drag.startY;
      if(Math.abs(dx) > .5 || Math.abs(dy) > .5) drag.moved = true;
      for(const dn of (drag.nodes || [n])){
        const st = drag.starts?.get(dn.id) || {x:dn.x, y:dn.y};
        dn.x = st.x + dx; dn.y = st.y + dy;
      }
      scheduleFastNodeMove(n.id); return;
    }
  });
  canvasWrap.addEventListener('pointerup', ev => finishPointer(ev));
  canvasWrap.addEventListener('pointercancel', ev => finishPointer(ev, true));
  function finishPointer(ev, cancel=false){
    // Ignore bubbling pointerup/pointercancel from floating HUD, mode, or zoom
    // buttons (and pointers that never started a canvas gesture) so physical
    // clicks on #btnZoomIn/#btnZoomOut do not flush the pending zoom on every
    // button release.
    if(!hasActiveCanvasGesture() && !activePointers.has(ev.pointerId)) return;
    if(zoomPreview) flushZoomPreview(); // hit-testing must see committed geometry
    if(singleSweep && ev.pointerId === singleSweep.pointerId){
      singleSweep = null;
      gestureActive = false;
      try{ if(canvasWrap.hasPointerCapture?.(ev.pointerId)) canvasWrap.releasePointerCapture(ev.pointerId); }catch{}
      if(!cancel){
        const el = typeof document.elementFromPoint === 'function'
          ? document.elementFromPoint(ev.clientX, ev.clientY)
          : null;
        let nodeId: string | null = (el?.closest?.('.node') as HTMLElement | null)?.dataset?.id || null;
        let edgeId: string | null = null;
        if (!nodeId) edgeId = (el?.closest?.('.edge') as HTMLElement | null)?.dataset?.id || null;
        if (!nodeId && !edgeId && typeof isWebglBackendActive === 'function' && isWebglBackendActive() && typeof graphWebglHitTest === 'function') {
          const hit = graphWebglHitTest(pointFromEvent(ev));
          if (hit && hit.type === 'node') nodeId = String(hit.id);
          else if (hit && hit.type === 'edge') edgeId = String(hit.id);
        }
        if(nodeId){
          const combine = effectiveSelectCombine(ev);
          setSelection([nodeId], [], {type:'node', id:nodeId}, combine);
        } else if(edgeId){
          const combine = effectiveSelectCombine(ev);
          setSelection([], [edgeId], {type:'edge', id:edgeId}, combine);
        } else {
          deselect();
        }
      }
      unregisterPointer(ev);
      return;
    }
    if(pinch){
      unregisterPointer(ev);
      if(touchPointers().length < 2) endPinch();
      return;
    }
    if(selectDraft && ev.pointerId === selectDraft.pointerId){
      finishSelectionDraft(cancel);
      unregisterPointer(ev);
      return;
    }
    if(pendingNodeTap && ev.pointerId === pendingNodeTap.pointerId){
      const tap = pendingNodeTap;
      pendingNodeTap = null;
      if(!cancel && !tap.moved && tap.mode === state.mode){
        if(tap.mode === 'node') addNode(tap.x, tap.y);
        else if(tap.mode === 'edge'){
          const elAtPoint = document.elementFromPoint(ev.clientX, ev.clientY);
          let targetNodeId: string | null = null;
          if (typeof isWebglBackendActive === 'function' && isWebglBackendActive() && typeof graphWebglHitTest === 'function') {
            const hit = graphWebglHitTest(pointFromEvent(ev), true);
            if (hit && hit.type === 'node') targetNodeId = String(hit.id);
          } else {
            targetNodeId = ((elAtPoint as Element | null)?.closest?.('.node') as HTMLElement | null)?.dataset?.id || null;
          }
          if (targetNodeId && targetNodeId !== tap.from) {
            addEdge(tap.from, targetNodeId);
          } else if (!targetNodeId && isEmptyCanvasTarget(elAtPoint)) {
            const p = pointFromEvent(ev);
            addConnectedNode(tap.from, p.x, p.y);
          }
        }
      }
      unregisterPointer(ev);
      return;
    }
    if(edgeDraft && ev.pointerId === edgeDraft.pointerId){
      const elAtPoint = cancel ? null : document.elementFromPoint(ev.clientX, ev.clientY);
      let to: string | null | undefined = null;
      if(!cancel){
        if (typeof isWebglBackendActive === 'function' && isWebglBackendActive()) {
          const hit = (typeof graphWebglHitTest === 'function') ? graphWebglHitTest(pointFromEvent(ev), true) : null;
          if (hit && hit.type === 'node') to = String(hit.id);
        } else {
          const target = elAtPoint?.closest?.('.node') as HTMLElement | null;
          to = target?.dataset.id || null;
        }
      }
      const from = edgeDraft.from;
      const wasTap = !edgeDraft.moved && Math.hypot(ev.clientX - edgeDraft.startClientX, ev.clientY - edgeDraft.startClientY) <= 8;
      edgeDraft = null; dragLine.style.display = 'none'; dragLine.setAttribute('d','');
      if(!cancel && state.mode === 'edge' && to && (!wasTap || to !== from)) addEdge(from,to);
      else if(!cancel && state.mode === 'edge' && !wasTap && isEmptyCanvasTarget(elAtPoint)){
        const p = pointFromEvent(ev);
        addConnectedNode(from, p.x, p.y);
      } else if(!cancel && state.mode === 'edge' && wasTap && to === from && ev.pointerType === 'touch'){
        pendingEdgeFrom = from;
        state.selected = {type:'node', id:from};
        setStatusOnly();
        toast(I18N.t('source_tap_target'));
        queueRender(false);
      } else queueRender(false);
      if(typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender();
    }
    if(gizmoDrag && ev.pointerId === gizmoDrag.pointerId){
      endGizmoDrag(!cancel);
      unregisterPointer(ev);
      return;
    }
    if(drag){
      if(drag.fastNodeId) moveDragFast();
      const moved = drag.moved, edgesWereLive = drag.liveEdges !== false, frozenEdges = drag.affectedEdges;
      const dragNodes = drag.nodes || (drag.node ? [drag.node] : []);
      drag = null;
      // Robust cleanup: always remove dragging class and reset state
      try {
        for(const dn of dragNodes){
          const el = nodeEl(dn.id);
          if(el) toggleClass(el, 'dragging', false);
        }
      } catch(e){}
      $('#canvasWrap').classList.remove('fast-interaction');
      // A click that never moved left the canvas untouched (selection is synced
      // directly), and a live-edge drag already patched every transform and path
      // frame-by-frame. A frozen-edge drag (very high degree) patched nothing,
      // so exactly those edges are refreshed here — a full re-render pass would
      // restyle and repaint the entire scene for a handful of changed lines.
      if(moved && !edgesWereLive) scheduleFrozenEdgeRefresh(frozenEdges);
      // The snapshot for undo is deferred to idle time: it serialises the whole
      // document, and the release frame must belong to the gesture.
      if(moved) pushHistorySoon('move node');
      if(moved && typeof isWebglBackendActive === 'function' && isWebglBackendActive()) { try { graphGlRender(); } catch {} }
    }
    if(pan){
      const completedPan = pan;
      state.viewBox = {...completedPan.previewViewBox};
      pan = null;
      applyCamera();
      $('#canvasWrap').classList.remove('panning'); $('#canvasWrap').classList.remove('fast-interaction'); saveSoon(); setStatusOnly();
    }
    gestureActive = false;
    unregisterPointer(ev);
  }
  
  // Selection drafts and the edge-drag line are pointer-driven, not painted by
  // renderCanvas(). Rebase their cached SVG coordinates when a camera move
  // crosses the floating-origin boundary.
  function rebaseInteractionOverlays(){
    renderSelectionDraft();
    if(edgeDraft){
      const from = nodeById(edgeDraft.from);
      if(from) dragLine.setAttribute('d',
        `M ${renderX(from.x)} ${renderY(from.y)} L ${renderX(edgeDraft.x)} ${renderY(edgeDraft.y)}`);
    }
  }
  function updateDragLine(p, clientX, clientY){
    const from = nodeById(edgeDraft.from); if(!from) return;
    dragLine.setAttribute('d', `M ${renderX(from.x)} ${renderY(from.y)} L ${renderX(p.x)} ${renderY(p.y)}`); dragLine.style.display = 'block';

    // Detect if pointer is over a node and adjust line appearance
    let targetNodeId: string | null = null;
    if (typeof isWebglBackendActive === 'function' && isWebglBackendActive()) {
      const hit = (typeof graphWebglHitTest === 'function') ? graphWebglHitTest(p, true) : null;
      if (hit && hit.type === 'node' && hit.id !== String(edgeDraft.from)) targetNodeId = String(hit.id);
    } else {
      const target = document.elementFromPoint(clientX, clientY)?.closest?.('.node') as HTMLElement | null;
      if(target && target.dataset.id) targetNodeId = String(target.dataset.id);
    }
    if (edgeDraft) edgeDraft.targetNodeId = targetNodeId;
    if(targetNodeId){
      // Over a node: make line wider and brighter
      dragLine.style.strokeWidth = '4';
      dragLine.style.stroke = 'var(--accent)';
      dragLine.style.opacity = '1';
    } else {
      // Not over a node: revert to normal
      dragLine.style.strokeWidth = '';
      dragLine.style.stroke = '';
      dragLine.style.opacity = '';
    }
    if(typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender();
  }

  function startPan(ev){
    ev.preventDefault();
    gestureActive = true;
    try{ canvasWrap.setPointerCapture(ev.pointerId); }catch{}
    pan = {
      startClientX:ev.clientX,
      startClientY:ev.clientY,
      startViewBox:{...state.viewBox},
      previewViewBox:{...state.viewBox},
      rect:canvasViewportRect(null, true),
      frame:false
    };
    $('#canvasWrap').classList.add('panning');
    $('#canvasWrap').classList.add('fast-interaction');
    setStatusOnly();
  }

  canvasWrap.addEventListener('wheel', ev => {
    if(isCanvasOverlayControl(ev.target)) return;
    ev.preventDefault();
    zoomAt(ev.deltaY < 0 ? 0.88 : 1.14, ev.clientX, ev.clientY);
  }, {passive:false});
  // === Wheel / button zoom ===
  // Wheel events and rapid zoom-button clicks paint the pending camera through
  // applyPreviewCamera(), which is the same single matrix write on #cameraLayer
  // a commit uses — the preview IS the camera, so there is no handoff frame to
  // get wrong. Committing only persists the value and refreshes the sidebar.
  let zoomPreview = null; // {preview, rect, frame, timer}
  // Debounce the commit: a rapid scroll burst should settle (persist the camera,
  // refresh the numeric camera fields) once the wheel goes idle, not per pause.
  const ZOOM_COMMIT_DELAY = 220;
  function zoomAt(factor, clientX, clientY){
    // A wheel arriving mid pan/pinch adopts the in-flight camera so the next
    // preview continues from where the gesture already is.
    if(pan){
      state.viewBox = {...pan.previewViewBox};
      pan = null;
      $('#canvasWrap').classList.remove('panning');
      gestureActive = false;
    }
    if(pinch){
      state.viewBox = {...pinch.previewViewBox};
      pinch = null;
      $('#canvasWrap').classList.remove('panning');
      gestureActive = false;
    }
    const cur = currentCamera();
    const r = zoomPreview ? zoomPreview.rect : canvasViewportRect(null, true);
    const anchor = clientToWorld(clientX, clientY, cur, r);
    const nw = clamp(cur.w * factor, 120, maxCameraWidth()), nh = clamp(cur.h * factor, 90, maxCameraHeight());
    // Preserve the exact world point under the cursor, including the centered
    // letterbox offsets introduced by SVG's xMidYMid meet aspect-ratio mode.
    const nextPixels = Math.min(r.width / nw, r.height / nh);
    const nextOffsetX = (r.width - nw * nextPixels) / 2;
    const nextOffsetY = (r.height - nh * nextPixels) / 2;
    const preview = boundedCamera({
      x:anchor.x - (clientX - r.left - nextOffsetX) / nextPixels,
      y:anchor.y - (clientY - r.top - nextOffsetY) / nextPixels,
      w:nw,
      h:nh
    });
    if(!zoomPreview){ zoomPreview = { preview, rect: r, frame: false, timer: null }; $('#canvasWrap').classList.add('fast-interaction'); }
    else zoomPreview.preview = preview;
    if(!zoomPreview.frame){
      zoomPreview.frame = true;
      requestAnimationFrame(() => {
        if(!zoomPreview) return;
        zoomPreview.frame = false;
        applyPreviewCamera(zoomPreview.preview, zoomPreview.rect);
      });
    }
    clearTimeout(zoomPreview.timer);
    zoomPreview.timer = setTimeout(commitZoomPreview, ZOOM_COMMIT_DELAY);
  }
  function cancelZoomPreview(){
    if(!zoomPreview) return;
    clearTimeout(zoomPreview.timer);
    zoomPreview = null;
    $('#canvasWrap').classList.remove('fast-interaction');
  }
  function commitZoomPreview(){
    if(!zoomPreview) return;
    const preview = boundedCamera(zoomPreview.preview);
    cancelZoomPreview();
    state.viewBox = {...preview};
    // The preview already drew this camera. Commit state without rebuilding
    // retained WebGL meshes or shape atlases — but this commit IS the end of
    // the zoom burst, so flag it settled: WebGL re-rasterizes its label
    // textures once at the final scale if the resolution drifted during the
    // preview (preview frames only magnify the retained textures).
    applyCamera(true, true);
    saveSoon();
  }
  function flushZoomPreview(){ if(zoomPreview) commitZoomPreview(); }
  // "100%" has to mean the scale the camera fields describe, not "make
  // everything fit". `cameraReadout` prints zoom as 1000/viewBox.w*100 (a
  // 1000-unit-wide camera is 100%), so resetting to 1:1 means a 1000-unit-wide
  // window centred where the camera already is. Keeping the same aspect ratio
  // as the viewport means the visible area keeps its shape; Fit stays on its
  // own button. QVGE does the same with `zoomTo(1.0)`.
  function resetZoom(){
    const cur = currentCamera();
    cancelZoomPreview();
    if(pan){ state.viewBox = {...pan.previewViewBox}; pan = null; $('#canvasWrap').classList.remove('panning'); gestureActive = false; }
    if(pinch){ state.viewBox = {...pinch.previewViewBox}; pinch = null; $('#canvasWrap').classList.remove('panning'); gestureActive = false; }
    const rect = canvasViewportRect(null, true);
    updateCameraViewportAspect(rect);
    const aspect = (rect.width > 0 && rect.height > 0) ? rect.width / rect.height : 1000 / 660;
    const w = 1000, h = w / aspect;
    const cx = cur.x + cur.w / 2, cy = cur.y + cur.h / 2;
    state.viewBox = boundedCamera({ x: cx - w / 2, y: cy - h / 2, w, h });
    applyCamera();
    saveSoon();
  }
  function fitView(){
    cancelZoomPreview();
    if(!state.nodes.length){
      state.viewBox = {x:-500,y:-330,w:1000,h:660};
      applyCamera();
      saveSoon();
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for(const n of state.nodes){
      if(n.x < minX) minX = n.x;
      if(n.x > maxX) maxX = n.x;
      if(n.y < minY) minY = n.y;
      if(n.y > maxY) maxY = n.y;
    }
    // Fit the WHOLE span with at least ~16 screen pixels of padding, so
    // minimum-size node dots at extreme zoom-outs are fully inside the canvas.
    // No camera cap truncates the span: boundedCamera() selects a safe
    // render-space scale that keeps every SVG number below Skia's limit while
    // state.viewBox keeps the exact world viewport.
    const rawW = maxX - minX, rawH = maxY - minY;
    let w = Math.max(260, rawW + 240), h = Math.max(220, rawH + 240);
    const rect = canvasViewportRect(null, true);
    updateCameraViewportAspect(rect);
    const pitch = (rect.width && rect.height) ? Math.min(rect.width / w, rect.height / h) : 0;
    const pad = pitch > 0 ? Math.max(120, 16 / pitch) : 120;
    w = Math.max(260, rawW + 2 * pad);
    h = Math.max(220, rawH + 2 * pad);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    state.viewBox = boundedCamera({ x: cx - w / 2, y: cy - h / 2, w, h });
    applyCamera();
    saveSoon();
  }

  async function editNodeQuick(id){
    const n=nodeById(id); if(!n) return;
    const val = await uiPrompt(I18N.t('node_label_prompt'), I18N.t('node_label_hint'), n.label, 80);
    if(val !== null){ n.label = val.trim().slice(0,80); pushHistory('rename node'); queueRender(true); }
  }
  async function editEdgeQuick(id){
    const e=edgeById(id); if(!e) return;
    const val = await uiPrompt(I18N.t('edge_weight_prompt'), I18N.t('edge_weight_hint'), e.weight ?? '', 50);
    if(val !== null){ const t = val.trim().slice(0,50); if(t === '') delete e.weight; else e.weight = t; pushHistory('edit edge'); queueRender(true); }
  }

  // Standardized precision for all coordinate exports — 4 decimals prevents drift across round-trips
