  // === Selection transform gizmo ================================
  // Translate / rotate / scale / rect handles for the current selection.
  // This module owns gizmo preferences, rendering, gestures and keyboard
  // nudging. Other files keep only the unavoidable integration hooks:
  // render/status/selection notifications, pointermove/pointerup routing,
  // and button/hotkey wiring.
  //
  // Contract: every transform writes ONLY target node x/y. Node width,
  // height, shape, labels, colours and every edge record stay untouched;
  // connected edges follow through the ordinary live-edge drag path.
  //
  // Tool + visibility are editor UI preferences, not document data. They
  // live in localStorage so exports, autosaves and undo/redo snapshots do
  // not carry them, and toggling visibility cannot create a history step.
  const GIZMO_PREF_KEY = 'graph-editor-pro-gizmo';
  const GIZMO_TOOLS: GizmoTool[] = ['move','rotate','scale','rect'];
  let gizmoTool: GizmoTool = 'move';
  let gizmoEnabled = true;
  let gizmoPrefsStored = false;
  let gizmoDrag: any = null;

  function loadGizmoPreferences(){
    try {
      const raw = localStorage.getItem(GIZMO_PREF_KEY);
      if(raw == null) return;
      const saved = JSON.parse(raw);
      if(!isRecord(saved)) return;
      gizmoPrefsStored = true;
      if(GIZMO_TOOLS.includes(saved.tool as GizmoTool)) gizmoTool = saved.tool as GizmoTool;
      gizmoEnabled = saved.enabled !== false;
    } catch { /* storage may be unavailable; defaults remain in force */ }
  }
  loadGizmoPreferences();

  function persistGizmoPreferences(){
    gizmoPrefsStored = true;
    try { localStorage.setItem(GIZMO_PREF_KEY, JSON.stringify({tool: gizmoTool, enabled: gizmoEnabled})); } catch { /* ignore */ }
  }
  // PR #23's first version stored these fields in the autosaved document.
  // When a user upgrades, adopt them once into the UI-preference key; new
  // snapshots never write them back into the graph.
  function migrateLegacyGizmoPreferences(source: unknown){
    if(gizmoPrefsStored || !isRecord(source)) return;
    let found = false;
    if(GIZMO_TOOLS.includes(source.gizmoTool as GizmoTool)){
      gizmoTool = source.gizmoTool as GizmoTool;
      found = true;
    }
    if(isRecord(source.settings) && typeof source.settings.gizmoEnabled === 'boolean'){
      gizmoEnabled = source.settings.gizmoEnabled;
      found = true;
    }
    if(found) persistGizmoPreferences();
  }

  function gizmoToolLabel(tool: GizmoTool = gizmoTool): string {
    return I18N.t('gizmo_' + tool + '_label');
  }
  // The tool buttons come from the static template, so the (document-wide,
  // attribute-selector) query is resolved once. Re-running it per render costs
  // milliseconds on a large scene — and every selection change renders the
  // gizmo, so that lands squarely in the press that starts a drag.
  let gizmoToolButtons: any[] | null = null;
  function gizmoToolButtonList(){ return gizmoToolButtons || (gizmoToolButtons = $$('[data-gizmotool]')); }
  function syncGizmoControls(targetCount?: number){
    for(const b of gizmoToolButtonList()){
      const active = b.dataset.gizmotool === gizmoTool;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    }
    const opt = document.getElementById('optGizmo') as HTMLInputElement | null;
    if(opt && opt.checked !== gizmoEnabled) opt.checked = gizmoEnabled;
    const readout = document.getElementById('gizmoReadout');
    if(!readout) return;
    let text: string;
    if(!gizmoEnabled) text = I18N.t('gizmo_hidden');
    else if(gizmoDrag?.readout) text = `${gizmoToolLabel(gizmoDrag.tool)} · ${gizmoDrag.readout}`;
    else {
      const n = targetCount ?? gizmoTargetNodes().length;
      text = n ? I18N.t('gizmo_active', {mode: gizmoToolLabel(), n}) : I18N.t('gizmo_no_selection');
    }
    setText(readout, text);
  }
  function setGizmoTool(tool: string, render = true){
    if(gizmoDrag) return; // never swap tools underneath a live gizmo gesture
    const next: GizmoTool = GIZMO_TOOLS.includes(tool as GizmoTool) ? tool as GizmoTool : 'move';
    if(next !== gizmoTool){ gizmoTool = next; persistGizmoPreferences(); }
    syncGizmoControls();
    if(render){ renderGizmo(); setStatusOnly(); }
  }
  function setGizmoEnabled(enabled: boolean, render = true){
    const next = Boolean(enabled);
    if(!next && gizmoDrag) endGizmoDrag(false); // hiding mid-gesture cancels it
    if(next !== gizmoEnabled){ gizmoEnabled = next; persistGizmoPreferences(); }
    syncGizmoControls();
    if(render){ renderGizmo(); setStatusOnly(); }
  }

  // === Gizmo rendering ===
  // Translate / rotate / scale / rect handles drawn around the selection in
  // Select mode. Every gizmo tool rewrites ONLY node x/y positions — node
  // sizes, shapes and all other visual parameters are never touched (the
  // node bodies simply ride their translate() to the new spots, exactly
  // like a node drag). Handles are sized in screen pixels converted to
  // world units, so they keep a constant on-screen size at any zoom; the
  // layer rides the camera matrix with the rest of the scene, so pan and
  // zoom previews need no gizmo work at all.
  let gizmoSig = '';
  let gizmoRootEl: any = null;
  let gizmoAnchor: { id:string; x:number; y:number } | null = null;
  let gizmoPivot: { x:number; y:number } | null = null; // user-dragged pivot override
  let gizmoPivotKey = ''; // selection id-set the override belongs to
  // The nodes a gizmo gesture acts on: the selected nodes, or — when only
  // edges are selected — those edges' endpoints, so an edge selection can
  // be moved/rotated as a unit too.
  function gizmoTargetNodes(){
    const ns = selectedNodeIds();
    const nodes: GraphNode[] = [];
    if(ns.size){
      const nMap = indexFor(nodeIndex, state.nodes);
      for(const id of ns){ const n = nMap.get(id); if(n) nodes.push(n); }
    } else {
      const es = selectedEdgeIds();
      if(es.size){
        const eMap = indexFor(edgeIndex, state.edges);
        const nMap = indexFor(nodeIndex, state.nodes);
        const seen = new Set<string>();
        for(const id of es){
          const e = eMap.get(id);
          if(!e) continue;
          if(!seen.has(e.from)){ seen.add(e.from); const a = nMap.get(e.from); if(a) nodes.push(a); }
          if(!seen.has(e.to)){ seen.add(e.to); const b = nMap.get(e.to); if(b) nodes.push(b); }
        }
      }
    }
    const vr = state.settings.visibleRange || {start:-1, end:-1};
    if(nodes.length && (vr.start >= 0 || vr.end >= 0)){
      const vis = visibleNodeIds();
      let k = 0;
      for(let i = 0; i < nodes.length; i++) if(vis.has(nodes[i].id)) nodes[k++] = nodes[i];
      nodes.length = k;
    }
    return nodes;
  }
  function gizmoWorldPerPixel(){
    const r = canvasViewportRect(pointerRect);
    const vb = currentCamera();
    const s = (r && r.width) ? Math.min(r.width / vb.w, r.height / vb.h) : 0;
    return s > 0 ? 1 / s : vb.w / 1000;
  }
  // Bounds of the node bodies (centres ± half size), i.e. the frame the rect
  // gizmo stretches and the centre the other tools pivot around by default.
  function gizmoNodeBounds(nodes){
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for(const n of nodes){
      const v = nodeVisualC(n);
      const hw = (v.width || 50) / 2, hh = (v.height || 50) / 2;
      if(n.x - hw < minX) minX = n.x - hw;
      if(n.y - hh < minY) minY = n.y - hh;
      if(n.x + hw > maxX) maxX = n.x + hw;
      if(n.y + hh > maxY) maxY = n.y + hh;
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }
  function gizmoEl(name, attrs=null, cls=null){
    const el: any = document.createElementNS(NS, name);
    if(cls) el.setAttribute('class', cls);
    if(attrs) for(const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }
  // Persistent per-tool SVG subtrees so zoom commits and gizmo drags update
  // coordinates/sizes in place instead of reconstructing SVG elements.
  const gizmoTrees: Partial<Record<GizmoTool, any>> = {};
  function getGizmoTree(tool: GizmoTool){
    let tree = gizmoTrees[tool];
    if(tree) return tree;
    const root = gizmoEl('g', null, 'gizmo-root');
    const handles: Array<{ kind: string; g: any }> = [];
    const makeHandle = (kind: string) => {
      const g = gizmoEl('g', {'data-gizmo': kind}, 'gizmo-handle');
      root.appendChild(g);
      handles.push({ kind, g });
      return g;
    };
    tree = { tool, root, handles };
    if(tool === 'rect'){
      tree.rectBox = gizmoEl('rect', null, 'gizmo-rectbox');
      root.appendChild(tree.rectBox);
      tree.edges = ['rect-n', 'rect-e', 'rect-s', 'rect-w'].map(kind => {
        const g = makeHandle(kind);
        const hitLine = gizmoEl('line', null, 'gizmo-hit-stroke');
        const hitRect = gizmoEl('rect', null, 'gizmo-hit');
        const visRect = gizmoEl('rect', null, 'gizmo-handle-box gizmo-box-accent gizmo-vis');
        g.appendChild(hitLine); g.appendChild(hitRect); g.appendChild(visRect);
        return { kind, g, hitLine, hitRect, visRect };
      });
      tree.corners = ['rect-nw', 'rect-ne', 'rect-se', 'rect-sw'].map(kind => {
        const g = makeHandle(kind);
        const hitRect = gizmoEl('rect', null, 'gizmo-hit');
        const visRect = gizmoEl('rect', null, 'gizmo-handle-box gizmo-box-accent gizmo-vis');
        g.appendChild(hitRect); g.appendChild(visRect);
        return { kind, g, hitRect, visRect };
      });
      const centre = makeHandle('rect-move');
      tree.centreHit = gizmoEl('circle', null, 'gizmo-hit');
      tree.centreBox = gizmoEl('rect', null, 'gizmo-handle-box gizmo-box-accent gizmo-vis');
      centre.appendChild(tree.centreHit); centre.appendChild(tree.centreBox);
    } else if(tool === 'rotate'){
      const ring = makeHandle('rotate');
      tree.ringHit = gizmoEl('circle', null, 'gizmo-hit-stroke');
      tree.ringVis = gizmoEl('circle', null, 'gizmo-ring gizmo-vis');
      tree.spoke = gizmoEl('line', null, 'gizmo-spoke gizmo-vis');
      tree.knob = gizmoEl('circle', null, 'gizmo-handle-box gizmo-box-amber gizmo-vis');
      ring.appendChild(tree.ringHit); ring.appendChild(tree.ringVis);
      ring.appendChild(tree.spoke); ring.appendChild(tree.knob);
    } else {
      tree.bounds = gizmoEl('rect', null, 'gizmo-bounds');
      root.appendChild(tree.bounds);
      const buildAxis = (kind: string, dx: number, dy: number, axisCls: string, boxCls: string, label: string) => {
        const g = makeHandle(kind);
        const hitLine = gizmoEl('line', null, 'gizmo-hit-stroke');
        const axisLine = gizmoEl('line', null, 'gizmo-axis ' + axisCls + ' gizmo-vis');
        g.appendChild(hitLine); g.appendChild(axisLine);
        if(tool === 'move'){
          const hitCircle = gizmoEl('circle', null, 'gizmo-hit');
          const arrow = gizmoEl('polygon', null, 'gizmo-arrow-' + (dx ? 'x' : 'y') + ' gizmo-vis');
          const text = gizmoEl('text', {fill: dx ? '#fb7185' : '#4ade80'}, 'gizmo-axis-label');
          text.textContent = label;
          g.appendChild(hitCircle); g.appendChild(arrow); g.appendChild(text);
          return { dx, dy, hitLine, axisLine, hitCircle, arrow, text };
        }
        const hitRect = gizmoEl('rect', null, 'gizmo-hit');
        const visRect = gizmoEl('rect', null, 'gizmo-handle-box ' + boxCls + ' gizmo-vis');
        g.appendChild(hitRect); g.appendChild(visRect);
        return { dx, dy, hitLine, axisLine, hitRect, visRect };
      };
      tree.axisX = buildAxis(tool === 'move' ? 'move-x' : 'scale-x', 1, 0, 'gizmo-axis-x', 'gizmo-box-x', 'x');
      tree.axisY = buildAxis(tool === 'move' ? 'move-y' : 'scale-y', 0, 1, 'gizmo-axis-y', 'gizmo-box-y', 'y');
      const centre = makeHandle(tool === 'move' ? 'move-free' : 'scale-uniform');
      tree.centreHit = gizmoEl('circle', null, 'gizmo-hit');
      centre.appendChild(tree.centreHit);
      if(tool === 'move'){
        tree.centreVis = gizmoEl('circle', null, 'gizmo-handle-box gizmo-box-accent gizmo-vis');
      } else {
        tree.centreVis = gizmoEl('rect', null, 'gizmo-handle-box gizmo-box-accent gizmo-vis');
      }
      centre.appendChild(tree.centreVis);
    }
    if(tool === 'rotate' || tool === 'scale' || tool === 'rect'){
      const pv = makeHandle('pivot');
      tree.pivotTitle = gizmoEl('title');
      tree.pivotHit = gizmoEl('circle', null, 'gizmo-hit');
      tree.pivotRing = gizmoEl('circle', null, 'gizmo-pivot-ring gizmo-vis');
      tree.pivotDot = gizmoEl('circle', null, 'gizmo-pivot-dot gizmo-vis');
      pv.appendChild(tree.pivotTitle); pv.appendChild(tree.pivotHit);
      pv.appendChild(tree.pivotRing); pv.appendChild(tree.pivotDot);
    } else {
      tree.pivotRing = gizmoEl('circle', null, 'gizmo-pivot-ring gizmo-vis');
      root.appendChild(tree.pivotRing);
    }
    tree.readout = gizmoEl('text', null, 'gizmo-readout');
    tree.readout.style.display = 'none';
    root.appendChild(tree.readout);
    gizmoTrees[tool] = tree;
    return tree;
  }
  function setRectAttrs(el: any, x: number, y: number, w: number, h: number){
    setAttr(el, 'x', x); setAttr(el, 'y', y); setAttr(el, 'width', w); setAttr(el, 'height', h);
  }
  function setCircleAttrs(el: any, cx: number, cy: number, r: number){
    setAttr(el, 'cx', cx); setAttr(el, 'cy', cy); setAttr(el, 'r', r);
  }
  function setLineAttrs(el: any, x1: number, y1: number, x2: number, y2: number){
    setAttr(el, 'x1', x1); setAttr(el, 'y1', y1); setAttr(el, 'x2', x2); setAttr(el, 'y2', y2);
  }
  function renderGizmo(){
    const wrap = $('#canvasWrap');
    const show = state.mode === 'select' && gizmoEnabled && !selectDraft && !edgeDraft;
    const nodes = show ? gizmoTargetNodes() : [];
    syncGizmoControls(nodes.length);
    if(!nodes.length){
      if(gizmoRootEl && gizmoRootEl.parentNode) gizmoRootEl.remove();
      gizmoSig = ''; gizmoRootEl = null; gizmoAnchor = null;
      wrap.classList.toggle('gizmo-active', false);
      return;
    }
    const b = gizmoNodeBounds(nodes);
    const key = nodes.length === 1 ? nodes[0].id : nodes.map(n => n.id).join(',');
    if(key !== gizmoPivotKey){ gizmoPivot = null; gizmoPivotKey = key; }
    const P = gizmoPivot || {x:b.cx, y:b.cy};
    // SVG attribute numbers must be rebased onto the floating render origin;
    // signature/logic stay in exact world coordinates.
    const rb = { minX:renderX(b.minX), minY:renderY(b.minY), maxX:renderX(b.maxX), maxY:renderY(b.maxY), cx:renderX(b.cx), cy:renderY(b.cy), w:renderSize(b.w), h:renderSize(b.h) };
    const px = renderX(P.x), py = renderY(P.y);
    // SVG attribute units = world units * renderScale. The inverse scene
    // transform and the camera matrix cancel it back to constant screen pixels.
    const u = gizmoWorldPerPixel() * renderScale;
    const tool: GizmoTool = gizmoTool;
    const active = gizmoDrag?.handle || '';
    const pointer = gizmoDrag?.pointer;
    const readoutText = gizmoDrag?.readout || '';
    const pivotLabel = I18N.t('gizmo_pivot');
    const sig = [tool, key, P.x, P.y, b.minX, b.minY, b.maxX, b.maxY, u.toFixed(8), active,
      renderOriginX, renderOriginY, renderScale, readoutText, pivotLabel,
      pointer ? Math.round(pointer.x) + ',' + Math.round(pointer.y) : ''].join('|');
    wrap.classList.toggle('gizmo-active', true);
    const tree = getGizmoTree(tool);
    if(gizmoRootEl !== tree.root){
      if(gizmoRootEl && gizmoRootEl.parentNode) gizmoRootEl.remove();
      gizmoLayer.appendChild(tree.root);
      gizmoRootEl = tree.root;
      gizmoSig = '';
    }
    if(sig === gizmoSig){
      // Clear any plain-drag translation if renderGizmo was called after a node drag commit
      removeAttr(tree.root, 'transform');
      gizmoAnchor = { id: nodes[0].id, x: nodes[0].x, y: nodes[0].y };
      return;
    }
    gizmoSig = sig;
    gizmoAnchor = { id: nodes[0].id, x: nodes[0].x, y: nodes[0].y };
    removeAttr(tree.root, 'transform');
    for(const h of tree.handles) toggleClass(h.g, 'active', active === h.kind);

    const armLen = 52 * u, armStart = 11 * u;
    let topY = rb.minY;

    if(tool === 'rect'){
      setRectAttrs(tree.rectBox, rb.minX, rb.minY, rb.w, rb.h);
      const hit = 7 * u, box = 11 * u, boxHit = 21 * u;
      const edgeCoords: Array<[number, number, number, number, number, number]> = [
        [rb.minX, rb.minY, rb.maxX, rb.minY, rb.cx, rb.minY],
        [rb.maxX, rb.minY, rb.maxX, rb.maxY, rb.maxX, rb.cy],
        [rb.minX, rb.maxY, rb.maxX, rb.maxY, rb.cx, rb.maxY],
        [rb.minX, rb.minY, rb.minX, rb.maxY, rb.minX, rb.cy],
      ];
      for(let i = 0; i < 4; i++){
        const e = tree.edges[i];
        const [x1, y1, x2, y2, hx, hy] = edgeCoords[i];
        setLineAttrs(e.hitLine, x1, y1, x2, y2);
        setAttr(e.hitLine, 'stroke-width', 2 * hit);
        setRectAttrs(e.hitRect, hx - boxHit/2, hy - boxHit/2, boxHit, boxHit);
        setRectAttrs(e.visRect, hx - box/2, hy - box/2, box, box);
      }
      const cornerCoords: Array<[number, number]> = [
        [rb.minX, rb.minY], [rb.maxX, rb.minY], [rb.maxX, rb.maxY], [rb.minX, rb.maxY],
      ];
      for(let i = 0; i < 4; i++){
        const c = tree.corners[i];
        const [hx, hy] = cornerCoords[i];
        setRectAttrs(c.hitRect, hx - boxHit/2, hy - boxHit/2, boxHit, boxHit);
        setRectAttrs(c.visRect, hx - box/2, hy - box/2, box, box);
      }
      setCircleAttrs(tree.centreHit, rb.cx, rb.cy, 13 * u);
      setRectAttrs(tree.centreBox, rb.cx - box/2, rb.cy - box/2, box, box);
    } else if(tool === 'rotate'){
      const Rr = 72 * u;
      topY = py - Rr;
      setCircleAttrs(tree.ringHit, px, py, Rr);
      setAttr(tree.ringHit, 'stroke-width', 18 * u);
      setCircleAttrs(tree.ringVis, px, py, Rr);
      const a = (gizmoDrag?.tool === 'rotate' && pointer) ? Math.atan2(pointer.y - P.y, pointer.x - P.x) : -Math.PI / 2;
      const hx = px + Math.cos(a) * Rr, hy = py + Math.sin(a) * Rr;
      if(gizmoDrag?.tool === 'rotate'){
        setLineAttrs(tree.spoke, px, py, hx, hy);
        setStyleIfChanged(tree.spoke.style, 'display', '');
      } else {
        setStyleIfChanged(tree.spoke.style, 'display', 'none');
      }
      setCircleAttrs(tree.knob, hx, hy, 6.5 * u);
    } else {
      setRectAttrs(tree.bounds, rb.minX, rb.minY, rb.w, rb.h);
      const updateAxis = (ax: any) => {
        const { dx, dy } = ax;
        const ex = px + dx * armLen, ey = py + dy * armLen;
        setLineAttrs(ax.hitLine, px + dx * armStart, py + dy * armStart, ex, ey);
        setAttr(ax.hitLine, 'stroke-width', 16 * u);
        setLineAttrs(ax.axisLine, px + dx * armStart, py + dy * armStart, ex, ey);
        if(tool === 'move'){
          const al = 12 * u, aw = 5 * u;
          const tipX = px + dx * (armLen + al), tipY = py + dy * (armLen + al);
          const pts = `${tipX},${tipY} ${ex - dy * aw},${ey + dx * aw} ${ex + dy * aw},${ey - dx * aw}`;
          setCircleAttrs(ax.hitCircle, ex + dx * al / 2, ey + dy * al / 2, 11 * u);
          setAttr(ax.arrow, 'points', pts);
          setAttr(ax.text, 'x', tipX + dx * 9 * u - (dy ? 3 * u : 0));
          setAttr(ax.text, 'y', tipY + dy * 12 * u + (dx ? 4 * u : 0));
          setAttr(ax.text, 'font-size', 11 * u);
        } else {
          const box = 13 * u;
          setRectAttrs(ax.hitRect, ex - 11 * u, ey - 11 * u, 22 * u, 22 * u);
          setRectAttrs(ax.visRect, ex - box/2, ey - box/2, box, box);
        }
      };
      updateAxis(tree.axisX);
      updateAxis(tree.axisY);
      setCircleAttrs(tree.centreHit, px, py, 13 * u);
      if(tool === 'move'){
        setCircleAttrs(tree.centreVis, px, py, 7.5 * u);
      } else {
        const box = 14 * u;
        setRectAttrs(tree.centreVis, px - box/2, py - box/2, box, box);
      }
    }

    if(tool === 'rotate' || tool === 'scale' || tool === 'rect'){
      setText(tree.pivotTitle, pivotLabel);
      setCircleAttrs(tree.pivotHit, px, py, (tool === 'rotate' ? 11 : 7) * u);
      setCircleAttrs(tree.pivotRing, px, py, 6 * u);
      setCircleAttrs(tree.pivotDot, px, py, 2 * u);
    } else {
      setCircleAttrs(tree.pivotRing, px, py, 6 * u);
    }
    if(readoutText){
      setAttr(tree.readout, 'x', tool === 'rect' ? rb.cx : px);
      setAttr(tree.readout, 'y', topY - 10 * u);
      setAttr(tree.readout, 'font-size', 12.5 * u);
      setText(tree.readout, readoutText);
      setStyleIfChanged(tree.readout.style, 'display', '');
    } else {
      setStyleIfChanged(tree.readout.style, 'display', 'none');
    }
  }
  // Integration hook for moveDragFast: a plain node/group drag translates
  // every gizmo target by the same delta, so the existing overlay can follow
  // with one transform write instead of a rebuild. Gizmo gestures pass their
  // own drag object and rebuild via renderGizmo.
  function followGizmoForPlainDrag(src: any){
    if(!gizmoRootEl || !gizmoAnchor || src === gizmoDrag) return;
    const anchorNode = nodeById(gizmoAnchor.id);
    if(anchorNode) setAttr(gizmoRootEl, 'transform', `translate(${renderSize(anchorNode.x - gizmoAnchor.x)},${renderSize(anchorNode.y - gizmoAnchor.y)})`);
  }

  // === Gizmo gestures ===
  // A gizmo gesture captures every target node's start position once, then
  // recomputes positions from those starts on every pointermove, so a drag
  // never accumulates drift and Escape can restore the gesture exactly.
  // Only node x/y are written — widths, heights, shapes and every other
  // visual parameter stay untouched; connected edges follow through the
  // same live-edge fast path node drags use (moveDragFast).
  let gizmoFrame = false;
  function scheduleGizmoFrame(){
    if(gizmoFrame) return;
    gizmoFrame = true;
    requestAnimationFrame(() => {
      gizmoFrame = false;
      if(!gizmoDrag) return;
      if(gizmoDrag.handle !== 'pivot') moveDragFast(gizmoDrag);
      renderGizmo();
      setText($('#statusPill'), statusText()); // readout only; full command sync happens at gesture ends
    });
  }
  function onGizmoPointerDown(ev){
    const handleEl = (ev.target as Element)?.closest?.('[data-gizmo]') as HTMLElement | null;
    if(!handleEl) return;
    // Let pan/polygon/other in-flight gestures keep the pointer: the gizmo
    // only claims a fresh primary-button press in Select mode.
    if(state.mode !== 'select' || spaceDown || selectDraft || drag || gizmoDrag || pinch || pan) return;
    ev.preventDefault(); ev.stopPropagation();
    svg.focus();
    try{ canvasWrap.setPointerCapture(ev.pointerId); }catch{}
    registerPointer(ev);
    if(ev.button === 1 || ev.button === 2){ pendingEdgeFrom = null; startPan(ev); return; }
    if(ev.button !== 0) return;
    if(maybeStartPinch()) return;
    const nodes = gizmoTargetNodes();
    if(!nodes.length) return;
    const p = pointFromEvent(ev);
    const bounds = gizmoNodeBounds(nodes);
    const key = nodes.map(n => n.id).join(',');
    if(key !== gizmoPivotKey){ gizmoPivot = null; gizmoPivotKey = key; }
    const pivot = gizmoPivot ? {...gizmoPivot} : {x:bounds.cx, y:bounds.cy};
    const nodeIdSet = new Set<string>(nodes.map(n => n.id));
    const affectedEdges = state.edges.filter(e => nodeIdSet.has(e.from) || nodeIdSet.has(e.to));
    gizmoDrag = {
      pointerId: ev.pointerId, handle: handleEl.dataset.gizmo || '', tool: gizmoTool,
      nodes, starts: new Map(nodes.map(n => [n.id, {x:n.x, y:n.y}])),
      nodeIdSet, pivot, bounds, startPointer: p, pointer: p,
      unit: gizmoWorldPerPixel(),
      startAngle: Math.atan2(p.y - pivot.y, p.x - pivot.x),
      startDist: Math.hypot(p.x - pivot.x, p.y - pivot.y),
      pivotWas: gizmoPivot ? {...gizmoPivot} : null,
      moved: false, readout: '', affectedEdges,
      liveEdges: affectedEdges.length <= DRAG_LIVE_EDGE_LIMIT, vc: null,
      historyLabel: 'gizmo ' + gizmoTool
    };
    gestureActive = true;
    if(gizmoDrag.handle !== 'pivot') for(const n of nodes){ const el = nodeEl(n.id); if(el) toggleClass(el, 'dragging', true); }
    $('#canvasWrap').classList.add('fast-interaction');
    renderGizmo();
    setStatusOnly();
  }
  function gizmoSafeRatio(num, den){ return Math.abs(den) > 1e-9 ? num / den : 1; }
  function updateGizmoDrag(p, ev){
    const g = gizmoDrag; if(!g) return;
    g.pointer = p;
    const P = g.pivot, S = g.startPointer;
    const apply = (fn) => { for(const n of g.nodes){ const s = g.starts.get(n.id); const q = fn(s); n.x = q.x; n.y = q.y; } };
    if(g.handle === 'pivot'){
      // Snap onto a node centre when close (rotate around that node), else
      // run through the ordinary snap settings (grid / X / Y alignment).
      let best = null, bestD = snapThresholdWorld();
      for(const n of state.nodes){ const d = Math.hypot(n.x - p.x, n.y - p.y); if(d <= bestD){ best = n; bestD = d; } }
      gizmoPivot = best ? {x:best.x, y:best.y} : snapPointToEnabled(p.x, p.y, null);
      g.moved = true;
      g.readout = `${Math.round(gizmoPivot.x)}, ${Math.round(gizmoPivot.y)}`;
      scheduleGizmoFrame();
      return;
    }
    if(g.handle === 'move-free' || g.handle === 'rect-move' || g.handle === 'move-x' || g.handle === 'move-y'){
      // Snapping applies to the gizmo origin; every node rides the same delta.
      const snapped = snapPointToEnabled(P.x + (p.x - S.x), P.y + (p.y - S.y), g.nodeIdSet);
      let dx = snapped.x - P.x, dy = snapped.y - P.y;
      if(g.handle === 'move-x') dy = 0;
      if(g.handle === 'move-y') dx = 0;
      apply(s => ({x: s.x + dx, y: s.y + dy}));
      g.readout = `Δ ${Math.round(dx)}, ${Math.round(dy)}`;
    } else if(g.handle === 'rotate'){
      // Sitting exactly on the pivot has no angle; keep the last frame's
      // positions instead of snapping to atan2(0, 0).
      if(Math.hypot(p.x - P.x, p.y - P.y) < 1e-6){ scheduleGizmoFrame(); return; }
      let ang = Math.atan2(p.y - P.y, p.x - P.x) - g.startAngle;
      if(ev.shiftKey){ const step = Math.PI / 12; ang = Math.round(ang / step) * step; }
      const cos = Math.cos(ang), sin = Math.sin(ang);
      apply(s => { const dx = s.x - P.x, dy = s.y - P.y; return {x: P.x + dx * cos - dy * sin, y: P.y + dx * sin + dy * cos}; });
      let deg = ang * 180 / Math.PI;
      while(deg > 180) deg -= 360;
      while(deg <= -180) deg += 360;
      g.readout = `${deg.toFixed(1)}°`;
    } else if(g.handle === 'scale-uniform' || g.handle === 'scale-x' || g.handle === 'scale-y'){
      let fx = 1, fy = 1;
      if(g.handle === 'scale-uniform'){
        // Radial drag distance maps linearly: 120 px out from the grab point doubles the spread.
        fx = fy = clamp(1 + (Math.hypot(p.x - P.x, p.y - P.y) - g.startDist) / (120 * g.unit), 0.05, 20);
      } else if(g.handle === 'scale-x'){
        fx = clamp(gizmoSafeRatio(p.x - P.x, S.x - P.x), -20, 20);
        if(ev.shiftKey) fy = fx;
      } else {
        fy = clamp(gizmoSafeRatio(p.y - P.y, S.y - P.y), -20, 20);
        if(ev.shiftKey) fx = fy;
      }
      apply(s => ({x: P.x + (s.x - P.x) * fx, y: P.y + (s.y - P.y) * fy}));
      g.readout = fx === fy ? `×${fx.toFixed(2)}` : `×${fx.toFixed(2)} · ×${fy.toFixed(2)}`;
    } else if(g.handle.startsWith('rect-')){
      // Stretch the start-of-gesture bounds: the dragged edge/corner follows
      // the pointer, the opposite side stays anchored (Alt: centre anchored,
      // both sides move). A factor per axis maps start positions into the
      // new frame — node bodies keep their own sizes, only centres move.
      const B = g.bounds, dir = g.handle.slice(5);
      const hasX = dir.includes('e') || dir.includes('w');
      const hasY = dir.includes('n') || dir.includes('s');
      const ax = ev.altKey ? B.cx : (dir.includes('e') ? B.minX : dir.includes('w') ? B.maxX : B.cx);
      const ay = ev.altKey ? B.cy : (dir.includes('s') ? B.minY : dir.includes('n') ? B.maxY : B.cy);
      const hx = dir.includes('e') ? B.maxX : dir.includes('w') ? B.minX : B.cx;
      const hy = dir.includes('s') ? B.maxY : dir.includes('n') ? B.minY : B.cy;
      let fx = hasX ? clamp(gizmoSafeRatio(p.x - ax, hx - ax), -20, 20) : 1;
      let fy = hasY ? clamp(gizmoSafeRatio(p.y - ay, hy - ay), -20, 20) : 1;
      if(ev.shiftKey && hasX && hasY){ const f = Math.abs(fx - 1) >= Math.abs(fy - 1) ? fx : fy; fx = f; fy = f; }
      apply(s => ({x: ax + (s.x - ax) * fx, y: ay + (s.y - ay) * fy}));
      g.readout = `${Math.round(B.w * Math.abs(fx))} × ${Math.round(B.h * Math.abs(fy))}`;
    }
    g.moved = false;
    for(const n of g.nodes){
      const s = g.starts.get(n.id);
      if(Math.abs(n.x - s.x) > 0.01 || Math.abs(n.y - s.y) > 0.01){ g.moved = true; break; }
    }
    scheduleGizmoFrame();
  }
  function endGizmoDrag(commit = true){
    const g = gizmoDrag; if(!g) return;
    gizmoDrag = null;
    if(g.handle === 'pivot'){
      if(!commit) gizmoPivot = g.pivotWas;
    } else {
      if(!commit) for(const n of g.nodes){ const s = g.starts.get(n.id); n.x = s.x; n.y = s.y; }
      moveDragFast(g); // flush the final/restored frame synchronously
      for(const n of g.nodes){ const el = nodeEl(n.id); if(el) toggleClass(el, 'dragging', false); }
      if(commit && g.moved){
        // Same release contract as a node drag: the panel catches up next
        // frame, frozen edges are patched in place rather than by re-rendering
        // the scene, and the history snapshot waits for idle time.
        pushHistorySoon(g.historyLabel);
        scheduleSidebarRender();
        if(!g.liveEdges) scheduleFrozenEdgeRefresh(g.affectedEdges);
      }
    }
    $('#canvasWrap').classList.remove('fast-interaction');
    gestureActive = false;
    renderGizmo();
    setStatusOnly();
  }
  // Keyboard counterpart of the translate gizmo: shift every gizmo target
  // node by a fixed step, through the same live-edge fast path.
  function nudgeSelection(dx, dy){
    const nodes = gizmoTargetNodes();
    if(!nodes.length) return false;
    for(const n of nodes){ n.x += dx; n.y += dy; }
    const idSet = new Set<string>(nodes.map(n => n.id));
    const affectedEdges = state.edges.filter(e => idSet.has(e.from) || idSet.has(e.to));
    const liveEdges = affectedEdges.length <= DRAG_LIVE_EDGE_LIMIT;
    moveDragFast({ nodes, affectedEdges, liveEdges, vc: null });
    pushHistory('nudge selection');
    if(!liveEdges) scheduleFrozenEdgeRefresh(affectedEdges);
    renderGizmo();
    renderSidebar();
    return true;
  }
  gizmoLayer.addEventListener('pointerdown', onGizmoPointerDown);
  gizmoLayer.addEventListener('dblclick', ev => {
    if(!(ev.target as Element)?.closest?.('[data-gizmo="pivot"]')) return;
    ev.preventDefault(); ev.stopPropagation();
    flushZoomPreview();
    gizmoPivot = null;
    renderGizmo();
  });
