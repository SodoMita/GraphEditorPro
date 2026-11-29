  // Optional collaboration with an explicitly chosen server. No request or credential storage occurs
  // until the user connects; Send is explicit, receive polls only while connected.
  function wireCollaboration(){
    const token = $('#collabToken') as HTMLInputElement;
    const address = $('#collabAddress') as HTMLInputElement;
    const connect = $('#collabConnect') as HTMLButtonElement;
    const send = $('#collabSend') as HTMLButtonElement;
    const reload = $('#collabReload') as HTMLButtonElement;
    const disconnect = $('#collabDisconnect') as HTMLButtonElement;
    const status = $('#collabStatus') as HTMLElement;
    let active = false, busy = false, epoch = 0, revision = 0, baseline = '', secret = '', endpoint = '', unsentInitial = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: {method:string; body:AnyRecord; graph:AnyRecord} | null = null;
    let requestController: AbortController | null = null;
    const message = (key:string, params?:AnyRecord) => { status.textContent = I18N.t(key, params); };
    const buttons = () => { connect.disabled = active || busy; token.disabled = active || busy; address.disabled = active || busy; send.disabled = !active || busy; reload.disabled = !active || busy; disconnect.disabled = !active; };
    const localGraph = () => {
      const graph = JSON.parse(snapshot());
      // Camera, tools and selection belong to each user, not the shared graph.
      for(const key of ['viewBox','selected','selection','mode','selectTool','selectCombine']) delete graph[key];
      // Autosave is a browser preference, never shared document data.
      delete graph.settings.autosave;
      return graph;
    };
    const serialized = () => JSON.stringify(localGraph());
    const interactionInProgress = () => {
      if(uiDialogOpen() || gestureActive || gizmoDrag || activePointers.size) return true;
      const focused = document.activeElement as HTMLElement | null;
      if(!focused || focused === token) return false;
      if(focused.isContentEditable) return true;
      if(focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
        return !focused.disabled && !focused.readOnly;
      return focused instanceof HTMLSelectElement && !focused.disabled;
    };
    // Prefer the same sparse node/edge upserts as paste. A removal or document
    // metadata change cannot be expressed by that format, so use replacement.
    const makePatch = (before:AnyRecord, after:AnyRecord): AnyRecord | null => {
      const same = (a:unknown, b:unknown) => JSON.stringify(a) === JSON.stringify(b);
      const metadata = (graph:AnyRecord) => {
        const copy = {...graph}; delete copy.nodes; delete copy.edges; return copy;
      };
      if(!same(metadata(before), metadata(after))) return null;
      const patch:AnyRecord = {nodes:[], edges:[]};
      for(const group of ['nodes','edges']){
        const previous = new Map<string, AnyRecord>((before[group] || []).map((item:AnyRecord) => [String(item.id), item]));
        const current = after[group] as AnyRecord[];
        if(previous.size !== current.length || current.some((item, index) => String(item.id) !== String(before[group][index]?.id))) return null;
        for(const item of current){
          const original = previous.get(String(item.id))!;
          if(Object.keys(original).some(key => !(key in item))) return null;
          const delta:AnyRecord = {id:item.id};
          for(const key of Object.keys(item)){
            if(key === 'id' || same(original[key], item[key])) continue;
            if(key === 'custom' && isRecord(original.custom) && isRecord(item.custom)){
              if(Object.keys(original.custom).some(k => !Object.prototype.hasOwnProperty.call(item.custom,k))) return null;
              const custom:AnyRecord = Object.create(null);
              for(const name of Object.keys(item.custom)) if(!same(original.custom[name],item.custom[name])) custom[name]=item.custom[name];
              delta.custom=custom;
            } else delta[key]=item[key];
          }
          if(Object.keys(delta).length > 1) patch[group].push(delta);
        }
      }
      return patch;
    };
    const applyRemote = (graph:AnyRecord) => {
      flushPendingHistory();
      pushHistory('before server update');
      const local = JSON.parse(snapshot());
      // Replacement is based on defaults, not the previous document. Retain
      // only explicitly local view/selection/tool state and autosave preference.
      const incoming = {...defaultState(), ...graph,
        settings:{...(isRecord(graph.settings) ? graph.settings : {}), autosave:state.settings.autosave},
        viewBox:local.viewBox, selected:local.selected, selection:local.selection,
        mode:local.mode, selectTool:local.selectTool, selectCombine:local.selectCombine};
      applySnapshot(incoming);
      pushHistory('server update');
      baseline = serialized();
    };
    const request = async (method:string, body?:AnyRecord) => {
      const controller = new AbortController(); requestController = controller;
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(endpoint, {method, cache:'no-store', credentials:'omit', redirect:'error', signal:controller.signal,
          headers:{'Authorization':'Bearer '+secret, ...(body ? {'Content-Type':'application/json'} : {})},
          ...(body ? {body:JSON.stringify(body)} : {})});
        const value = await response.json();
        if(!response.ok){ const error = new Error(value.error || `HTTP ${response.status}`) as Error & {status?:number}; error.status=response.status; throw error; }
        return value;
      } finally { clearTimeout(timeout); if(requestController === controller) requestController=null; }
    };
    const later = () => { if(timer) clearTimeout(timer); if(active) timer=setTimeout(() => { void poll(); }, 3000); };
    const poll = async () => {
      if(!active || busy){ later(); return; }
      const generation = epoch;
      busy=true; buttons();
      try {
        const data = await request('GET');
        if(!active || generation !== epoch) return;
        if(data.revision !== revision){
          if(pending || unsentInitial || serialized() !== baseline){ message('collab_conflict'); }
          else if(interactionInProgress()){ message('collab_waiting'); }
          else if(data.graph){ applyRemote(data.graph); revision=data.revision; message('collab_connected',{n:revision}); }
        } else message('collab_connected',{n:revision});
      } catch(error){ if(active && generation === epoch) message('collab_error',{msg:(error as Error).message}); }
      finally { busy=false; buttons(); later(); }
    };
    connect.addEventListener('click', async () => {
      if(active || busy) return;
      try {
        const url = new URL(address.value.trim());
        if(!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
        url.pathname = url.pathname.replace(/\/+$/, '') + '/api/graph';
        endpoint = url.href;
      } catch { message('collab_bad_address'); return; }
      if(!token.value){ message('collab_error',{msg:'Access token required'}); return; }
      secret=token.value; const generation=++epoch; busy=true; buttons();
      try {
        const before=serialized(), data=await request('GET');
        if(generation !== epoch) return;
        if(data.graph){
          const confirmed = await showDialog({title:I18N.t('collab_title'),message:I18N.t('collab_confirm'),danger:true});
          if(!confirmed || generation !== epoch) return;
          // Do not overwrite an edit that arrived while the confirmation was open.
          if(serialized() !== before){ message('collab_conflict'); return; }
          applyRemote(data.graph); unsentInitial=false;
        } else { baseline=serialized(); unsentInitial=true; }
        revision=data.revision; active=true; token.value=''; pending=null;
        message(data.graph ? 'collab_connected' : 'collab_empty',{n:revision});
      } catch(error){ if(generation === epoch) message('collab_error',{msg:(error as Error).message}); }
      finally { busy=false; buttons(); later(); }
    });
    send.addEventListener('click', async () => {
      if(!active || busy) return;
      const generation=epoch; busy=true; buttons();
      try {
        if(!pending){
          const bytes=new Uint8Array(16); crypto.getRandomValues(bytes);
          const graph=localGraph();
          const patch = unsentInitial ? null : makePatch(JSON.parse(baseline), graph);
          const changeId=Array.from(bytes, n=>n.toString(16).padStart(2,'0')).join('');
          pending = patch ? {method:'PATCH', body:{baseRevision:revision, changeId, patch}, graph}
            : {method:'PUT', body:{baseRevision:revision, changeId, graph}, graph};
        }
        const submitted=pending;
        const data=await request(submitted.method, submitted.body);
        if(!active || generation !== epoch) return;
        revision=data.revision; baseline=JSON.stringify(submitted.graph); unsentInitial=false; pending=null;
        message('collab_connected',{n:revision});
      } catch(error){
        if(active && generation === epoch){
          if((error as any).status === 409){ pending=null; message('collab_conflict'); }
          else { if((error as any).status >= 400 && (error as any).status < 500) pending=null; message('collab_error',{msg:(error as Error).message}); }
        }
      } finally { busy=false; buttons(); later(); }
    });
    reload.addEventListener('click', async () => {
      if(!active || busy) return;
      const generation=epoch; busy=true; buttons();
      try {
        const before=serialized(), data=await request('GET');
        if(!active || generation !== epoch) return;
        if(!data.graph){ message('collab_empty'); return; }
        const confirmed=await showDialog({title:I18N.t('collab_title'),message:I18N.t('collab_confirm'),danger:true});
        if(!confirmed || !active || generation !== epoch) return;
        if(serialized() !== before){ message('collab_conflict'); return; }
        applyRemote(data.graph); revision=data.revision; pending=null; unsentInitial=false; message('collab_connected',{n:revision});
      } catch(error){ if(active && generation === epoch) message('collab_error',{msg:(error as Error).message}); }
      finally { busy=false; buttons(); later(); }
    });
    disconnect.addEventListener('click', () => {
      epoch++; active=false; secret=''; endpoint=''; pending=null; requestController?.abort(); if(timer) clearTimeout(timer); timer=null;
      token.value=''; message('collab_offline'); buttons();
    });
    buttons();
  }
