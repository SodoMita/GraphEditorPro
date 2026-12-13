  function init(){
    // Загрузить язык и применить переводы до рендеринга
    I18N.load(); I18N.applyAll();
    wireUi(); wireCollaboration(); loadSaved(); syncControls(); syncHotkeyInputs(); syncCameraInputs(); document.title = state.title + ' · ' + (I18N.t('brand_name')); resetHistory();
    // Optional WebGL backend (opt-in; default 'dom'). Start only when selected
    // AND supported; otherwise the DOM renderers stay untouched.
    if(state.settings.renderBackend === 'webgl') startWebGLBackend();
    queueRender(true);
  }
  init();
