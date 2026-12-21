  // Numeric ids are a convenience, not an unbounded counter. Any suffix that
  // exceeds the safe-integer range is unusable for arithmetic allocation; reset
  // to a fresh safe range instead of looping on a counter that cannot advance.
  function allocateLocalId(prefix: string, used: Set<string>, start: number): { id: string; next: number } {
    return GraphPatchCore.allocateId(prefix, used, start);
  }
  function takeNextGraphId(prefix: 'n' | 'e'): string {
    const current = prefix === 'n' ? state.nextNode : state.nextEdge;
    // Read the arrays directly: a bulk edit can append entities before the
    // cached id index is rebuilt, and that cache must not hide a collision.
    const exists = (id: string) => prefix === 'n'
      ? state.nodes.some(n => n.id === id)
      : state.edges.some(e => e.id === id);
    if(Number.isSafeInteger(current) && current >= 0){
      const id = prefix + current;
      if(!exists(id)){
        const next = current < Number.MAX_SAFE_INTEGER ? current + 1 : 1;
        if(prefix === 'n') state.nextNode = next; else state.nextEdge = next;
        return id;
      }
    }
    const used = new Set(prefix === 'n' ? state.nodes.map(n => n.id) : state.edges.map(e => e.id));
    const allocated = allocateLocalId(prefix, used, current);
    if(prefix === 'n') state.nextNode = allocated.next; else state.nextEdge = allocated.next;
    return allocated.id;
  }
  function advanceCounterFromId(current: number, id: unknown): number {
    return GraphPatchCore.advanceCounter(current, id);
  }
  function setMode(mode, render=true){
    if(mode !== 'edge') pendingEdgeFrom = null;
    state.mode = mode;
    $$('[data-mode]').forEach(b => {
      const active = b.dataset.mode === mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    $('#canvasWrap').classList.toggle('move-mode', mode === 'move');
    $('#canvasWrap').classList.toggle('edge-mode', mode === 'edge');
    // Selection tools float over the canvas only while Select mode is active
    $('#canvasWrap').classList.toggle('select-mode', mode === 'select');
    renderGizmo();
    if(render) { setStatusOnly(); saveSoon(); }
  }
  function setSelectTool(tool, render=true){
    if(selectDraft?.tool === 'polygon' && tool !== 'polygon') finishPolygonSelection(true);
    if(['adjacent','directedAdjacent'].includes(tool)){
      expandSelection(tool === 'directedAdjacent');
      return;
    }
    state.selectTool = ['single','rect','brush','lasso','line','polygon'].includes(tool) ? tool : 'single';
    $$('[data-selecttool]').forEach(b => {
      const active = b.dataset.selecttool === state.selectTool;
      b.classList.toggle('active', active);
      if(!['adjacent','directedAdjacent'].includes(b.dataset.selecttool)) b.setAttribute('aria-pressed', String(active));
    });
    if(render) { setMode('select'); saveSoon(); }
  }
  function setSelectCombine(mode, render=true){
    state.selectCombine = ['replace','add','subtract'].includes(mode) ? mode : 'replace';
    $$('[data-selectcombine]').forEach(b => {
      const active = b.dataset.selectcombine === state.selectCombine;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if(render) saveSoon();
  }
  function setHitTestMode(mode, render=true){
    state.settings.hitTestMode = ['any','center'].includes(mode) ? mode : 'any';
    $$('[data-hittest]').forEach(b => {
      const active = b.dataset.hittest === state.settings.hitTestMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if(render) { setStatusOnly(); saveSoon(); }
  }
  function effectiveSelectCombine(ev=null){ return ev?.shiftKey ? 'add' : (state.selectCombine || 'replace'); }
  // Selection sets are cached — creating a new Set per render pass is
  // wasteful when selection hasn't changed, especially for matrix rendering
  // which checks isNodeSelected per cell. The cache rebuilds when the
  // revision counter is bumped (mergeSelection/delete/undo) OR when the
  // state.selection arrays themselves were replaced, which also covers the
  // direct assignments in import/sample/clear that never bump the counter.
  // Callers must treat the returned Sets as read-only: anyone who needs to
  // add/remove ids copies first (mergeSelection, expandSelection).
  let selCacheRev = 0;
  let selCache = { rev: -1, srcNodes: null as string[] | null, srcEdges: null as string[] | null, nodes: new Set<string>(), edges: new Set<string>() };
  function invalidateSelectionCache(){ selCacheRev++; }
  function getSelectionCache(){
    const srcNodes = state.selection?.nodes || null;
    const srcEdges = state.selection?.edges || null;
    if(selCache.rev !== selCacheRev || selCache.srcNodes !== srcNodes || selCache.srcEdges !== srcEdges){
      selCache.nodes = new Set<string>(srcNodes || []);
      selCache.edges = new Set<string>(srcEdges || []);
      selCache.srcNodes = srcNodes;
      selCache.srcEdges = srcEdges;
      selCache.rev = selCacheRev;
    }
    return selCache;
  }
  function selectedNodeIds(){ return getSelectionCache().nodes; }
  function selectedEdgeIds(){ return getSelectionCache().edges; }
  function isNodeSelected(id){ return getSelectionCache().nodes.has(id); }
  function isEdgeSelected(id){ return getSelectionCache().edges.has(id); }
  // Shared selection-merge core: computes state.selection/state.selected from
  // the requested ids and combine mode. Callers decide how much DOM to update.
  // A cheap, comparable snapshot of "which selection is in force right now".
  // It tracks both signals the selection cache above uses: the revision counter
  // (bumped by mergeSelection/delete/undo/import) and the array identities
  // (clear/sample/import assign state.selection directly and never bump it).
  // Deferred matrix commits use it to notice that the gesture which blurred the
  // editor already moved the selection — see setMatrixCell's `reselect`.
  function selectionStamp(){
    return {rev: selCacheRev, nodes: state.selection?.nodes || null, edges: state.selection?.edges || null};
  }
  function selectionStampChanged(stamp: ReturnType<typeof selectionStamp>){
    return stamp.rev !== selCacheRev
      || stamp.nodes !== (state.selection?.nodes || null)
      || stamp.edges !== (state.selection?.edges || null);
  }
  function mergeSelection(
    nodes: string[] = [],
    edges: string[] = [],
    primary: GraphState['selected'] = null,
    combine: SelectionCombine | boolean | null = 'replace'
  ){
    const selectionMode: SelectionCombine = combine === true ? 'add' :
      (combine === false || combine == null ? 'replace' : combine);
    const nodeSet: Set<string> = selectionMode === 'replace' ? new Set<string>() : new Set<string>(selectedNodeIds());
    const edgeSet: Set<string> = selectionMode === 'replace' ? new Set<string>() : new Set<string>(selectedEdgeIds());
    if(selectionMode === 'subtract'){
      nodes.forEach(id => nodeSet.delete(id));
      edges.forEach(id => edgeSet.delete(id));
    } else {
      if(nodes.length){ const nMap = indexFor(nodeIndex, state.nodes); for(let i = 0; i < nodes.length; i++) if(nMap.has(nodes[i])) nodeSet.add(nodes[i]); }
      if(edges.length){ const eMap = indexFor(edgeIndex, state.edges); for(let i = 0; i < edges.length; i++) if(eMap.has(edges[i])) edgeSet.add(edges[i]); }
    }
    state.selection = { nodes:[...nodeSet], edges:[...edgeSet] };
    invalidateSelectionCache();
    if(primary && ((primary.type === 'node' && nodeSet.has(primary.id)) || (primary.type === 'edge' && edgeSet.has(primary.id)))) state.selected = primary;
    else if(state.selection.nodes.length) state.selected = {type:'node', id:state.selection.nodes[0]};
    else if(state.selection.edges.length) state.selected = {type:'edge', id:state.selection.edges[0]};
    else state.selected = null;
  }
  function setSelection(
    nodes: string[] = [],
    edges: string[] = [],
    primary: GraphState['selected'] = null,
    combine: SelectionCombine | boolean | null = 'replace',
    // Gesture starts pass true: the panel is rebuilt on the next frame instead
    // of inside the press handler. Selecting the node under the pointer is
    // what makes the drag start feel immediate, and the panel is not part of
    // the gesture — it only has to be right when the frame is painted.
    deferSidebar = false
  ){
    mergeSelection(nodes, edges, primary, combine);
    syncSelectionDom();
    if(deferSidebar) scheduleSidebarRender(); else renderSidebar();
    setStatusOnly();
  }
  // Live variant for per-frame selection tools (brush): identical state
  // updates, but the sidebar render is deferred instead of running per frame.
  function setSelectionLive(
    nodes: string[] = [],
    edges: string[] = [],
    combine: SelectionCombine | boolean | null = 'add'
  ){
    mergeSelection(nodes, edges, null, combine);
    syncSelectionDom();
    markSidebarDirty();
    setStatusOnly();
  }
  function selectItem(type,id){ setSelection(type === 'node' ? [id] : [], type === 'edge' ? [id] : [], {type,id}, false); }
  function deselect(){ if(state.selected || state.selection?.nodes?.length || state.selection?.edges?.length) setSelection([], [], null, false); }
  // Mirror of the selection currently reflected in the DOM. syncSelectionDom
  // touches only the elements whose selection state changed — O(delta) per
  // selection change instead of O(V+E).
  let domSelectedNodes = new Set<string>(), domSelectedEdges = new Set<string>();
  function resetSelectionMirror(){
    // Called after a full render pass: renderEdges/renderNodes just applied the
    // exact selection state to every element, so the mirror can adopt it.
    domSelectedNodes = selectedNodeIds();
    domSelectedEdges = selectedEdgeIds();
  }
  function syncSelectionDom(){
    const ns = selectedNodeIds(), es = selectedEdgeIds();
    const useWebgl = typeof isWebglBackendActive === 'function' && isWebglBackendActive();
    // One decision for the whole update, for the same reason the render pass
    // makes one: the edge accent look is chosen for the new selection as a
    // whole, so a single frame can never be half outlined and half coloured.
    const bulk = accentBudgetExceeded(ns.size, es.size);
    // The ids whose DOM state actually changes. They are collected here anyway
    // (the loops below already compare the two sets) and handed to the matrix
    // mirror, whose grid is n² inputs: a press must not touch every one of them.
    const changedNodes: string[] = [], changedEdges: string[] = [];
    if(useWebgl){
      for(const id of domSelectedNodes) if(!ns.has(id)) changedNodes.push(id);
      for(const id of ns) if(!domSelectedNodes.has(id)) changedNodes.push(id);
      for(const id of domSelectedEdges) if(!es.has(id)) changedEdges.push(id);
      for(const id of es) if(!domSelectedEdges.has(id)) changedEdges.push(id);
    } else {
      const nMap = (domSelectedNodes.size || ns.size) ? indexFor(nodeIndex, state.nodes) : null;
      const eMap = (domSelectedEdges.size || es.size) ? indexFor(edgeIndex, state.edges) : null;
      const vc = passVisuals || newVisualCache();
      for(const id of domSelectedNodes){
        if(!ns.has(id)){
          changedNodes.push(id);
          const el = nodeEl(id); if(!el) continue;
          toggleClass(el, 'selected', false);
          const n = nMap ? nMap.get(id) : nodeById(id);
          if(n){ const v = nodeVisualC(n, vc); syncNodeSelRing(el, n, v.shape, v.width, v.height, false); }
        }
      }
      for(const id of ns){
        if(!domSelectedNodes.has(id)){
          changedNodes.push(id);
          const el = nodeEl(id); if(!el) continue;
          toggleClass(el, 'selected', true);
          const n = nMap ? nMap.get(id) : nodeById(id);
          if(n){ const v = nodeVisualC(n, vc); syncNodeSelRing(el, n, v.shape, v.width, v.height, true); }
        }
      }
      for(const id of domSelectedEdges){
        if(!es.has(id)){
          changedEdges.push(id);
          const el = edgeEl(id); if(!el) continue;
          toggleClass(el, 'selected', false);
          // Dropping the accent is all it takes: the edge line and its tip were
          // never repainted, so the arrow keeps the colour the render gave it.
          const e = eMap ? eMap.get(id) : edgeById(id);
          syncEdgeAccent(el, e, e ? edgeRenderStyleC(e, vc) : null, null, false, bulk);
        }
      }
      for(const id of es){
        if(!domSelectedEdges.has(id)){
          changedEdges.push(id);
          const el = edgeEl(id); if(!el) continue;
          toggleClass(el, 'selected', true);
          const e = eMap ? eMap.get(id) : edgeById(id);
          // Stroke width of the accent follows the edge's own width, so the
          // merged style is read here (and cached for this pass) only for the
          // edges whose selection actually changed.
          if(e) syncEdgeAccent(el, e, edgeRenderStyleC(e, vc), null, true, bulk);
        }
      }
    }
    domSelectedNodes = ns; domSelectedEdges = es;
    updateMatrixSelectionDom(changedNodes, changedEdges);
    // The gizmo frames the selection, so it follows every selection change
    // that did not go through a full render pass.
    renderGizmo();
    if (useWebgl) {
      if (typeof scheduleGraphGlRender === 'function') scheduleGraphGlRender();
      else if (typeof graphGlRender === 'function') { try { graphGlRender(); } catch {} }
    }
  }
  function matrixAttrValue(value: string){
    // Ids are sanitised to [A-Za-z0-9_-], so an attribute selector is safe;
    // escape anyway so a hand-edited document can never inject a selector.
    const api = (window as any).CSS;
    return api && typeof api.escape === 'function' ? api.escape(value) : String(value).replace(/["\\]/g, '\\$&');
  }
  function updateMatrixSelectionDom(changedNodes: string[] | null = null, changedEdges: string[] | null = null){
    if(typeof isWebglBackendActive === 'function' && isWebglBackendActive()){
      if(typeof syncMatrixEdgeListCanvasSelection === 'function'){
        syncMatrixEdgeListCanvasSelection(changedNodes, changedEdges);
      } else {
        if(typeof renderMatrixCanvas === 'function' && document.getElementById('matrixHost')?.dataset.canvasRenderer === '1') renderMatrixCanvas();
        if(typeof renderEdgeListCanvas === 'function' && document.getElementById('edgeListHost')?.dataset.canvasRenderer === '1') renderEdgeListCanvas();
      }
      // keep selection mirror; DOM table is not active in canvas mode
      return;
    }
    const host = $('#matrixHost');
    if(!host || !host.firstElementChild) return;
    if(host.dataset && host.dataset.canvasRenderer === '1') return;
    // The matrix panel is hidden in "graph" view and its HTML is rebuilt from
    // the current selection whenever the view switches back — no need to sync.
    const mainEl = document.querySelector('.main');
    if(mainEl && (mainEl as HTMLElement).dataset?.view === 'graph') return;
    const ns = selectedNodeIds(), es = selectedEdgeIds();
    // O(delta) node columns: a node drag or a plain click changes one or two
    // ids, so only their cells are looked up, and the edge rows are skipped
    // entirely when no edge's selection changed. Past DELTA_LOOKUP_LIMIT changed
    // ids (a brush stroke selecting hundreds of nodes) the per-id lookups cost
    // more than one scan of the grid, so there the scan is used instead.
    const DELTA_LOOKUP_LIMIT = 16;
    if(changedNodes && changedEdges && changedNodes.length <= DELTA_LOOKUP_LIMIT){
      for(const id of changedNodes){
        for(const input of host.querySelectorAll(`[data-node-label="${matrixAttrValue(id)}"]`)){
          toggleClass(input, 'matrix-selected', ns.has(input.dataset.nodeLabel));
        }
      }
      if(!changedEdges.length) return;
      const changedEdgeSet = new Set(changedEdges);
      for(const input of host.querySelectorAll('[data-c]')){
        const ids = (input.dataset.e || '').split(',').filter(Boolean);
        if(!ids.some(id => changedEdgeSet.has(id))) continue;
        let selected = false;
        for(let i = 0; i < ids.length; i++){ if(es.has(ids[i])){ selected = true; break; } }
        toggleClass(input, 'matrix-selected', selected);
      }
      return;
    }
    for(const input of host.querySelectorAll('[data-node-label]')){
      toggleClass(input, 'matrix-selected', ns.has(input.dataset.nodeLabel));
    }
    for(const input of host.querySelectorAll('[data-c]')){
      const ids = (input.dataset.e || '').split(',').filter(Boolean);
      let selected = false;
      for(let i = 0; i < ids.length; i++){ if(es.has(ids[i])){ selected = true; break; } }
      toggleClass(input, 'matrix-selected', selected);
    }
  }
  function selectMatrixNode(id, append=false){
    if(!nodeById(id)) return;
    setSelection([id], [], {type:'node', id}, append);
  }
  function selectMatrixCell(from, to, append=false){
    const ids = matrixCellEdgeIds(from, to);
    if(ids.length){
      setSelection([], ids, {type:'edge', id:ids[0]}, append);
    } else {
      // Empty cells have no edge to select; keep focus for editing, but clear edge selection unless appending.
      if(!append) setSelection([], [], null, false);
      updateMatrixSelectionDom();
    }
  }
  function expandSelection(directedOnly=false){
    const seeds = new Set<string>(selectedNodeIds());
    if(!seeds.size && state.selected?.type === 'edge'){
      const e = edgeById(state.selected.id); if(e){ seeds.add(e.from); seeds.add(e.to); }
    }
    if(!seeds.size){ toast(I18N.t('select_at_least_one')); return; }
    const nodes = new Set(seeds), edges = new Set(selectedEdgeIds());
    for(const e of state.edges){
      const dir = edgeDirection(e);
      const isUndirectedOrMutual = dir === 'undirected' || dir === 'mutual';
      if(directedOnly){
        if(seeds.has(e.from)){ nodes.add(e.to); edges.add(e.id); }
        else if(isUndirectedOrMutual && seeds.has(e.to)){ nodes.add(e.from); edges.add(e.id); }
      } else if(seeds.has(e.from) || seeds.has(e.to)){
        nodes.add(e.from); nodes.add(e.to); edges.add(e.id);
      }
    }
    setSelection([...nodes], [...edges], state.selected, false);
    toast(directedOnly ? I18N.t('selected_directed_adj') : I18N.t('selected_adjacent'));
  }

  function snapThresholdWorld(){
    return clamp(currentCamera().w / 70, 10, 32);
  }
  function snapPointToEnabled(x, y, ignoreId=null){
    const ignored = ignoreId instanceof Set ? ignoreId : new Set(ignoreId ? [ignoreId] : []);
    if(state.settings.snap){
      const gx = state.settings.gridSizeX || state.settings.gridSize || 40;
      const gy = state.settings.gridSizeY || state.settings.gridSize || 40;
      x = Math.round(x / gx) * gx;
      y = Math.round(y / gy) * gy;
    }
    const threshold = snapThresholdWorld();
    if(state.settings.snapX){
      let best = null, bestDist = Infinity;
      for(const n of state.nodes){
        if(ignored.has(n.id)) continue;
        const d = Math.abs(n.x - x);
        if(d < bestDist && d <= threshold){ best = n.x; bestDist = d; }
      }
      if(best !== null) x = best;
    }
    if(state.settings.snapY){
      let best = null, bestDist = Infinity;
      for(const n of state.nodes){
        if(ignored.has(n.id)) continue;
        const d = Math.abs(n.y - y);
        if(d < bestDist && d <= threshold){ best = n.y; bestDist = d; }
      }
      if(best !== null) y = best;
    }
    return {x, y};
  }

  function snapAxisValue(axis, value, ignoreId=null){
    let v = finite(value, 0);
    if(state.settings.snap){
      const g = axis === 'x' ? (state.settings.gridSizeX || state.settings.gridSize || 40) : (state.settings.gridSizeY || state.settings.gridSize || 40);
      v = Math.round(v / g) * g;
    }
    const enabled = axis === 'x' ? state.settings.snapX : state.settings.snapY;
    if(enabled){
      const threshold = snapThresholdWorld();
      let best = null, bestDist = Infinity;
      for(const n of state.nodes){
        if(n.id === ignoreId) continue;
        const candidate = axis === 'x' ? n.x : n.y;
        const d = Math.abs(candidate - v);
        if(d < bestDist && d <= threshold){ best = candidate; bestDist = d; }
      }
      if(best !== null) v = best;
    }
    return v;
  }
  function coordinateBounds(n){
    // Single pass min/max without intermediate arrays or spread — avoids O(n) allocations and call-stack blow-up on large graphs
    const vb = currentCamera();
    let minX = vb.x, maxX = vb.x + vb.w;
    let minY = vb.y, maxY = vb.y + vb.h;
    // include the edited node's own position
    if(n.x < minX) minX = n.x; if(n.x > maxX) maxX = n.x;
    if(n.y < minY) minY = n.y; if(n.y > maxY) maxY = n.y;
    for(let i=0;i<state.nodes.length;i++){
      const node = state.nodes[i];
      if(node.x < minX) minX = node.x; if(node.x > maxX) maxX = node.x;
      if(node.y < minY) minY = node.y; if(node.y > maxY) maxY = node.y;
    }
    return {
      minX: Math.floor(minX - 300), maxX: Math.ceil(maxX + 300),
      minY: Math.floor(minY - 300), maxY: Math.ceil(maxY + 300)
    };
  }

  function isPositionFree(x, y, ignoreIds=new Set()){
    const minDistance = R * 2 + 14;
    const minDist2 = minDistance * minDistance;
    // Use squared distance to avoid sqrt per node — same result, cheaper
    for(let i=0;i<state.nodes.length;i++){
      const n = state.nodes[i];
      if(ignoreIds.has(n.id)) continue;
      const dx = n.x - x, dy = n.y - y;
      if(dx*dx + dy*dy < minDist2) return false;
    }
    return true;
  }
  function findFreeNodePosition(x, y, ignoreIds=new Set()){
    if(isPositionFree(x, y, ignoreIds)) return {x, y};
    const step = R * 2 + 18;
    for(let ring=1; ring<=12; ring++){
      const radius = step * ring;
      const count = Math.max(8, ring * 10);
      const phase = (state.nodes.length % count) * Math.PI * 2 / count;
      for(let i=0; i<count; i++){
        const a = phase + i * Math.PI * 2 / count;
        const px = x + Math.cos(a) * radius;
        const py = y + Math.sin(a) * radius;
        if(isPositionFree(px, py, ignoreIds)) return {x:px, y:py};
      }
    }
    return {x:x + step * 13, y};
  }

  function applyNewNodeDefaults(n: GraphNode){
    const s = state.settings;
    // Pending custom property values from "Node placement" apply to every new
    // node (they are data, so the inherit-mode early return does not skip them).
    const pendingCustom = s.nodeCustom && typeof s.nodeCustom === 'object' ? cloneCustomMap(s.nodeCustom) : undefined;
    if(pendingCustom) n.custom = pendingCustom;
    if(s.nodeType) n.type = s.nodeType;
    else if(s.nodeDefaults?.type) n.type = s.nodeDefaults.type;
    // Inherit mode deliberately leaves visual properties unset so later
    // changes to Style-tab defaults (or the node's type style) remain live.
    if(s.inheritDefaults !== false) return;
    const d = s.nodeDefaults;
    const defType = n.type || d?.type;
    const dts = getTypeStyle(s.nodeTypeStyles, defType) || {};
    n.shape = (defType && dts.shape) ? dts.shape : s.nodeShape;
    n.color = (defType && dts.color) ? dts.color : s.nodeColor;
    n.width = (defType && dts.width != null) ? dts.width : s.nodeWidth;
    n.height = (defType && dts.height != null) ? dts.height : s.nodeHeight;
    n.strokeColor = (defType && dts.strokeColor) ? dts.strokeColor : s.nodeStrokeColor;
    n.strokeSize = (defType && dts.strokeSize != null) ? dts.strokeSize : s.nodeStrokeSize;
    n.strokeStyle = (defType && dts.strokeStyle) ? dts.strokeStyle : s.nodeStrokeStyle;
    n.labelColor = (defType && dts.labelColor) ? dts.labelColor : s.nodeLabelColor;
    n.labelFont = (defType && dts.labelFont) ? dts.labelFont : s.nodeLabelFont;
    n.labelSize = (defType && dts.labelSize != null) ? dts.labelSize : s.nodeLabelSize;
    n.labelPosition = (defType && dts.labelPosition) ? dts.labelPosition : s.nodeLabelPosition;
  }

  // Shared placement path for standalone nodes and connection endpoints.
  function createCanvasNode(x,y){
    ({x, y} = snapPointToEnabled(x, y));
    ({x, y} = findFreeNodePosition(x, y));
    ({x, y} = snapPointToEnabled(x, y));
    if(!isPositionFree(x, y)) ({x, y} = findFreeNodePosition(x, y));
    const custom = $('#nodeLabel').value.trim();
    const s = state.settings;
    const id = takeNextGraphId('n');
    const suffix = Number((id.match(/\d+$/)||[0])[0]);
    const autoNumber = Number.isSafeInteger(suffix) ? suffix : state.nodes.length + 1;
    const label = s.noLabel ? '' : (custom ? (custom.length <= 3 ? custom : custom.slice(0,80)) : labelFromNumber(autoNumber));
    const n: GraphNode = { id, label, x, y, type:'', order: state.nodes.length };
    applyNewNodeDefaults(n);
    return n;
  }
  function addNode(x,y){
    const glAppend = typeof beginGraphGlNodesAppend === 'function' ? beginGraphGlNodesAppend(state.nodes.length) : false;
    const n = createCanvasNode(x,y);
    state.nodes.push(n); setSelection([n.id], [], {type:'node', id:n.id}, false); pushHistory('add node'); queueRender(true, false);
    if(glAppend && typeof endGraphGlNodesAppend === 'function') endGraphGlNodesAppend(1);
  }
  function addConnectedNode(from, x, y){
    if(!nodeById(from)) return;
    const n = createCanvasNode(x,y);
    state.nodes.push(n);
    // addEdge records the node and edge together as one undoable action.
    addEdge(from, n.id);
  }
  function addEdge(from,to){
    if(!nodeById(from) || !nodeById(to)) return;
    const s = state.settings;
    const defEdgeType = s.edgeDefaults?.type || '';
    const effectiveType = s.edgeType || defEdgeType;
    const dir = normalizeDirection((s as any).direction ?? s.directed);
    const e: GraphEdge = { id: takeNextGraphId('e'), from, to, label: String(s.edgeLabel || '').slice(0,80), directed: dir !== 'undirected' as any, direction: dir as any, type: effectiveType };
    // Pending custom property values from "New edge defaults".
    const pendingCustom = s.edgeCustom && typeof s.edgeCustom === 'object' ? cloneCustomMap(s.edgeCustom) : undefined;
    if(pendingCustom) e.custom = pendingCustom;
    if(s.edgeWeight !== '') e.weight = String(s.edgeWeight).slice(0,50);
    if(effectiveType){
      const ts = getTypeStyle(state.settings.edgeTypeStyles, effectiveType);
      if(ts){
        if(!ts.color) e.color = s.edgeColor; else e.color = '';
        if(ts.strokeSize == null) e.strokeSize = s.edgeStrokeSize;
        if(!ts.strokeStyle) e.strokeStyle = s.edgeStrokeStyle; else e.strokeStyle = '';
        if(ts.arrowSize == null) e.arrowSize = s.edgeArrowSize ?? DEFAULT_ARROW_SIZE;
        if(!ts.labelColor) e.labelColor = s.edgeLabelColor; else e.labelColor = '';
        if(ts.labelSize == null) e.labelSize = s.edgeLabelSize;
        if(!ts.labelFont) e.labelFont = s.edgeLabelFont;
      } else {
        e.color = s.edgeColor; e.strokeSize = s.edgeStrokeSize; e.strokeStyle = s.edgeStrokeStyle; e.arrowSize = s.edgeArrowSize ?? DEFAULT_ARROW_SIZE;
        e.labelColor = s.edgeLabelColor; e.labelFont = s.edgeLabelFont; e.labelSize = s.edgeLabelSize;
      }
    } else {
      e.color = s.edgeColor; e.strokeSize = s.edgeStrokeSize; e.strokeStyle = s.edgeStrokeStyle; e.arrowSize = s.edgeArrowSize ?? DEFAULT_ARROW_SIZE;
      e.labelColor = s.edgeLabelColor; e.labelFont = s.edgeLabelFont; e.labelSize = s.edgeLabelSize;
    }
    state.edges.push(e); setSelection([], [e.id], {type:'edge', id:e.id}, false); pushHistory('add edge'); queueRender(true, false);
  }
  function flipSelectedEdges(){
    const selEdges = selectedEdgeIds();
    const eMap = selEdges.size ? indexFor(edgeIndex, state.edges) : null;
    const flipped = [];
    for(const id of selEdges){
      const e = eMap ? eMap.get(id) : edgeById(id);
      if(!e || edgeIsUndirected(e) || e.from === e.to) continue;
      [e.from, e.to] = [e.to, e.from];
      flipped.push(e);
    }
    if(!flipped.length) return;
    invalidateGraphIndex();
    // Paint the new direction in this same task (SVG only — WebGL renders on
    // the next rAF and has no SVG edge elements). Hoist the visual cache and
    // label-viewport bounds across the loop so flipping N edges does not
    // interleave N DOM writes with N getBoundingClientRect() reflows.
    if(!(typeof isWebglBackendActive === 'function' && isWebglBackendActive())){
      const vc = passVisuals || newVisualCache();
      const labelBounds = edgeLabelViewport().bounds;
      for(const e of flipped){
        const el = edgeEl(e.id);
        if(el){ setAttr(el, 'data-from', e.from); setAttr(el, 'data-to', e.to); }
        updateEdgeFast(e, vc, labelBounds);
      }
    }
    pushHistory('flip edge direction');
    markSidebarDirty();
    queueRender(true, true);
  }
  function graphCenter(nodes=state.nodes){
    if(nodes.length){
      return { x:nodes.reduce((sum,n)=>sum+n.x,0)/nodes.length, y:nodes.reduce((sum,n)=>sum+n.y,0)/nodes.length };
    }
    const vb = currentCamera();
    return { x:vb.x + vb.w/2, y:vb.y + vb.h/2 };
  }
  function circlePositionsForNewNodes(count, aroundNodes=state.nodes){
    count = Math.max(1, count|0);
    const c = graphCenter(aroundNodes.length ? aroundNodes : state.nodes);
    const radius = count === 1
      ? Math.max(130, Math.min(360, Math.sqrt(Math.max(2, state.nodes.length + 1)) * 70))
      : Math.max(120, Math.min(520, count * 26));
    const startAngle = count === 1
      ? -Math.PI / 2 + ((state.nodes.length % 12) / 12) * Math.PI * 2
      : -Math.PI / 2;
    return Array.from({length:count}, (_,i) => {
      const a = startAngle + (count === 1 ? 0 : i * Math.PI * 2 / count);
      return { x:c.x + Math.cos(a) * radius, y:c.y + Math.sin(a) * radius };
    });
  }
  function createNode(label=null, x=null, y=null){
    const id = takeNextGraphId('n');
    const suffix = Number((id.match(/\d+$/)||[0])[0]);
    const idx = Number.isSafeInteger(suffix) ? suffix : state.nodes.length + 1;
    if(x == null || y == null){
      const pos = circlePositionsForNewNodes(1)[0];
      x = pos.x; y = pos.y;
    }
    ({x, y} = findFreeNodePosition(x, y));
    const s = state.settings;
    const autoLabel = s.noLabel ? '' : (label || labelFromNumber(idx));
    const n: GraphNode = { id, label:autoLabel, x, y, type:'', order: state.nodes.length };
    applyNewNodeDefaults(n);
    return n;
  }
  function addNodeFromMatrix(){
    const previousCount = state.nodes.length;
    const glAppend = typeof beginGraphGlNodesAppend === 'function' ? beginGraphGlNodesAppend(previousCount) : false;
    const n = createNode();
    state.nodes.push(n);
    if(state.settings.matrixDimension && state.settings.matrixDimension >= previousCount){
      state.settings.matrixDimension = state.nodes.length;
    }
    setSelection([n.id], [], {type:'node', id:n.id}, false);
    pushHistory('add node from matrix');
    queueRender(true);
    if(glAppend && typeof endGraphGlNodesAppend === 'function') endGraphGlNodesAppend(1);
    toast(I18N.t('node_added_circle'));
  }
  function insertNodeFromMatrix(){
    const selected = new Set(state.selection?.nodes || []);
    if(!selected.size){ toast(I18N.t('select_matrix_labels_first')); return; }
    const selectedNodes = state.nodes.filter(n => selected.has(n.id));
    const positions = circlePositionsForNewNodes(selectedNodes.length, selectedNodes);
    let posIndex = 0;
    const newIds = [];
    const reordered = [];
    for(const node of state.nodes){
      if(selected.has(node.id)){
        const pos = positions[posIndex++];
        const inserted = createNode(null, pos.x, pos.y);
        reordered.push(inserted);
        newIds.push(inserted.id);
      }
      reordered.push(node);
    }
    state.nodes = reordered;
    if(state.settings.matrixDimension) state.settings.matrixDimension = clamp(state.settings.matrixDimension + newIds.length, 0, MATRIX_MAX_NODES);
    setSelection(newIds, [], newIds.length ? {type:'node', id:newIds[0]} : null, false);
    pushHistory('insert node before selected');
    queueRender(true);
    toast(I18N.t('inserted_n_before', {n: newIds.length}));
  }
  function setMatrixDimension(count){
    // The matrix cannot render more than MATRIX_MAX_NODES, so growing the graph
    // through this control stops there too instead of creating nodes the view
    // can never show.
    const requested = parseInt(count,10) || 0;
    count = clamp(requested, 0, MATRIX_MAX_NODES);
    if(requested > MATRIX_MAX_NODES) toast(I18N.t('matrix_cap_reached', {cap: MATRIX_MAX_NODES}));
    const current = state.nodes.length;
    state.settings.matrixDimension = count;
    if(count > current){
      const addCount = count - current;
      const positions = circlePositionsForNewNodes(addCount);
      for(let i=0; i<addCount; i++) state.nodes.push(createNode(null, positions[i].x, positions[i].y));
      pushHistory('expand matrix');
      queueRender(true);
      toast(I18N.t('matrix_expanded', {n: count}));
      return;
    }
    pushHistory('set matrix view');
    queueRender(true);
    if(count < current) toast(I18N.t('matrix_view_set', {n: count, m: current}));
    else toast(I18N.t('matrix_unchanged', {n: count}));
  }
  function setNodeLabelFromMatrix(id, label){
    const n = nodeById(id); if(!n) return;
    // If the value equals the ID fallback (label was empty) and the user did
    // not change it, keep the label empty instead of baking in the ID.
    const newLabel = String(label ?? '').slice(0,80);
    if(newLabel === id && n.label === '') return;
    n.label = newLabel;
    pushHistory('edit node label');
    queueRender(true);
  }
  // The text the matrix cell for (from,to) renders from LIVE graph state —
  // the mirror of adjacencyMatrixData's cell values. Used on blur to detect
  // editor text the browser will never report through `change`: a session
  // restored after a rebuild assigns its value programmatically, which clears
  // the input's dirty flag, so blurring it without typing again fires no
  // change event and the edit would be lost.
  function currentMatrixCellText(from: string, to: string): string {
    const vals: string[] = [];
    for(const e of state.edges){
      // Same self-loop guard adjacencyMatrixData needs: `&&` binds tighter
      // than `||`, so an undirected self-loop matched both halves and the
      // mirror reported its weight twice (7;7).
      const hit = (e.from === from && e.to === to)
        || ((edgeIsUndirected(e) || edgeDirection(e) === 'mutual') && from !== to && e.from === to && e.to === from);
      if(hit) vals.push(e.weight != null && e.weight !== '' ? e.weight : '');
    }
    return vals.join(';');
  }
  // How `setMatrixCell` turns editor text into one value per edge.
  function parseMatrixCellValues(raw: unknown): string[] {
    // `|| ''` (not `?? ''`) keeps the historical behaviour for a numeric 0.
    return String(raw || '').split(/[;,\n\r]+/).map(v => v.trim()).filter(v => v !== '');
  }
  // Display-level normalisation for the blur-time comparison: fold every
  // separator an editor accepts onto ';' and drop surrounding whitespace, but
  // KEEP the empty entries — one entry per edge is what the cell renders, and
  // how many values an editor holds decides how many edges a commit keeps.
  // Filtering the empties away made ";7" and "7" compare equal, so blur skipped
  // a commit that a plain `change` does perform (one value for two edges drops
  // the extra edge) and both edges stayed in the graph. Splitting on a SINGLE
  // separator character matters just as much: `/[;,\n\r]+/` collapses runs, so
  // "7;;" (three parallel edges) and "7;" (drop two of them) normalised to the
  // same "7" and the restored edit was dropped again.
  function normalizeMatrixCellText(raw: unknown): string {
    return String(raw ?? '').split(/[;,\n\r]/).map(v => v.trim()).join(';');
  }
  // Does `raw` (the text an editor holds) say exactly what the cell already
  // says? True means committing it could not change the graph, so a purely
  // cosmetic edit ("3 " vs "3") cannot cost a second history step and rebuild.
  function matrixCellMatchesText(from: string, to: string, raw: unknown): boolean {
    return normalizeMatrixCellText(raw) === normalizeMatrixCellText(currentMatrixCellText(from, to));
  }
  // `reselect`: whether the commit may move the selection onto the edited
  // cell's edges. Deferred commits (change/focusout microtasks) run AFTER the
  // gesture that blurred the editor has already selected something else, and
  // re-selecting there left the wrong edge selected — editing E1 and clicking
  // E2 kept E1 selected, so selection-based actions hit the wrong edge. They
  // pass `!selectionStampChanged(stampTakenWhenTheEventFired)`.
  function setMatrixCell(from, to, raw, reselect = true){
    if(!nodeById(from) || !nodeById(to)) return;
    const values = parseMatrixCellValues(raw);
    // Find existing edges for this cell (directed: from→to; undirected/mutual: either direction)
    const existing = state.edges.filter(e => (e.from === from && e.to === to) || ((edgeIsUndirected(e) || edgeDirection(e)==='mutual') && e.from === to && e.to === from));
    const s = state.settings;
    if(values.length === 0){
      // No new values — remove all existing edges for this cell
      if(existing.length){
        const existingIds = new Set(existing.map(e => e.id));
        state.edges = state.edges.filter(e => !existingIds.has(e.id));
      }
    } else if(existing.length === values.length){
      // Same number of edges — just update the weights, preserve labels and all other properties
      for(let i = 0; i < existing.length; i++){
        existing[i].weight = values[i].slice(0, 50);
      }
    } else if(existing.length > 0 && values.length > 0){
      // Different count but at least one existing edge — preserve first edge's properties,
      // update its weight, add/remove extra edges as needed
      existing[0].weight = values[0].slice(0, 50);
      // Remove extra existing edges beyond what we need
      if(existing.length > values.length){
        const toRemove = new Set(existing.slice(values.length).map(e => e.id));
        state.edges = state.edges.filter(e => !toRemove.has(e.id));
      }
      // Add new edges for remaining values, inheriting properties from the first existing edge
      const tpl = existing[0];
      for(let i = 1; i < values.length; i++){
        const inherited = cloneCustomMap(tpl.custom);
        const fresh: GraphEdge = {
          id: takeNextGraphId('e'), from, to,
          weight: values[i].slice(0, 50),
          label: tpl.label || '',
          // Carry the canonical tristate: copying only the legacy boolean turned
          // every extra weight of a mutual edge into a directed edge.
          direction: (tpl as any).direction ?? (tpl.directed ? 'directed' : 'undirected'),
          directed: tpl.directed,
          type: tpl.type || '',
          color: tpl.color || '', strokeSize: tpl.strokeSize, strokeStyle: tpl.strokeStyle, arrowSize: (tpl as any).arrowSize,
          labelColor: tpl.labelColor, labelFont: tpl.labelFont, labelSize: tpl.labelSize
        };
        if(inherited) fresh.custom = inherited;
        state.edges.push(fresh);
      }
    } else {
      // No existing edges — create new ones with default settings
      for(const weight of values){
        const dir = normalizeDirection((s as any).direction ?? s.directed);
        const e: GraphEdge = { id: takeNextGraphId('e'), from, to, weight:weight.slice(0,50), label:'', directed: dir !== 'undirected' as any, direction: dir as any, type:'' };
        // Pending custom property values from "New edge defaults", as on the canvas path.
        const pendingCustom = s.edgeCustom && typeof s.edgeCustom === 'object' ? cloneCustomMap(s.edgeCustom) : undefined;
        if(pendingCustom) e.custom = pendingCustom;
        if(s.edgeType) e.type = s.edgeType;
        const ts = getTypeStyle(state.settings.edgeTypeStyles, e.type);
        if(ts){
          if(!ts.color) e.color = s.edgeColor; else e.color = '';
          if(ts.strokeSize == null) e.strokeSize = s.edgeStrokeSize;
          if(!ts.strokeStyle) e.strokeStyle = s.edgeStrokeStyle; else e.strokeStyle = '';
          if(ts.arrowSize == null) (e as any).arrowSize = (s as any).edgeArrowSize ?? DEFAULT_ARROW_SIZE;
          if(!ts.labelColor) e.labelColor = s.edgeLabelColor; else e.labelColor = '';
          if(ts.labelSize == null) e.labelSize = s.edgeLabelSize;
          if(!ts.labelFont) e.labelFont = s.edgeLabelFont;
        } else {
          e.color = s.edgeColor; e.strokeSize = s.edgeStrokeSize; e.strokeStyle = s.edgeStrokeStyle; (e as any).arrowSize = (s as any).edgeArrowSize ?? DEFAULT_ARROW_SIZE;
          e.labelColor = s.edgeLabelColor; e.labelFont = s.edgeLabelFont; e.labelSize = s.edgeLabelSize;
        }
        state.edges.push(e);
      }
    }
    if(reselect) setSelection([], matrixCellEdgeIds(from, to), null, false);
    pushHistory('edit matrix edge');
    queueRender(true);
  }
  async function clearMatrixEdges(){
    if(!state.edges.length) return;
    if(!await uiConfirm(I18N.t('clear_matrix_edges'), {danger: true, confirmLabel: I18N.t('clear')})) return;
    state.edges = [];
    setSelection([], [], null, false);
    pushHistory('clear matrix edges');
    queueRender(true);
  }
  // === Sorting and reordering ===
  function sortNodesById(){
    const sorted = state.nodes.toSorted((a,b) => a.id.localeCompare(b.id, undefined, {numeric:true}));
    sorted.forEach((n,i) => { n.order = i; });
    state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    invalidateGraphIndex(); // order fields changed in place: sorted-nodes cache must rebuild
    pushHistory('sort nodes by id'); queueRender(true); toast(I18N.t('nodes_sorted_id'));
  }
  function sortNodesByLabel(){
    const sorted = state.nodes.toSorted((a,b) => (a.label||'').localeCompare(b.label||'', undefined, {numeric:true}));
    sorted.forEach((n,i) => { n.order = i; });
    state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    invalidateGraphIndex(); // order fields changed in place: sorted-nodes cache must rebuild
    pushHistory('sort nodes by label'); queueRender(true); toast(I18N.t('nodes_sorted_label'));
  }
  function renumberNodeOrder(){
    const sorted = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0));
    sorted.forEach((n,i) => { n.order = i; });
    state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    invalidateGraphIndex(); // order fields changed in place: sorted-nodes cache must rebuild
    pushHistory('renumber node order'); queueRender(true); saveSoon(); toast(I18N.t('node_order_renumbered'));
  }
  function moveNode(nodeId, dir){
    const sorted = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0));
    const idx = sorted.findIndex(n => n.id === nodeId);
    if(idx < 0) return;
    const newIdx = idx + dir;
    if(newIdx < 0 || newIdx >= sorted.length) return;
    const [moved] = sorted.splice(idx, 1);
    sorted.splice(newIdx, 0, moved);
    sorted.forEach((n,i) => { n.order = i; });
    state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    invalidateGraphIndex(); // order fields changed in place: sorted-nodes cache must rebuild
    pushHistory('move node'); queueRender(true); saveSoon();
  }
  function moveNodeToPosition(nodeId, newPosition){
    const sorted = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0));
    const idx = sorted.findIndex(n => n.id === nodeId);
    if(idx < 0) return;
    newPosition = clamp(Math.trunc(newPosition), 0, sorted.length - 1);
    if(idx === newPosition) return;
    const [moved] = sorted.splice(idx, 1);
    sorted.splice(newPosition, 0, moved);
    sorted.forEach((n,i) => { n.order = i; });
    state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    invalidateGraphIndex(); // order fields changed in place: sorted-nodes cache must rebuild
    pushHistory('move node to position'); queueRender(true); saveSoon();
  }
  function reverseNodeOrder(){
    const sorted = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0)).toReversed();
    sorted.forEach((n,i) => { n.order = i; });
    state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    invalidateGraphIndex(); // order fields changed in place: sorted-nodes cache must rebuild
    pushHistory('reverse node order'); queueRender(true); toast(I18N.t('nodes_reversed'));
  }
  function shuffleNodeOrder(){
    const sorted = state.nodes.toSorted((a,b) => (a.order ?? 0) - (b.order ?? 0));
    for(let i = sorted.length - 1; i > 0; i--){
      const j = Math.floor(Math.random() * (i + 1));
      [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
    }
    sorted.forEach((n,i) => { n.order = i; });
    state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    invalidateGraphIndex(); // order fields changed in place: sorted-nodes cache must rebuild
    pushHistory('shuffle node order'); queueRender(true); toast(I18N.t('nodes_shuffled'));
  }
  function sortEdgesById(){
    state.edges.sort((a,b) => a.id.localeCompare(b.id, undefined, {numeric:true}));
    invalidateGraphIndex();
    pushHistory('sort edges by id'); queueRender(true); toast(I18N.t('edges_sorted_id'));
  }
  function sortEdgesByFrom(){
    const order = id => { const n = nodeById(id); return n ? (n.order ?? 0) : 0; };
    state.edges.sort((a,b) => order(a.from) - order(b.from) || order(a.to) - order(b.to) || a.id.localeCompare(b.id, undefined, {numeric:true}));
    invalidateGraphIndex();
    pushHistory('sort edges by from'); queueRender(true); toast(I18N.t('edges_sorted_from'));
  }
  function sortEdgesByTo(){
    const order = id => { const n = nodeById(id); return n ? (n.order ?? 0) : 0; };
    state.edges.sort((a,b) => order(a.to) - order(b.to) || order(a.from) - order(b.from) || a.id.localeCompare(b.id, undefined, {numeric:true}));
    invalidateGraphIndex();
    pushHistory('sort edges by to'); queueRender(true); toast(I18N.t('edges_sorted_to'));
  }
  function moveEdge(edgeId, dir){
    const idx = state.edges.findIndex(e => e.id === edgeId);
    if(idx < 0) return;
    const newIdx = idx + dir;
    if(newIdx < 0 || newIdx >= state.edges.length) return;
    const [e] = state.edges.splice(idx, 1);
    state.edges.splice(newIdx, 0, e);
    invalidateGraphIndex();
    pushHistory('move edge'); queueRender(true); saveSoon();
  }
  function deleteSelected(){
    const nodeIds = selectedNodeIds(), edgeIds = selectedEdgeIds();
    if(!nodeIds.size && !edgeIds.size && state.selected){
      if(state.selected.type === 'node') nodeIds.add(state.selected.id); else edgeIds.add(state.selected.id);
    }
    if(!nodeIds.size && !edgeIds.size) return;
    state.nodes = state.nodes.filter(n => !nodeIds.has(n.id));
    state.edges = state.edges.filter(e => !edgeIds.has(e.id) && !nodeIds.has(e.from) && !nodeIds.has(e.to));
    state.selected = null;
    state.selection = {nodes: [], edges: []};
    invalidateSelectionCache();
    toast(I18N.t('deleted_n_m', {n: nodeIds.size, m: edgeIds.size}));
    pushHistory('delete'); queueRender(true, true);
  }

  // === Copy / Paste ===
  function cloneCustomMap(source){
    if(!source || typeof source !== 'object') return undefined;
    const out: AnyRecord = Object.create(null); // own keys only: "__proto__" must survive the clone
    for(const key of Object.keys(source)){
      const value = source[key];
      if(typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    }
    return Object.keys(out).length ? out : undefined;
  }
  // The definitions of every custom attribute referenced by the given
  // entities, so a clipboard payload can be re-instantiated in a document
  // that lacks them. Same-document pastes re-add nothing (ids already exist).
  function referencedCustomAttributes(entities){
    const used = new Set<string>();
    for(const entity of entities){
      if(isRecord(entity?.custom)) for(const key of Object.keys(entity.custom)) used.add(key);
    }
    return state.customAttributes.filter(attribute => used.has(attribute.id)).map(attribute => ({ ...attribute }));
  }
  function cloneNode(n){ const c = {...n}; const custom = cloneCustomMap(n?.custom); if(custom) c.custom = custom; else delete c.custom; return c; }
  function cloneEdge(e){ const c = {...e}; const custom = cloneCustomMap(e?.custom); if(custom) c.custom = custom; else delete c.custom; return c; }
  // Whether the latest local copy was published to the system clipboard. A
  // pending or failed write leaves the system clipboard older than the
  // in-memory payload, so pastes must not prefer it in that state. The stamp
  // identifies the copy whose payload is on the clipboard even if an older
  // write resolves later and overwrites it.
  type ClipboardStamp = { t: number; s: number; tab: string };
  // Bounds the optional pre-copy snapshot and the publish-time verification
  // read, never the paste read itself.
  const CLIPBOARD_SNAPSHOT_TIMEOUT_MS = 80;
  const CLIPBOARD_PUBLISH_TIMEOUT_MS = 250;
  const CLIPBOARD_STAMP_KEY = 'graph-editor-pro-clipboard-stamp';
  const clipboardTabId = Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
  const compareClipboardStamps = (left: any, right: any): boolean | null => {
    if(!isRecord(left) || !isRecord(right)) return null;
    if(!Number.isFinite(Number(left.t)) || !Number.isFinite(Number(right.t))) return null;
    if(Number(left.t) !== Number(right.t)) return Number(left.t) > Number(right.t);
    // Sequence numbers are only comparable within one tab. Across tabs they
    // are independent counters, so an equal timestamp stays ambiguous.
    if(left.tab === right.tab && typeof left.tab === 'string'){
      const leftSeq = Number(left.s), rightSeq = Number(right.s);
      if(Number.isFinite(leftSeq) && Number.isFinite(rightSeq) && leftSeq !== rightSeq){
        return leftSeq > rightSeq;
      }
    }
    return null;
  };
  const readGlobalClipboardStamp = (): any => {
    try { return JSON.parse(localStorage.getItem(CLIPBOARD_STAMP_KEY) || 'null'); }
    catch { return null; }
  };
  // A stamp is evidence that the matching payload was actually published.
  // Writing it early would let a failed copy invalidate an older, still valid
  // system payload for every fresh tab.
  const publishClipboardStamp = (stamp: ClipboardStamp) => {
    const current = readGlobalClipboardStamp();
    if(current && compareClipboardStamps(stamp, current) !== true) return;
    try { localStorage.setItem(CLIPBOARD_STAMP_KEY, JSON.stringify(stamp)); } catch {}
  };
  const boundedRead = async <T>(promise: Promise<T>, fallback: T, timeoutMs = CLIPBOARD_SNAPSHOT_TIMEOUT_MS): Promise<T> => {
    let timer: any = null;
    try {
      return await Promise.race([
        promise,
        new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), timeoutMs); }),
      ]);
    } finally {
      if(timer != null) clearTimeout(timer);
    }
  };

  type ClipboardWriteAttempt = {
    seq: number;
    payload: string;
    stamp: ClipboardStamp;
    staleSystemText: Promise<string | undefined>;
    issuedAtCopy: string;
    deferred: boolean;
    pendingBefore: string[];
    intentKey: string;
    failure: 'transient' | 'compatibility' | 'recovery';
  };
  let localClipboardWrite: {
    seq: number;
    state: 'pending' | 'published' | 'failed';
    stamp: ClipboardStamp;
    staleSystemText: Promise<string | undefined>;
  } | null = null;
  let localClipboardSeq = 0;
  // Publication is a single slot. Exactly one attempt can be in flight, and a
  // newer copy while that write/verification is running replaces the waiting
  // one. Nothing else emits a write, so an older payload can never land after
  // a newer one in this tab.
  const outstandingClipboardWrites = new Map<number, ClipboardWriteAttempt>();
  let queuedClipboardWrite: ClipboardWriteAttempt | null = null;
  // True while an attempt is being issued OR verified. It stays set across
  // every await so a third copy cannot slip in during the verify phase.
  let clipboardBusy = false;
  let lastIssuedClipboardText: string | null = null;


  // Web Locks provide an atomic cross-tab mutex held for the entire write.
  // A durable in-flight marker also prevents automatic recovery if the owner
  // disappears: releasing a Web Lock on document teardown is not proof that
  // the browser's clipboard operation can no longer complete.
  const CLIPBOARD_PUBLISH_KEY = 'graph-editor-pro-clipboard-publish';
  const CLIPBOARD_INFLIGHT_KEY = 'graph-editor-pro-clipboard-inflight';
  const CLIPBOARD_INTENT_PREFIX = 'graph-editor-pro-clipboard-intent-';
  const CLIPBOARD_LOCK_WAIT_MS = 30000;
  const readPublishRegistry = (): any => {
    try { return JSON.parse(localStorage.getItem(CLIPBOARD_PUBLISH_KEY) || 'null'); }
    catch { return null; }
  };
  // Each copy announces its intent before entering the lock queue. Individual
  // storage keys avoid lost read/modify/write updates between tabs. A later
  // copy records the intents already present, not an inferred timestamp order.
  function registerClipboardIntent(stamp: ClipboardStamp): { key: string; pending: string[] } | null {
    try {
      const pending: string[] = [];
      for(let i = 0; i < localStorage.length; i++){
        const key = localStorage.key(i);
        if(!key || !key.startsWith(CLIPBOARD_INTENT_PREFIX)) continue;
        const value = localStorage.getItem(key);
        if(!value) continue;
        let previous: any;
        try { previous = JSON.parse(value); } catch { continue; }
        // Abandoned entries cannot be trusted indefinitely as proof of a live
        // predecessor. Equal timestamps across tabs are ambiguous, not ordered.
        if(isRecord(previous) && typeof previous.t === 'number' &&
           Date.now() - previous.t >= 0 && Date.now() - previous.t <= CLIPBOARD_LOCK_WAIT_MS &&
           compareClipboardStamps(stamp, previous) === true){
          pending.push(JSON.stringify(previous));
        }
      }
      const key = CLIPBOARD_INTENT_PREFIX + clipboardTabId + ':' + stamp.s;
      const value = JSON.stringify(stamp);
      localStorage.setItem(key, value);
      if(localStorage.getItem(key) !== value) return null;
      return { key, pending };
    } catch { return null; }
  }
  function removeClipboardIntent(attempt: ClipboardWriteAttempt) {
    try { if(attempt.intentKey) localStorage.removeItem(attempt.intentKey); } catch {}
  }
  // Only a write this tab has issued and not yet seen settle can prove the
  // system clipboard still holds an obsolete payload of ours. Persistent
  // history (published stamps) says nothing about current user intent.
  const newestOutstandingClipboardStamp = (): ClipboardStamp | null => {
    let best: ClipboardStamp | null = null;
    for(const attempt of outstandingClipboardWrites.values()){
      if(!best || compareClipboardStamps(attempt.stamp, best) === true) best = attempt.stamp;
    }
    return best;
  };
  const publishIssuedStamp = (stamp: ClipboardStamp): boolean => {
    try {
      const record = JSON.stringify({ issued: stamp });
      localStorage.setItem(CLIPBOARD_PUBLISH_KEY, record);
      return localStorage.getItem(CLIPBOARD_PUBLISH_KEY) === record;
    } catch { return false; }
  };
  // Fail closed when durable storage is unavailable, or an abandoned owner
  // left an unresolved operation. No timeout is evidence a write is finished.
  const beginClipboardWrite = (attempt: ClipboardWriteAttempt): boolean => {
    try {
      if(localStorage.getItem(CLIPBOARD_INFLIGHT_KEY) !== null){ attempt.failure = 'recovery'; return false; }
      const marker = JSON.stringify(attempt.stamp);
      localStorage.setItem(CLIPBOARD_INFLIGHT_KEY, marker);
      const ok = localStorage.getItem(CLIPBOARD_INFLIGHT_KEY) === marker;
      if(!ok) attempt.failure = 'compatibility';
      return ok;
    } catch { attempt.failure = 'compatibility'; return false; }
  };
  const endClipboardWrite = (attempt: ClipboardWriteAttempt) => {
    try {
      if(localStorage.getItem(CLIPBOARD_INFLIGHT_KEY) === JSON.stringify(attempt.stamp)){
        localStorage.removeItem(CLIPBOARD_INFLIGHT_KEY);
      }
    } catch { /* Keeping a marker is safer than assuming recovery. */ }
  };
  // Recovery is deliberately explicit: a lock may be released on tab close
  // while its browser write can still complete. Never clear the marker merely
  // because a timeout elapsed or another tab disappeared.
  async function recoverClipboardPublication(): Promise<void> {
    const locks = navigator.locks;
    if(!locks || typeof locks.request !== 'function'){ toast(I18N.t('copy_compatibility')); return; }
    try {
      if(localStorage.getItem(CLIPBOARD_INFLIGHT_KEY) === null){ toast(I18N.t('clipboard_recovery_none')); return; }
    } catch { toast(I18N.t('copy_compatibility')); return; }
    const confirmed = await uiConfirm(I18N.t('clipboard_recovery_confirm'), {
      title: I18N.t('clipboard_recovery_button'), confirmLabel: I18N.t('clipboard_recovery_button'), danger: true,
    });
    if(!confirmed) return;
    try {
      const result = await locks.request(CLIPBOARD_PUBLISH_KEY, { ifAvailable: true }, async lock => {
        if(!lock) return 'busy';
        if(localStorage.getItem(CLIPBOARD_INFLIGHT_KEY) === null) return 'none';
        localStorage.removeItem(CLIPBOARD_INFLIGHT_KEY);
        return localStorage.getItem(CLIPBOARD_INFLIGHT_KEY) === null ? 'done' : 'unavailable';
      });
      toast(I18N.t(result === 'busy' ? 'clipboard_recovery_busy' : result === 'done' ? 'clipboard_recovery_done' :
        result === 'none' ? 'clipboard_recovery_none' : 'copy_compatibility'));
    } catch { toast(I18N.t('copy_compatibility')); }
  }
  const dropQueuedClipboardWrite = () => {
    if(!queuedClipboardWrite) return;
    const queued = queuedClipboardWrite;
    queuedClipboardWrite = null;
    removeClipboardIntent(queued);
    markClipboardAttemptFailed(queued.seq);
  };
  function markClipboardAttemptFailed(seq: number){
    outstandingClipboardWrites.delete(seq);
    if(localClipboardWrite?.seq === seq) localClipboardWrite.state = 'failed';
  }
  // Verification reads are bounded too: a stalled clipboard read must not
  // strand a waiting copy forever. "Unknown" (undefined) is never "empty".
  const boundedClipboardRead = (): Promise<string | undefined> =>
    boundedRead<string | undefined>(Promise.resolve()
      .then(() => (navigator.clipboard && typeof navigator.clipboard.readText === 'function'
        ? navigator.clipboard.readText()
        : undefined))
      .then(text => (text == null ? undefined : String(text || '')), () => undefined),
    undefined, CLIPBOARD_PUBLISH_TIMEOUT_MS);
  // Called only while the Web Lock is held. The marker is removed only after
  // the actual browser promise settles, never on a timeout.
  async function issueClipboardWrite(attempt: ClipboardWriteAttempt): Promise<boolean> {
    if(!beginClipboardWrite(attempt)) return false;
    if(!publishIssuedStamp(attempt.stamp)){
      attempt.failure = 'compatibility';
      endClipboardWrite(attempt);
      return false;
    }
    lastIssuedClipboardText = attempt.payload;
    let published = false;
    try {
      if(navigator.clipboard && typeof navigator.clipboard.writeText === 'function'){
        await navigator.clipboard.writeText(attempt.payload);
        published = true;
      }
    } catch { /* keep this copy local */ }
    finally { endClipboardWrite(attempt); }
    if(published) publishClipboardStamp(attempt.stamp);
    return published;
  }
  const stampFromClipboardText = (text: string): string => {
    try {
      const value = JSON.parse(text);
      return JSON.stringify(isRecord(value) && value.type === 'graph-editor-clipboard' ? value.clipboardStamp ?? null : null);
    } catch { return 'null'; }
  };
  // A deferred publication is safe only if the clipboard still matches the
  // snapshot or a known in-flight predecessor. Unreadable is not evidence of
  // safety. Verify *inside* the lock, not before waiting for another tab.
  async function verifyDeferredCopy(attempt: ClipboardWriteAttempt): Promise<boolean> {
    const snapshot = await boundedRead(attempt.staleSystemText, undefined);
    if(attempt.seq !== localClipboardSeq) return false;
    const current = await boundedClipboardRead();
    if(attempt.seq !== localClipboardSeq || current === undefined) return false;
    const registry = readPublishRegistry();
    const issued = JSON.stringify(isRecord(registry) ? registry.issued ?? null : null);
    const unchanged = snapshot !== undefined && current === snapshot && issued === attempt.issuedAtCopy;
    const predecessor = issued !== 'null' && stampFromClipboardText(current) === issued &&
      (issued === attempt.issuedAtCopy || attempt.pendingBefore.includes(issued));
    return unchanged || predecessor || (issued === attempt.issuedAtCopy && current === lastIssuedClipboardText);
  }
  // Obtain a real cross-context lock. The callback owns it until the write
  // settles. Waiting has a bounded cancellation, never a lock-stealing timeout.
  async function awaitPublishTurn(attempt: ClipboardWriteAttempt): Promise<boolean> {
    if(!attempt.intentKey) return false;
    const locks = navigator.locks;
    if(!locks || typeof locks.request !== 'function'){ attempt.failure = 'compatibility'; return false; }
    const run = async (deferred: boolean): Promise<boolean> => {
      if(attempt.seq !== localClipboardSeq) return false;
      const registry = readPublishRegistry();
      const issued = isRecord(registry) ? registry.issued : null;
      if(issued && compareClipboardStamps(issued, attempt.stamp) === true) return false;
      if(deferred && !(await verifyDeferredCopy(attempt))) return false;
      if(attempt.seq !== localClipboardSeq) return false;
      return issueClipboardWrite(attempt);
    };
    try {
      const immediate = await locks.request(CLIPBOARD_PUBLISH_KEY, { ifAvailable: true },
        async lock => lock ? { acquired: true, published: await run(attempt.deferred) } : { acquired: false, published: false });
      if(immediate.acquired) return immediate.published;
      if(attempt.seq !== localClipboardSeq) return false;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CLIPBOARD_LOCK_WAIT_MS);
      try {
        return await locks.request(CLIPBOARD_PUBLISH_KEY, { signal: controller.signal }, async () => {
          clearTimeout(timer);
          return run(true);
        });
      } finally { clearTimeout(timer); }
    } catch (error) {
      if((error as Error)?.name !== 'AbortError') attempt.failure = 'compatibility';
      return false;
    }
  }
  async function pumpClipboardWrites(): Promise<void> {
    if(clipboardBusy) return;
    clipboardBusy = true;
    try {
      while(queuedClipboardWrite){
        const attempt = queuedClipboardWrite;
        queuedClipboardWrite = null;
        const published = attempt.seq === localClipboardSeq && await awaitPublishTurn(attempt);
        outstandingClipboardWrites.delete(attempt.seq);
        removeClipboardIntent(attempt);
        if(localClipboardWrite?.seq === attempt.seq){
          localClipboardWrite.state = published ? 'published' : 'failed';
          if(!published) toast(I18N.t(attempt.failure === 'recovery' ? 'copy_recovery_needed' :
            attempt.failure === 'compatibility' ? 'copy_compatibility' : 'copy_local_only'));
        }
      }
    } finally { clipboardBusy = false; }
  }
  function publishClipboardCopy(attempt: ClipboardWriteAttempt): void {
    outstandingClipboardWrites.set(attempt.seq, attempt);
    dropQueuedClipboardWrite();
    attempt.deferred = clipboardBusy;
    queuedClipboardWrite = attempt;
    void pumpClipboardWrites();
  }
  // A paste read still in flight. Its generation token is invalidated by the
  // next paste command, so a hanging read can never paste a second time.
  let pasteGeneration = 0;
  let pendingSystemRead: { token: number } | null = null;
  const clipboardHas = (obj: unknown, key: string) => isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  const clipboardText = (value: unknown, max: number, trim = false) => {
    if(typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return undefined;
    const text = String(value);
    return (trim ? text.trim() : text).slice(0, max);
  };
  const clipboardFiniteNumber = (value: unknown) => {
    if(typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  const clipboardNumber = (value: unknown, min: number, max: number, integer = false) => {
    const n = clipboardFiniteNumber(value);
    if(n === undefined) return undefined;
    if(!Number.isFinite(n)) return undefined;
    return clamp(integer ? Math.trunc(n) : n, min, max);
  };
  const clipboardColor = (value: unknown) => {
    if(typeof value !== 'string') return undefined;
    const text = value;
    // '' is the editor's stored value for "unset", not a bad payload value.
    if(text === '') return '';
    return /^#[0-9a-f]{6}$/i.test(text) ? text : undefined;
  };
  const clipboardChoice = (value: unknown, allowed: readonly string[]) => {
    if(typeof value !== 'string') return undefined;
    const text = value;
    return text === '' || allowed.includes(text) ? text : undefined;
  };
  const clipboardDirection = (value: unknown) => {
    if(typeof value === 'boolean' || value === 0 || value === 1) return normalizeDirection(value);
    if(typeof value !== 'string') return undefined;
    const text = value.trim().toLowerCase();
    const aliases = ['directed', 'forward', 'true', '1', 'directed (one end)',
      'mutual', 'both', 'bidirected', 'bidirectional', 'mutual (both ends)',
      'undirected', 'none', 'false', '0', 'undirected (no ends)'];
    return aliases.includes(text) ? normalizeDirection(text) : undefined;
  };
  let skippedClipboardFields = 0;
  // Clipboard is foreign input. Only fields the app itself writes are copied,
  // and each supplied field is normalized exactly as load/sanitize would.
  // Invalid values are treated as omitted so an in-place merge cannot corrupt
  // a live entity (and cannot overwrite it with a default either).
  function sanitizeClipboardEntity(raw: unknown, kind: 'node' | 'edge'): AnyRecord | null {
    if(!isRecord(raw)) return null;
    const idText = clipboardText(raw.id, Number.MAX_SAFE_INTEGER, false);
    if(!idText) return null;
    // Same identity normalization as the loader: a payload id that would be
    // rewritten on reload must not be used to address a live entity here.
    const id = uniqueSafeId(idText, kind === 'node' ? 'n' : 'e', new Set());
    const out: AnyRecord = { id };
    const take = (key: string, normalize: (value: unknown) => unknown) => {
      if(!clipboardHas(raw, key)) return;
      const value = normalize(raw[key]);
      if(value !== undefined) out[key] = value;
      else skippedClipboardFields++;
    };
    const finiteCoordinate = clipboardFiniteNumber;
    const endpointId = (value: unknown) => {
      const text = clipboardText(value, 200, true);
      return text ? uniqueSafeId(text, 'n', new Set()) : undefined;
    };
    if(kind === 'node'){
      take('x', finiteCoordinate); take('y', finiteCoordinate);
      take('label', v => clipboardText(v, 80));
      take('shape', v => clipboardChoice(v, NODE_SHAPES));
      take('color', clipboardColor);
      take('type', v => clipboardText(v, 40));
      take('order', v => clipboardNumber(v, 0, 2147483647, true));
      take('width', v => clipboardNumber(v, 10, 300));
      take('height', v => clipboardNumber(v, 10, 300));
      take('strokeColor', clipboardColor);
      take('strokeSize', v => clipboardNumber(v, 0, 20));
      take('strokeStyle', v => clipboardChoice(v, STROKE_STYLES));
      take('labelColor', clipboardColor);
      take('labelSize', v => clipboardNumber(v, 4, 72));
      take('labelPosition', v => clipboardChoice(v, LABEL_POSITIONS));
      take('labelFont', v => clipboardText(v, 60));
    } else {
      take('from', endpointId);
      take('to', endpointId);
      take('label', v => clipboardText(v, 80));
      take('direction', clipboardDirection);
      take('directed', clipboardDirection);
      take('type', v => clipboardText(v, 40));
      take('weight', v => clipboardText(v, 50));
      take('color', clipboardColor);
      take('strokeSize', v => clipboardNumber(v, 0, 20));
      take('strokeStyle', v => clipboardChoice(v, STROKE_STYLES));
      take('arrowSize', v => clipboardNumber(v, 4, 40));
      take('labelColor', clipboardColor);
      take('labelSize', v => clipboardNumber(v, 4, 72));
      take('labelFont', v => clipboardText(v, 60));
      if(clipboardHas(out, 'direction')) out.directed = out.direction !== 'undirected';
      else if(clipboardHas(out, 'directed')){
        out.direction = normalizeDirection(out.directed);
        out.directed = out.direction !== 'undirected';
      }
    }
    if(clipboardHas(raw, 'custom')){
      const custom = cloneCustomMap(raw.custom);
      if(custom) out.custom = custom;
    }
    return out;
  }
  // clipboardData and pasteOffsetCount are defined in 10-core.ts (shared state)
  function getSelectedNodeIdsForCopy(): Set<string> {
    const ids = new Set(state.selection?.nodes || []);
    if(state.selected?.type === 'node') ids.add(state.selected.id);
    // Also include nodes that have selected edges but no nodes selected? If only edges selected, don't auto-add their endpoints — edge copy will handle
    return ids;
  }
  function getSelectedEdgeIdsForCopy(): Set<string> {
    const ids = new Set(state.selection?.edges || []);
    if(state.selected?.type === 'edge') ids.add(state.selected.id);
    return ids;
  }
  function copySelectedNodes(){
    const nodeIds = getSelectedNodeIdsForCopy();
    const edgeIds = getSelectedEdgeIdsForCopy();
    if(!nodeIds.size && !edgeIds.size){
      toast(I18N.t('nothing_to_copy'));
      return false;
    }
    // If no nodes selected but edges selected, copy those edges (both endpoints must exist on paste)
    // If nodes selected, copy nodes + edges between them + candidate external edges
    const nodes = state.nodes.filter(n => nodeIds.has(n.id)).map(cloneNode);
    const edges: GraphEdge[] = [];
    const externalEdges: GraphEdge[] = [];
    if(nodeIds.size){
      for(const e of state.edges){
        const fromIn = nodeIds.has(e.from);
        const toIn = nodeIds.has(e.to);
        const selected = edgeIds.has(e.id);
        if(fromIn && toIn){
          edges.push(cloneEdge(e));
        } else if(fromIn || toIn){
          // Incident edge: store as external candidate (preserve optionally)
          // If edge was explicitly selected, we also mark it external (it has exactly one endpoint in selection)
          // If edge was not selected but incident, we still store it as external for optional preservation
          externalEdges.push(cloneEdge(e));
        } else if(selected && !fromIn && !toIn){
          // Edge selected without its endpoints selected: treat as external requiring both endpoints exist
          externalEdges.push(cloneEdge(e));
        }
      }
      // If user explicitly selected edges whose both endpoints are in selection but edge wasn't captured above? Already captured as internal.
      // For explicitly selected internal edges, they are already in edges.
    } else {
      // No nodes selected: copy selected edges only
      for(const e of state.edges){
        if(edgeIds.has(e.id)) edges.push(cloneEdge(e));
      }
    }
    // Carry the definitions of the custom attributes this payload references,
    // so pasting into a document without them can re-create them.
    // Definitions carry identity in their origins; tokens are internal, so
    // they cross the boundary in the wire spelling (decoded symmetrically on
    // paste). The in-memory payload and the system clipboard both get the
    // encoded form — a raw marker may not travel between documents.
    const customAttributes = referencedCustomAttributes([...nodes, ...edges, ...externalEdges])
      .map(attribute => attribute?.origin == null ? attribute
        : { ...attribute, origin: originForWire(attribute?.origin) });
    clipboardData = { nodes, edges, externalEdges, customAttributes };
    // Publish to the system clipboard for cross-tab paste, but remember the
    // outcome. An in-memory copy is always newer than the system clipboard
    // until this write resolves successfully.
    const writeSeq = ++localClipboardSeq;
    const stamp: ClipboardStamp = { t: Date.now(), s: writeSeq, tab: clipboardTabId };
    // Capture what the system clipboard held before this copy. If publishing
    // fails, a later, different system payload is from another tab and is
    // genuinely newer than our in-memory copy. A denied snapshot stays
    // undefined so it is never mistaken for an empty clipboard.
    let staleSystemText: Promise<string | undefined> = Promise.resolve(undefined);
    try {
      if(navigator.clipboard && typeof navigator.clipboard.readText === 'function'){
        staleSystemText = navigator.clipboard.readText().then(text => text || '', () => undefined);
      }
    } catch { staleSystemText = Promise.resolve(undefined); }
    localClipboardWrite = { seq: writeSeq, state: 'pending', stamp, staleSystemText };
    try {
      const payload = JSON.stringify({ type: 'graph-editor-clipboard', nodes, edges, externalEdges, customAttributes, clipboardStamp: stamp });
      const registry = readPublishRegistry();
      const intent = registerClipboardIntent(stamp);
      const attempt: ClipboardWriteAttempt = {
        seq: writeSeq, payload, stamp, staleSystemText, deferred: false,
        issuedAtCopy: JSON.stringify(isRecord(registry) ? registry.issued ?? null : null),
        pendingBefore: intent?.pending ?? [], intentKey: intent?.key ?? '',
        failure: intent ? 'transient' : 'compatibility',
      };
      outstandingClipboardWrites.set(writeSeq, attempt);
      if(navigator.clipboard && typeof navigator.clipboard.writeText === 'function'){
        publishClipboardCopy(attempt);
      } else {
        removeClipboardIntent(attempt);
        outstandingClipboardWrites.delete(writeSeq);
        localClipboardWrite.state = 'failed';
      }
    } catch {
      outstandingClipboardWrites.delete(writeSeq);
      if(localClipboardWrite?.seq === writeSeq) localClipboardWrite.state = 'failed';
    }
    // Try to use copyText helper if available
    if(nodes.length || edges.length || externalEdges.length){
      const internalCount = edges.length;
      const externalCount = externalEdges.length;
      const totalEdges = internalCount + externalCount;
      if(nodes.length) toast(I18N.t('copied_n_m', {n: nodes.length, m: totalEdges}) || `Copied ${nodes.length} node(s), ${totalEdges} edge(s)`);
      else toast(I18N.t('copied_edges', {n: edges.length}) || `Copied ${edges.length} edge(s)`);
    }
    // Update command states (paste now available)
    updateCommandStates();
    return true;
  }
  function cutSelectedNodes(){
    if(!copySelectedNodes()) return;
    deleteSelected();
  }
  function duplicateSelectedNodes(){
    if(!copySelectedNodes()) return;
    pasteClipboardInternal();
  }
  function pasteClipboardInternal(fromSystemClipboard?: AnyRecord | null, options?: { exact?: boolean }){
    // 'exact' is the in-place paste: no offset, no collision reshuffle, and
    // carried ids that already exist update the entity in place instead of
    // creating a second copy of it.
    const exactPaste = options?.exact === true;
    skippedClipboardFields = 0;
    // Clone the clipboard entities — the definition resolution below may
    // remap or coerce their custom values, which must never leak back into
    // the clipboard (a second paste has to start from the copied originals).
    const cloneClipboardNode = (raw: AnyRecord): GraphNode => {
      const c = cloneNode(raw);
      if('type' in c) c.type = sanitizeEntityType(c.type);
      return c;
    };
    const cloneClipboardEdge = (raw: AnyRecord): GraphEdge => {
      const c = cloneEdge(raw);
      if('type' in c) c.type = sanitizeEntityType(c.type);
      return c;
    };
    // Keep endpoint provenance separate from normalized IDs: a foreign host
    // ID can equal the normalized ID allocated to a different carried node.
    const carriedEndpoints = new WeakMap<AnyRecord, Set<string>>();
    const cloneClipboardData = (src: AnyRecord) => {
      // Keep the raw namespace until all node identities are allocated. Two
      // different raw ids can normalize to the same base; like the loader,
      // allocate unique ids and map each raw endpoint to its own node.
      const usedNodeIds = new Set<string>();
      const nodeReferences = new Map<string, string>();
      const nodes = (Array.isArray(src.nodes) ? src.nodes : []).filter(isRecord)
        .map((raw: AnyRecord) => {
          const node = sanitizeClipboardEntity(cloneClipboardNode(raw), 'node');
          const rawId = clipboardText(raw.id, Number.MAX_SAFE_INTEGER, false);
          if(!node || !rawId) return null;
          node.id = uniqueSafeId(rawId, 'n', usedNodeIds);
          if(!nodeReferences.has(rawId)) nodeReferences.set(rawId, node.id);
          return node;
        }).filter((n): n is AnyRecord => n !== null);
      const readEdges = (entries: unknown) => (Array.isArray(entries) ? entries : []).filter(isRecord)
        .map((raw: AnyRecord) => {
          const edge = sanitizeClipboardEntity(cloneClipboardEdge(raw), 'edge');
          if(!edge) return null;
          const carried = new Set<string>();
          carriedEndpoints.set(edge, carried);
          for(const endpoint of ['from', 'to']){
            if(!clipboardHas(raw, endpoint)) continue;
            const rawId = clipboardText(raw[endpoint], Number.MAX_SAFE_INTEGER, false);
            // Never normalize a foreign endpoint into the host namespace.
            // A supplied unresolved endpoint stays supplied and fails the
            // fate check, even for an existing edge in exact-paste mode.
            if(rawId != null && nodeReferences.has(rawId)) carried.add(endpoint);
            edge[endpoint] = rawId == null ? '' : nodeReferences.get(rawId) ?? rawId;
          }
          return edge;
        }).filter((e): e is AnyRecord => e !== null);
      return {
        nodes,
        edges: readEdges(src.edges),
        externalEdges: readEdges(src.externalEdges),
        customAttributes: (Array.isArray(src.customAttributes) ? src.customAttributes : [])
          .filter(isRecord).map((def: AnyRecord) => ({ ...def })),
      };
    };
    let data = null;
    if(fromSystemClipboard && fromSystemClipboard.type === 'graph-editor-clipboard'){
      data = cloneClipboardData(fromSystemClipboard);
    } else if(clipboardData){
      data = cloneClipboardData(clipboardData);
    }
    if(skippedClipboardFields) toast(I18N.t('paste_invalid_fields', {n: skippedClipboardFields}));
    if(!data || (!data.nodes.length && !data.edges.length && !data.externalEdges.length)){
      toast(I18N.t('clipboard_empty'));
      return false;
    }
    const preserveExternal = state.settings.copyPreserveExternal !== false;
    // Plan which entities will really be pasted BEFORE resolving custom
    // definitions: a definition for a node/edge dropped by the document cap
    // would otherwise be added to the document with no entity to use it.
    const nodeCapacity = Math.max(0, MAX_GRAPH_NODES - state.nodes.length);
    const edgeCapacity = Math.max(0, MAX_GRAPH_EDGES - state.edges.length);
    let droppedNodes = 0, droppedEdges = 0;
    const reportDropped = () => {
      if(droppedNodes) toast(I18N.t('paste_cap_nodes', {n: droppedNodes, limit: MAX_GRAPH_NODES}));
      if(droppedEdges) toast(I18N.t('paste_cap_edges', {n: droppedEdges, limit: MAX_GRAPH_EDGES}));
    };
    const originalExistingNodeIds = new Set(state.nodes.map(n => n.id));
    const originalExistingEdgeIds = new Set(state.edges.map(e => e.id));
    const sortedCopyNodes = [...data.nodes].sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
    const plannedNodes: AnyRecord[] = [];
    const plannedNodeIds = new Set<string>();
    // A carried node rejected by the cap must still be remembered: its id may
    // name a real node in this document, but it is NOT an external endpoint
    // for this paste — it was carried and dropped, so edges through it go too.
    const rejectedNodeIds = new Set<string>();
    let nodeSlots = nodeCapacity;
    for(const orig of sortedCopyNodes){
      const id = String(orig?.id ?? '');
      if(!id || plannedNodeIds.has(id)){ droppedNodes++; continue; }
      plannedNodeIds.add(id);
      // In exact mode an existing id is an update, so it consumes no slot.
      if(!exactPaste || !originalExistingNodeIds.has(id)){
        if(nodeSlots <= 0){ droppedNodes++; rejectedNodeIds.add(id); continue; }
        nodeSlots--;
      }
      plannedNodes.push(orig);
    }
    data.nodes = plannedNodes;
    // An endpoint's fate decides whether a carried edge will be pasted at
    // all: 'pasted' = it clones with this paste, 'existing' = it stays bound
    // to a node the document already has, 'absent' = it points nowhere and
    // the edge is dropped. Definition minting below is limited to the edges
    // that will actually materialize — a dropped edge must not leave a
    // phantom definition (and its values) behind.
    const carriedNodeIds = new Set<string>(data.nodes.map(n => String(n?.id)));
    const endpointFate = (edge: AnyRecord, endpoint: string): 'pasted' | 'existing' | 'absent' => {
      const key = String(edge?.[endpoint] ?? '');
      if(carriedEndpoints.get(edge)?.has(endpoint)){
        if(rejectedNodeIds.has(key)) return 'absent';
        return carriedNodeIds.has(key) ? 'pasted' : 'absent';
      }
      return originalExistingNodeIds.has(key) ? 'existing' : 'absent';
    };
    const edgeMaterializes = (orig: AnyRecord, isExternal: boolean): boolean => {
      if(isExternal && !preserveExternal) return false;
      // An omitted endpoint stays as it is on an existing edge; only a
      // supplied endpoint has to name a node that will exist after the paste.
      if(exactPaste && originalExistingEdgeIds.has(String(orig?.id ?? ''))){
        if(clipboardHas(orig, 'from') && endpointFate(orig, 'from') === 'absent') return false;
        if(clipboardHas(orig, 'to') && endpointFate(orig, 'to') === 'absent') return false;
        return true;
      }
      const fs = endpointFate(orig, 'from'), ts = endpointFate(orig, 'to');
      if(fs === 'pasted' && ts === 'pasted') return true;
      if(fs === 'absent' || ts === 'absent') return false;
      if(fs === 'existing' && ts === 'existing') return true;
      // Exactly one pasted side: an external edge reaching into the document.
      return preserveExternal;
    };
    const candidateEdges = [
      ...data.edges.filter(e => edgeMaterializes(e, false)).map(e => ({ entity: e })),
      ...(data.externalEdges || []).filter(e => edgeMaterializes(e, true)).map(e => ({ entity: e })),
    ];
    const plannedEdgeIds = new Set<string>();
    const plannedEdges: AnyRecord[] = [];
    let edgeSlots = edgeCapacity;
    for(const { entity: orig } of candidateEdges){
      const id = String(orig?.id ?? '');
      if(!id || plannedEdgeIds.has(id)){ droppedEdges++; continue; }
      plannedEdgeIds.add(id);
      // Updating an existing edge consumes no capacity; only new edges do.
      if(!exactPaste || !originalExistingEdgeIds.has(id)){
        if(edgeSlots <= 0){ droppedEdges++; continue; }
        edgeSlots--;
      }
      plannedEdges.push(orig);
    }
    const materializedEdges = plannedEdges.map(entity => ({ entity }));
    // Re-create carried custom-attribute definitions this document lacks.
    // Definitions are resolved per (id, scope) PAIR, not by id alone: an
    // existing definition with the same id but a different scope cannot
    // display or export the pasted values, so in that case the carried
    // definition is re-created under a fresh unique id and the carried values
    // are remapped to it (lossless). Same-pair definitions merge (the
    // existing one wins). Definitions beyond the definition cap are skipped with a
    // toast and their values are dropped, as on any other load path.
    const carriedDefs = (Array.isArray(data.customAttributes) ? data.customAttributes : [])
      .filter(isRecord)
      .map(def => {
        // Lookups against the payload's value keys must use the ORIGINAL
        // key — it can be arbitrarily long. Definition ids are capped at
        // 128 by the sanitizer, so a destination id over-long is minted at
        // creation time from the capped base, never by bisecting the key
        // here (two keys sharing the first 128 chars are different
        // properties — they may not collapse onto one definition).
        const fullId = String(def.id ?? '').trim();
        const id = fullId;
        const scope = ['graph','node','edge','all'].includes(String(def.scope)) ? String(def.scope) : 'node';
        const type = CUSTOM_ATTRIBUTE_TYPES.includes(String(def.type)) ? String(def.type) : 'string';
        if(!id) return null;
        const name = String(def.name ?? '').trim().slice(0, 128);
        // The origin is identity data (the carried key id the definition was
        // minted from) — stored in full up to the identity bound, then as a
        // fingerprint of the full string. The clipboard is foreign input: the
        // wire spellings decode, raw marker-shaped input may not mint a token.
        const origin = originFromForeign((def as AnyRecord).origin);
        return { id, scope: scope as 'graph' | 'node' | 'edge' | 'all', type, ...(name ? { name } : {}), ...(origin ? { origin } : {}) };
      })
      .filter((def): def is { id: string; scope: 'graph' | 'node' | 'edge' | 'all'; type: string; name?: string; origin?: string } => def !== null);
    const defsByPair = new Map(state.customAttributes.map(attribute => [attribute.id + '|' + attribute.scope, attribute]));
    const existingPairs = new Set(defsByPair.keys());
    const carriedByPair = new Map<string, { id: string; scope: 'graph' | 'node' | 'edge' | 'all'; type: string; name?: string; origin?: string }>(carriedDefs.map(def => [def.id + '|' + def.scope, def]));
    const carriedScopeById = new Map<string, 'graph' | 'node' | 'edge' | 'all'>(carriedDefs.map(def => [def.id, def.scope]));
    const carriedTypeById = new Map<string, string>(carriedDefs.map(def => [def.id, def.type]));
    // Ids that may not be handed out during this paste. A pair's own carried
    // id stays available for its own direct creation; every existing
    // definition, every carried id (another pair's creation target) and every
    // definition created here is off-limits for minting a fresh unique id.
    const createdIds = new Set(state.customAttributes.map(attribute => attribute.id));
    const mintTaken = new Set([...createdIds, ...carriedTypeById.keys()]);
    let remaining = Math.max(0, CUSTOM_DEFINITIONS_MAX - state.customAttributes.length);
    let skipped = 0;
    let renamed = 0;
    const failedPairs = new Set<string>();
    // Per-paste resolution cache: ensurePair runs once per key per entity,
    // but a freshly created/reused definition only reaches state after the
    // loop — so the pair must be marked resolved here or the second node in
    // the same payload would mint a duplicate.
    const handledPairs = new Set<string>();
    // One paste = one pass: a definition reused here for one carried property
    // may not be claimed by another (distinct ids, same recorded name) — the
    // later remap would overwrite the earlier property's values with its own.
    const claimed = new Set<string>();
    const renameByPair = new Map<string, string>();
    const defsToAdd: { id: string; scope: 'node' | 'edge' | 'all'; type: string; name?: string; origin?: string }[] = [];
    const addDef = (newId: string, scope: 'node' | 'edge' | 'all', type: string, carriedOrigin: string, provenance?: { name: string }) => {
      defsToAdd.push({ id: newId, scope, type, origin: carriedOrigin, ...provenance });
      existingPairs.add(newId + '|' + scope);
      createdIds.add(newId);
      mintTaken.add(newId);
    };
    // Two definitions sharing id+scope are the same property ONLY when both
    // carry no recorded name (created manually — nothing else to go on) or
    // both carry the same recorded one, AND both record compatible origins
    // (a re-export keeps the key id its definition was minted from; an
    // older one defaults it to the carried id). Anything else is a different
    // property sharing the id: it must be re-created under a fresh id and
    // the carried values remapped, never merged into the existing definition.
    const provenanceMatches = (existing: AnyRecord | undefined, carried: AnyRecord | undefined) => {
      const existingName = String(existing?.name ?? '').trim().toLowerCase();
      const carriedName = String(carried?.name ?? '').trim().toLowerCase();
      if(existingName || carriedName){
        if(existingName !== carriedName) return false;
      }
      // The exact-pair branch is the same identity question as the import's
      // exact-pair branch, so it applies the same rule there: both sides
      // recording conflicting origins proves a different property sharing
      // the id. An origin-less definition offers only its own id as merge
      // evidence — a carried key whose identity is a DIFFERENT string (a
      // longer foreign id, a fingerprint of one) proves nothing was shared
      // and mints instead; only an exactly-equal key id or recorded origin
      // keeps the free merge.
      const existingOrigin = String(existing?.origin ?? '').trim() || String(existing?.id ?? '').trim();
      const carriedOrigin = String(carried?.origin ?? '').trim() || literalForeignIdentity(String(carried?.id ?? '').trim());
      return existingOrigin === carriedOrigin;
    };
    const ensurePair = (id: string, scope: 'node' | 'edge' | 'all') => {
      const key = id + '|' + scope;
      if(failedPairs.has(key) || handledPairs.has(key)) return;
      if(existingPairs.has(key) && provenanceMatches(defsByPair.get(key), carriedByPair.get(key))) {
        handledPairs.add(key); // merge: existing wins
        return;
      }
      // An existing 'all' definition is the document's definition for this id
      // on every scope — a carried narrower-scope pair with matching
      // provenance merges into it (existing wins), never mints an env_1 twin.
      const allKey = id + '|all';
      if(scope !== 'all' && existingPairs.has(allKey) && provenanceMatches(defsByPair.get(allKey), carriedByPair.get(key))) {
        handledPairs.add(key); // merge: the all definition wins
        return;
      }
      // Fall through to the reuse/mint machinery: a key collision between
      // DIFFERENT properties resolves exactly like a missing pair — the mint
      // path re-creates the carried definition under a fresh id and remaps
      // the values, leaving the existing definition untouched.
      const carriedPair = carriedByPair.get(key);
      const type = carriedPair ? carriedPair.type : (carriedTypeById.get(id) || 'string');
      // A reusable mapping already exists in the document. Resolving it
      // before ANY mint decision matters twice: reuse creates no definition,
      // so it must never be blocked by a full document; and identity
      // binding must not depend on the carried id being free — a definition
      // re-created under a fresh id by an earlier import (origin = the
      // foreign key id) must be found even when the carried id itself is
      // unused here. Identity across pastes is the recorded origin (a
      // re-exported payload keeps it), with the recorded name as a guard:
      // when both sides carry a name, it must agree — a different
      // property sharing the key id must never be claimed. A definition
      // claimed by an earlier property in this paste is no longer a
      // candidate.
      const carriedName = (String(carriedPair?.name ?? '').trim() || id).toLowerCase();
      const carriedNameRaw = String(carriedPair?.name ?? '').trim().toLowerCase();
      const incOrigin = (String(carriedPair?.origin ?? '').trim() || literalForeignIdentity(String(carriedPair?.id ?? '').trim() || id));
      const nameAgreement = (a: AnyRecord | undefined) => {
        const an = String(a?.name ?? '').trim().toLowerCase();
        return !an || !carriedNameRaw || an === carriedNameRaw;
      };
      const scopeCovered = (a: AnyRecord | undefined) => a?.scope === scope || a?.scope === 'all';
      const prior = state.customAttributes.find(attribute =>
        scopeCovered(attribute as AnyRecord) && !carriedTypeById.has(attribute.id)
        && !claimed.has(attribute.id + '|' + attribute.scope)
        && attribute.origin && String(attribute.origin) === incOrigin
        && nameAgreement(attribute as AnyRecord))
      ?? state.customAttributes.find(attribute => {
        if(!scopeCovered(attribute as AnyRecord)) return false;
        if(carriedTypeById.has(attribute.id)) return false;
        if(claimed.has(attribute.id + '|' + attribute.scope)) return false;
        // The recorded-name rule binds only origin-less definitions (created
        // manually); a provenance-tracked definition belongs to a specific
        // key id and may not drift onto a different one.
        if(String((attribute as AnyRecord).origin ?? '').trim()) return false;
        return String(attribute.name ?? '').trim().toLowerCase() === carriedName;
      });
      if(prior){
        renameByPair.set(key, prior.id);
        // Claim the definition under ITS OWN scope — the exclusion scans in
        // the two candidate queries probe with the candidate's attribute.scope.
        // Claiming an 'all' definition adopted for a narrower carried pair
        // under the carried scope would leave it unclaimed for those scans,
        // and a second distinct carried property named the same would be
        // granted the same definition (its values landing on the first's).
        claimed.add(prior.id + '|' + String((prior as AnyRecord)?.scope ?? scope));
        handledPairs.add(key);
        return;
      }
      if(remaining <= 0){ failedPairs.add(key); skipped++; return; }
      if(id.length <= 128 && !createdIds.has(id)){
        remaining--;
        addDef(id, scope, type, (String(carriedPair?.origin ?? '').trim() || literalForeignIdentity(String(carriedPair?.id ?? '').trim() || id)), carriedPair?.name ? { name: carriedPair.name } : undefined);
        handledPairs.add(key);
        return;
      }
      const newId = uniqueCustomAttributeId(id, mintTaken);
      remaining--;
      renamed++;
      // Keep the carried definition's recorded name when it has one; when it
      // has none, record the carried id as the name so the next paste (or a
      // round-trip of an export of it) finds THIS definition instead of
      // minting a second one for the same property.
      addDef(newId, scope, type, (String(carriedPair?.origin ?? '').trim() || literalForeignIdentity(String(carriedPair?.id ?? '').trim() || id)), { name: carriedPair?.name || id });
      renameByPair.set(key, newId);
      handledPairs.add(key);
    };
    const ensureEntityPairs = (entities: AnyRecord[], scope: 'node' | 'edge') => {
      for(const entity of entities){
        if(!isRecord(entity?.custom)) continue;
        for(const key of Object.keys(entity.custom)){
          // A carried 'all' definition owns its values on every scope — an
          // entity value keyed by it must resolve against the 'all' pair,
          // never mint a competing per-scope twin. Other carried scopes keep
          // today's per-scope handling (a cross-scope id forks losslessly).
          ensurePair(key, carriedScopeById.get(key) === 'all' ? 'all' : scope);
        }
      }
    };
    ensureEntityPairs(data.nodes, 'node');
    ensureEntityPairs(materializedEdges.map(m => m.entity), 'edge');
    if(defsToAdd.length) state.customAttributes.push(...defsToAdd);
    // A definition minted or rebound during this paste is a document change
    // even if no entity field ends up differing — undo has to cover it.
    const definitionsChanged = defsToAdd.length > 0 || renameByPair.size > 0;
    // Discard values whose definitions could not be resolved before remapping:
    // a colliding host definition is not evidence they are the same property.
    if(renameByPair.size || failedPairs.size){
      const remapCustom = (entity: AnyRecord, scope: 'node' | 'edge') => {
        if(!isRecord(entity?.custom)) return;
        const out: Record<string, CustomAttributeValue> = Object.create(null);
        for(const [key, value] of Object.entries(entity.custom)){
          // The resolution scope must match ensureEntityPairs, especially for
          // carried 'all' definitions. A failed pair cannot bind to a host id.
          const pair = key + '|' + (carriedScopeById.get(key) === 'all' ? 'all' : scope);
          if(failedPairs.has(pair)) continue;
          out[renameByPair.get(pair) || key] = value as CustomAttributeValue;
        }
        entity.custom = out;
      };
      for(const node of data.nodes) remapCustom(node, 'node');
      for(const { entity: edge } of materializedEdges) remapCustom(edge, 'edge');
    }
    if(defsToAdd.length){ flushDeferredCustomAttributes(); renderCustomPropHosts(); }
    if(skipped) toast(I18N.t('attribute_import_skipped', { n: skipped }));
    if(renamed) toast(I18N.t('attribute_scope_renamed', { n: renamed }));
    // Coerce carried values against the definitions applicable to each
    // entity's scope. A same-id definition surviving in another scope marks
    // the value as a collapsed orphan — kept verbatim, never destroyed; an
    // id with no definition anywhere is dropped.
    const pasteAllSurvivingTypeById = customAttributeTypeMap(state.customAttributes);
    const pasteNodeTypeById = customAttributeTypeMap(state.customAttributes.filter(a => defAppliesTo(a, 'node')));
    const pasteEdgeTypeById = customAttributeTypeMap(state.customAttributes.filter(a => defAppliesTo(a, 'edge')));
    for(const entity of [...data.nodes]){
      const resolved = sanitizeCustomValues(entity?.custom, pasteNodeTypeById, pasteAllSurvivingTypeById);
      if(resolved) entity.custom = resolved; else delete entity?.custom;
    }
    for(const { entity } of materializedEdges){
      const resolved = sanitizeCustomValues(entity?.custom, pasteEdgeTypeById, pasteAllSurvivingTypeById);
      if(resolved) entity.custom = resolved; else delete entity?.custom;
    }
    if(exactPaste){
      // The DOM-free core owns the exact merge semantics. This adapter owns
      // only the clipboard/UI side effects: counters, selection, history,
      // rendering, toasts and autosave stay here.
      const result = GraphPatchCore.applyExactPatch(state, {
        nodes: data.nodes,
        edges: materializedEdges.map(m => m.entity),
      }, {
        maxNodes: MAX_GRAPH_NODES,
        maxEdges: MAX_GRAPH_EDGES,
        carriedNodeIds,
      });
      droppedNodes += result.droppedNodes;
      droppedEdges += result.droppedEdges;
      const changed = result.changed;
      const pastedNodeIds = result.pastedNodeIds;
      const pastedEdgeIds = result.pastedEdgeIds;
      if(changed || definitionsChanged){
        invalidateGraphIndex();
        pushHistory('paste in place');
      }
      if(pastedNodeIds.length || pastedEdgeIds.length){
        setSelection(pastedNodeIds, pastedEdgeIds,
          pastedNodeIds.length ? {type:'node', id: pastedNodeIds[0]} : {type:'edge', id: pastedEdgeIds[0]}, false);
      }
      queueRender(true, true);
      if(!changed && !definitionsChanged) toast(I18N.t('pasted_exact_noop'));
      else if(pastedNodeIds.length) toast(I18N.t('pasted_exact_n_m', {n: pastedNodeIds.length, m: pastedEdgeIds.length}));
      else toast(I18N.t('pasted_exact_edges', {n: pastedEdgeIds.length}));
      reportDropped();
      saveSoon();
      return true;
    } else {
      const maxOrder = state.nodes.reduce((m, n) => Math.max(m, n.order ?? 0), -1);
      let nextOrder = maxOrder + 1;
      pasteOffsetCount = (pasteOffsetCount + 1) % 20;
      const offsetDist = 40 + pasteOffsetCount * 10;
      const idMap = new Map<string, string>();
      const newNodes: GraphNode[] = [];
      const newNodeIds: string[] = [];
      const existingNodeIds = new Set(originalExistingNodeIds);
      const isFreeWithPlaced = (x:number, y:number, ignoreIds:Set<string>, placed:GraphNode[]) => {
        if(!isPositionFree(x, y, ignoreIds)) return false;
        for(const pn of placed){
          if(Math.hypot(pn.x - x, pn.y - y) < 50) return false;
        }
        return true;
      };
      const findFreeForPaste = (x:number, y:number, ignoreIds:Set<string>, placed:GraphNode[]) => {
        if(isFreeWithPlaced(x, y, ignoreIds, placed)) return {x, y};
        const step = 50;
        for(let ring=1; ring<=8; ring++){
          const radius = step * ring;
          const count = Math.max(8, ring * 8);
          for(let i=0; i<count; i++){
            const a = i * Math.PI*2 / count;
            const px = x + Math.cos(a)*radius;
            const py = y + Math.sin(a)*radius;
            if(isFreeWithPlaced(px, py, ignoreIds, placed)) return {x:px, y:py};
          }
        }
        return {x: x + 80, y: y + 80};
      };
      // data.nodes is the planned set: cap-rejected and duplicate-id entries
      // were already removed before custom definitions were resolved.
      for(const orig of data.nodes){
        let newId = orig.id;
        const used = new Set([...existingNodeIds, ...newNodeIds]);
        if(used.has(newId)){
          const allocated = allocateLocalId('n', used, state.nextNode);
          newId = allocated.id;
          state.nextNode = allocated.next;
        } else {
          state.nextNode = advanceCounterFromId(state.nextNode, newId);
        }
        idMap.set(orig.id, newId);
        const cloned: GraphNode = cloneNode({...orig, id: newId, order: nextOrder++} as GraphNode);
        let nx = finite(orig.x, 0) + offsetDist;
        let ny = finite(orig.y, 0) + offsetDist;
        // The clone is not in state.nodes yet, so nothing may be ignored:
        // ignoring every existing id (as the merged branch did) disables the
        // overlap check against the graph entirely. Already-placed clones are
        // covered by findFreeForPaste's `placed` check.
        const free = findFreeForPaste(nx, ny, new Set<string>(), newNodes);
        cloned.x = free.x;
        cloned.y = free.y;
        newNodes.push(cloned);
        newNodeIds.push(newId);
        existingNodeIds.add(newId);
      }
      const finalNewEdges: GraphEdge[] = [];
      const usedEdgeIds2 = new Set(state.edges.map(e=>e.id));
      const edgeIdMap = new Set<string>();
      const addEdgeWithNewId = (orig: GraphEdge, from: string, to: string) => {
        let nid = orig.id;
        if(usedEdgeIds2.has(nid) || edgeIdMap.has(nid)){
          const usedEdgeIds = new Set([...usedEdgeIds2, ...edgeIdMap]);
          const allocated = allocateLocalId('e', usedEdgeIds, state.nextEdge);
          nid = allocated.id;
          state.nextEdge = allocated.next;
        } else {
          state.nextEdge = advanceCounterFromId(state.nextEdge, nid);
        }
        const ce: GraphEdge = cloneEdge({...orig, id: nid, from, to} as GraphEdge);
        finalNewEdges.push(ce);
        edgeIdMap.add(nid);
        usedEdgeIds2.add(nid);
      };
      // The set was resolved before the definitions were minted; idMap now
      // agrees with it one-to-one (an endpoint maps iff it is being pasted).
      for(const { entity: orig } of materializedEdges){
        const from = String(orig.from ?? ''), to = String(orig.to ?? '');
        // A node dropped by the node cap has no clone; an edge pointing at it
        // would be dangling after reload, so it is dropped here as well.
        const carried = carriedEndpoints.get(orig);
        if((carried?.has('from') && !idMap.has(from)) ||
           (carried?.has('to') && !idMap.has(to))){ droppedEdges++; continue; }
        if(finalNewEdges.length >= edgeCapacity){ droppedEdges++; continue; }
        const nf = carried?.has('from') ? idMap.get(from) : undefined;
        const nt = carried?.has('to') ? idMap.get(to) : undefined;
        addEdgeWithNewId(orig as GraphEdge, nf ?? orig.from, nt ?? orig.to);
      }
      if(newNodes.length) state.nodes.push(...newNodes);
      if(finalNewEdges.length) state.edges.push(...finalNewEdges);
      state.nodes.sort((a,b) => (a.order ?? 0) - (b.order ?? 0));
      if(finalNewEdges.length) invalidateGraphIndex();
      const selNodes = newNodes.map(n=>n.id);
      const selEdges = finalNewEdges.map(e=>e.id);
      if(selNodes.length || selEdges.length){
        setSelection(selNodes, selEdges, selNodes.length ? {type:'node', id: selNodes[0]} : (selEdges.length ? {type:'edge', id: selEdges[0]} : null), false);
      }
      pushHistory('paste'); queueRender(true, true);
      const totalPastedEdges = finalNewEdges.length;
      if(newNodes.length) toast(I18N.t('pasted_n_m', {n: newNodes.length, m: totalPastedEdges}) || `Pasted ${newNodes.length} node(s), ${totalPastedEdges} edge(s)`);
      else if(totalPastedEdges) toast(I18N.t('pasted_edges', {n: totalPastedEdges}) || `Pasted ${totalPastedEdges} edge(s)`);
      reportDropped();
      saveSoon();
      return true;
    }
  }
  async function pasteFromClipboardSource(exact: boolean){
    const hasInternal = Boolean(clipboardData &&
      (clipboardData.nodes.length || clipboardData.edges.length || clipboardData.externalEdges.length));
    if(pendingSystemRead){
      // Supersede the in-flight command. Another paste is still a request to
      // read the CURRENT system clipboard, never an implicit request to use
      // the older local copy.
      pasteGeneration++;
      pendingSystemRead = null;
    }
    const token = ++pasteGeneration;
    const pending = { token };
    // Keep the marker for the whole command: the snapshot wait below is just
    // as cancellable as the clipboard read itself.
    pendingSystemRead = pending;
    try {
      const outcome: any = await (async (): Promise<{ text: string } | { error: unknown }> => {
        try { return { text: (await navigator.clipboard.readText()) || '' }; }
        catch(e){ return { error: e }; }
      })();
      if(token !== pasteGeneration) return; // superseded by another paste

      let systemData: AnyRecord | null = null;
      let systemIssue: { key: string; params?: AnyRecord } | null = null;
      let text = '';
      if(outcome && outcome.error){
        systemIssue = { key:'paste_failed', params:{msg:(outcome.error as Error)?.message} };
        // Falling back to the in-memory copy is an explicit response to an
        // unavailable system clipboard, not a side effect of another paste.
        if(hasInternal){
          toast(I18N.t('paste_local_fallback'));
          pasteClipboardInternal(null, { exact });
          return;
        }
      } else {
        text = outcome?.text || '';
      }

      if(text.trim()){
        try {
          const parsed = JSON.parse(text);
          if(parsed && parsed.type === 'graph-editor-clipboard'){
            systemData = parsed;
          } else if(parsed && Array.isArray(parsed.nodes)){
            systemIssue = { key:'paste_failed', params:{msg:I18N.t('err_not_node_clipboard')} };
          } else {
            systemIssue = { key:'clipboard_empty' };
          }
        } catch(e){
          systemIssue = { key:'paste_failed', params:{msg:(e as Error).message} };
        }
      } else if(!systemIssue){
        systemIssue = { key:'clipboard_empty' };
      }

      let systemCanBeNewer = !localClipboardWrite || localClipboardWrite.state === 'published';
      let systemRejectedByStamp = false;
      if(localClipboardWrite?.state === 'failed'){
        // An unavailable snapshot gives no ordering evidence: keep the local
        // copy authoritative rather than letting an old legacy payload win.
        const staleText = await boundedRead<string | undefined>(localClipboardWrite.staleSystemText, undefined);
        if(token !== pasteGeneration) return; // cancelled during the snapshot wait
        systemCanBeNewer = staleText !== undefined && text !== staleText;
      }
      // A genuinely newer stamped payload wins over any local write. Only a
      // KNOWN outstanding write may REJECT a payload as obsolete: once every
      // write has settled, even an older restored history item is the user's
      // current clipboard content and must stay pasteable.
      if(systemData && localClipboardWrite &&
         compareClipboardStamps(systemData.clipboardStamp, localClipboardWrite.stamp) === true){
        systemCanBeNewer = true;
      }
      const outstandingStamp = newestOutstandingClipboardStamp();
      if(systemData && outstandingStamp &&
         compareClipboardStamps(systemData.clipboardStamp, outstandingStamp) === false){
        systemCanBeNewer = false; systemRejectedByStamp = true;
      }
      if(token !== pasteGeneration) return;

      if(systemData && systemCanBeNewer && !systemRejectedByStamp){
        pasteClipboardInternal(systemData, { exact });
        toast(I18N.t('clipboard_order_warning'));
        return;
      }
      if(hasInternal){ pasteClipboardInternal(null, { exact }); return; }
      if(systemData && !systemRejectedByStamp){
        pasteClipboardInternal(systemData, { exact });
        toast(I18N.t('clipboard_order_warning'));
        return;
      }
      if(systemIssue) toast(I18N.t(systemIssue.key, systemIssue.params));
      else if(systemRejectedByStamp) toast(I18N.t('clipboard_empty'));
    } catch(error) {
      toast(I18N.t('paste_failed', {msg: (error as Error)?.message || 'Invalid clipboard data'}));
    } finally {
      if(pendingSystemRead === pending) pendingSystemRead = null;
    }
  }
  function pasteFromSystemClipboard(){ return pasteFromClipboardSource(false); }
  function pasteExactFromSystemClipboard(){ return pasteFromClipboardSource(true); }
