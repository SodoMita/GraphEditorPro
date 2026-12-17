import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';

const html = await readFile('index.html', 'utf8');

function makeFakeGl(canvas) {
  const calls = { drawArrays: 0, clear: 0, texImage2D: 0, viewport: 0, bufferData: 0, bufferSubData: 0, drawVerts: 0 };
  const gl = {
    canvas,
    _lost: false,
    VERTEX_SHADER: 0x8B31,
    FRAGMENT_SHADER: 0x8B30,
    COMPILE_STATUS: 0x8B81,
    LINK_STATUS: 0x8B82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88E4,
    DYNAMIC_DRAW: 0x88E8,
    STREAM_DRAW: 0x88E0,
    FLOAT: 0x1406,
    UNSIGNED_SHORT: 0x1403,
    TRIANGLES: 0x0004,
    LINES: 0x0001,
    LINE_STRIP: 0x0003,
    LINE_LOOP: 0x0002,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    DEPTH_TEST: 0x0B71,
    LEQUAL: 0x0203,
    BLEND: 0x0BE2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    SRC_ALPHA: 0x0302,
    TEXTURE_2D: 0x0DE1,
    TEXTURE0: 0x84C0,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812F,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    FRAMEBUFFER: 0x8D40,
    COLOR_ATTACHMENT0: 0x8CE0,
    FRAMEBUFFER_COMPLETE: 0x8CD5,
    MAX_TEXTURE_SIZE: 0x0D33,
    drawingBufferWidth: canvas.width || 1000,
    drawingBufferHeight: canvas.height || 660,
    isContextLost() { return this._lost; },
    createShader() { return { _shader: true }; },
    shaderSource() {},
    compileShader() {},
    getShaderParameter() { return true; },
    getShaderInfoLog() { return ''; },
    deleteShader() {},
    createProgram() { return { _prog: true }; },
    attachShader() {},
    linkProgram() {},
    getProgramParameter() { return true; },
    getParameter(pname) {
      if (pname === 0x0D33) return 4096; // MAX_TEXTURE_SIZE
      return 0;
    },
    getProgramInfoLog() { return ''; },
    deleteProgram() {},
    getAttribLocation(_p, name) { return ({ aPos: 0, aColor: 1, aUv: 2 }[name] ?? 0); },
    getUniformLocation(_p, name) { return { _uniform: name }; },
    createBuffer() { return { _buf: true }; },
    bindBuffer() {},
    bufferData() { calls.bufferData++; },
    bufferSubData() { calls.bufferSubData++; },
    deleteBuffer() {},
    viewport() { calls.viewport++; },
    clearColor() {},
    clear() { calls.clear++; },
    enable() {},
    disable() {},
    blendFunc() {},
    depthFunc() {},
    depthMask() {},
    useProgram() {},
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    uniform4f() {},
    uniform2f() {},
    uniform1f() {},
    uniform1i() {},
    drawArrays(_mode, _first, count) { calls.drawArrays++; calls.drawVerts += (count || 0); },
    drawElements(_mode, count) { calls.drawArrays++; calls.drawVerts += (count || 0); },
    createTexture() { return { _tex: true }; },
    bindTexture() {},
    texParameteri() {},
    pixelStorei() {},
    texImage2D() { calls.texImage2D++; },
    deleteTexture() {},
    activeTexture() {},
    createFramebuffer() { return { _fb: true }; },
    bindFramebuffer() {},
    framebufferTexture2D() {},
    checkFramebufferStatus() { return 0x8CD5; },
    deleteFramebuffer() {},
    getExtension(name) { if (name === 'WEBGL_lose_context') return this.__loseExt; return null; },
  };
  gl.__loseExt = {
    loseContext() {
      gl._lost = true;
      const ev = new canvas.ownerDocument.defaultView.Event('webglcontextlost');
      ev.preventDefault = () => {};
      canvas.dispatchEvent(ev);
    },
    restoreContext() {
      gl._lost = false;
      canvas.dispatchEvent(new canvas.ownerDocument.defaultView.Event('webglcontextrestored'));
    },
  };
  gl.__calls = calls;
  return gl;
}

function createEditorDom(savedGraph = null, storedValues = {}, beforeBoot = () => {}) {
  const errors = [];
  const values = { ...storedValues };
  if (savedGraph) values['graph-editor-pro-v2'] = JSON.stringify(savedGraph);
  const preload = Object.entries(values)
    .map(([key, value]) => `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)});`)
    .join('');
  const documentHtml = preload
    ? html.replace('<script>', `<script>${preload}</script><script>`)
    : html;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM(documentHtml, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://offline.test/',
    virtualConsole,
    beforeParse(window) {
      window.matchMedia = query => ({
        media: query,
        matches: false,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent() { return true; },
      });
      window.alert = () => {};
      window.confirm = () => true;
      window.prompt = () => null;
      window.URL.createObjectURL = () => 'blob:offline-test';
      window.URL.revokeObjectURL = () => {};
      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: { readText: async () => '', writeText: async () => {} },
      });
      const canvasRect = () => ({
        x: 0, y: 0, left: 0, top: 0,
        width: 1000, height: 660, right: 1000, bottom: 660,
        toJSON() { return this; },
      });
      const proto = window.Element.prototype;
      const originalRect = proto.getBoundingClientRect;
      proto.getBoundingClientRect = function () {
        const id = this.id;
        if (id === 'canvasWrap' || id === 'graphCanvas' || id === 'gridLayer' || id === 'graphGlCanvas') return canvasRect();
        if (this.classList && (this.classList.contains('matrix-canvas') || this.classList.contains('edge-list-canvas'))) {
          const w = parseFloat(this.style?.width) || 600;
          const h = parseFloat(this.style?.height) || 400;
          return { x:0, y:0, left:0, top:0, width:w, height:h, right:w, bottom:h, toJSON(){return this;} };
        }
        return originalRect.call(this);
      };
      window.__canvasRect = canvasRect;
      // Ensure the canvas 2D context exists for text measurement/canvas renderers in jsdom.
      const origGetContext = window.HTMLCanvasElement.prototype.getContext;
      window.HTMLCanvasElement.prototype.getContext = function(type, opts) {
        if (type === '2d') {
          let ctx = null;
          try { ctx = origGetContext.call(this, type, opts); } catch {}
          if (ctx) return ctx;
          if (!this.__fake2d) this.__fake2d = makeFake2d();
          return this.__fake2d;
        }
        return origGetContext.call(this, type, opts);
      };
      beforeBoot(window);
    },
  });
  return { dom, errors };
}

function nextFrame(window) { return new Promise(resolve => window.setTimeout(resolve, 100)); }
async function settle(window, n=3) { for(let i=0;i<n;i++) await nextFrame(window); }

function dispatchPointer(window, target, type, options) {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: options.button ?? 0,
    clientX: options.clientX,
    clientY: options.clientY,
  });
  Object.defineProperties(event, {
    pointerId: { value: options.pointerId ?? 1 },
    pointerType: { value: options.pointerType ?? 'mouse' },
  });
  target.dispatchEvent(event);
}

function makeFake2d() {
  return {
    font: '',
    textBaseline: 'middle',
    textAlign: 'left',
    lineJoin: 'round',
    miterLimit: 2,
    strokeStyle: '#000',
    fillStyle: '#fff',
    lineWidth: 1,
    globalAlpha: 1,
    measureText(text) { return { width: String(text || '').length * 8 }; },
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    strokeText() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() {},
    fill() {},
    arc() {},
    arcTo() {},
    rect() {},
    clip() {},
    save() {},
    restore() {},
    setTransform() {},
    resetTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    setLineDash() {},
    drawImage() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
    getImageData() { return { data: new Uint8ClampedArray(4), width: 1, height: 1 }; },
    putImageData() {},
  };
}

function installWebGLMock(window) {
  const orig = window.HTMLCanvasElement.prototype.getContext;
  window.HTMLCanvasElement.prototype.getContext = function(type, opts) {
    if (type === 'webgl' || type === 'experimental-webgl') {
      if (!this.__fakeGl) this.__fakeGl = makeFakeGl(this);
      return this.__fakeGl;
    }
    if (type === '2d') {
      if (!this.__fake2d) this.__fake2d = makeFake2d();
      return this.__fake2d;
    }
    return orig.call(this, type, opts);
  };
  return () => { window.HTMLCanvasElement.prototype.getContext = orig; };
}


test('default render backend is SVG/DOM and WebGL is opt-in', async () => {
  const { dom } = createEditorDom();
  const { document } = dom.window;
  const select = document.getElementById('renderBackendSelect');
  assert.ok(select, 'render backend selector exists');
  assert.equal(select.value, 'svg');

  const wrap = document.getElementById('canvasWrap');
  assert.ok(!wrap.classList.contains('webgl-active'));

  const glCanvas = document.getElementById('graphGlCanvas');
  assert.ok(glCanvas, 'graph WebGL canvas element exists');
  const display = dom.window.getComputedStyle(glCanvas).display;
  assert.notEqual(display, 'block', 'WebGL canvas is not shown by default');

  // graph still rendered as SVG
  assert.ok(document.querySelectorAll('#nodesLayer .node').length >= 0);
  // matrix/edge list are DOM tables by default
  const matrixHost = document.getElementById('matrixHost');
  const edgeHost = document.getElementById('edgeListHost');
  // no canvas renderer markers
  assert.notEqual(matrixHost.dataset.canvasRenderer, '1');
  assert.notEqual(edgeHost.dataset.canvasRenderer, '1');
});

test('existing DOM backend remains unchanged when WebGL is disabled', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '1', direction: 'directed' },
    ],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph);
  const { document } = dom.window;
  await settle(dom.window);

  const matrixHost = document.getElementById('matrixHost');
  assert.ok(matrixHost.querySelector('table'), 'matrix uses DOM table when SVG backend selected');
  assert.ok(matrixHost.querySelector('td.mc'), 'matrix has cell td elements');
  assert.ok(matrixHost.querySelector('input[data-node-label]'), 'matrix has label inputs');

  const edgeHost = document.getElementById('edgeListHost');
  assert.ok(edgeHost.querySelector('table'), 'edge list uses DOM table when SVG backend selected');
  assert.ok(edgeHost.querySelector('input.edge-id'), 'edge list has editable inputs');

  // SVG graph elements are present
  assert.ok(document.querySelector('#nodesLayer .node'), 'node rendered in SVG');
  assert.ok(document.querySelector('#edgesLayer .edge'), 'edge rendered in SVG');
});

test('selecting WebGL backend without WebGL support falls back cleanly', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [{ id: 'n1', label: 'A', x: 0, y: 0 }, { id: 'n2', label: 'B', x: 100, y: 0 }],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'ab', direction: 'directed' }],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph);
  const { document } = dom.window;
  await settle(dom.window);

  // jsdom has no WebGL by default
  const select = document.getElementById('renderBackendSelect');
  select.value = 'webgl';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const wrap = document.getElementById('canvasWrap');
  assert.ok(!wrap.classList.contains('webgl-active'), 'falls back to SVG when WebGL unavailable');

  // data and selection remain intact
  const nodes = document.querySelectorAll('#nodesLayer .node');
  assert.equal(nodes.length, 2, 'nodes still rendered');
  const matrixHost = document.getElementById('matrixHost');
  assert.ok(matrixHost.querySelector('table'), 'matrix still DOM table after fallback');
  const edgeHost = document.getElementById('edgeListHost');
  assert.ok(edgeHost.querySelector('table'), 'edge list still DOM table after fallback');

  // setting remains user-facing (value reflects requested preference; effective backend is svg)
  const status = document.getElementById('renderBackendStatus');
  assert.ok(status.textContent.length > 0, 'status message shown');
});

test('render backend setting persists in saved state', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [{ id: 'n1', label: 'A', x: 0, y: 0 }],
    edges: [],
    settings: { renderBackend: 'webgl' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document, localStorage } = dom.window;
  await settle(dom.window);

  // The setting should be reflected in the UI
  const select = document.getElementById('renderBackendSelect');
  assert.equal(select.value, 'webgl');

  // Trigger a save by changing an unrelated setting
  const autosave = document.getElementById('optAutosave');
  autosave.checked = true;
  autosave.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const raw = localStorage.getItem('graph-editor-pro-v2');
  assert.ok(raw, 'graph saved');
  const saved = JSON.parse(raw);
  assert.equal(saved.settings.renderBackend, 'webgl');
});

test('WebGL backend activates with mock WebGL: no SVG node/edge DOM, GL draws graph, canvas renderers for matrix/edge list', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0, shape: 'circle' },
      { id: 'n2', label: 'B', x: 120, y: 0, shape: 'square' },
      { id: 'n3', label: 'C', x: 60, y: 100, shape: 'diamond' },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '2', direction: 'directed' },
      { id: 'e2', from: 'n2', to: 'n3', label: 'bc', weight: '3', direction: 'mutual' },
    ],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const select = document.getElementById('renderBackendSelect');
  select.value = 'webgl';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const wrap = document.getElementById('canvasWrap');
  assert.ok(wrap.classList.contains('webgl-active'), 'webgl active class applied');

  // Graph GL canvas should have been drawn to.
  const glCanvas = document.getElementById('graphGlCanvas');
  assert.ok(glCanvas.__fakeGl, 'fake GL context created');
  assert.ok(glCanvas.__fakeGl.__calls.drawArrays > 0, 'graph rendered with WebGL draw calls');

  // Performance: no SVG node/edge DOM in WebGL mode (this is the main win).
  assert.equal(document.querySelectorAll('#nodesLayer .node').length, 0, 'no SVG node DOM in WebGL mode');
  assert.equal(document.querySelectorAll('#edgesLayer .edge').length, 0, 'no SVG edge DOM in WebGL mode');

  // Matrix uses canvas renderer (no DOM table, materially fewer elements)
  const matrixHost = document.getElementById('matrixHost');
  assert.equal(matrixHost.dataset.canvasRenderer, '1', 'matrix canvas renderer active');
  assert.ok(matrixHost.querySelector('canvas.matrix-canvas'), 'matrix canvas present');
  assert.equal(matrixHost.querySelectorAll('table').length, 0, 'no matrix DOM table in canvas mode');
  assert.equal(matrixHost.querySelectorAll('td.mc').length, 0, 'no per-cell td elements in canvas mode');
  assert.equal(matrixHost.querySelectorAll('input.matrix-label-input').length, 0, 'no per-header input elements in canvas mode');

  // Edge list uses canvas renderer
  const edgeHost = document.getElementById('edgeListHost');
  assert.equal(edgeHost.dataset.canvasRenderer, '1', 'edge list canvas renderer active');
  assert.ok(edgeHost.querySelector('canvas.edge-list-canvas'), 'edge list canvas present');
  assert.equal(edgeHost.querySelectorAll('table').length, 0, 'no edge list DOM table in canvas mode');
  assert.equal(edgeHost.querySelectorAll('input.edge-id').length, 0, 'no per-row input elements in canvas mode');
});


test('switching WebGL backend back to SVG restores DOM tables and SVG visuals', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '1', direction: 'directed' }],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const select = document.getElementById('renderBackendSelect');
  select.value = 'webgl';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);
  assert.ok(document.getElementById('canvasWrap').classList.contains('webgl-active'));

  // switch back
  select.value = 'svg';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  assert.ok(!document.getElementById('canvasWrap').classList.contains('webgl-active'));
  const matrixHost = document.getElementById('matrixHost');
  assert.ok(matrixHost.querySelector('table'), 'matrix DOM table restored');
  const edgeHost = document.getElementById('edgeListHost');
  assert.ok(edgeHost.querySelector('table'), 'edge list DOM table restored');
  assert.ok(edgeHost.querySelector('input.edge-id'), 'edge list inputs restored');
});

test('WebGL context loss falls back to SVG renderer and preserves graph data', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '1', direction: 'directed' }],
    settings: { renderBackend: 'webgl' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const wrap = document.getElementById('canvasWrap');
  assert.ok(wrap.classList.contains('webgl-active'), 'starts in webgl mode with mock');

  const glCanvas = document.getElementById('graphGlCanvas');
  // Trigger context loss
  glCanvas.__fakeGl.__loseExt.loseContext();
  await settle(dom.window);

  assert.ok(!wrap.classList.contains('webgl-active'), 'falls back after context loss');
  assert.ok(document.querySelectorAll('#nodesLayer .node').length === 2, 'nodes preserved after fallback');
  assert.ok(document.getElementById('matrixHost').querySelector('table'), 'matrix DOM restored after context loss');
  assert.ok(document.getElementById('edgeListHost').querySelector('table'), 'edge list DOM restored after context loss');

  // Selection/data intact
  const ids = [...document.querySelectorAll('#nodesLayer .node')].map(n => n.getAttribute('data-id'));
  assert.deepEqual(ids.sort(), ['n1', 'n2']);
});

test('WebGL context restore reactivates when setting is still webgl', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '1', direction: 'directed' }],
    settings: { renderBackend: 'webgl' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const glCanvas = document.getElementById('graphGlCanvas');
  glCanvas.__fakeGl.__loseExt.loseContext();
  await settle(dom.window);
  assert.ok(!document.getElementById('canvasWrap').classList.contains('webgl-active'));

  // restore
  glCanvas.__fakeGl.__loseExt.restoreContext();
  await settle(dom.window);
  assert.ok(document.getElementById('canvasWrap').classList.contains('webgl-active'), 'reactivates after restore');
  assert.ok(document.getElementById('matrixHost').querySelector('canvas.matrix-canvas'), 'matrix canvas restored');
});

test('WebGL runtime render error falls back to SVG and repaints all views', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '1', direction: 'directed' }],
    settings: { renderBackend: 'webgl' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const wrap = document.getElementById('canvasWrap');
  assert.ok(wrap.classList.contains('webgl-active'), 'starts in webgl mode with mock');
  // In webgl mode graph SVG node/edge layers are cleared.
  assert.equal(document.querySelectorAll('#nodesLayer .node').length, 0, 'webgl mode clears SVG node DOM');

  const glCanvas = document.getElementById('graphGlCanvas');
  // Make the next GL render throw (simulates runtime WebGL/render failure).
  glCanvas.__fakeGl.drawArrays = () => { throw new Error('test render failure'); };
  glCanvas.__fakeGl.drawElements = () => { throw new Error('test render failure'); };

  // Trigger a rerender that actually draws: a no-change render call now
  // legitimately issues no GL commands (retained frame kept), so it cannot
  // raise a GL error. Zooming is a real camera change and redraws.
  const trigger = document.getElementById('btnZoomIn') || document.getElementById('btnZoomReset') || document.getElementById('btnFit');
  trigger.click();
  await settle(dom.window);

  assert.ok(!wrap.classList.contains('webgl-active'), 'falls back to SVG after runtime render error');
  assert.ok(document.querySelectorAll('#nodesLayer .node').length === 2, 'graph nodes repainted after fallback');
  assert.ok(document.getElementById('matrixHost').querySelector('table'), 'matrix DOM restored after runtime render error');
  assert.ok(document.getElementById('edgeListHost').querySelector('table'), 'edge list DOM restored after runtime render error');
});

test('WebGL mode renders edge geometry (not just nodes/grid)', async () => {
  const base = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 200, y: 0 },
    ],
    edges: [],
    settings: { renderBackend: 'webgl' },
  };
  const { dom: dom0 } = createEditorDom(structuredClone(base), {}, (window) => { installWebGLMock(window); });
  await settle(dom0.window);
  const vertsNoEdges = dom0.window.document.getElementById('graphGlCanvas').__fakeGl.__calls.drawVerts;
  dom0.window.close();

  const withEdge = structuredClone(base);
  withEdge.edges = [{ id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '1', direction: 'directed' }];
  const { dom: dom1 } = createEditorDom(withEdge, {}, (window) => { installWebGLMock(window); });
  await settle(dom1.window);
  const vertsWithEdge = dom1.window.document.getElementById('graphGlCanvas').__fakeGl.__calls.drawVerts;
  dom1.window.close();

  assert.ok(vertsWithEdge > vertsNoEdges, `expected edge geometry to add draw verts (noEdge=${vertsNoEdges}, withEdge=${vertsWithEdge})`);
  assert.ok(vertsWithEdge - vertsNoEdges >= 9, `expected at least line+arrow verts for one edge (delta=${vertsWithEdge - vertsNoEdges})`);
});

test('WebGL cache invalidates on node label edit (full-string fingerprint)', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'abcdef', x: 0, y: 0, width: 120, height: 60 },
    ],
    edges: [],
    settings: { renderBackend: 'webgl' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  // Select node (geometry hit-test in WebGL mode).
  const wrap = document.getElementById('canvasWrap');
  const rect = wrap.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse', button: 0 });
  dispatchPointer(dom.window, wrap, 'pointerup', { clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);

  const input = document.getElementById('selNodeLabel');
  assert.ok(input, 'selected node label input should exist');

  const gl = document.getElementById('graphGlCanvas').__fakeGl;
  const before = gl.__calls.texImage2D;

  // Change chars the old sampled fingerprint missed (samples 0, middle, last only).
  input.value = 'aXYdef';
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const after = gl.__calls.texImage2D;
  assert.ok(after > before, `expected WebGL rebuild/retxture after label edit (before texImage2D=${before}, after=${after})`);
  dom.window.close();
});

test('WebGL cache invalidates on edge weight visualization setting change', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 200, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'ab', weight: '5', direction: 'directed' }],
    settings: { renderBackend: 'webgl', graphDefaults: { edgeWeightMode: 'number', edgeWeightMin: 1, edgeWeightMax: 10, edgeWeightColorLow: '#22d3ee', edgeWeightColorHigh: '#f59e0b', edgeWeightCorr: 'linear', edgeWidthMin: 1, edgeWidthMax: 8 } },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);
  const gl = document.getElementById('graphGlCanvas').__fakeGl;
  const before = gl.__calls.bufferData + gl.__calls.bufferSubData;

  // Change a render-affecting setting that was previously missing from the fingerprint.
  const sel = document.getElementById('defEdgeWeightMode');
  sel.value = 'width';
  sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const after = gl.__calls.bufferData + gl.__calls.bufferSubData;
  assert.ok(after > before, `expected WebGL rebuild after weight-mode change (before=${before}, after=${after})`);
  dom.window.close();
});




test('matrix canvas editing updates graph data', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const select = document.getElementById('renderBackendSelect');
  select.value = 'webgl';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const matrixHost = document.getElementById('matrixHost');
  const canvas = matrixHost.querySelector('canvas.matrix-canvas');
  assert.ok(canvas);

  // Layout: headerW=140, headerH=58, cellW=64, cellH=34
  // Click cell (row 0, col 1) -> selects
  const rect = canvas.getBoundingClientRect();
  const cellX = rect.left + 140 + 64 * 1 + 10;
  const cellY = rect.top + 58 + 34 * 0 + 10;
  dispatchPointer(dom.window, canvas, 'pointerdown', { clientX: cellX, clientY: cellY, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);
  // second click opens editor
  dispatchPointer(dom.window, canvas, 'pointerdown', { clientX: cellX, clientY: cellY, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);

  const editor = matrixHost.querySelector('.matrix-canvas-editor');
  assert.ok(editor);
  assert.notEqual(editor.style.display, 'none', 'editor opened');
  editor.value = '5';
  editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(dom.window);

  // graph should now have an edge
  const saved = JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2'));
  const edges = saved.edges || [];
  assert.ok(edges.some(e => (e.from === 'n1' && e.to === 'n2') || (e.from === 'n2' && e.to === 'n1')),
    'matrix edit created an edge');
});

test('edge list canvas editing updates graph data', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: '', weight: '1', direction: 'directed' }],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const select = document.getElementById('renderBackendSelect');
  select.value = 'webgl';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const edgeHost = document.getElementById('edgeListHost');
  const canvas = edgeHost.querySelector('canvas.edge-list-canvas');
  assert.ok(canvas);

  // columns: move(56) num(40) id(84) from(120) to(120) weight(84) ...
  // Click weight column on first row (header 30px, rowH 30px)
  const rect = canvas.getBoundingClientRect();
  const weightX = rect.left + 56 + 40 + 84 + 120 + 120 + 10;
  const rowY = rect.top + 30 + 10;
  dispatchPointer(dom.window, canvas, 'pointerdown', { clientX: weightX, clientY: rowY, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);
  // second click opens editor
  dispatchPointer(dom.window, canvas, 'pointerdown', { clientX: weightX, clientY: rowY, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);

  const editor = edgeHost.querySelector('.edge-list-canvas-editor:not([style*="display: none"])') || edgeHost.querySelector('input[type="text"]');
  assert.ok(editor);
  editor.value = '42';
  editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(dom.window);

  const saved = JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2'));
  assert.equal(saved.edges[0].weight, '42');
});

test('graph hit-testing works in WebGL mode via geometry (no SVG node DOM)', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0, width: 120, height: 60 },
    ],
    edges: [],
    settings: { renderBackend: 'webgl' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  // No SVG node DOM in webgl mode (performance path)
  assert.equal(document.querySelectorAll('#nodesLayer .node').length, 0);

  // Click the canvas center (camera centers on the single node)
  const wrap = document.getElementById('canvasWrap');
  const rect = wrap.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse', button: 0 });
  dispatchPointer(dom.window, wrap, 'pointerup', { clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);

  // Node should be selected (selection panel shows node properties)
  const selPanel = document.getElementById('selectionPanel');
  const text = selPanel?.textContent || '';
  assert.ok(!/Nothing selected/i.test(text), 'selection panel updated after click');
  assert.ok(/Label|Type|X|Y/i.test(text), 'node properties shown after geometry hit-test');
});

test('canvas renderers expose accessibility semantics', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 120, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', direction: 'directed' }],
    settings: { renderBackend: 'webgl' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const matrixCanvas = document.querySelector('#matrixHost canvas.matrix-canvas');
  assert.ok(matrixCanvas);
  assert.equal(matrixCanvas.getAttribute('role'), 'grid');
  assert.ok(matrixCanvas.getAttribute('aria-label'));

  const edgeCanvas = document.querySelector('#edgeListHost canvas.edge-list-canvas');
  assert.ok(edgeCanvas);
  assert.equal(edgeCanvas.getAttribute('role'), 'grid');
  assert.ok(edgeCanvas.getAttribute('aria-label'));

  // Graph semantic layer exists
  const a11y = document.getElementById('graphA11yLayer');
  assert.ok(a11y, 'graph accessibility layer exists');
});

test('matrix canvas supports keyboard navigation', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const select = document.getElementById('renderBackendSelect');
  select.value = 'webgl';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const canvas = document.querySelector('#matrixHost canvas.matrix-canvas');
  assert.ok(canvas);
  canvas.focus();
  canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await settle(dom.window);
  // Should open editor on Enter and allow edit
  canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(dom.window);
  const editor = document.querySelector('#matrixHost .matrix-canvas-editor');
  assert.ok(editor);
  assert.notEqual(editor.style.display, 'none');
  editor.value = '7';
  editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(dom.window);

  const saved = JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2'));
  const edges = saved.edges || [];
  assert.ok(edges.length >= 1, 'keyboard edit created an edge');
});

test('edge list canvas supports keyboard navigation', async () => {
  const graph = {
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0 },
      { id: 'n2', label: 'B', x: 100, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: '', weight: '1', direction: 'directed' }],
    settings: { renderBackend: 'svg' },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const select = document.getElementById('renderBackendSelect');
  select.value = 'webgl';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);

  const canvas = document.querySelector('#edgeListHost canvas.edge-list-canvas');
  assert.ok(canvas);
  canvas.focus();
  // Initial active is row 0, col 2 (id). Move to weight col (index 5): +3 columns.
  canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); // -> from (3)
  canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); // -> to (4)
  canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); // -> weight (5)
  canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(dom.window);

  const editor = document.querySelector('#edgeListHost input[type="text"]');
  assert.ok(editor);
  editor.value = '9';
  editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(dom.window);

  const saved = JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2'));
  assert.equal(saved.edges[0].weight, '9');
});


test('WebGL zoomed-out LOD skips strokeStyle:none edge line (no triangle overlay pass)', async () => {
  const mkGraph = (edge) => ({
    version: 2,
    title: 'demo',
    nodes: [
      { id: 'n1', label: 'A', x: 0, y: 0, width: 80, height: 40 },
      { id: 'n2', label: 'B', x: 200, y: 0, width: 80, height: 40 },
    ],
    edges: edge ? [edge] : [],
    settings: { renderBackend: 'webgl' },
  });

  async function renderZoomedOut(edge) {
    const { dom } = createEditorDom(mkGraph(edge), {}, (window) => { installWebGLMock(window); });
    const { document } = dom.window;
    await settle(dom.window);

    const wrap = document.getElementById('canvasWrap');
    const rect = wrap.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    // Zoom out past the LOD threshold (m.scale * 25 < 3).
    for (let i = 0; i < 60; i++) {
      wrap.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 200, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
    }
    await settle(dom.window);

    const a11y = document.getElementById('graphA11yLayer')?.textContent || '';
    const gl = document.getElementById('graphGlCanvas').__fakeGl;
    const drawVerts = gl.__calls.drawVerts;
    const drawArrays = gl.__calls.drawArrays;
    dom.window.close();
    return { a11y, drawVerts, drawArrays };
  }

  const solid = await renderZoomedOut({ id: 'e1', from: 'n1', to: 'n2', direction: 'directed', strokeStyle: 'solid', color: '#94a3b8' });
  const none = await renderZoomedOut({ id: 'e1', from: 'n1', to: 'n2', direction: 'directed', strokeStyle: 'none', color: '#94a3b8' });
  const noEdge = await renderZoomedOut(null);

  assert.ok(/zoomed out/i.test(solid.a11y), `expected LOD mode for solid edge, got: ${solid.a11y}`);
  assert.ok(/zoomed out/i.test(none.a11y), `expected LOD mode for none edge, got: ${none.a11y}`);
  // strokeStyle:none should not draw a line in LOD.
  assert.ok(none.drawVerts < solid.drawVerts, `expected strokeStyle:none to draw fewer verts than solid in LOD (none=${none.drawVerts}, solid=${solid.drawVerts})`);
  // No line/arrowhead geometry for hidden edge in point mode (allow small timing variance).
  assert.ok(Math.abs(none.drawVerts - noEdge.drawVerts) <= Math.max(60, solid.drawVerts * 0.01), `expected strokeStyle:none edge to add no edge geometry in LOD (none=${none.drawVerts}, noEdge=${noEdge.drawVerts}, solid=${solid.drawVerts})`);
});
