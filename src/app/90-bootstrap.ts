  function init(){
    // Загрузить язык и применить переводы до рендеринга
    I18N.load(); I18N.applyAll();
    wireUi(); wireSessionFontControls(); wireCollaboration(); loadSaved(); syncControls(); syncHotkeyInputs(); syncCameraInputs();
    if(typeof initRenderBackendFromSettings === 'function') initRenderBackendFromSettings();
    if(typeof setupGraphGlResizeWatcher === 'function') setupGraphGlResizeWatcher();
    document.title = state.title + ' · ' + (I18N.t('brand_name')); resetHistory(); queueRender(true);
  }
  init();
