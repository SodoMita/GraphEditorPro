  function wirePaneResize(split: HTMLElement, first: HTMLElement, group: HTMLElement, key: string, input: HTMLInputElement){
    let drag: {
      id: number; axis: string; start: number; size: number; total: number; next: number;
      keepCanvas?: number; changed?: boolean;
    } | null = null;
    const main = key === 'canvas' ? group : group.parentElement!;
    const tracks = (ratio: number) => `minmax(0,${ratio}fr) minmax(0,${1 - ratio}fr)`;
    let frame = 0;
    const axis = () => getComputedStyle(split).getPropertyValue('--split-axis').trim();
    const position = (ev: PointerEvent, dir: string) => dir === 'x' ? ev.clientX : ev.clientY;
    const measure = () => {
      const dir = axis();
      const dimension = dir === 'x' ? 'width' : 'height';
      const style = getComputedStyle(group);
      const gap = parseFloat(dir === 'x' ? style.columnGap : style.rowGap) || 0;
      const total = (dir === 'x' ? group.clientWidth : group.clientHeight) - gap;
      return { dir, total, size: first.getBoundingClientRect()[dimension] };
    };
    const boundedRatio = (ratio: number, size: number, total: number) => {
      const min = Math.min(120 / total, 0.3);
      const initial = clamp(size / total, 0, 1);
      return clamp(ratio, Math.min(initial, min), Math.max(initial, 1 - min));
    };
    const outerShare = (dir: string) => {
      if(key !== 'data' || dir !== 'y' || !main.classList.contains('v-canvas') || main.style.getPropertyValue('--canvas-y')) return undefined;
      const height = canvasWrap.getBoundingClientRect().height;
      return height / (height + group.getBoundingClientRect().height);
    };
    const setRatio = (dir: string, ratio: number, keepCanvas?: number) => {
      // Keep the outer split in place when replacing content-sized rows.
      if(keepCanvas !== undefined) main.style.setProperty('--canvas-y', tracks(keepCanvas));
      group.style.setProperty(`--${key}-${dir}`, tracks(ratio));
      main.classList.add('panes-resized');
      if(main.style.getPropertyValue('--canvas-y')) main.classList.add('canvas-row-resized');
      if(key === 'canvas' || keepCanvas !== undefined){
        if(typeof invalidateViewportRect === 'function') invalidateViewportRect();
        applyCameraTransform(currentCamera());
      }
      if(typeof scheduleMatrixCanvasRedraw === 'function') scheduleMatrixCanvasRedraw();
      if(typeof scheduleEdgeListCanvasRedraw === 'function') scheduleEdgeListCanvasRedraw();
    };
    let editing = false;
    const sync = () => {
      const visible = split.getClientRects().length > 0;
      const { size, total } = visible ? measure() : { size: 0, total: 0 };
      input.disabled = total < 2;
      if(!input.disabled && editing) return;
      editing = false;
      const value = input.disabled ? '' : String(Math.round(clamp(size / total, 0, 1) * 1000) / 10);
      if(input.value !== value) input.value = value;
    };
    input.addEventListener('input', () => { editing = true; });
    input.addEventListener('blur', () => { editing = false; sync(); });
    input.addEventListener('change', () => {
      editing = false;
      if(split.getClientRects().length && Number.isFinite(input.valueAsNumber)){
        const { dir, size, total } = measure();
        if(total >= 2){
          setRatio(dir, boundedRatio(input.valueAsNumber / 100, size, total), outerShare(dir));
          if(key === 'canvas') applyCamera();
        }
      }
      sync();
    });
    if(typeof ResizeObserver !== 'undefined'){
      const observer = new ResizeObserver(sync);
      for(const el of [split, first, group]) observer.observe(el);
    }
    const paint = () => {
      frame = 0;
      if(!drag || main.classList.contains('no-pane-drag') || !split.getClientRects().length || axis() !== drag.axis) return;
      setRatio(drag.axis, drag.next, drag.keepCanvas);
      drag.keepCanvas = undefined;
      drag.changed = true;
    };
    split.addEventListener('pointerdown', ev => {
      if(drag || main.classList.contains('no-pane-drag') || !ev.isPrimary || ev.button !== 0) return;
      const { dir, size, total } = measure();
      if(total < 2) return;
      split.setPointerCapture(ev.pointerId);
      ev.preventDefault();
      drag = { id: ev.pointerId, axis: dir, start: position(ev, dir), size, total, next: size / total };
      drag.keepCanvas = outerShare(dir);
    });
    const move = (ev: PointerEvent) => {
      if(!drag || ev.pointerId !== drag.id) return;
      const delta = position(ev, drag.axis) - drag.start;
      const next = boundedRatio((drag.size + delta) / drag.total, drag.size, drag.total);
      if(next === drag.next || (!frame && !delta && !drag.changed)) return;
      drag.next = next;
      if(!frame) frame = requestAnimationFrame(paint);
    };
    const finish = (ev: PointerEvent) => {
      if(!drag || ev.pointerId !== drag.id) return;
      if(ev.type === 'pointerup') move(ev);
      if(frame){ cancelAnimationFrame(frame); paint(); }
      if(drag.changed && key === 'canvas') applyCamera();
      drag = null;
      sync();
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', finish);
    split.addEventListener('pointercancel', finish);
    split.addEventListener('lostpointercapture', finish);
    return sync;
  }

  function wirePaneDragSettings(main: HTMLElement){
    const enabled: HTMLInputElement = $('#paneDragEnabled');
    const size: HTMLInputElement = $('#paneDragSize');
    const key = 'graph-editor-pro-pane-drag';
    let width = size.valueAsNumber;
    const apply = () => {
      width = clamp(Math.round(Number.isFinite(size.valueAsNumber) ? size.valueAsNumber : width), 8, 64);
      size.value = String(width);
      size.disabled = !enabled.checked;
      main.style.setProperty('--pane-drag-size', `${width}px`);
      main.classList.toggle('no-pane-drag', !enabled.checked);
    };
    try{
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      if(typeof saved?.enabled === 'boolean') enabled.checked = saved.enabled;
      if(Number.isFinite(saved?.width)) size.value = String(saved.width);
    }catch{}
    apply();
    const update = () => {
      apply();
      try{ localStorage.setItem(key, JSON.stringify({ enabled: enabled.checked, width })); }catch{}
    };
    enabled.addEventListener('change', update);
    size.addEventListener('change', update);
  }

  // Enter confirms an IME composition in CJK input methods. Committing the
  // field's action from keydown in that case would apply a half-composed
  // value; keyCode 229 is the fallback signal in engines without isComposing.
  const isCommittedEnter = (ev: KeyboardEvent): boolean =>
    ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229;

  function wireUi(){
    renderCustomAttributes();
    $('#btnAddCustomAttribute').addEventListener('click', () => {
      const idInput = $('#customAttributeId');
      const id = String(idInput.value || '').trim();
      if(!id){ idInput.setCustomValidity(I18N.t('attribute_id_empty')); idInput.reportValidity(); return; }
      idInput.setCustomValidity('');
      // No id is reserved: the exporter writes definitions in their own key
      // namespace, so a definition called `direction` cannot collide with the
      // built-in key of that name.
      if(state.customAttributes.some(attribute => attribute.id === id)){ toast(I18N.t('attribute_id_duplicate')); return; }
      if(state.customAttributes.length >= CUSTOM_DEFINITIONS_MAX){ toast(I18N.t('attribute_limit_reached')); return; }
      const scopeValue = String($('#customAttributeScope').value || '');
      const scope = ['graph','node','edge','all'].includes(scopeValue) ? scopeValue : 'graph';
      const typeValue = String($('#customAttributeType').value || '');
      const type = CUSTOM_ATTRIBUTE_TYPES.includes(typeValue) ? typeValue : 'string';
      state.customAttributes.push({id, scope: scope as GraphState['customAttributes'][number]['scope'], type});
      idInput.value = '';
      flushDeferredCustomAttributes(); renderCustomPropHosts(); pushHistory('add custom attribute'); toast(I18N.t('attribute_added'));
    });
    $('#customAttributesList').addEventListener('click', async ev => {
      const button = ev.target.closest('[data-attribute-action]');
      if(!button) return;
      const row = button.closest('[data-custom-attribute]');
      const index = Number(row?.dataset.customAttribute);
      if(!Number.isInteger(index) || !state.customAttributes[index]) return;
      if(button.dataset.attributeAction === 'delete'){
        const removedId = state.customAttributes[index].id;
        state.customAttributes.splice(index, 1);
        stripCustomAttributeValues(removedId);
        flushDeferredCustomAttributes(); renderCustomPropHosts(); pushHistory('delete custom attribute'); toast(I18N.t('attribute_deleted')); return;
      }
      const oldDef = state.customAttributes[index];
      const oldId = oldDef.id, oldType = oldDef.type;
      const idInput = row.querySelector('[data-attribute-field="id"]');
      const id = String(idInput.value || '').trim();
      if(!id){ idInput.setCustomValidity(I18N.t('attribute_id_empty')); idInput.reportValidity(); return; }
      idInput.setCustomValidity('');
      if(state.customAttributes.some((attribute, itemIndex) => itemIndex !== index && attribute.id === id)){ toast(I18N.t('attribute_id_duplicate')); return; }
      const scope = row.querySelector('[data-attribute-field="scope"]').value;
      const type = row.querySelector('[data-attribute-field="type"]').value;
      const resolvedType = CUSTOM_ATTRIBUTE_TYPES.includes(type) ? type : 'string';
      const resolvedScope = ['graph','node','edge','all'].includes(scope) ? scope : 'graph';
      const oldScope = oldDef.scope;
      const scopeChanged = oldScope !== resolvedScope;
      // Growing into 'all' loses nothing: the definition starts applying
      // everywhere and the existing values stay in their stores under the
      // same id — nothing moves, nothing is discarded, no confirmation.
      // Narrowing (or moving between single scopes) drops the stores the
      // definition no longer covers — their values are counted and, after an
      // explicit danger confirmation, discarded. The one lossless exception
      // is graph -> node/edge, which promotes the graph value instead.
      const scopesOf = (s: string): string[] => s === 'all' ? ['graph','node','edge'] : [s];
      const promote = oldScope === 'graph' && (resolvedScope === 'node' || resolvedScope === 'edge');
      const lostScopes = scopeChanged ? scopesOf(oldScope).filter(s => !scopesOf(resolvedScope).includes(s)) : [];
      const lostValues = lostScopes
        .filter(s => !(promote && s === 'graph'))
        .reduce((sum, s) => sum + countCustomAttributeValues(oldId, s as 'graph' | 'node' | 'edge'), 0);
      if(lostValues > 0){
        const proceed = await uiConfirm(I18N.t('attribute_scope_values', { n: lostValues }), { danger: true, confirmLabel: I18N.t('save_attribute') });
        if(!proceed) return; // nothing changes: values, definition and history untouched
      }
      // Editing something else (type, scope) must not drop the attr.name a
      // re-created definition carries — the next export would otherwise rename
      // it back to the custom id. Renaming the definition drops both the name
      // and the origin: both belonged to the old key, and keeping the origin
      // would let a later import of an unrelated file with the same key id
      // merge its values into the renamed property.
      const nextDef = { ...oldDef, id, scope: resolvedScope, type: resolvedType } as GraphState['customAttributes'][number];
      if(oldId === id){
        if(oldDef.name) nextDef.name = oldDef.name; else delete nextDef.name;
        if((oldDef as AnyRecord).origin) nextDef.origin = (oldDef as AnyRecord).origin; else delete nextDef.origin;
      } else {
        delete nextDef.name;
        delete nextDef.origin;
      }
      state.customAttributes[index] = nextDef;
      if(oldId !== id) renameCustomAttributeValues(oldId, id);
      if(scopeChanged){
        if(promote) promoteGraphCustomAttribute(id, resolvedScope as 'node' | 'edge');
        else for(const s of lostScopes) discardCustomAttributeValues(id, s as 'graph' | 'node' | 'edge');
      }
      // A type change rewrites every stored value; values that cannot be
      // represented in the new type are dropped (undo restores all of them).
      const dropped = oldType !== resolvedType ? migrateCustomValuesForType(id, resolvedType) : 0;
      flushDeferredCustomAttributes(); renderCustomPropHosts(); pushHistory('edit custom attribute');
      toast(dropped > 0 ? I18N.t('attribute_type_changed', { n: dropped }) : I18N.t('attribute_updated'));
    });
    canvasWrap.addEventListener('selectstart', ev => { if(!isCanvasOverlayControl(ev.target)) ev.preventDefault(); });
    canvasWrap.addEventListener('contextmenu', ev => { if(!isCanvasOverlayControl(ev.target)) ev.preventDefault(); });
    canvasWrap.addEventListener('auxclick', ev => { if(!isCanvasOverlayControl(ev.target)) ev.preventDefault(); });

    // One non-modal tools surface: a bottom sheet on portrait phones and a
    // right drawer elsewhere. The uncovered graph stays fully interactive;
    // only the off-screen drawer itself becomes inert when closed.
    const sidebarEl = $('#toolsPanel');
    const menuBtn = $('#btnMenu');
    const panelCloseBtn = $('#btnPanelClose');
    let panelReturnFocus: HTMLElement | null = null;
    const panelTabs = $$('.sidebar .tab');
    const panelSections = $$('.tab-panel');
    const activePanelName = () => document.querySelector<HTMLElement>('.sidebar .tab.active')?.dataset.tab || 'edit';
    const activatePanel = (target: string) => {
      panelSections.forEach(panel => {
        const selected = panel.id === `panel-${target}`;
        panel.classList.toggle('active', selected);
        panel.setAttribute('aria-hidden', String(!selected));
      });
      panelTabs.forEach(tab => {
        const selected = tab.dataset.tab === target;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      });
      // A newly revealed panel may have deferred custom-property sections —
      // mount them now, synchronously, so the panel is complete on first paint.
      if(target === 'data') flushDeferredCustomAttributes();
      if(target === 'edit' || target === 'style') syncEditTypeLists();
      flushPendingCustomPropHosts();
    };
    // The sheet is sized by content (up to 60dvh), so its height cannot be
    // assumed in CSS. Publish the measured height as --sheet-h; the floating
    // mode switcher and tool rows lift by exactly that while it is open.
    const syncSheetHeightVar = () => {
      try{ document.documentElement.style.setProperty('--sheet-h', `${Math.max(0, sidebarEl.offsetHeight)}px`); }catch{}
    };
    if(typeof window !== 'undefined' && typeof window.ResizeObserver === 'function'){
      try{ new window.ResizeObserver(syncSheetHeightVar).observe(sidebarEl); }catch{}
    }
    const openPanels = (target = activePanelName(), trigger: HTMLElement | null = null) => {
      panelReturnFocus = trigger || document.activeElement as HTMLElement;
      activatePanel(target);
      sidebarEl.inert = false;
      sidebarEl.setAttribute('aria-hidden', 'false');
      sidebarEl.classList.add('open');
      canvasWrap.classList.add('sheet-open');
      syncSheetHeightVar();
      menuBtn.classList.add('active');
      menuBtn.setAttribute('aria-expanded', 'true');
      menuBtn.setAttribute('aria-label', I18N.t('panel_close'));
      menuBtn.title = I18N.t('panel_close');
      const activeTab = document.querySelector<HTMLElement>(`.sidebar .tab[data-tab="${target}"]`);
      activeTab?.focus({preventScroll:true});
    };
    const closePanels = (restoreFocus = true) => {
      if(!sidebarEl.classList.contains('open')) return;
      sidebarEl.classList.remove('open');
      canvasWrap.classList.remove('sheet-open');
      try{ document.documentElement.style.setProperty('--sheet-h', '0px'); }catch{}
      sidebarEl.setAttribute('aria-hidden', 'true');
      sidebarEl.inert = true;
      menuBtn.classList.remove('active');
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.setAttribute('aria-label', I18N.t('menu_open'));
      menuBtn.title = I18N.t('menu_open');
      if(restoreFocus && panelReturnFocus?.isConnected) panelReturnFocus.focus({preventScroll:true});
      panelReturnFocus = null;
    };
    panelTabs.forEach(btn => btn.addEventListener('click', () => {
      const target = btn.dataset.tab || 'edit';
      if(!sidebarEl.classList.contains('open')) openPanels(target, btn);
      else activatePanel(target);
    }));
    menuBtn.addEventListener('click', () => {
      if(sidebarEl.classList.contains('open')) closePanels();
      else openPanels(activePanelName(), menuBtn);
    });
    panelCloseBtn.addEventListener('click', () => closePanels());
    sidebarEl.addEventListener('keydown', ev => {
      if((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && (ev.target as HTMLElement)?.matches('.tab')){
        ev.preventDefault();
        const current = panelTabs.indexOf(ev.target);
        const offset = ev.key === 'ArrowRight' ? 1 : -1;
        const next = panelTabs[(current + offset + panelTabs.length) % panelTabs.length];
        activatePanel(next.dataset.tab || 'edit');
        next.focus();
      }
    });
    window.addEventListener('keydown', ev => {
      // Native dismissal or the top fallback's own handler owns Escape.
      if(ev.key !== 'Escape' || uiDialogOpen()) return;
      if(sidebarEl.classList.contains('open')){
        ev.preventDefault(); ev.stopImmediatePropagation();
        closePanels(sidebarEl.contains(document.activeElement));
      }
    });
    activatePanel('edit');

    $$('[data-mode]').forEach(btn => btn.addEventListener('click', () => setMode(btn.dataset.mode)));
    for(const btn of gizmoToolButtonList()) btn.addEventListener('click', () => setGizmoTool(btn.dataset.gizmotool));
    $$('[data-selecttool]').forEach(btn => btn.addEventListener('click', () => setSelectTool(btn.dataset.selecttool)));
    $$('[data-selectcombine]').forEach(btn => btn.addEventListener('click', () => setSelectCombine(btn.dataset.selectcombine)));
    $$('[data-hittest]').forEach(btn => btn.addEventListener('click', () => setHitTestMode(btn.dataset.hittest)));
    $('#optBrushDiameter').addEventListener('change', e => { state.settings.brushDiameter = clamp(parseInt(e.target.value,10)||80,10,400); e.target.value = state.settings.brushDiameter; pushHistory('brush diameter'); });
    $('#docTitleInput').addEventListener('input', e => { state.title = e.target.value.slice(0,80) || 'untitled'; document.title = state.title + ' · Graph Editor Pro'; saveLiveDocumentEdit(); });
    $('#docTitleInput').addEventListener('change', () => pushHistory('title'));
    // Edit-tab node placement — primary values for newly added nodes
    $('#nodeShape').addEventListener('change', e => { state.settings.nodeShape = e.target.value; pushHistory('node shape'); queueRender(false); });
    $('#nodeColor').addEventListener('input', e => { state.settings.nodeColor = e.target.value; saveLiveDocumentEdit(); });
    $('#nodeColor').addEventListener('change', () => pushHistory('node color'));
    $('#nodeWidth').addEventListener('change', e => { state.settings.nodeWidth = clamp(finite(e.target.value,50),10,300); e.target.value = state.settings.nodeWidth; pushHistory('node width'); queueRender(false); });
    $('#nodeHeight').addEventListener('change', e => { state.settings.nodeHeight = clamp(finite(e.target.value,50),10,300); e.target.value = state.settings.nodeHeight; pushHistory('node height'); queueRender(false); });
    $('#nodeStrokeColor').addEventListener('input', e => { state.settings.nodeStrokeColor = e.target.value; saveLiveDocumentEdit(); });
    $('#nodeStrokeColor').addEventListener('change', () => pushHistory('node stroke color'));
    $('#nodeStrokeSize').addEventListener('change', e => { state.settings.nodeStrokeSize = clamp(finite(e.target.value,2.2),0,20); e.target.value = state.settings.nodeStrokeSize; pushHistory('node stroke size'); queueRender(false); });
    $('#nodeStrokeStyle').addEventListener('change', e => { state.settings.nodeStrokeStyle = e.target.value; pushHistory('node stroke style'); queueRender(false); });
    $('#nodeType').addEventListener('change', e => { state.settings.nodeType = e.target.value.slice(0,40); pushHistory('node type'); saveSoon(); });
    $('#nodeLabelColor').addEventListener('input', e => { state.settings.nodeLabelColor = e.target.value; saveLiveDocumentEdit(); });
    $('#nodeLabelColor').addEventListener('change', () => pushHistory('node label color'));
    $('#nodeLabelFont').addEventListener('change', e => { state.settings.nodeLabelFont = e.target.value.slice(0,60); pushHistory('node label font'); queueRender(false); });
    $('#nodeLabelSize').addEventListener('change', e => { state.settings.nodeLabelSize = clamp(finite(e.target.value,13),4,72); e.target.value = state.settings.nodeLabelSize; pushHistory('node label size'); queueRender(false); });
    $('#nodeLabelPos').addEventListener('change', e => { state.settings.nodeLabelPosition = e.target.value; pushHistory('node label position'); queueRender(false); });
    // Edit-tab edge defaults — primary values for newly added edges
    $('#edgeWeight').addEventListener('input', e => { state.settings.edgeWeight = e.target.value; saveLiveDocumentEdit(); });
    $('#edgeLabel').addEventListener('input', e => { state.settings.edgeLabel = e.target.value; saveLiveDocumentEdit(); });
    $('#edgeType').addEventListener('change', e => { state.settings.edgeType = e.target.value.slice(0,40); pushHistory('edge type'); saveSoon(); });
    $('#edgeColor').addEventListener('input', e => { state.settings.edgeColor = e.target.value; saveLiveDocumentEdit(); });
    $('#edgeColor').addEventListener('change', () => pushHistory('edge color'));
    $('#edgeStrokeSize').addEventListener('change', e => { state.settings.edgeStrokeSize = clamp(finite(e.target.value,2.4),0,20); e.target.value = state.settings.edgeStrokeSize; pushHistory('edge stroke size'); queueRender(false); });
    $('#edgeStrokeStyle').addEventListener('change', e => { state.settings.edgeStrokeStyle = e.target.value; pushHistory('edge stroke style'); queueRender(false); });
    $('#edgeLabelColor').addEventListener('input', e => { state.settings.edgeLabelColor = e.target.value; saveLiveDocumentEdit(); });
    $('#edgeLabelColor').addEventListener('change', () => pushHistory('edge label color'));
    $('#edgeLabelFont').addEventListener('change', e => { state.settings.edgeLabelFont = e.target.value.slice(0,60); pushHistory('edge label font'); queueRender(false); });
    $('#edgeLabelSize').addEventListener('change', e => { state.settings.edgeLabelSize = clamp(finite(e.target.value,12),4,72); e.target.value = state.settings.edgeLabelSize; pushHistory('edge label size'); queueRender(false); });
    if($('#edgeArrowSize')) $('#edgeArrowSize').addEventListener('change', e => { state.settings.edgeArrowSize = clamp(finite(e.target.value, DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX); e.target.value = state.settings.edgeArrowSize; pushHistory('edge arrow size'); queueRender(true); });
    $('#edgeDirected').addEventListener('change', e => { const v = (e.target as any).value || (e.target as any).checked; const dir = normalizeDirection(v); (state.settings as any).direction = dir; state.settings.directed = dir !== 'undirected'; saveLiveDocumentEdit(); });
    $('#optAutosave').addEventListener('change', e => {
      state.settings.autosave = e.target.checked;
      persistAutosavePreference(e.target.checked);
      if(e.target.checked) saveSoon();
      pushHistory('autosave');
    });
    $('#optInheritDefaults').addEventListener('change', e => { state.settings.inheritDefaults = e.target.checked; pushHistory('inherit defaults'); });
    $('#optNoLabel').addEventListener('change', e => { state.settings.noLabel = e.target.checked; pushHistory('no label'); });
    $('#optGizmo').addEventListener('change', e => setGizmoEnabled(e.target.checked));
    $('#optSnap').addEventListener('change', e => { state.settings.snap = e.target.checked; pushHistory('snap grid'); });
    $('#optSnapX').addEventListener('change', e => { state.settings.snapX = e.target.checked; pushHistory('snap x'); });
    $('#optSnapY').addEventListener('change', e => { state.settings.snapY = e.target.checked; pushHistory('snap y'); });
    $('#optGridX').addEventListener('change', e => { state.settings.gridSizeX = clamp(parseInt(e.target.value,10)||40,5,300); state.settings.gridSize = state.settings.gridSizeX; e.target.value=state.settings.gridSizeX; pushHistory('grid width'); updateGridBackground(); });
    $('#optGridY').addEventListener('change', e => { state.settings.gridSizeY = clamp(parseInt(e.target.value,10)||40,5,300); e.target.value=state.settings.gridSizeY; pushHistory('grid height'); updateGridBackground(); });
    $('#optMatrixLimit').addEventListener('change', e => { state.settings.matrixLimit = positiveInteger(e.target.value,90); e.target.value=state.settings.matrixLimit; pushHistory('matrix limit'); queueRender(true); });
    $('#optEdgeListPageSize').addEventListener('change', e => { state.settings.edgeListPageSize = positiveInteger(e.target.value,250); e.target.value=state.settings.edgeListPageSize; edgeListRenderLimit=state.settings.edgeListPageSize; pushHistory('edge list page size'); queueRender(true); });
    const rbSel = document.getElementById('renderBackendSelect') as HTMLSelectElement | null;
    if(rbSel){
      rbSel.addEventListener('change', e => onRenderBackendSettingChanged((e.target as HTMLSelectElement).value));
    }
    $('#btnUndo').addEventListener('click', undo); $('#btnRedo').addEventListener('click', redo);
    $('#btnDelete').addEventListener('click', deleteSelected);
    // Presets overlay
    $('#btnPresets').addEventListener('click', () => togglePresetsOverlay());
    $('#btnPresetClose').addEventListener('click', () => togglePresetsOverlay(false));
    $('#presetsOverlay').addEventListener('click', ev => { if(ev.target === ev.currentTarget) togglePresetsOverlay(false); });
    presetsDialog.addEventListener('keydown', ev => {
      // Keep native Tab cycling inside the page, but leave Escape to the UA.
      // The fallback listens on document because focus may not be on a control.
      if(presetsDialog.open) cycleDialogTab(presetsDialog, ev);
    });
    $('#btnPresetSave').addEventListener('click', savePresetFromSelection);
    $('#presetsGrid').addEventListener('click', ev => {
      const del = ev.target.closest('[data-preset-del]');
      if(del){ ev.stopPropagation(); deletePreset(parseInt(del.dataset.presetDel, 10)); return; }
      const card = ev.target.closest('[data-preset-idx]');
      if(card){ applyPresetToSelection(parseInt(card.dataset.presetIdx, 10)); }
    });
    $('#btnClear').addEventListener('click', async () => { if(!state.nodes.length && !state.edges.length) return; if(await uiConfirm(I18N.t('clear_entire'), {danger: true, confirmLabel: I18N.t('clear')})){ state.nodes=[]; state.edges=[]; state.selected=null; state.selection={nodes: [], edges: []}; state.nextNode=1; state.nextEdge=1; resetEdgeListPagination(); pushHistory('clear'); queueRender(true, true); } });
    $('#btnSample').addEventListener('click', () => { closePanels(); addSample(); });
    $('#btnLang').addEventListener('click', () => { I18N.toggle(); toast(I18N.t('language_switched', {lang: I18N.langNames[I18N.current] || I18N.current})); });
    $('#langSelect').addEventListener('change', e => {
      const select = e.target as HTMLSelectElement;
      if (select.value === I18N.current) return; // уже выбран — no-op без тоста
      if (I18N.setLang(select.value)) toast(I18N.t('language_switched', {lang: I18N.langNames[I18N.current] || I18N.current}));
      else select.value = I18N.current;
    });
    $('#btnZoomIn').addEventListener('click', () => { const r=canvasViewportRect(null, true); zoomAt(.82, r.left+r.width/2, r.top+r.height/2); });
    $('#btnZoomOut').addEventListener('click', () => { const r=canvasViewportRect(null, true); zoomAt(1.22, r.left+r.width/2, r.top+r.height/2); });
    $('#btnZoomReset').addEventListener('click', resetZoom); $('#btnFit').addEventListener('click', fitView);
    $('#btnMatrixResize').addEventListener('click', () => setMatrixDimension($('#matrixSize').value));
    $('#matrixSize').addEventListener('keydown', ev => { if(isCommittedEnter(ev)) setMatrixDimension(ev.target.value); });
    $('#btnMatrixAddNode').addEventListener('click', addNodeFromMatrix);
    $('#btnMatrixInsertNode').addEventListener('click', insertNodeFromMatrix);
    $('#btnMatrixClear').addEventListener('click', clearMatrixEdges);
    $('#btnSortNodeId').addEventListener('click', sortNodesById);
    $('#btnSortNodeLabel').addEventListener('click', sortNodesByLabel);
    $('#btnSortNodeOrder').addEventListener('click', renumberNodeOrder);
    $('#btnSortEdgeId').addEventListener('click', sortEdgesById);
    $('#btnSortEdgeFrom').addEventListener('click', sortEdgesByFrom);
    $('#btnSortEdgeTo').addEventListener('click', sortEdgesByTo);
    // Visible range controls
    function applyVisibleRange(){
      const sVal = $('#visRangeStart').value;
      const eVal = $('#visRangeEnd').value;
      state.settings.visibleRange = {
        start: sVal === '' ? -1 : clamp(parseInt(sVal,10)||0, 0, 2147483647),
        end: eVal === '' ? -1 : clamp(parseInt(eVal,10)||0, 0, 2147483647)
      };
      pushHistory('visible range'); queueRender(true); saveSoon();
      const vrNote = $('#visRangeNote');
      if(vrNote){
        const total = state.nodes.length;
        const visCount = visibleNodes().length;
        vrNote.textContent = I18N.t('visible_count', {n: visCount, total});
      }
    }
    $('#btnVisRangeApply').addEventListener('click', applyVisibleRange);
    $('#btnVisRangeAll').addEventListener('click', () => {
      state.settings.visibleRange = {start:-1, end:-1};
      $('#visRangeStart').value = ''; $('#visRangeEnd').value = '';
      const vrNote = $('#visRangeNote'); if(vrNote) vrNote.textContent = '';
      pushHistory('clear visible range'); queueRender(true); saveSoon();
    });
    // Enter key in range inputs applies the range
    ['visRangeStart','visRangeEnd'].forEach(id => {
      const el = $('#'+id); if(el){ el.addEventListener('keydown', ev => { if(isCommittedEnter(ev)){ ev.preventDefault(); applyVisibleRange(); } }); }
    });
    // Edge list editing events (delegated)
    // The model value each list field renders from — the same expressions
    // patchListRow writes — so "dirty" can mean exactly "the text on screen
    // differs from the model".
    function edgeListFieldValue(t: HTMLElement, e: any): string {
      if(t.matches('.el-weight')) return e.weight ?? '';
      if(t.matches('.el-elabel')) return e.label ?? '';
      if(t.matches('.el-type')) return e.type ?? '';
      if(t.matches('.el-id')) return e.id;
      if(t.matches('.el-from')){ const a = nodeById(e.from); return a ? (a.label || a.id) : e.from; }
      if(t.matches('.el-to')){ const b = nodeById(e.to); return b ? (b.label || b.id) : e.to; }
      return (t as HTMLInputElement).value;
    }
    const edgeListHost = $('#edgeListHost');
    if(edgeListHost){
      edgeListHost.addEventListener('click', ev => {
        const t = ev.target;
        if(t.matches('#btnEdgeListMore')){ showMoreEdgeRows(); return; }
        if(t.matches('.edge-up')){ moveEdge(t.dataset.edgeId, -1); return; }
        if(t.matches('.edge-down')){ moveEdge(t.dataset.edgeId, 1); return; }
      });
      edgeListHost.addEventListener('pointerdown', ev => {
        const t = ev.target;
        if(t.matches('.edge-id, .edge-from, .edge-to, .edge-weight, .edge-elabel, .edge-type')){
          const id = t.dataset.edgeId;
          // Select the edge if not already selected — delayed so the input can focus first
          if(!isEdgeSelected(id)){ setTimeout(() => { if(!isEdgeSelected(id)) selectItem('edge', id); }, 0); }
        }
      });
      edgeListHost.addEventListener('change', ev => {
        const t = ev.target;
        if(!t.dataset || !t.dataset.edgeId) return;
        const e = edgeById(t.dataset.edgeId); if(!e) return;
        // A `change` is the commit, so whatever draft the field was holding is
        // now in the model and the field is clean again. patchListRow uses this
        // to tell "the user is mid-typing" from "the model moved underneath a
        // focused field" (Undo, import, algorithm) and only in the latter case
        // writes the model back over it.
        clearMatrixFieldDirty(t as HTMLElement);
        // Edits that DON'T change the matrix stay queueRender(false) — canvas
        // only — so the list isn't re-rendered under the user's finger. Edits
        // that DO change a matrix cell (weight, endpoints) use queueRender(true)
        // so the cell stays in sync; that is safe now because renderMatrixAndList
        // patches the list row in place and never writes over the focused field
        // (see patchListRow), instead of rebuilding #edgeListHost wholesale.
        if(t.matches('.edge-weight')){ const v = t.value.slice(0,50); if(v === '') delete e.weight; else e.weight = v; pushHistory('edit edge weight'); queueRender(true); saveSoon(); } // matrix cell text follows the weight
        else if(t.matches('.edge-elabel')){ e.label = t.value.slice(0,80); pushHistory('edit edge label'); queueRender(false); saveSoon(); }
        else if(t.matches('.edge-type')){ e.type = t.value.slice(0,40); applyTypeStyleToEdge(e); invalidateGraphIndex(); syncEditTypeLists(); pushHistory('edit edge type'); queueRender(false, true); saveSoon(); }
        else if(t.matches('.edge-directed')){ const v = (t as any).value || (t as any).checked; const dir = normalizeDirection(v); (e as any).direction = dir; (e as any).directed = dir !== 'undirected'; pushHistory('edit edge directed'); queueRender(true); saveSoon(); }
        else if(t.matches('.edge-color')){ e.color = t.value; pushHistory('edit edge color'); queueRender(false); saveSoon(); }
        else if(t.matches('.edge-stroke-style')){ e.strokeStyle = t.value || undefined; pushHistory('edit edge stroke style'); queueRender(false); saveSoon(); }
        else if(t.matches('.edge-id')){
          const newId = safeId(t.value, 'e');
          if(newId !== e.id && !state.edges.some(x => x.id === newId)){
            e.id = newId; invalidateGraphIndex(); pushHistory('edit edge id'); queueRender(false); saveSoon();
          } else { t.value = e.id; }
        }
        else if(t.matches('.edge-from') || t.matches('.edge-to')){
          const label = t.value.trim();
          const target = state.nodes.find(n => n.label === label || n.id === label);
          if(target){
            if(t.matches('.edge-from')) e.from = target.id; else e.to = target.id;
            invalidateGraphIndex();
            pushHistory('edit edge endpoint'); queueRender(true); saveSoon(); // the cell moves in the matrix
          }
        }
      });
      edgeListHost.addEventListener('input', ev => {
        const t = ev.target;
        if(!t.dataset || !t.dataset.edgeId) return;
        const e = edgeById(t.dataset.edgeId); if(!e) return;
        // `input` fires for real user edits only — the same distinction the
        // matrix host relies on. These six fields defer their commit to
        // `change`, so mark them as holding a draft; colour, direction and
        // stroke write the model immediately and never need it.
        if(t.matches && t.matches('.el-weight, .el-elabel, .el-type, .el-id, .el-from, .el-to')){
          // Mark the draft ONLY while the text actually differs from the model.
          // A keystroke that is then reverted (type "9", Backspace) leaves the
          // field equal to the model and fires no `change` — the only thing that
          // clears the mark — so an unconditional mark here was never cleared:
          // every later render kept declining to write into the field, and an
          // Undo left the row showing the pre-Undo weight permanently, through
          // blur, further renders and even a language switch.
          if((t as HTMLInputElement).value !== edgeListFieldValue(t, e)) markMatrixFieldDirty(t as HTMLElement);
          else clearMatrixFieldDirty(t as HTMLElement);
        }
        if(t.matches('.edge-color')){ e.color = t.value; queueRender(false); saveLiveDocumentEdit(); }
      });
    }
    // Open the editor for one matrix weight cell: promote the <td> to an
    // <input> when it is still a lightweight cell, unlock it and focus it.
    // Shared by the second press of the select-then-edit gesture and by the
    // dblclick fallback below, so a double-click always opens the editor
    // even when a matrix re-render between the two presses rebuilt the <td>
    // and dropped the promoted input.
    // Deferred matrix commits. The change/focusout handlers defer their work to
    // a microtask — that is how a real commit is told apart from the `change`
    // Chromium fires when a rebuild REMOVES a focused field. But one gesture can
    // open another editor for the same data in the same task (clicking a node's
    // column label while its row label blurs), and that editor would be
    // pre-filled from a model the deferred commit has not applied yet. Label
    // commits therefore register here so the gesture can flush them first; the
    // microtask then finds nothing left to do. Weight-cell commits stay purely
    // deferred: they end by demoting the field, and demoting inside the
    // pointerdown task is what the deferral was added to avoid.
    let pendingMatrixCommits: Array<() => void> = [];
    function deferMatrixCommit(run: () => void){
      pendingMatrixCommits.push(run);
      queueMicrotask(() => {
        const i = pendingMatrixCommits.indexOf(run);
        if(i === -1) return; // already flushed by the gesture that caused the blur
        pendingMatrixCommits.splice(i, 1);
        run();
      });
    }
    function flushMatrixCommits(){
      if(!pendingMatrixCommits.length) return;
      const queued = pendingMatrixCommits;
      pendingMatrixCommits = [];
      // Each queued commit is now detached from its own microtask (which no-ops
      // once the array is drained), so one that throws must not swallow the
      // rest: run them all, then re-raise the first failure.
      let failed = false;
      let failure: unknown = null;
      for(const run of queued){
        try{ run(); }
        catch(err){ if(!failed){ failed = true; failure = err; } }
      }
      if(failed) throw failure;
    }
    function beginCellEdit(cell: Element, from: string, to: string){
      let input = cell.querySelector('input.matrix-input') as HTMLInputElement | null;
      if(!input) input = promoteCellToInput(cell as HTMLElement);
      // Pre-fill from the MODEL, not from the cell's text: a commit that landed
      // a moment ago — this gesture's own blur, or an edit to the mirror cell of
      // an undirected edge — is still up to 60 ms away from re-rendering the
      // grid. Opening on the stale text made it the base of the next keystroke,
      // and the resulting draft then overwrote the commit.
      const model = currentMatrixCellText(from, to);
      if(input.value !== model){
        input.value = model;
        // The width placeholder has to keep mirroring what the cell displays.
        const ghost = cell.querySelector('span.mc-ghost');
        if(ghost) ghost.textContent = model === '' ? '0' : model;
      }
      input.readOnly = false;
      // preventScroll: the pressed cell is already in view; letting focus()
      // scroll the grid would move the table under the pointer mid-gesture.
      input.focus({ preventScroll: true });
      matrixEditCell = {type:'cell', from, to};
      clearMatrixFieldDirty(input); // a fresh session has no draft yet
      return input;
    }
    // Open the editor for one node-label field (row/column header input).
    function beginLabelEdit(el: HTMLElement, id: string){
      // Apply the commit this gesture's blur deferred BEFORE reading the model,
      // then pre-fill from the model for the same reason as beginCellEdit: a
      // keystroke typed before the rebuild used to anchor the pre-commit label
      // as a draft that later overwrote the commit (Alpha + "X" became "XA").
      flushMatrixCommits();
      const node = nodeById(id);
      if(node) (el as HTMLInputElement).value = node.label || node.id;
      unlockMatrixInput(el);
      el.focus({ preventScroll: true });
      // Which of the node's TWO label instances is open has to be part of the
      // armed state: a commit from the other instance (the row label blurred by
      // clicking the column label) must not disarm this one.
      matrixEditCell = {type:'label', id, row: !!el.closest('th.row-head')};
      clearMatrixFieldDirty(el); // a fresh session has no draft yet
    }
    // Real user edits (keystrokes, paste, cut, IME) in an open matrix field.
    // Programmatic assignment — the session restore after a rebuild, or an
    // Undo re-render — never fires `input`, which is exactly the distinction
    // the blur fallback needs to tell "text the user typed but the browser
    // will not report" from "stale text the graph has already moved past".
    $('#matrixHost').addEventListener('input', ev => {
      if((ev.currentTarget as HTMLElement).dataset.canvasRenderer === '1') return;
      const t = ev.target as HTMLInputElement;
      if(t.matches && t.matches('input') && !t.readOnly) markMatrixFieldDirty(t);
    });
    $('#matrixHost').addEventListener('pointerdown', ev => {
      // The canvas matrix renderer owns all pointer input while active. Its
      // overlay editor is an <input> inside #matrixHost, so this DOM-table
      // handler used to see it as "an open matrix editor" and blur + lock it
      // on the very press that opened it (the canvas handler runs first in
      // target phase) — and on every later press. Mouse edits in the canvas
      // matrix went nowhere, so weights could not create edges and parallel
      // weights could not be typed.
      if((ev.currentTarget as HTMLElement).dataset.canvasRenderer === '1') return;
      const t = ev.target;
      // A press INSIDE the field that is already open for editing belongs to
      // the text editor, not to the select-then-edit state machine: the
      // browser must run its native pointer behaviour so a click repositions
      // the caret and a drag selects text. preventDefault() here (or blurring
      // the field) froze the caret at its old position and killed drag
      // selection. A press anywhere else in the matrix first closes the open
      // field: blurring it fires `change` (commit) and the focusout demotion,
      // so exactly one matrix field is ever open and the grid cannot keep a
      // stale unlocked input from an earlier edit session.
      const open = document.activeElement as HTMLInputElement | null;
      const openIsEditor = !!open && !!open.matches && open.matches('#matrixHost input.matrix-input, #matrixHost input.matrix-label-input') && !open.readOnly;
      if(openIsEditor){
        // The open weight editor's own <td> counts as "inside" it (the input
        // covers the cell's padding box; only its 1px border is the <td>).
        const box = (open as Element).closest('td.mc[data-c]') || (open as Element);
        if(box === (t as Element) || box.contains(t as Node)) return;
        open.blur();
      }
      if(t.matches('[data-node-label]')){
        const id = t.dataset.nodeLabel;
        const isEditing = matrixEditCell?.type === 'label' && matrixEditCell?.id === id;
        lockAllMatrixInputs();
        if(isEditing){
          // Second click on same label — allow editing
          beginLabelEdit(t as HTMLElement, id);
        } else {
          // First click — select only, block keyboard
          ev.preventDefault();
          selectMatrixNode(id, ev.shiftKey);
          matrixEditCell = {type:'label', id, row: !!(t as Element).closest('th.row-head')};
        }
        return;
      }
      // Find the matrix cell <td> — the target may be the <td> itself or
      // an <input> inside it (after promotion for editing).
      const cell = (t as Element).closest?.('td.mc[data-c]');
      if(cell){
        const {from, to} = cellFromTo(cell);
        const isSameCell = matrixEditCell?.type === 'cell' && matrixEditCell?.from === from && matrixEditCell?.to === to;
        lockAllMatrixInputs();
        if(isSameCell){
          // Second press on the armed cell — open the editor.
          // preventDefault suppresses the compatibility mousedown/mouseup/click
          // that would otherwise race with the focus call in Chromium.
          ev.preventDefault();
          beginCellEdit(cell, from, to);
        } else {
          // First click on a cell — select only
          ev.preventDefault();
          selectMatrixCell(from, to, ev.shiftKey);
          matrixEditCell = {type:'cell', from, to};
        }
        return;
      }
    });
    // A double-click always opens the editor for the cell or label under the
    // pointer. The two-press state machine alone could miss it: a matrix
    // re-render between the presses rebuilds the <td> (dropping the promoted
    // input and the armed-cell match), and before the layout-neutral
    // promotion the table reflow moved the cell away from the second press,
    // which left the gesture selecting random neighbours instead of editing.
    $('#matrixHost').addEventListener('dblclick', ev => {
      if((ev.currentTarget as HTMLElement).dataset.canvasRenderer === '1') return;
      const t = ev.target as HTMLElement;
      if(t.matches && t.matches('[data-node-label]')){
        // Already editing this exact field? Leave it — and the browser's native
        // double-click word selection — alone. Re-opening it looked harmless
        // but cleared the field's draft mark, and a label editor restored after
        // a rebuild never fires `change`, so the following blur found no draft
        // and discarded the typed label (Alpha reverted to A). Same guard the
        // weight-cell branch below has always had.
        if(!(t as HTMLInputElement).readOnly && document.activeElement === t) return;
        ev.preventDefault();
        lockAllMatrixInputs();
        beginLabelEdit(t, t.dataset.nodeLabel);
        return;
      }
      const cell = (t as Element).closest?.('td.mc[data-c]');
      if(!cell) return;
      const input = cell.querySelector('input.matrix-input') as HTMLInputElement | null;
      if(input && !input.readOnly && cell.ownerDocument.activeElement === input) return; // already editing
      ev.preventDefault();
      lockAllMatrixInputs();
      const {from, to} = cellFromTo(cell);
      beginCellEdit(cell, from, to);
    });
    $('#matrixHost').addEventListener('change', ev => {
      if((ev.currentTarget as HTMLElement).dataset.canvasRenderer === '1') return;
      const t = ev.target;
      // The blurring gesture (if any) moves the selection right after this
      // event, before the deferred commit runs: snapshot it so the commit does
      // not steal a selection made in between.
      const selAtChange = selectionStamp();
      // Chromium fires `change` on a focused text input when a re-render
      // removes it from the DOM — and while that event is dispatched the
      // element still reports isConnected, so the check has to be deferred.
      // Re-check in a microtask: a real commit (blur, Enter) leaves the field
      // in the document; a removal-commit does not, and the session
      // capture/restore around the rebuild owns that in-progress text.
      // Treating a removal-commit as a user commit wrote half-typed text into
      // the graph, cleared the armed-cell state (defeating the restore) and
      // queued a second rebuild that destroyed the editor a fast double-click
      // had just opened somewhere else.
      // A node-label field and a weight-cell editor are mutually exclusive
      // (`matrix-label-input` vs `matrix-input`), so the two commits are
      // deferred separately: the label one goes through the flushable queue,
      // because the gesture that blurred it can open the SAME node's other
      // label instance inside this very task and must not read a model this
      // commit has not applied yet.
      if(t.matches('[data-node-label]')){
        deferMatrixCommit(() => {
          if(!(t as Node).isConnected) return;
          setNodeLabelFromMatrix(t.dataset.nodeLabel, (t as HTMLInputElement).value);
          // A label commit closes the edit session exactly like a weight
          // commit: re-lock every matrix field and drop the armed-cell state.
          // Without the reset a later SINGLE click on the same label reopened
          // the editor while a canvas selection made in between stayed in
          // force, so selection-based actions could hit the wrong node.
          lockAllMatrixInputsExcept(t as HTMLElement);
          clearMatrixFieldDirty(t as HTMLInputElement);
          // Drop the armed state only while it still describes THIS label
          // INSTANCE: the press that blurred the editor arms the field it
          // clicked (possibly the same node's other label), and this commit is
          // deferred until after that press ran.
          const row = !!(t as Element).closest('th.row-head');
          if(matrixEditCell?.type === 'label' && matrixEditCell.id === t.dataset.nodeLabel && matrixEditCell.row === row){
            matrixEditCell = null;
          }
        });
        return;
      }
      queueMicrotask(() => {
        if(!(t as Node).isConnected) return;
        // The <input> is inside a <td> — find the parent cell for from/to.
        if(t.matches && t.matches('input.matrix-input')){
          const cell = (t as Element).closest?.('td.mc[data-c]');
          if(cell){
            const {from, to} = cellFromTo(cell);
            setMatrixCell(from, to, (t as HTMLInputElement).value, !selectionStampChanged(selAtChange));
            // A commit closes the session, so the next single press on this cell
            // selects instead of reopening the editor — but only THIS cell's
            // armed state may go. The press that blurred the editor arms the
            // cell it clicked before this deferred commit runs; clearing
            // unconditionally made switching cells take a third click (select,
            // select again, then finally edit).
            if(matrixEditCell?.type === 'cell' && matrixEditCell.from === from && matrixEditCell.to === to){
              matrixEditCell = null;
            }
          }
          // Re-lock after edit commit — a full matrix re-render (queued by
          // setMatrixCell) will rebuild all cells as lightweight <td>.
          (t as HTMLInputElement).readOnly = true;
          clearMatrixFieldDirty(t as HTMLInputElement);
        }
      });
    });
    // On focus, set the editing instruction tooltip on the parent <td>.
    // The aria-label is already present in the HTML (compact "from → to"
    // format) so we only need to add the title explaining the two-click
    // edit interaction.
    $('#matrixHost').addEventListener('focusin', ev => {
      if((ev.currentTarget as HTMLElement).dataset.canvasRenderer === '1') return;
      const t = ev.target;
      const cell = (t as Element).closest?.('td.mc[data-c]') as HTMLElement | null;
      if(cell && !cell.title){
        cell.title = I18N.t('matrix_cell_hint');
      }
    });
    $('#matrixHost').addEventListener('focusout', ev => {
      if((ev.currentTarget as HTMLElement).dataset.canvasRenderer === '1') return;
      const t = ev.target;
      const selAtBlur = selectionStamp();
      // Demote when an <input> inside a matrix cell loses focus.
      if(t.matches && t.matches('input.matrix-input')){
        const cell = (t as Element).closest?.('td.mc[data-c]');
        if(!cell) return; // input not inside a matrix cell
        // Defer demotion to the next microtask. Chromium fires a follow-up
        // mousedown after pointerdown that can move focus away and then back;
        // the synchronous demotion would destroy the input before the browser
        // finishes its focus chain.
        const inp = t as HTMLInputElement;
        queueMicrotask(() => {
          if(!inp.parentNode) return; // already removed by re-render
          // If focus returned to this input (Chromium mousedown cycle), skip.
          if(inp.ownerDocument.activeElement === inp) return;
          // Commit text the browser will never report. A session restored
          // after a rebuild assigns its value programmatically, which clears
          // the input's dirty flag: blurring it without typing again fires no
          // `change`, so the matrix kept showing the restored text while the
          // graph held the old weight (the edit only surfaced as a loss after
          // a reload). Compare against the live graph values instead; when
          // `change` does fire it commits first and this becomes a no-op. A
          // field removed by a rebuild is disconnected here and stays owned
          // by the session restore.
          if(inp.isConnected){
            const {from, to} = cellFromTo(cell);
            if(isMatrixFieldDirty(inp) && !matrixCellMatchesText(from, to, inp.value)){
              setMatrixCell(from, to, inp.value, !selectionStampChanged(selAtBlur));
              lockAllMatrixInputsExcept(inp);
              // A commit closes the session, exactly like the `change` path
              // does: leaving the cell armed meant the next single click
              // reopened the editor instead of selecting. Only drop the armed
              // state when it still points at THIS cell — the blurring gesture
              // may have armed the cell it clicked.
              if(matrixEditCell?.type === 'cell' && matrixEditCell.from === from && matrixEditCell.to === to){
                matrixEditCell = null;
              }
            } else {
              // Nothing to commit: the session was never typed in, or its text
              // already describes the live values. The graph may well have
              // moved underneath the open editor (Undo, an algorithm, an
              // import) — mirror the model back into the field so the demoted
              // cell cannot keep displaying a weight the graph does not have.
              inp.value = currentMatrixCellText(from, to);
            }
            clearMatrixFieldDirty(inp); // the session ends with this demotion
          }
          demoteInputToCell(inp);
        });
      } else if(t.matches && t.matches('input')){
        // Node-label fields: same unreported-text trap as weight cells — a
        // label re-opened by the session restore is not dirty, so blur alone
        // fires no `change` and the typed label would silently vanish.
        const id = (t as HTMLElement).dataset?.nodeLabel;
        if(id){
          const inp = t as HTMLInputElement;
          // Flushable, like the label `change` commit: clicking this node's
          // OTHER label instance opens it in the same task that blurred this
          // one and pre-fills it from the model, so the model must already
          // include this commit (see deferMatrixCommit). This is the path that
          // runs when the blurred label held a restored draft and therefore
          // never fired `change` at all.
          deferMatrixCommit(() => {
            if(!inp.isConnected) return; // a rebuild owns this field
            if(inp.ownerDocument.activeElement === inp) return;
            const n = nodeById(id);
            const current = n ? (n.label || n.id) : null;
            if(current !== null){
              if(isMatrixFieldDirty(inp) && inp.value !== current){
                setNodeLabelFromMatrix(id, inp.value);
                // Keep a DIFFERENT editor the blurring press just open: clicking
                // this node's other label instance opens it before this
                // deferred commit runs, and re-locking everything destroyed the
                // session the user had just started.
                lockAllMatrixInputsExcept(inp);
                // Only this label INSTANCE's armed state may go — see the
                // weight-cell branch: the blurring press arms the field it
                // clicked, which for labels can be the same node's other one.
                const row = !!(inp as Element).closest('th.row-head');
                if(matrixEditCell?.type === 'label' && matrixEditCell.id === id && matrixEditCell.row === row){
                  matrixEditCell = null;
                }
              } else if(inp.value !== current){
                // The graph moved under an editor nobody typed in (Undo, an
                // import): show the model instead of writing the stale label
                // back over it.
                inp.value = current;
              }
              clearMatrixFieldDirty(inp);
            }
          });
        }
        t.readOnly = true;
      }
    });
    // Matrix per-node order controls (left/right for columns, up/down for rows)
    $('#matrixHost').addEventListener('click', ev => {
      const btn = ev.target.closest && ev.target.closest('[data-node-move]');
      if(!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      const id = btn.dataset.nodeMove;
      const dir = parseInt(btn.dataset.dir, 10) || 0;
      if(!id || !dir) return;
      if(typeof moveNode === 'function') moveNode(id, dir);
    });
    function chooseImport(format, accept){ const input = $('#fileImport'); input.dataset.format = format; input.accept = accept; input.click(); }
    // Clipboard copy/paste/duplicate + preserve toggle
    function bindClipboardButton(id, fn){ const el=document.getElementById(id); if(el) el.addEventListener('click', fn); }
    bindClipboardButton('btnCopy', copySelectedNodes);
    bindClipboardButton('btnCut', cutSelectedNodes);
    bindClipboardButton('btnDuplicate', duplicateSelectedNodes);
    bindClipboardButton('btnPaste', pasteFromSystemClipboard);
    bindClipboardButton('btnPasteExact', pasteExactFromSystemClipboard);
    bindClipboardButton('btnCopy2', copySelectedNodes);
    bindClipboardButton('btnCut2', cutSelectedNodes);
    bindClipboardButton('btnDuplicate2', duplicateSelectedNodes);
    bindClipboardButton('btnPaste2', pasteFromSystemClipboard);
    bindClipboardButton('btnPasteExact2', pasteExactFromSystemClipboard);
    bindClipboardButton('btnClipboardRecovery', recoverClipboardPublication);
    const chkPreserve = document.getElementById('chkCopyPreserve') as HTMLInputElement | null;
    if(chkPreserve){
      chkPreserve.checked = state.settings.copyPreserveExternal !== false;
      chkPreserve.addEventListener('change', e => { state.settings.copyPreserveExternal = (e.target as HTMLInputElement).checked; saveLiveDocumentEdit(); });
      // keep checkbox synced when state changes externally (undo/redo, load)
      const syncPreserve = () => { const c=document.getElementById('chkCopyPreserve') as HTMLInputElement | null; if(c) c.checked = state.settings.copyPreserveExternal !== false; };
      // Renderers that rebuild controls call this hook (10-core defines it) so
      // the checkbox stays in sync without exposing anything on `window`.
      syncUiHooks = syncPreserve;
    }
    // Keyboard shortcuts for clipboard (Ctrl/Cmd + C/X/V/D), ignore when typing in inputs
    document.addEventListener('keydown', ev => {
      if(uiDialogOpen()) return; // a modal dialog owns the keyboard
      const mod = ev.ctrlKey || ev.metaKey;
      if(!mod) return;
      const target = ev.target as HTMLElement;
      const isInput = target && ((target as any).matches && ((target as HTMLElement).matches('input, textarea, select, [contenteditable]') || (target as any).isContentEditable));
      // Even matrix fields are editable when they are not read-only. Only a
      // read-only matrix cell represents graph selection, not text entry.
      const readonlyInput = isInput && (target as HTMLInputElement).readOnly;
      if(isInput && !readonlyInput) return;
      const key = ev.key.toLowerCase();
      // Option changes `key` on Mac layouts (V becomes "√"). Only the
      // modified exact-paste command needs the physical-key fallback; plain
      // Cmd/Ctrl+V must respect the produced key (e.g. KeyV -> "k" on Dvorak).
      const isV = key === 'v' || (ev.altKey && ev.code === 'KeyV');
      if(key === 'c' && !ev.shiftKey && !ev.altKey){
        // Ctrl+C copy
        if(state.selection?.nodes?.length || state.selection?.edges?.length || state.selected){
          ev.preventDefault(); copySelectedNodes();
        }
      } else if(key === 'x' && !ev.shiftKey && !ev.altKey){
        if(state.selection?.nodes?.length || state.selection?.edges?.length || state.selected){
          ev.preventDefault(); cutSelectedNodes();
        }
      } else if(isV && (ev.shiftKey || ev.altKey)){
        // Ctrl/Cmd+Alt+V (Illustrator-style "paste in place") and
        // Ctrl/Cmd+Shift+V both restore the copied coordinates. The latter is
        // normally "paste as plain text" in a browser; here the canvas owns it.
        ev.preventDefault(); pasteExactFromSystemClipboard();
      } else if(isV && !ev.shiftKey && !ev.altKey){
        ev.preventDefault(); pasteFromSystemClipboard();
      } else if(key === 'd' && !ev.shiftKey && !ev.altKey){
        // Ctrl+D duplicate — prevent browser bookmark
        if(state.selection?.nodes?.length || state.selection?.edges?.length || state.selected){
          ev.preventDefault(); duplicateSelectedNodes();
        }
      }
    });
    // Graph paste uses the explicit shortcuts/buttons above. Leave native
    // paste events alone so MMB selection paste cannot create graph nodes,
    // while paste into text fields keeps its normal browser behavior.
    $('#btnFlipEdges').addEventListener('click', flipSelectedEdges);
    $('#btnExportJson').addEventListener('click', exportJson);
    $('#btnImportJson').addEventListener('click', () => chooseImport('json', 'application/json,.json'));
    $('#btnExportDot').addEventListener('click', exportDot);
    $('#btnImportDot').addEventListener('click', () => chooseImport('dot', '.dot,.gv,text/vnd.graphviz,text/plain'));
    $('#btnExportGraphml').addEventListener('click', exportGraphml);
    $('#btnImportGraphml').addEventListener('click', () => chooseImport('graphml', '.graphml,.xml,application/graphml+xml,application/xml,text/xml'));
    // CSV has had a parser and three importers for a long time, but no way in
    // from a file: `#fileImport` did not list .csv in `accept` and nothing ever
    // called chooseImport('csv'), so the branch in importFile() was dead. Each
    // row now has its own Import button; the format is passed explicitly so a
    // file called "export.csv" is parsed as the kind the user asked for.
    $('#btnImportEdgesCsv').addEventListener('click', () => chooseImport('edges-csv', '.csv,text/csv,text/plain'));
    $('#btnImportMatrixCsv').addEventListener('click', () => chooseImport('matrix-csv', '.csv,text/csv,text/plain'));
    $('#btnImportNodesCsv').addEventListener('click', () => chooseImport('nodes-csv', '.csv,text/csv,text/plain'));
    $('#fileImport').addEventListener('change', e => { importFile(e.target.files[0], e.target.dataset.format || 'auto'); e.target.value=''; e.target.dataset.format='auto'; });
    $('#btnExportEdgesCsv').addEventListener('click', () => { showExportPreview(`${fileBase()}-edges.csv`, edgeCsv(), 'text/csv;charset=utf-8', sections => edgeCsv(sections)); });
    $('#btnExportMatrixCsv').addEventListener('click', () => { showExportPreview(`${fileBase()}-matrix.csv`, matrixCsv(), 'text/csv;charset=utf-8', sections => matrixCsv(sections)); });
    $('#btnExportNodesCsv').addEventListener('click', () => { showExportPreview(`${fileBase()}-nodes.csv`, nodeCsv(), 'text/csv;charset=utf-8', sections => nodeCsv(sections)); });
    $('#btnCopyEdgeCsv').addEventListener('click', copyEdgeCsv);
    $('#btnCopyMatrixCsv').addEventListener('click', copyMatrixCsv);
    $('#btnCopyNodesCsv').addEventListener('click', copyNodesCsv);
    $('#btnCopyJson').addEventListener('click', copyJson);
    $('#btnCopyDot').addEventListener('click', copyDot);
    $('#btnCopyGraphml').addEventListener('click', copyGraphml);
    // Paste from clipboard
    $('#btnPasteJson').addEventListener('click', () => pasteFromClipboard('json'));
    $('#btnPasteDot').addEventListener('click', () => pasteFromClipboard('dot'));
    $('#btnPasteGraphml').addEventListener('click', () => pasteFromClipboard('graphml'));
    $('#btnPasteEdgesCsv').addEventListener('click', () => pasteFromClipboard('edges-csv'));
    $('#btnPasteMatrixCsv').addEventListener('click', () => pasteFromClipboard('matrix-csv'));
    $('#btnPasteNodesCsv').addEventListener('click', () => pasteFromClipboard('nodes-csv'));
    $('#btnLayoutCircle').addEventListener('click', layoutCircle); $('#btnLayoutGrid').addEventListener('click', layoutGrid); $('#btnLayoutForce').addEventListener('click', () => layoutForce());
    $('#btnCenterSelection').addEventListener('click', centerOnSelection);
    // Camera position controls
    $('#btnCameraSet').addEventListener('click', () => setCameraFromInputs());
    $('#btnCameraFit').addEventListener('click', fitView);
    $('#btnCameraReset').addEventListener('click', resetCamera);
    ['cameraX','cameraY','cameraW','cameraH'].forEach(id => {
      const el = $('#'+id) as any;
      if(el){
        el.addEventListener('input', () => { el._userDirty = true; el._appliedViaEnter = undefined; });
        el.addEventListener('keydown', ev => {
          if(isCommittedEnter(ev)){
            ev.preventDefault();
            setCameraFromInputs(el);
            el._appliedViaEnter = el.value;
          }
        });
        el.addEventListener('change', () => {
          if(el._appliedViaEnter === el.value && !el._userDirty){ el._appliedViaEnter = undefined; return; }
          setCameraFromInputs(el);
        });
        el.addEventListener('blur', () => { el._appliedViaEnter = undefined; if(!isCameraInputEdited(el)) syncCameraInputs(); });
      }
    });
    // Hotkey configuration
    $('#btnResetHotkeys').addEventListener('click', resetHotkeys);
    $$('.hotkey-input').forEach(input => {
      input.addEventListener('click', () => captureHotkey(input));
      input.addEventListener('focus', () => captureHotkey(input));
    });
    // Style tab — default controls
    const nd = () => state.settings.nodeDefaults, ed = () => state.settings.edgeDefaults, gd = () => state.settings.graphDefaults;
    $('#defLabelsPolicy').addEventListener('change', e => { gd().labelsPolicy = e.target.value; pushHistory('labels policy'); queueRender(false); });
    $('#defLabelOutline').addEventListener('change', e => { gd().labelOutline = e.target.value; pushHistory('label outline mode'); queueRender(false); saveSoon(); });
    $('#defLabelOutlineColor').addEventListener('input', e => { gd().labelOutlineColor = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defLabelOutlineColor').addEventListener('change', () => pushHistory('label outline color'));
    $('#defLabelOutlineWidth').addEventListener('change', e => { gd().labelOutlineWidth = clamp(finite(e.target.value,4),0,10); e.target.value = gd().labelOutlineWidth; pushHistory('label outline width'); queueRender(false); saveSoon(); });
    $('#defLabelOcclusionCulling').addEventListener('change', e => { gd().labelOcclusionCulling = Boolean(e.target.checked); pushHistory('label occlusion culling'); queueRender(false); saveSoon(); });
    $('#defEdgeWeightMode').addEventListener('change', e => { gd().edgeWeightMode = e.target.value; pushHistory('edge weight mode'); updateEdgeWeightModeVisibility(); queueRender(false); saveSoon(); });
    $('#defEdgeWeightMin').addEventListener('change', e => { gd().edgeWeightMin = finite(e.target.value, 1); pushHistory('edge weight min'); queueRender(false); saveSoon(); });
    $('#defEdgeWeightMax').addEventListener('change', e => { gd().edgeWeightMax = finite(e.target.value, 10); pushHistory('edge weight max'); queueRender(false); saveSoon(); });
    $('#defEdgeWeightCorr').addEventListener('change', e => { gd().edgeWeightCorr = e.target.value; pushHistory('edge weight corr'); queueRender(false); saveSoon(); });
    $('#defEdgeWidthMin').addEventListener('change', e => { gd().edgeWidthMin = clamp(finite(e.target.value,1),0.1,50); e.target.value = gd().edgeWidthMin; pushHistory('edge width min'); queueRender(false); saveSoon(); });
    $('#defEdgeWidthMax').addEventListener('change', e => { gd().edgeWidthMax = clamp(finite(e.target.value,8),0.1,50); e.target.value = gd().edgeWidthMax; pushHistory('edge width max'); queueRender(false); saveSoon(); });
    $('#defEdgeWeightColorLow').addEventListener('input', e => { gd().edgeWeightColorLow = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defEdgeWeightColorLow').addEventListener('change', () => pushHistory('edge weight color low'));
    $('#defEdgeWeightColorHigh').addEventListener('input', e => { gd().edgeWeightColorHigh = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defEdgeWeightColorHigh').addEventListener('change', () => pushHistory('edge weight color high'));
    $('#canvasBgColor').addEventListener('input', e => { state.settings.canvasBgColor = e.target.value; updateGridBackground(); saveLiveDocumentEdit(); });
    $('#canvasBgColor').addEventListener('change', () => pushHistory('canvas bg color'));
    $('#gridMinorColor').addEventListener('input', e => { state.settings.gridMinorColor = e.target.value; updateGridBackground(); saveLiveDocumentEdit(); queueRender(); });
    $('#gridMinorColor').addEventListener('change', () => pushHistory('grid minor color'));
    $('#gridMinorAlpha').addEventListener('change', e => { state.settings.gridMinorAlpha = clamp(finite(e.target.value,0.105),0,1); e.target.value=state.settings.gridMinorAlpha; pushHistory('grid minor alpha'); updateGridBackground(); saveSoon(); });
    $('#gridMajorColor').addEventListener('input', e => { state.settings.gridMajorColor = e.target.value; updateGridBackground(); saveLiveDocumentEdit(); queueRender(); });
    $('#gridMajorColor').addEventListener('change', () => pushHistory('grid major color'));
    $('#gridMajorAlpha').addEventListener('change', e => { state.settings.gridMajorAlpha = clamp(finite(e.target.value,0.16),0,1); e.target.value=state.settings.gridMajorAlpha; pushHistory('grid major alpha'); updateGridBackground(); saveSoon(); });
    $('#defNodeType').addEventListener('change', e => { nd().type = e.target.value.slice(0,40); invalidateTypeLists(); pushHistory('default node type'); queueRender(false); saveSoon(); syncEditTypeLists(); renderSelectionPanel(); });
    $('#defNodeShape').addEventListener('change', e => { nd().shape = e.target.value; state.settings.nodeShape = e.target.value; const el=$('#nodeShape'); if(el) el.value = e.target.value; pushHistory('default node shape'); queueRender(false); });
    $('#defNodeColor').addEventListener('input', e => { nd().color = e.target.value; state.settings.nodeColor = e.target.value; const el=$('#nodeColor'); if(el) el.value = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defNodeColor').addEventListener('change', () => pushHistory('default node color'));
    $('#defNodeStrokeColor').addEventListener('input', e => { nd().strokeColor = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defNodeStrokeColor').addEventListener('change', () => pushHistory('default stroke color'));
    $('#defNodeWidth').addEventListener('change', e => { nd().width = clamp(finite(e.target.value,50),10,300); e.target.value = nd().width; pushHistory('default node width'); queueRender(false); });
    $('#defNodeHeight').addEventListener('change', e => { nd().height = clamp(finite(e.target.value,50),10,300); e.target.value = nd().height; pushHistory('default node height'); queueRender(false); });
    $('#defNodeStrokeSize').addEventListener('change', e => { nd().strokeSize = clamp(finite(e.target.value,2.2),0,20); e.target.value = nd().strokeSize; pushHistory('default stroke size'); queueRender(false); });
    $('#defNodeStrokeStyle').addEventListener('change', e => { nd().strokeStyle = e.target.value; pushHistory('default stroke style'); queueRender(false); });
    $('#defNodeLabelColor').addEventListener('input', e => { nd().labelColor = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defNodeLabelColor').addEventListener('change', () => pushHistory('default label color'));
    $('#defNodeLabelFont').addEventListener('change', e => { nd().labelFont = e.target.value; pushHistory('default label font'); queueRender(false); });
    $('#defNodeLabelSize').addEventListener('change', e => { nd().labelSize = clamp(finite(e.target.value,13),4,72); e.target.value = nd().labelSize; pushHistory('default label size'); queueRender(false); });
    $('#defNodeLabelPos').addEventListener('change', e => { nd().labelPosition = e.target.value; pushHistory('default label position'); queueRender(false); });
    $('#defEdgeType').addEventListener('change', e => { ed().type = e.target.value.slice(0,40); invalidateTypeLists(); pushHistory('default edge type'); queueRender(false); saveSoon(); syncEditTypeLists(); renderSelectionPanel(); });
    $('#defEdgeColor').addEventListener('input', e => { ed().color = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defEdgeColor').addEventListener('change', () => pushHistory('default edge color'));
    $('#defEdgeStrokeSize').addEventListener('change', e => { ed().strokeSize = clamp(finite(e.target.value,2.4),0,20); e.target.value = ed().strokeSize; pushHistory('default edge stroke size'); queueRender(false); });
    $('#defEdgeStrokeStyle').addEventListener('change', e => { ed().strokeStyle = e.target.value; pushHistory('default edge stroke style'); queueRender(false); });
    if($('#defEdgeArrowSize')) $('#defEdgeArrowSize').addEventListener('change', e => { ed().arrowSize = clamp(finite(e.target.value, DEFAULT_ARROW_SIZE), ARROW_SIZE_MIN, ARROW_SIZE_MAX); e.target.value = ed().arrowSize; pushHistory('default edge arrow size'); queueRender(true); });
    $('#defEdgeLabelColor').addEventListener('input', e => { ed().labelColor = e.target.value; queueRender(false); saveLiveDocumentEdit(); });
    $('#defEdgeLabelColor').addEventListener('change', () => pushHistory('default edge label color'));
    $('#defEdgeLabelFont').addEventListener('change', e => { ed().labelFont = e.target.value; pushHistory('default edge label font'); queueRender(false); });
    $('#defEdgeLabelSize').addEventListener('change', e => { ed().labelSize = clamp(finite(e.target.value,12),4,72); e.target.value = ed().labelSize; pushHistory('default edge label size'); queueRender(false); });
    $('#btnApplyNodeDefaults').addEventListener('click', applyNodeDefaultsToAll);
    const btnApplyNodeDefSel = $('#btnApplyNodeDefaultsSel');
    if(btnApplyNodeDefSel) btnApplyNodeDefSel.addEventListener('click', applyNodeDefaultsToSelected);
    $('#btnApplyEdgeDefaults').addEventListener('click', applyEdgeDefaultsToAll);
    const btnApplyEdgeDefSel = $('#btnApplyEdgeDefaultsSel');
    if(btnApplyEdgeDefSel) btnApplyEdgeDefSel.addEventListener('click', applyEdgeDefaultsToSelected);
    // Type style controls
    $('#nodeTypeStyleInput').addEventListener('change', e => loadNodeTypeStyleForm(e.target.value));
    $('#edgeTypeStyleInput').addEventListener('change', e => loadEdgeTypeStyleForm(e.target.value));
    $('#btnSaveNodeTypeStyle').addEventListener('click', saveNodeTypeStyle);
    $('#btnSaveEdgeTypeStyle').addEventListener('click', saveEdgeTypeStyle);
    $('#btnDelNodeTypeStyle').addEventListener('click', delNodeTypeStyle);
    $('#btnDelEdgeTypeStyle').addEventListener('click', delEdgeTypeStyle);
    $('#btnClearNodeOverrides').addEventListener('click', clearNodeOverridesForType);
    $('#btnClearEdgeOverrides').addEventListener('click', clearEdgeOverridesForType);
    // View toggle controls
    const mainEl = document.querySelector<HTMLElement>('.main');
    if(mainEl){
      wirePaneDragSettings(mainEl);
      const dataPane = mainEl.querySelector<HTMLElement>('.bottom')!;
      const syncCanvasShare = wirePaneResize($('#canvasSplit'), canvasWrap, mainEl, 'canvas', $('#canvasShare'));
      const syncMatrixShare = wirePaneResize($('#dataSplit'), dataPane.querySelector<HTMLElement>('.bottom-pane')!, dataPane, 'data', $('#matrixShare'));
      const syncPaneShares = () => { if(typeof invalidateViewportRect === 'function') invalidateViewportRect(); syncCanvasShare(); syncMatrixShare(); };
      window.addEventListener('resize', syncPaneShares);
      // Each view button toggles its own panel (v-canvas / v-matrix / v-edges
      // classes on .main). At least one view must stay visible.
      const isLandscape = window.matchMedia('(max-width:950px) and (orientation:landscape)').matches;
      const isDesktop = window.matchMedia('(min-width:951px)').matches;
      if(isLandscape){ mainEl.dataset.orient = 'h'; }
      if(isDesktop){ mainEl.classList.add('v-matrix', 'v-edges'); }
      const VIEW_CLASS: Record<string, string> = { graph: 'v-canvas', matrix: 'v-matrix', edges: 'v-edges' };
      const syncViewButtons = () => {
        syncPaneShares();
        document.querySelectorAll<HTMLElement>('[data-view-btn]').forEach(b => {
          const active = mainEl.classList.contains(VIEW_CLASS[b.dataset.viewBtn] || '');
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        const orient = $('#btnViewOrient');
        if(orient){
          const count = ['graph','matrix','edges'].filter(v => mainEl.classList.contains(VIEW_CLASS[v])).length;
          orient.disabled = count < 2;
        }
      };
      const visibleViewCount = () =>
        ['graph','matrix','edges'].filter(v => mainEl.classList.contains(VIEW_CLASS[v])).length;
      document.querySelectorAll<HTMLElement>('[data-view-btn]').forEach(btn => {
        btn.addEventListener('click', () => {
          const cls = VIEW_CLASS[btn.dataset.viewBtn];
          const turningOff = mainEl.classList.contains(cls);
          if(turningOff && visibleViewCount() <= 1){ toast(I18N.t('view_keep_last')); return; }
          mainEl.classList.toggle(cls);
          syncViewButtons();
          // Resize the camera/grid to the new container without reconciling SVG nodes
          setTimeout(() => { flushZoomPreview(); invalidateGridCache(); applyCamera(); renderMatrixAndList(); }, 0);
        });
      });
      syncViewButtons();
      const orientBtn = $('#btnViewOrient');
      let syncOrientBtn: (() => void) | null = null;
      if(orientBtn){
        syncOrientBtn = () => {
          const horizontal = mainEl.dataset.orient === 'h';
          orientBtn.classList.toggle('active', horizontal);
          orientBtn.setAttribute('aria-pressed', String(horizontal));
          const label = I18N.t(horizontal ? 'orient_to_v' : 'orient_to_h');
          orientBtn.title = label;
          orientBtn.setAttribute('aria-label', label);
        };
        orientBtn.addEventListener('click', () => {
          const cur = mainEl.dataset.orient || 'v';
          mainEl.dataset.orient = cur === 'v' ? 'h' : 'v';
          if(syncOrientBtn) syncOrientBtn();
          syncPaneShares();
          setTimeout(() => { flushZoomPreview(); invalidateGridCache(); applyCamera(); renderMatrixAndList(); }, 0);
        });
        if(mainEl.dataset.orient) syncOrientBtn();
      }
      // Update layout when orientation changes (e.g. rotating device)
      window.matchMedia('(max-width:950px) and (orientation:landscape)').addEventListener('change', e => {
        if(e.matches){
          if(!mainEl.dataset.orient) mainEl.dataset.orient = 'h';
          if(syncOrientBtn) syncOrientBtn();
        } else {
          delete mainEl.dataset.orient;
          // Back to desktop width: show all panels by default
          if(window.matchMedia('(min-width:951px)').matches){
            mainEl.classList.add('v-matrix', 'v-edges');
            syncViewButtons();
          }
          if(syncOrientBtn) syncOrientBtn();
        }
        setTimeout(() => { flushZoomPreview(); invalidateGridCache(); applyCamera(); renderMatrixAndList(); }, 50);
      });
    }
    $('#btnBfs').addEventListener('click', runBfs); $('#btnDfs').addEventListener('click', runDfs); $('#btnDijkstra').addEventListener('click', runDijkstra); $('#btnComponents').addEventListener('click', runComponents); $('#btnTopo').addEventListener('click', runTopo); $('#btnStats').addEventListener('click', runStats);
    $('#btnCopyResults').addEventListener('click', () => copyText($('#algoOutput').textContent));
    window.addEventListener('keydown', ev => {
      if(uiDialogOpen()) return; // a modal dialog owns the keyboard (Escape handled by the dialog itself)
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
      const ctrl = ev.ctrlKey || ev.metaKey;
      // Undo/Redo work even when typing in inputs (Ctrl+Z is universal)
      if(ctrl && matchesHotkey(ev, 'undo')){ ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
      if(ctrl && matchesHotkey(ev, 'redo')){ ev.preventDefault(); redo(); return; }
      if(typing) return;
      if(matchesHotkey(ev, 'escape')){ ev.preventDefault(); if(gizmoDrag) endGizmoDrag(false); else if(selectDraft?.tool === 'polygon') finishPolygonSelection(true); else if(selectDraft) finishSelectionDraft(true); pendingEdgeFrom=null; pendingNodeTap=null; edgeDraft=null; dragLine.style.display='none'; setStatusOnly(); return; }
      if(matchesHotkey(ev, 'delete')){ ev.preventDefault(); deleteSelected(); return; }
      if(matchesHotkey(ev, 'pan')){ spaceDown = true; setStatusOnly(); return; }
      if(matchesHotkey(ev, 'select')){ ev.preventDefault(); setMode('select'); return; }
      if(matchesHotkey(ev, 'move')){ ev.preventDefault(); setMode('move'); return; }
      if(matchesHotkey(ev, 'node')){ ev.preventDefault(); setMode('node'); return; }
      if(matchesHotkey(ev, 'edge')){ ev.preventDefault(); setMode('edge'); return; }
      if(matchesHotkey(ev, 'gizmoMove')){ ev.preventDefault(); setMode('select'); setGizmoTool('move'); return; }
      if(matchesHotkey(ev, 'gizmoRotate')){ ev.preventDefault(); setMode('select'); setGizmoTool('rotate'); return; }
      if(matchesHotkey(ev, 'gizmoScale')){ ev.preventDefault(); setMode('select'); setGizmoTool('scale'); return; }
      if(matchesHotkey(ev, 'gizmoRect')){ ev.preventDefault(); setMode('select'); setGizmoTool('rect'); return; }
      if(matchesHotkey(ev, 'gizmoToggle')){ ev.preventDefault(); setGizmoEnabled(!gizmoEnabled); return; }
      // Arrow keys nudge the gizmo target nodes (grid step while snap is on,
      // otherwise 1 unit; Shift multiplies the step).
      if(state.mode === 'select' && !ctrl && !ev.altKey && ev.key.startsWith('Arrow') && !(ev.target as HTMLElement)?.closest?.('#toolsPanel')){
        const mult = ev.shiftKey ? (state.settings.snap ? 5 : 10) : 1;
        const stepX = (state.settings.snap ? (state.settings.gridSizeX || 40) : 1) * mult;
        const stepY = (state.settings.snap ? (state.settings.gridSizeY || 40) : 1) * mult;
        const dx = ev.key === 'ArrowLeft' ? -stepX : ev.key === 'ArrowRight' ? stepX : 0;
        const dy = ev.key === 'ArrowUp' ? -stepY : ev.key === 'ArrowDown' ? stepY : 0;
        if((dx || dy) && nudgeSelection(dx, dy)) ev.preventDefault();
        return;
      }
    });
    window.addEventListener('keyup', ev => { if(matchesHotkey(ev, 'pan')){ spaceDown = false; setStatusOnly(); } });
    window.addEventListener('resize', () => { flushZoomPreview(); invalidateGridCache(); applyCamera(); });
    // Перерисовать матрицу и канвас при смене языка
    window.addEventListener('i18n-change', () => {
      // Обновить state.title, если он всё ещё плейсхолдер по умолчанию —
      // сравнение с прошлым/текущим doc_title вместо списка известных переводов.
      if(state.title === I18N.prevDocTitle || state.title === I18N.lastDocTitle) state.title = I18N.t('doc_title');
      document.title = state.title + ' · ' + I18N.t('brand_name');
      queueRender(true, true);
      syncControls();
    });
    // Global reset: clear drag/pan/pinch states on blur or Escape to prevent "zombie drag"
    // (pointerup may be missed if a system alert steals focus or the window loses focus mid-drag)
    function resetInteractionState(){
      let changed = false, navigationChanged = false;
      if(gizmoDrag){ endGizmoDrag(true); changed = true; }
      if(drag){
        if(drag.fastNodeId) moveNodeFast(drag.fastNodeId);
        if(drag.moved) pushHistory('move node');
        drag = null; changed = true;
      }
      if(zoomPreview){ state.viewBox = {...boundedCamera(zoomPreview.preview)}; cancelZoomPreview(); changed = true; navigationChanged = true; }
      if(pan){ state.viewBox = {...boundedCamera(pan.previewViewBox)}; pan = null; changed = true; navigationChanged = true; }
      if(pinch){ state.viewBox = {...boundedCamera(pinch.previewViewBox)}; pinch = null; changed = true; navigationChanged = true; }
      if(edgeDraft){ edgeDraft = null; dragLine.style.display = 'none'; dragLine.setAttribute('d',''); changed = true; }
      if(pendingEdgeFrom){ pendingEdgeFrom = null; changed = true; }
      if(pendingNodeTap){ pendingNodeTap = null; changed = true; }
      if(singleSweep){ singleSweep = null; changed = true; }
      if(selectDraft){ finishSelectionDraft(true); changed = true; }
      if(navigationChanged){ applyCamera(); saveSoon(); }
      if(changed){ syncSelectionDom(); setStatusOnly(); $('#canvasWrap').classList.remove('panning'); activePointers.clear(); }
    }
    window.addEventListener('blur', resetInteractionState);
    window.addEventListener('visibilitychange', () => { if(document.hidden) resetInteractionState(); });
    // Persist a pending debounced autosave before the page goes away.
    window.addEventListener('pagehide', () => flushAutosave());
    window.addEventListener('visibilitychange', () => { if(document.hidden) flushAutosave(); });
    window.addEventListener('keyup', ev => { if(ev.key === 'Escape') resetInteractionState(); });
    // Clear pointer capture on pointercancel (fires when the OS cancels a pointer sequence)
    canvasWrap.addEventListener('pointercancel', ev => {
      if(!hasActiveCanvasGesture() && !activePointers.has(ev.pointerId)) return;
      resetInteractionState();
    });
  }
