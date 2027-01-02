import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';

const html = await readFile('index.html', 'utf8');

function makeFakeGl(canvas) {
  const deletedTextures = new Set();
  const texDims = new WeakMap();
  let boundTex = null;
  let boundFbo = null;
  let useTex = 0;
  const calls = { drawArrays: 0, drawElements: 0, drawElementCounts: [], drawElementModes: [], drawCallLog: [], clear: 0, texImage2D: 0, viewport: 0, bufferData: 0, vertexBufferData: 0, elementBufferData: 0, bufferSubData: 0, subDataBytes: 0, createTexture: 0, deleteTexture: 0, bindDeletedTexture: 0, drawVerts: 0, screenDrawCalls: 0, screenDrawVerts: 0, screenTexDraws: 0, screenSolidDraws: 0, fboDrawCalls: 0, fboSizes: [], framebufferCreates: 0, framebufferBinds: 0, subDataLog: null, bufferDataLog: [] };
  const gl = {
    canvas,
    _lost: false,
    _maxTextureSize: 4096,
    VERTEX_SHADER: 0x8B31,
    FRAGMENT_SHADER: 0x8B30,
    COMPILE_STATUS: 0x8B81,
    LINK_STATUS: 0x8B82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88E4,
    DYNAMIC_DRAW: 0x88E8,
    STREAM_DRAW: 0x88E0,
    FLOAT: 0x1406,
    UNSIGNED_SHORT: 0x1403,
    TRIANGLES: 0x0004,
    POINTS: 0x0000,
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
      if (pname === 0x0D33) return gl._maxTextureSize; // MAX_TEXTURE_SIZE
      return 0;
    },
    getProgramInfoLog() { return ''; },
    deleteProgram() {},
    getAttribLocation(_p, name) { return ({ aPos: 0, aColor: 1, aUv: 2 }[name] ?? 0); },
    getUniformLocation(_p, name) { return { _uniform: name }; },
    createBuffer() { return { _buf: true }; },
    bindBuffer() {},
    bufferData(target, data) {
      calls.bufferData++;
      if (target === gl.ARRAY_BUFFER) calls.vertexBufferData++;
      if (target === gl.ELEMENT_ARRAY_BUFFER) calls.elementBufferData++;
      if (data && typeof data.byteLength === 'number') calls.bufferDataLog.push({ target, bytes: data.byteLength });
    },
    bufferSubData(_t, offset, data) {
      const bytes = data?.byteLength || 0;
      calls.bufferSubData++;
      calls.subDataBytes += bytes;
      if (calls.subDataLog) calls.subDataLog.push({ offset, bytes });
    },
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
    uniform1f(loc, v) { if (loc && loc._uniform === 'uUseTex') useTex = v; },
    uniform1i() {},
    drawArrays(mode, first, count) {
      const n = count || 0;
      calls.drawCallLog.push({ mode, first, count: n, textured: Boolean(useTex), indexed: false });
      calls.drawArrays++;
      calls.drawVerts += n;
      if (boundFbo) {
        calls.fboDrawCalls++;
      } else {
        calls.screenDrawCalls++;
        calls.screenDrawVerts += n;
        if (useTex) calls.screenTexDraws++;
        else calls.screenSolidDraws++;
      }
    },
    drawElements(mode, count) {
      const n = count || 0;
      calls.drawCallLog.push({ mode, count: n, textured: Boolean(useTex), indexed: true });
      calls.drawElements++;
      calls.drawElementCounts.push(n);
      calls.drawElementModes.push(mode);
      calls.drawArrays++;
      calls.drawVerts += n;
      if (boundFbo) calls.fboDrawCalls++;
      else {
        calls.screenDrawCalls++;
        calls.screenDrawVerts += n;
        if (useTex) calls.screenTexDraws++;
        else calls.screenSolidDraws++;
      }
    },
    createTexture() { calls.createTexture++; return { _tex: true }; },
    bindTexture(_t, tex) { boundTex = tex || null; if (tex && deletedTextures.has(tex)) calls.bindDeletedTexture++; },
    texParameteri() {},
    pixelStorei() {},
    texImage2D(...args) {
      calls.texImage2D++;
      if (boundTex && args.length >= 6 && typeof args[3] === 'number' && typeof args[4] === 'number') {
        texDims.set(boundTex, { w: args[3], h: args[4] });
      }
    },
    deleteTexture(tex) { calls.deleteTexture++; if (tex) deletedTextures.add(tex); },
    activeTexture() {},
    createFramebuffer() { calls.framebufferCreates++; return { _fb: true }; },
    bindFramebuffer(_t, fb) { calls.framebufferBinds++; boundFbo = fb || null; },
    framebufferTexture2D(_t, _att, _tt, tex) {
      const d = tex && texDims.get(tex);
      if (d) calls.fboSizes.push(d);
    },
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

function createEditorDom(savedGraph = null, storedValues = {}, beforeBoot = () => {}, scriptHook = '') {
  const errors = [];
  const values = { ...storedValues };
  if (savedGraph) values['graph-editor-pro-v2'] = JSON.stringify(savedGraph);
  const preload = Object.entries(values)
    .map(([key, value]) => `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)});`)
    .join('');
  let documentHtml = preload
    ? html.replace('<script>', `<script>${preload}</script><script>`)
    : html;
  if (scriptHook) {
    const hookAt = documentHtml.lastIndexOf('})();');
    assert.ok(hookAt > 0, 'app closure is available for renderer test instrumentation');
    documentHtml = documentHtml.slice(0, hookAt) + scriptHook + '\n' + documentHtml.slice(hookAt);
  }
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

test('WebGL polygon meshes and ellipse sprites share a batched node draw', async () => {
  const graph = {
    version: 2, title: 'mixed-shape-batch', mode: 'select',
    nodes: [], edges: [], settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };
  async function shapeDraws(nodes) {
    const { dom } = createEditorDom({ ...graph, nodes }, {}, window => { installWebGLMock(window); });
    await settle(dom.window);
    const gl = dom.window.document.getElementById('graphGlCanvas').__fakeGl;
    const draws = gl.__calls.drawCallLog.filter(draw => draw.textured && draw.mode === gl.TRIANGLES);
    dom.window.close();
    return draws.at(-1) || null;
  }
  const rectangle = { id: 'rect', label: '', x: 0, y: 0, order: 0, shape: 'square', color: '#0ea5e9', width: 80, height: 50 };
  const ellipse = { id: 'ellipse', label: '', x: 120, y: 0, order: 1, shape: 'circle', color: '#f97316', width: 60, height: 60 };
  const rectDraws = await shapeDraws([rectangle]);
  const ellipseDraws = await shapeDraws([ellipse]);
  const mixedDraws = await shapeDraws([rectangle, ellipse]);
  assert.ok(rectDraws, 'polygon geometry is submitted in a triangle draw');
  assert.equal(rectDraws.indexed, true, 'polygon outline and fill retain shared vertices in the element buffer');
  assert.ok(rectDraws.count > 6, `rectangle fill/stroke contribute mesh triangles (${rectDraws.count} vertices)`);
  assert.ok(ellipseDraws, 'ellipse remains an atlas sprite');
  assert.ok(mixedDraws, 'same-page ellipse sprite and polygon mesh are drawn together');
  assert.equal(mixedDraws.count, rectDraws.count + ellipseDraws.count,
    'the mixed draw contains both the full mesh and the ellipse sprite vertices');
});

test('WebGL curved edges use quarter-scale graph-space tessellation independent of zoom and DPR', async () => {
  const { dom } = createEditorDom(null, {}, window => { installWebGLMock(window); },
    'window.__rendererDebug = { pushEdgePath, tessellateCubic };');
  const { pushEdgePath, tessellateCubic } = dom.window.__rendererDebug;
  const curve = { kind: 'cubic', sx: 0, sy: 0, c1x: 0, c1y: 100, c2x: 100, c2y: 100, ex: 100, ey: 0 };
  const baselineSegments = tessellateCubic(
    { x: curve.sx, y: curve.sy }, { x: curve.c1x, y: curve.c1y },
    { x: curve.c2x, y: curve.c2y }, { x: curve.ex, y: curve.ey }, undefined, 0.5,
  ).length - 1;
  const countSegments = (scale, dpr) => {
    let lines = 0;
    pushEdgePath({ pushLine() { lines++; }, pushCircle() {} },
      { scale, dpr }, curve, 2, [1, 1, 1, 1], null);
    return lines;
  };
  const atOne = countSegments(1, 1);
  assert.ok(atOne <= Math.ceil(baselineSegments / 4),
    `graph-space edge tessellation reduces curve segments at least 4x (${baselineSegments} -> ${atOne})`);
  assert.equal(countSegments(8, 4), atOne, 'zoom and DPR do not alter retained curve geometry');
  dom.window.close();
});

test('WebGL polygon outlines use sharp miter joins without round-corner fans', async () => {
  const graph = {
    version: 2, title: 'sharp-polygon-outline', mode: 'select',
    nodes: [{ id: 'diamond', label: '', x: 0, y: 0, order: 0, shape: 'diamond', color: '#0ea5e9', width: 60, height: 60 }],
    edges: [], settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };
  async function meshCounts(strokeStyle, strokeColor) {
    const fixture = structuredClone(graph);
    fixture.nodes[0].strokeStyle = strokeStyle;
    fixture.nodes[0].strokeColor = strokeColor;
    fixture.nodes[0].strokeSize = 3;
    const { dom } = createEditorDom(
      fixture,
      {},
      window => { installWebGLMock(window); },
      'window.__rendererDebug = { graphGl };',
    );
    await settle(dom.window);
    const gl = dom.window.document.getElementById('graphGlCanvas').__fakeGl;
    const seg = dom.window.__rendererDebug.graphGl.nodeMixSeg;
    const draw = gl.__calls.drawCallLog.filter(item => item.textured && item.mode === gl.TRIANGLES).at(-1);
    const result = { vertices: seg.vertCount, indices: seg.indexCount, draw };
    dom.window.close();
    return result;
  }
  const withoutOutline = await meshCounts('none', null);
  const withOutline = await meshCounts('solid', '#ffffff');
  assert.equal(withOutline.vertices - withoutOutline.vertices, 8,
    'the four-corner outline shares one inner and one outer vertex per corner');
  assert.equal(withOutline.indices - withoutOutline.indices, 4 * 6,
    'each diamond edge uses two indexed triangles');
  assert.equal(withOutline.draw?.indexed, true, 'the mixed sprite/mesh batch is submitted with an element buffer');

  const { dom } = createEditorDom(
    graph,
    {},
    window => { installWebGLMock(window); },
    'window.__rendererDebug = { GlMeshBuilder };',
  );
  const Builder = dom.window.__rendererDebug.GlMeshBuilder;
  const builder = new Builder(128, true);
  builder.pushPolygonStroke([
    { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 1e-8 },
    { x: 20, y: 20 }, { x: 0, y: 20 },
  ], 3, [1, 1, 1, 1]);
  const indices = builder.indices;
  const vertexCount = builder.vertexCount;
  assert.equal(vertexCount, 8, 'near-duplicate corners are welded, retaining only inner/outer vertices per corner');
  assert.equal(indices.length, 24, 'the welded four-edge ring uses two indexed triangles per edge');
  assert.ok(indices.every(index => index >= 0 && index < vertexCount), 'outline indices all point into the compact vertex ring');
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 6, b = indices[i + 1] * 6, c = indices[i + 2] * 6;
    const area = (builder.buf[b] - builder.buf[a]) * (builder.buf[c + 1] - builder.buf[a + 1])
      - (builder.buf[b + 1] - builder.buf[a + 1]) * (builder.buf[c] - builder.buf[a]);
    assert.ok(Math.abs(area) > 1e-8, `outline triangle ${i / 3} is non-degenerate`);
  }
  dom.window.close();
});

test('WebGL shape-atlas sprites keep four-corner quads while rectangles use polygon meshes', async () => {
  const graph = {
    version: 2, title: 'indexed-shape-quad', mode: 'select',
    nodes: ['circle', 'diamond', 'triangleUp', 'triangleDown', 'hexagon'].map((shape, order) => ({
      id: shape, label: '', x: (order - 2.5) * 90, y: 0, order, shape, color: '#0ea5e9', width: 60, height: 60,
    })),
    edges: [], settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };
  const { dom } = createEditorDom(graph, {}, window => { installWebGLMock(window); });
  await settle(dom.window);
  const gl = dom.window.document.getElementById('graphGlCanvas').__fakeGl;
  const shapeDraws = gl.__calls.drawCallLog.filter(draw => draw.textured && draw.mode === gl.TRIANGLES);
  assert.ok(shapeDraws.some(draw => draw.count >= 5 * 6),
    `all supported ellipse sprites are expanded into the shared triangle batch (${JSON.stringify(shapeDraws)})`);
  dom.window.close();
});


test('WebGL procedural ellipse outlines and tessellated edges use indexed meshes', async () => {
  const graph = {
    version: 2, title: 'indexed-fallback-meshes', mode: 'select',
    nodes: [
      { id: 'a', label: '', x: -15, y: 0, order: 0, shape: 'ellipse', color: '#0ea5e9', strokeColor: '#ffffff', strokeSize: 3, width: 32, height: 24 },
      { id: 'b', label: '', x: 15, y: 0, order: 1, shape: 'circle', color: '#f43f5e', strokeColor: '#ffffff', strokeSize: 3, width: 32, height: 32 },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b', label: '', direction: 'directed', strokeSize: 2 },
      { id: 'e2', from: 'a', to: 'b', label: '', direction: 'directed', strokeSize: 2 },
    ],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' }, camera: { x: -50, y: -35, w: 100, h: 70 } },
  };
  const { dom } = createEditorDom(graph, {}, window => { installWebGLMock(window); });
  await settle(dom.window);
  const gl = dom.window.document.getElementById('graphGlCanvas').__fakeGl;
  const indexedCounts = gl.__calls.drawElementCounts.filter(count => count > 6);
  assert.ok(indexedCounts.length >= 2,
    `procedural ellipse fill/outline and tessellated edge paths submit indexed meshes: ${JSON.stringify(gl.__calls.drawElementCounts)}`);
  assert.ok(gl.__calls.drawElementCounts.every(count => count % 3 === 0),
    `indexed shape/edge counts are triangle index counts: ${JSON.stringify(gl.__calls.drawElementCounts)}`);
  dom.window.close();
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


test('WebGL zoomed-out point/line LOD skips strokeStyle:none and switches back on zoom-in', async () => {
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
    const gl = document.getElementById('graphGlCanvas').__fakeGl;
    // Cross into point/line LOD, then back to normal mesh rendering.
    for (let i = 0; i < 60; i++) {
      wrap.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 200, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
    }
    await settle(dom.window);

    const lodA11y = document.getElementById('graphA11yLayer')?.textContent || '';
    const lodDrawVerts = gl.__calls.drawVerts;
    const lodDrawElementModes = gl.__calls.drawElementModes.slice();
    for (let i = 0; i < 60; i++) {
      wrap.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -200, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
    }
    await settle(dom.window);
    const restoredA11y = document.getElementById('graphA11yLayer')?.textContent || '';
    const restoredDrawElementModes = gl.__calls.drawElementModes.slice(lodDrawElementModes.length);
    dom.window.close();
    return { lodA11y, lodDrawVerts, lodDrawElementModes, restoredA11y, restoredDrawElementModes };
  }

  const solid = await renderZoomedOut({ id: 'e1', from: 'n1', to: 'n2', direction: 'directed', strokeStyle: 'solid', color: '#94a3b8' });
  const none = await renderZoomedOut({ id: 'e1', from: 'n1', to: 'n2', direction: 'directed', strokeStyle: 'none', color: '#94a3b8' });
  const noEdge = await renderZoomedOut(null);
  assert.match(solid.lodA11y, /zoomed out/i, `expected point/line LOD for solid edge, got: ${solid.lodA11y}`);
  assert.match(none.lodA11y, /zoomed out/i, `expected point/line LOD for none edge, got: ${none.lodA11y}`);
  assert.ok(solid.lodDrawElementModes.includes(0), 'zoomed-out nodes submit indexed GL_POINTS');
  assert.ok(solid.lodDrawElementModes.includes(1), 'zoomed-out edges submit indexed GL_LINES');
  assert.ok(!/zoomed out/i.test(solid.restoredA11y), `zooming back restores normal mesh mode: ${solid.restoredA11y}`);
  assert.ok(solid.restoredDrawElementModes.includes(4), 'zooming back submits indexed triangle meshes');
  // strokeStyle:none should not draw a line in LOD.
  assert.ok(none.lodDrawVerts < solid.lodDrawVerts, `expected strokeStyle:none to draw fewer verts than solid in LOD (none=${none.lodDrawVerts}, solid=${solid.lodDrawVerts})`);
  assert.ok(Math.abs(none.lodDrawVerts - noEdge.lodDrawVerts) <= Math.max(60, solid.lodDrawVerts * 0.01), `expected strokeStyle:none edge to add no edge geometry in LOD (none=${none.lodDrawVerts}, noEdge=${noEdge.lodDrawVerts}, solid=${solid.lodDrawVerts})`);
});

test('WebGL adding a node renders once and updates only affected buffer ranges', async () => {
  async function measureAdd(shape) {
    const nodes = [];
    for (let i = 0; i < 80; i++) {
      nodes.push({ id: `n${i + 1}`, label: `N${i + 1}`, x: (i % 10) * 140, y: Math.floor(i / 10) * 140, shape, width: 60, height: 60 });
    }
    const edges = [];
    for (let i = 0; i < 120; i++) {
      edges.push({ id: `e${i + 1}`, from: `n${(i % 79) + 1}`, to: `n${((i * 7 + 3) % 79) + 1}`, direction: 'directed' });
    }
    const graph = {
      version: 2,
      title: 'inc-add',
      mode: 'node',
      nodes,
      edges,
      settings: {
        renderBackend: 'webgl',
        nodeShape: shape,
        nodeWidth: 60,
        nodeHeight: 60,
        graphDefaults: { labelsPolicy: 'off' },
        camera: { x: -400, y: -400, w: 1200, h: 800 },
      },
    };
    const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
    const { document } = dom.window;
    await settle(dom.window);
    const wrap = document.getElementById('canvasWrap');
    const rect = wrap.getBoundingClientRect();
    const clickAt = async (x, y) => {
      dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: rect.left + x, clientY: rect.top + y, pointerId: 1, pointerType: 'mouse', button: 0 });
      dispatchPointer(dom.window, wrap, 'pointerup', { clientX: rect.left + x, clientY: rect.top + y, pointerId: 1, pointerType: 'mouse', button: 0 });
      await settle(dom.window);
    };
    // Warm the selected-node shape atlas entry (if any) on the first click.
    await clickAt(80, 80);
    const gl = document.getElementById('graphGlCanvas').__fakeGl;
    const before = { ...gl.__calls };
    await clickAt(200, 80);
    const after = { ...gl.__calls };
    const a11y = document.getElementById('graphA11yLayer')?.textContent || '';
    dom.window.close();
    return {
      a11y,
      clear: after.clear - before.clear,
      bufferData: after.vertexBufferData - before.vertexBufferData,
      bufferSubData: after.bufferSubData - before.bufferSubData,
      subDataBytes: after.subDataBytes - before.subDataBytes,
      createTexture: after.createTexture - before.createTexture,
    };
  }

  const circle = await measureAdd('circle');
  assert.match(circle.a11y, /82 nodes/, `expected 82 nodes after 2 clicks, got: ${circle.a11y}`);
  assert.equal(circle.clear, 1, `expected single coalesced GL frame on circle add, got ${circle.clear}`);
  assert.equal(circle.bufferData, 0, `expected no vertex-buffer reallocation on circle add, got ${circle.bufferData}`);
  assert.ok(circle.bufferSubData >= 1 && circle.bufferSubData <= 2, `expected 1-2 subData uploads on circle add, got ${circle.bufferSubData}`);
  assert.ok(circle.subDataBytes <= 1024, `expected bounded VBO + visible-index uploads on circle add, got ${circle.subDataBytes} bytes`);
  assert.equal(circle.createTexture, 0, `expected no new textures on circle add, got ${circle.createTexture}`);

  const square = await measureAdd('square');
  assert.match(square.a11y, /82 nodes/, `expected 82 nodes after 2 clicks, got: ${square.a11y}`);
  assert.equal(square.clear, 1, `expected single coalesced GL frame on square add, got ${square.clear}`);
  assert.equal(square.bufferData, 0, `expected no VBO reallocation on square add, got ${square.bufferData}`);
  assert.ok(square.bufferSubData >= 1 && square.bufferSubData <= 2, `expected 1-2 subData uploads on square add, got ${square.bufferSubData}`);
});

test('WebGL skips 2D drawing on hidden matrix/edge-list canvases and honors intervening label edits before add', async () => {
  const nodes = Array.from({ length: 6 }, (_, i) => ({ id: `n${i + 1}`, label: `L${i + 1}`, x: i * 160, y: 0 }));
  const edges = Array.from({ length: 10 }, (_, i) => ({ id: `e${i + 1}`, from: `n${(i % 5) + 1}`, to: `n${((i + 1) % 5) + 1}`, direction: 'directed' }));
  const graph = {
    version: 2,
    title: 'hidden-panes',
    mode: 'node',
    nodes,
    edges,
    settings: { renderBackend: 'webgl', noLabel: true, graphDefaults: { labelsPolicy: 'on' }, camera: { x: -400, y: -400, w: 1200, h: 800 } },
  };
  let matrixFills = 0, edgeFills = 0;
  const { dom } = createEditorDom(graph, {}, (window) => {
    installWebGLMock(window);
    const origGetCtx = window.HTMLCanvasElement.prototype.getContext;
    window.HTMLCanvasElement.prototype.getContext = function (type, opts) {
      const ctx = origGetCtx.call(this, type, opts);
      if (type === '2d' && ctx && !ctx.__fillSpied) {
        ctx.__fillSpied = true;
        const origFill = ctx.fillRect;
        ctx.fillRect = (...args) => {
          if (this.classList?.contains('matrix-canvas')) matrixFills++;
          if (this.classList?.contains('edge-list-canvas')) edgeFills++;
          return origFill ? origFill.apply(ctx, args) : undefined;
        };
      }
      return ctx;
    };
  });
  const { document } = dom.window;
  await settle(dom.window);
  // In jsdom matchMedia is false, so .main lacks v-matrix and v-edges.
  assert.ok(document.querySelector('#matrixHost canvas.matrix-canvas'), 'matrix canvas host still mounted');
  assert.ok(document.querySelector('#edgeListHost canvas.edge-list-canvas'), 'edge-list canvas host still mounted');
  assert.equal(matrixFills, 0, 'hidden matrix canvas skips 2D drawing');
  assert.equal(edgeFills, 0, 'hidden edge-list canvas skips 2D drawing');

  // Show both panes, click to add a node, verify they draw.
  const main = document.querySelector('.main');
  main.classList.add('v-matrix', 'v-edges');
  const wrap = document.getElementById('canvasWrap');
  const rect = wrap.getBoundingClientRect();
  dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: rect.left + 80, clientY: rect.top + 80, pointerId: 1, pointerType: 'mouse', button: 0 });
  dispatchPointer(dom.window, wrap, 'pointerup', { clientX: rect.left + 80, clientY: rect.top + 80, pointerId: 1, pointerType: 'mouse', button: 0 });
  await new Promise(r => setTimeout(r, 90));
  await settle(dom.window);
  assert.ok(matrixFills > 0, 'visible matrix canvas draws');
  assert.ok(edgeFills > 0, 'visible edge-list canvas draws');

  // Edit the newly selected node's label and immediately add another (unlabeled)
  // node in the same tick; because noLabel=true, the newly added node has no
  // label, so texImage2D only bumps if clean-append did not mask the edit.
  const gl = document.getElementById('graphGlCanvas').__fakeGl;
  const labelInput = document.getElementById('selNodeLabel');
  assert.ok(labelInput);
  const texBefore = gl.__calls.texImage2D;
  labelInput.value = 'EditedBeforeAdd';
  labelInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  labelInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: rect.left + 200, clientY: rect.top + 80, pointerId: 1, pointerType: 'mouse', button: 0 });
  dispatchPointer(dom.window, wrap, 'pointerup', { clientX: rect.left + 200, clientY: rect.top + 80, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);
  assert.ok(gl.__calls.texImage2D > texBefore, `text atlas re-uploaded after label edit + immediate add (before=${texBefore}, after=${gl.__calls.texImage2D})`);
  assert.match(document.getElementById('graphA11yLayer')?.textContent || '', /8 nodes/);
  dom.window.close();
});

test('WebGL edits (color, label, edge select/add/parallel, drag, delete, undo/redo) patch only changed ranges', async () => {
  const nodes = [
    { id: 'n1', label: 'Alpha', x: 180, y: 200, order: 0, shape: 'circle', color: '#0ea5e9', width: 60, height: 60 },
    { id: 'n2', label: 'Beta', x: 460, y: 200, order: 1, shape: 'circle', color: '#0ea5e9', width: 60, height: 60 },
    { id: 'n3', label: 'Gamma', x: 740, y: 200, order: 2, shape: 'square', color: '#0ea5e9', width: 60, height: 60 },
  ];
  for (let i = 3; i < 80; i++) {
    nodes.push({ id: `n${i + 1}`, label: `N${i + 1}`, x: 1200 + (i % 10) * 120, y: Math.floor(i / 10) * 120, order: i, shape: 'circle', color: '#0ea5e9', width: 50, height: 50 });
  }
  const edges = [
    { id: 'e1', from: 'n1', to: 'n2', direction: 'directed', weight: '1', color: '#94a3b8' },
    { id: 'e2', from: 'n2', to: 'n3', direction: 'directed', weight: '2', color: '#94a3b8' },
  ];
  for (let i = 2; i < 140; i++) {
    edges.push({ id: `e${i + 1}`, from: `n${(i % 76) + 4}`, to: `n${((i * 7 + 5) % 76) + 4}`, direction: 'directed', weight: '1', color: '#94a3b8' });
  }
  const graph = {
    version: 2,
    title: 'inc-edits',
    mode: 'select',
    viewBox: { x: 0, y: 0, w: 1000, h: 660 },
    nodes,
    edges,
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' } },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);

  const wrap = document.getElementById('canvasWrap');
  const gl = document.getElementById('graphGlCanvas').__fakeGl;
  const snap = () => ({ ...gl.__calls });
  const diff = (a, b) => ({
    clear: b.clear - a.clear,
    bufferData: b.bufferData - a.bufferData,
    bufferSubData: b.bufferSubData - a.bufferSubData,
    subDataBytes: b.subDataBytes - a.subDataBytes,
    texImage2D: b.texImage2D - a.texImage2D,
  });
  const a11y = () => document.getElementById('graphA11yLayer')?.textContent || '';
  const saved = () => JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2'));
  const toClient = (wx, wy) => {
    const vb = saved().viewBox;
    const rect = wrap.getBoundingClientRect();
    const s = Math.min(rect.width / vb.w, rect.height / vb.h);
    const ox = rect.left + (rect.width - vb.w * s) / 2;
    const oy = rect.top + (rect.height - vb.h * s) / 2;
    return { x: ox + (wx - vb.x) * s, y: oy + (wy - vb.y) * s };
  };
  const clickWorld = async (wx, wy) => {
    const p = toClient(wx, wy);
    dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'mouse', button: 0 });
    dispatchPointer(dom.window, wrap, 'pointerup', { clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'mouse', button: 0 });
    await settle(dom.window);
  };
  const startOptions = () => Array.from(document.querySelectorAll('#algoStart option')).map(o => `${o.value}:${o.textContent}`);

  // 1. Select n1, warm, then edit circle color -> no VBO realloc, tiny upload.
  await clickWorld(180, 200);
  assert.match(a11y(), /Selected: 1 nodes/);
  let b = snap();
  const nodeColor = document.getElementById('selNodeColor');
  assert.ok(nodeColor);
  nodeColor.value = '#ef4444';
  nodeColor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  nodeColor.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);
  let d = diff(b, snap());
  assert.equal(d.bufferData, 0, `node color edit should not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 4096, `node color edit should upload a small range (${JSON.stringify(d)})`);

  // 2. Edit n1 label -> uploads new glyph, patches tiny range, updates #algoStart.
  b = snap();
  const nodeLabel = document.getElementById('selNodeLabel');
  nodeLabel.value = 'AlphaRenamed';
  nodeLabel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);
  d = diff(b, snap());
  assert.equal(d.bufferData, 0, `node label edit should not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.texImage2D > 0, `node label edit should upload updated text atlas (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 4096, `node label edit should upload a small range (${JSON.stringify(d)})`);

  // 3. Select square node n3 (flushes dirty sidebar -> #algoStart shows renamed n1) and edit color.
  await clickWorld(740, 200);
  assert.ok(startOptions().some(t => t.includes('AlphaRenamed')), '#algoStart reflects renamed label');
  b = snap();
  const sqColor = document.getElementById('selNodeColor');
  sqColor.value = '#22c55e';
  sqColor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  sqColor.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);
  d = diff(b, snap());
  assert.equal(d.bufferData, 0, `square node color edit should not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 4096, `square node color edit should upload a small range (${JSON.stringify(d)})`);

  // 4. Select e1 (warms edgeSelSeg), then select e2 -> updates only edgeSelSeg.
  await clickWorld(320, 200);
  assert.match(a11y(), /1 edges/);
  b = snap();
  await clickWorld(600, 200);
  d = diff(b, snap());
  assert.equal(d.bufferData, 0, `switching edge selection should not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes > 0 && d.subDataBytes <= 8192, `switching edge selection should upload only halo range (${JSON.stringify(d)})`);

  // 5. Edit e2 color -> patches only e2 body.
  b = snap();
  const edgeColor = document.getElementById('selEdgeColor');
  assert.ok(edgeColor);
  edgeColor.value = '#f59e0b';
  edgeColor.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  edgeColor.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle(dom.window);
  d = diff(b, snap());
  assert.equal(d.bufferData, 0, `edge color edit should not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 8192, `edge color edit should upload a small range (${JSON.stringify(d)})`);

  // 6. Drag n1 in select mode -> incremental position-only update of n1 + incident e1.
  await clickWorld(180, 200);
  const pStart = toClient(180, 200);
  const pMid = toClient(180, 320);
  dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: pStart.x, clientY: pStart.y, pointerId: 1, pointerType: 'mouse', button: 0 });
  b = snap();
  dispatchPointer(dom.window, wrap, 'pointermove', { clientX: pMid.x, clientY: pMid.y, pointerId: 1, pointerType: 'mouse', buttons: 1 });
  await settle(dom.window);
  d = diff(b, snap());
  assert.equal(d.bufferData, 0, `dragging node should not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 16384, `dragging node should patch only node + incident edges (${JSON.stringify(d)})`);
  dispatchPointer(dom.window, wrap, 'pointerup', { clientX: pMid.x, clientY: pMid.y, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);

  // 7. Add a parallel edge n2 -> n3 in edge mode -> updates only affected parallel group.
  if (typeof document.elementFromPoint !== 'function') document.elementFromPoint = () => null;
  document.getElementById('modeEdge').click();
  await settle(dom.window);
  const pn2 = toClient(460, 200);
  const pn3 = toClient(740, 200);
  b = snap();
  dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: pn2.x, clientY: pn2.y, pointerId: 1, pointerType: 'mouse', button: 0 });
  dispatchPointer(dom.window, wrap, 'pointermove', { clientX: pn3.x, clientY: pn3.y, pointerId: 1, pointerType: 'mouse', buttons: 1 });
  dispatchPointer(dom.window, wrap, 'pointerup', { clientX: pn3.x, clientY: pn3.y, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window);
  d = diff(b, snap());
  assert.match(a11y(), /141 edges/, `expected parallel edge added (${a11y()})`);
  // edgeSelSeg and overlaySeg may grow on their first curved-edge / drag-line upload;
  // the retained edge/node body VBOs stay allocated and only the parallel pair uploads.
  assert.ok(d.bufferData <= 2, `adding parallel edge should only grow small halo/overlay buffers (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 32768, `adding parallel edge should patch only parallel siblings (${JSON.stringify(d)})`);

  // 8. Delete the newly selected edge, then delete n1, then immediately add a node (clean-append after delete), then undo/redo.
  b = snap();
  document.getElementById('btnDelete').click();
  await settle(dom.window);
  d = diff(b, snap());
  assert.match(a11y(), /140 edges/, `expected edge deleted (${a11y()})`);
  assert.equal(d.bufferData, 0, `deleting edge should not reallocate VBOs (${JSON.stringify(d)})`);

  document.getElementById('modeSelect').click();
  await clickWorld(180, 320);
  b = snap();
  document.getElementById('btnDelete').click();
  await settle(dom.window);
  d = diff(b, snap());
  assert.match(a11y(), /79 nodes.*139 edges/, `expected n1 and e1 deleted (${a11y()})`);
  assert.equal(d.bufferData, 0, `deleting node should not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(!startOptions().some(t => t.startsWith('n1:')), '#algoStart removed deleted node');

  document.getElementById('modeNode').click();
  b = snap();
  await clickWorld(300, 480);
  d = diff(b, snap());
  assert.match(a11y(), /80 nodes/, `expected node added after delete (${a11y()})`);
  assert.equal(d.bufferData, 0, `adding node after delete should not reallocate VBOs (${JSON.stringify(d)})`);

  // 9. Undo (removes added node -> 79) and redo (restores -> 80) incrementally.
  b = snap();
  document.getElementById('btnUndo').click();
  await settle(dom.window);
  d = diff(b, snap());
  assert.match(a11y(), /79 nodes/, `expected undo to 79 nodes (${a11y()})`);
  assert.equal(d.bufferData, 0, `undo should not reallocate VBOs (${JSON.stringify(d)})`);

  b = snap();
  document.getElementById('btnRedo').click();
  await settle(dom.window);
  d = diff(b, snap());
  assert.match(a11y(), /80 nodes/, `expected redo to 80 nodes (${a11y()})`);
  assert.equal(d.bufferData, 0, `redo should not reallocate VBOs (${JSON.stringify(d)})`);

  dom.window.close();
});

test('WebGL hit-test matches nodeVisual precedence across defaults, type styles, inline overrides, legacy w/h, shapes, and enlarged dots', async () => {
  const graph = {
    version: 2,
    title: 'hit-parity',
    mode: 'select',
    viewBox: { x: 0, y: 0, w: 1000, h: 660 },
    nodes: [
      { id: 'nDef', label: 'Def', x: 200, y: 150, order: 0 },
      { id: 'nType', label: 'Typed', x: 500, y: 150, order: 1, type: 'wideDiamond' },
      { id: 'nInline', label: 'Inline', x: 800, y: 150, order: 2, type: 'wideDiamond', width: 80, height: 80, shape: 'circle' },
      { id: 'nLegacy', label: 'Legacy', x: 200, y: 400, order: 3, w: 300, h: 300 },
    ],
    edges: [],
    settings: {
      renderBackend: 'webgl',
      inheritDefaults: true,
      graphDefaults: { labelsPolicy: 'off' },
      nodeDefaults: { width: 40, height: 40, shape: 'rect', type: 'baseType' },
      nodeTypeStyles: {
        baseType: { width: 120, height: 60, shape: 'rect' },
        wideDiamond: { width: 160, height: 80, shape: 'diamond' },
      },
    },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);
  const wrap = document.getElementById('canvasWrap');
  const saved = () => JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2'));
  const toClient = (wx, wy) => {
    const vb = saved().viewBox;
    const rect = wrap.getBoundingClientRect();
    const s = Math.min(rect.width / vb.w, rect.height / vb.h);
    const ox = rect.left + (rect.width - vb.w * s) / 2;
    const oy = rect.top + (rect.height - vb.h * s) / 2;
    return { x: ox + (wx - vb.x) * s, y: oy + (wy - vb.y) * s };
  };
  const clickWorld = async (wx, wy) => {
    const p = toClient(wx, wy);
    dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'mouse', button: 0 });
    dispatchPointer(dom.window, wrap, 'pointerup', { clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'mouse', button: 0 });
    await settle(dom.window, 2);
  };
  const selLabel = () => document.getElementById('selNodeLabel')?.value ?? null;

  // nDef inherits nodeDefaults.type (baseType: 120x60 rect, not nodeDefaults 40x40).
  await clickWorld(250, 150);
  assert.equal(selLabel(), 'Def', 'hits inside default-type-style width');
  await clickWorld(265, 150);
  assert.equal(selLabel(), null, 'misses outside default-type-style width');

  // nType inherits wideDiamond (160x80 diamond): (560,150) inside, corner (560,180) outside.
  await clickWorld(560, 150);
  assert.equal(selLabel(), 'Typed', 'hits inside per-node type-style diamond');
  await clickWorld(560, 180);
  assert.equal(selLabel(), null, 'misses diamond bounding-box corner');

  // nInline overrides wideDiamond with 80x80 circle: (835,150) inside, corner (830,180) outside.
  await clickWorld(835, 150);
  assert.equal(selLabel(), 'Inline', 'hits inside inline circle override');
  await clickWorld(830, 180);
  assert.equal(selLabel(), null, 'misses circle bounding-box corner');

  // nLegacy sets only w/h: nodeVisual ignores legacy w/h, so hit-test matches baseType 120x60.
  await clickWorld(250, 400);
  assert.equal(selLabel(), 'Legacy', 'hits inside baseType fallback for w/h-only node');
  await clickWorld(310, 400);
  assert.equal(selLabel(), null, 'does not read legacy w/h outside nodeVisual bounds');
  dom.window.close();

  // Plain defaults row: nodeDefaults.type === '' must fall straight through to
  // nodeDefaults width/height/shape (40x40 rect), with no type-style lookup.
  const plainGraph = {
    version: 2,
    title: 'hit-plain',
    mode: 'select',
    viewBox: { x: 0, y: 0, w: 1000, h: 660 },
    nodes: [{ id: 'nPlain', label: 'Plain', x: 500, y: 400, order: 0 }],
    edges: [],
    settings: {
      renderBackend: 'webgl',
      inheritDefaults: true,
      graphDefaults: { labelsPolicy: 'off' },
      nodeDefaults: { width: 40, height: 40, shape: 'rect', type: '' },
      nodeTypeStyles: {
        baseType: { width: 120, height: 60, shape: 'rect' },
      },
    },
  };
  const plainDom = createEditorDom(plainGraph, {}, (window) => { installWebGLMock(window); });
  const pDoc = plainDom.dom.window.document;
  await settle(plainDom.dom.window);
  const pWrap = pDoc.getElementById('canvasWrap');
  const pClick = async (wx, wy) => {
    const vb = JSON.parse(plainDom.dom.window.localStorage.getItem('graph-editor-pro-v2')).viewBox;
    const rect = pWrap.getBoundingClientRect();
    const s = Math.min(rect.width / vb.w, rect.height / vb.h);
    const ox = rect.left + (rect.width - vb.w * s) / 2;
    const oy = rect.top + (rect.height - vb.h * s) / 2;
    dispatchPointer(plainDom.dom.window, pWrap, 'pointerdown', { clientX: ox + (wx - vb.x) * s, clientY: oy + (wy - vb.y) * s, pointerId: 1, pointerType: 'mouse', button: 0 });
    dispatchPointer(plainDom.dom.window, pWrap, 'pointerup', { clientX: ox + (wx - vb.x) * s, clientY: oy + (wy - vb.y) * s, pointerId: 1, pointerType: 'mouse', button: 0 });
    await settle(plainDom.dom.window, 2);
  };
  await pClick(515, 400);
  assert.equal(pDoc.getElementById('selNodeLabel')?.value ?? null, 'Plain', 'hits inside plain nodeDefaults 40x40 rect');
  await pClick(530, 400);
  assert.equal(pDoc.getElementById('selNodeLabel')?.value ?? null, null, 'misses outside plain nodeDefaults bounds (type not consulted)');
  plainDom.dom.window.close();

  // Zoomed-out enlarged-dot parity: 40x40 node at pScale=0.05 has radius 1px < 3px -> 7px dot (140 world units).
  const dotGraph = {
    version: 2,
    title: 'hit-dot',
    mode: 'select',
    viewBox: { x: 0, y: 0, w: 20000, h: 13200 },
    nodes: [{ id: 'nDot', label: 'Dot', x: 5000, y: 5000, order: 0, width: 40, height: 40, shape: 'circle' }],
    edges: [],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };
  const dotDom = createEditorDom(dotGraph, {}, (window) => { installWebGLMock(window); });
  const dDoc = dotDom.dom.window.document;
  await settle(dotDom.dom.window);
  const dWrap = dDoc.getElementById('canvasWrap');
  const dClick = async (wx, wy) => {
    const vb = JSON.parse(dotDom.dom.window.localStorage.getItem('graph-editor-pro-v2')).viewBox;
    const rect = dWrap.getBoundingClientRect();
    const s = Math.min(rect.width / vb.w, rect.height / vb.h);
    const ox = rect.left + (rect.width - vb.w * s) / 2;
    const oy = rect.top + (rect.height - vb.h * s) / 2;
    dispatchPointer(dotDom.dom.window, dWrap, 'pointerdown', { clientX: ox + (wx - vb.x) * s, clientY: oy + (wy - vb.y) * s, pointerId: 1, pointerType: 'mouse', button: 0 });
    dispatchPointer(dotDom.dom.window, dWrap, 'pointerup', { clientX: ox + (wx - vb.x) * s, clientY: oy + (wy - vb.y) * s, pointerId: 1, pointerType: 'mouse', button: 0 });
    await settle(dotDom.dom.window, 2);
  };
  await dClick(5100, 5000);
  assert.equal(dDoc.getElementById('selNodeLabel')?.value ?? null, 'Dot', 'hits inside enlarged 7px dot');
  await dClick(5240, 5000);
  assert.equal(dDoc.getElementById('selNodeLabel')?.value ?? null, null, 'misses outside enlarged 7px dot');
  dotDom.dom.window.close();
});

test('WebGL combined replacing clicks (edge <-> node) and addNode with selected edge stay incremental with zero VBO reallocs', async () => {
  const nodes = [
    { id: 'n1', label: 'Alpha', x: 180, y: 200, order: 0, shape: 'circle', color: '#f97316', width: 60, height: 60 },
    { id: 'n2', label: 'Beta', x: 460, y: 200, order: 1, shape: 'circle', color: '#f97316', width: 60, height: 60 },
    { id: 'n3', label: 'Gamma', x: 740, y: 200, order: 2, shape: 'square', color: '#f97316', width: 60, height: 60 },
  ];
  for (let i = 3; i < 80; i++) {
    nodes.push({ id: `n${i + 1}`, label: `N${i + 1}`, x: 1200 + (i % 10) * 120, y: Math.floor(i / 10) * 120, order: i, shape: 'circle', color: '#f97316', width: 50, height: 50 });
  }
  const edges = [
    { id: 'e1', from: 'n1', to: 'n2', direction: 'directed', color: '#94a3b8' },
    { id: 'e2', from: 'n2', to: 'n3', direction: 'directed', color: '#94a3b8' },
  ];
  for (let i = 2; i < 120; i++) {
    edges.push({ id: `e${i + 1}`, from: `n${(i % 76) + 4}`, to: `n${((i * 7 + 5) % 76) + 4}`, direction: 'directed', color: '#94a3b8' });
  }
  const graph = {
    version: 2,
    title: 'replace-click',
    mode: 'select',
    viewBox: { x: 0, y: 0, w: 1000, h: 660 },
    nodes,
    edges,
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' } },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window);
  const wrap = document.getElementById('canvasWrap');
  const gl = document.getElementById('graphGlCanvas').__fakeGl;
  const snap = () => ({ ...gl.__calls });
  const diff = (a, b) => ({ bufferData: b.vertexBufferData - a.vertexBufferData, subDataBytes: b.subDataBytes - a.subDataBytes });
  const a11y = () => document.getElementById('graphA11yLayer')?.textContent || '';
  const clickWorld = async (wx, wy) => {
    const vb = JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2')).viewBox;
    const rect = wrap.getBoundingClientRect();
    const s = Math.min(rect.width / vb.w, rect.height / vb.h);
    const ox = rect.left + (rect.width - vb.w * s) / 2;
    const oy = rect.top + (rect.height - vb.h * s) / 2;
    dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: ox + (wx - vb.x) * s, clientY: oy + (wy - vb.y) * s, pointerId: 1, pointerType: 'mouse', button: 0 });
    dispatchPointer(dom.window, wrap, 'pointerup', { clientX: ox + (wx - vb.x) * s, clientY: oy + (wy - vb.y) * s, pointerId: 1, pointerType: 'mouse', button: 0 });
    await settle(dom.window, 2);
  };

  // Warm edge selection segment once, then measure replacing clicks.
  await clickWorld(320, 200);
  assert.match(a11y(), /Selected: 0 nodes, 1 edges/);

  // edge e1 -> atlas circle n1
  let b = snap();
  await clickWorld(180, 200);
  let d = diff(b, snap());
  assert.match(a11y(), /Selected: 1 nodes, 0 edges/);
  assert.equal(d.bufferData, 0, `e1->n1 replacing click must not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 4096, `e1->n1 replacing click subData too large (${JSON.stringify(d)})`);

  // atlas circle n1 -> edge e2
  b = snap();
  await clickWorld(600, 200);
  d = diff(b, snap());
  assert.match(a11y(), /Selected: 0 nodes, 1 edges/);
  assert.equal(d.bufferData, 0, `n1->e2 replacing click must not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 8192, `n1->e2 replacing click subData too large (${JSON.stringify(d)})`);

  // edge e2 -> solid square n3
  b = snap();
  await clickWorld(740, 200);
  d = diff(b, snap());
  assert.match(a11y(), /Selected: 1 nodes, 0 edges/);
  assert.equal(d.bufferData, 0, `e2->n3 replacing click must not reallocate VBOs (${JSON.stringify(d)})`);
  assert.ok(d.subDataBytes <= 4096, `e2->n3 replacing click subData too large (${JSON.stringify(d)})`);

  // solid square n3 -> edge e1, then clear via empty click (Fast Path A with 0 selected edges)
  await clickWorld(320, 200);
  assert.match(a11y(), /Selected: 0 nodes, 1 edges/);
  b = snap();
  await clickWorld(40, 40);
  d = diff(b, snap());
  assert.match(a11y(), /Selected: 0 nodes, 0 edges/);
  assert.equal(d.bufferData, 0, `edge deselect must not reallocate VBOs (${JSON.stringify(d)})`);

  // Select e1 again, then switch to node mode and addNode (B2 with selEdgeChanged & 0 selected edges).
  await clickWorld(320, 200);
  assert.match(a11y(), /Selected: 0 nodes, 1 edges/);
  document.getElementById('modeNode').click();
  b = snap();
  await clickWorld(300, 440);
  d = diff(b, snap());
  assert.match(a11y(), /81 nodes.*Selected: 1 nodes, 0 edges/);
  assert.equal(d.bufferData, 0, `addNode with selected edge must not reallocate VBOs (${JSON.stringify(d)})`);

  dom.window.close();
});

test('canvasViewportRect(null, true) refreshes observed cache on pointerdown and wheel start when ResizeObserver does not fire', async () => {
  const graph = {
    version: 2,
    title: 'fresh-viewport-cache',
    mode: 'select',
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
    nodes: [
      { id: 'n1', label: 'A', x: -200, y: 0, order: 0, shape: 'circle', color: '#f97316', width: 64, height: 64 },
      { id: 'n2', label: 'B', x: 200, y: 0, order: 1, shape: 'circle', color: '#22c55e', width: 64, height: 64 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', direction: 'directed', color: '#ef4444' }],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };
  let curRect = { x: 0, y: 0, left: 0, top: 0, width: 1000, height: 660, right: 1000, bottom: 660 };
  const makeRect = () => ({ ...curRect, toJSON() { return { ...curRect }; } });
  let roInstalled = false;
  const { dom } = createEditorDom(graph, {}, (window) => {
    installWebGLMock(window);
    // Silent ResizeObserver enables viewportObserverActive without emitting notifications.
    window.ResizeObserver = class {
      observe() { roInstalled = true; }
      unobserve() {}
      disconnect() {}
    };
  });
  const { document } = dom.window;
  const svg = document.getElementById('graphCanvas');
  const wrap = document.getElementById('canvasWrap');
  const glCanvas = document.getElementById('graphGlCanvas');
  svg.getBoundingClientRect = makeRect;
  wrap.getBoundingClientRect = makeRect;
  await settle(dom.window, 2);
  assert.equal(roInstalled, true, 'ResizeObserver should be attached during boot');
  assert.equal(glCanvas.width, 1000);
  assert.equal(glCanvas.height, 660);

  // Shift/resize svg without changing class/style, firing window.resize, or triggering ResizeObserver.
  curRect = { x: 0, y: 200, left: 0, top: 200, width: 800, height: 400, right: 800, bottom: 600 };
  // Click e1's new midpoint (400, 400). registerPointer calls canvasViewportRect(null, true).
  dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: 400, clientY: 400, pointerId: 1, pointerType: 'mouse', button: 0 });
  dispatchPointer(dom.window, wrap, 'pointerup', { clientX: 400, clientY: 400, pointerId: 1, pointerType: 'mouse', button: 0 });
  await settle(dom.window, 2);
  assert.match(document.getElementById('graphA11yLayer')?.textContent || '', /Selected: 0 nodes, 1 edges/, 'hit-test uses fresh shifted rect');
  assert.equal(glCanvas.width, 800, 'fresh pointerdown updated observedViewportRect for subsequent graphGlRender');
  assert.equal(glCanvas.height, 400, 'fresh pointerdown updated observedViewportRect height');

  // Shift again without RO and start a wheel zoom centered on the new box (300, 250) -> world (0, 0).
  curRect = { x: 0, y: 100, left: 0, top: 100, width: 600, height: 300, right: 600, bottom: 400 };
  wrap.dispatchEvent(new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 300, clientY: 250, deltaY: -120 }));
  await settle(dom.window, 2);
  assert.equal(glCanvas.width, 600, 'zoomAt burst start refreshed observedViewportRect width');
  assert.equal(glCanvas.height, 300, 'zoomAt burst start refreshed observedViewportRect height');

  // Commit the wheel zoom, shift again without RO, and verify #btnZoomIn / #btnZoomOut
  // pivot on the fresh viewport center rather than the stale observed rect.
  const readVb = () => JSON.parse(dom.window.localStorage.getItem('graph-editor-pro-v2')).viewBox;
  const waitVb = async (pred) => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const vb = readVb();
      if (pred(vb)) return vb;
      await new Promise(r => setTimeout(r, 25));
    }
    return readVb();
  };
  dom.window.dispatchEvent(new dom.window.Event('blur'));
  const vbBeforeBtn = await waitVb(vb => vb.w < 999);
  const cxBefore = vbBeforeBtn.x + vbBeforeBtn.w / 2;
  const cyBefore = vbBeforeBtn.y + vbBeforeBtn.h / 2;
  curRect = { x: 200, y: 300, left: 200, top: 300, width: 600, height: 300, right: 800, bottom: 600 };
  document.getElementById('btnZoomIn').click();
  await settle(dom.window, 2);
  dom.window.dispatchEvent(new dom.window.Event('blur'));
  const vbAfterIn = await waitVb(vb => vb.w < vbBeforeBtn.w - 1);
  assert.ok(vbAfterIn.w < vbBeforeBtn.w - 1, '#btnZoomIn narrowed viewBox');
  assert.ok(Math.abs((vbAfterIn.x + vbAfterIn.w / 2) - cxBefore) < 0.01, '#btnZoomIn preserved world X center across unnotified shift');
  assert.ok(Math.abs((vbAfterIn.y + vbAfterIn.h / 2) - cyBefore) < 0.01, '#btnZoomIn preserved world Y center across unnotified shift');

  curRect = { x: 0, y: 0, left: 0, top: 0, width: 600, height: 300, right: 600, bottom: 300 };
  document.getElementById('btnZoomOut').click();
  await settle(dom.window, 2);
  dom.window.dispatchEvent(new dom.window.Event('blur'));
  const vbAfterOut = await waitVb(vb => vb.w > vbAfterIn.w + 1);
  assert.ok(vbAfterOut.w > vbAfterIn.w + 1, '#btnZoomOut widened viewBox');
  assert.ok(Math.abs((vbAfterOut.x + vbAfterOut.w / 2) - cxBefore) < 0.01, '#btnZoomOut preserved world X center across unnotified shift');
  assert.ok(Math.abs((vbAfterOut.y + vbAfterOut.h / 2) - cyBefore) < 0.01, '#btnZoomOut preserved world Y center across unnotified shift');

  dom.window.close();
});

test('GlTextCache standalone eviction bumps generation during incremental B4 edits and never binds deleted textures', async () => {
  // Mock measureText returns 8px/char, so 72-char labels exceed the 512px atlas limit and use standalone textures.
  const longLabel = (i) => `S${String(i).padStart(71, '0')}`;
  const nodes = Array.from({ length: 799 }, (_, i) => ({
    id: `n${i}`, label: longLabel(i), x: (i % 40) * 120, y: Math.floor(i / 40) * 120, order: i,
  }));
  const graph = {
    version: 2,
    title: 'standalone-eviction',
    mode: 'node',
    viewBox: { x: 0, y: 0, w: 1000, h: 660 },
    nodes,
    edges: [],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' } },
  };
  const { dom } = createEditorDom(graph, {}, (window) => { installWebGLMock(window); });
  const { document } = dom.window;
  await settle(dom.window, 2);
  const gl = document.getElementById('graphGlCanvas').__fakeGl;
  assert.equal(gl.__calls.deleteTexture, 0, 'initial 799 standalone textures fit under standaloneCap');

  // Clear all 799 nodes so the full rebuild runs beginFullFrame() and advances frameTick past them.
  document.getElementById('btnClear').click();
  document.querySelector('[data-dialog-ok]').click();
  await settle(dom.window, 3);
  assert.match(document.getElementById('graphA11yLayer')?.textContent || '', /0 nodes/);

  const wrap = document.getElementById('canvasWrap');
  const addNodeAt = async (cx, cy) => {
    dispatchPointer(dom.window, wrap, 'pointerdown', { clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse', button: 0 });
    dispatchPointer(dom.window, wrap, 'pointerup', { clientX: cx, clientY: cy, pointerId: 1, pointerType: 'mouse', button: 0 });
    await settle(dom.window, 2);
  };
  const setSelectedLabel = async (text) => {
    const input = document.getElementById('selNodeLabel');
    input.value = text;
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await settle(dom.window, 2);
  };

  // Add first node and assign a standalone label (800th standalone texture == standaloneCap).
  await addNodeAt(250, 300);
  await setSelectedLabel(longLabel(800));
  assert.equal(gl.__calls.deleteTexture, 0, '800th standalone texture still equals cap without evicting');

  // Add second node (short default label), then rename it to the 801st standalone label inside B4.
  await addNodeAt(550, 300);
  gl.__calls.subDataLog = [];
  const delBefore = gl.__calls.deleteTexture;
  const boundDelBefore = gl.__calls.bindDeletedTexture;
  await setSelectedLabel(longLabel(801));
  assert.equal(gl.__calls.deleteTexture - delBefore, 200, '801st standalone texture evicted 200 stale standalone textures');
  assert.equal(gl.__calls.bindDeletedTexture, boundDelBefore, 'never bound a deleted standalone texture');
  // B4 detects the generation bump and runs rebuildAllTextIntoPool -> loadGrouped
  // (2 compact four-corner textured quads = 192 bytes at offset 0), rather than
  // flush uploading only the single dirty slot (96 bytes at offset 96).
  assert.ok(
    gl.__calls.subDataLog.some(op => op.offset === 0 && op.bytes === 2 * 24 * 4),
    `expected loadGrouped full 2-slot text upload (192 B at offset 0), got ${JSON.stringify(gl.__calls.subDataLog)}`
  );
  dom.window.close();
});

test('WebGL camera zoom reuses mesh and textures across raster buckets; only DPR changes reraster', async () => {
  const graphOff = {
    version: 2,
    title: 'labels-off-zoom',
    mode: 'select',
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
    nodes: [
      { id: 'n1', label: 'Alpha', x: -120, y: 0, order: 0 },
      { id: 'n2', label: 'Beta', x: 120, y: 0, order: 1 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'edge' }],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off', labelOutline: 'plate' } },
  };
  const { dom: domOff } = createEditorDom(graphOff, {}, (window) => { installWebGLMock(window); });
  await settle(domOff.window, 2);
  const glOff = domOff.window.document.getElementById('graphGlCanvas').__fakeGl;
  const beforeOff = { ...glOff.__calls };
  // Zoom in across several former shape-raster buckets: camera transforms may
  // redraw, but must not recreate textures, vertex buffers, or index buffers.
  domOff.window.document.getElementById('btnZoomIn').click();
  domOff.window.document.getElementById('btnZoomIn').click();
  domOff.window.document.getElementById('btnZoomIn').click();
  await settle(domOff.window, 3);
  assert.equal(glOff.__calls.texImage2D, beforeOff.texImage2D, 'zoom does not recreate shape/text textures');
  assert.equal(glOff.__calls.bufferData, beforeOff.bufferData, 'zoom does not reallocate mesh/index buffers');
  assert.equal(glOff.__calls.bufferSubData, beforeOff.bufferSubData + 1, 'zoom uploads only the retained WebGL grid segment');

  // Reverse direction across multiple buckets as well; only the camera uniform changes.
  domOff.window.document.getElementById('btnZoomOut').click();
  domOff.window.document.getElementById('btnZoomOut').click();
  domOff.window.document.getElementById('btnZoomOut').click();
  await settle(domOff.window, 3);
  assert.equal(glOff.__calls.texImage2D, beforeOff.texImage2D, 'zoom-out does not recreate textures');
  assert.equal(glOff.__calls.bufferData, beforeOff.bufferData, 'zoom-out does not reallocate buffers');
  assert.equal(glOff.__calls.bufferSubData, beforeOff.bufferSubData + 2, 'zoom-out updates only the retained WebGL grid segment on each camera bucket');

  // DPR 1->2 with labels off (even paired with a slight zoom-out so only DPR lifts pixelScale) re-rasterizes shapes.
  Object.defineProperty(domOff.window, 'devicePixelRatio', { configurable: true, value: 2 });
  const texBeforeDprOff = glOff.__calls.texImage2D;
  domOff.window.document.getElementById('btnZoomOut').click();
  await settle(domOff.window, 2);
  assert.ok(glOff.__calls.texImage2D > texBeforeDprOff, `DPR 1->2 with labels off must reraster shapes on first frame (before=${texBeforeDprOff}, after=${glOff.__calls.texImage2D})`);
  domOff.window.close();

  const graphOn = {
    version: 2,
    title: 'dpr-change-reraster',
    mode: 'select',
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
    nodes: [{ id: 'n1', label: 'Crisp', x: 0, y: 0, order: 0 }],
    edges: [],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' } },
  };
  const { dom: domOn } = createEditorDom(graphOn, {}, (window) => { installWebGLMock(window); });
  Object.defineProperty(domOn.window, 'devicePixelRatio', { configurable: true, value: 1 });
  await settle(domOn.window, 2);
  const glOn = domOn.window.document.getElementById('graphGlCanvas').__fakeGl;
  const texBeforeDpr = glOn.__calls.texImage2D;
  // Increase DPR without firing window.resize, then trigger a single slight zoom-out render
  // (so m.scale decreases and only m.dpr pushes textZoomBucket upward).
  Object.defineProperty(domOn.window, 'devicePixelRatio', { configurable: true, value: 2 });
  domOn.window.document.getElementById('btnZoomOut').click();
  await settle(domOn.window, 2);
  assert.ok(glOn.__calls.texImage2D > texBeforeDpr, `DPR 1->2 must reraster labels on first frame (before=${texBeforeDpr}, after=${glOn.__calls.texImage2D})`);
  domOn.window.close();
});

test('WebGL label font resolution changes at zoom end, not during the preview', async () => {
  const graph = {
    version: 2,
    title: 'zoom-settle-text',
    mode: 'select',
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
    nodes: [
      { id: 'n1', label: 'Crisp', x: -120, y: 0, order: 0 },
      { id: 'n2', label: 'Beta', x: 120, y: 0, order: 1 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'edge' }],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'on' } },
  };
  const { dom } = createEditorDom(graph, {}, (window) => {
    installWebGLMock(window);
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
  }, 'window.__rendererDebug = { graphGl, graphTextRasterStale };');
  const { document } = dom.window;
  await settle(dom.window, 2);
  const gl = document.getElementById('graphGlCanvas').__fakeGl;
  const gg = dom.window.__rendererDebug.graphGl;
  const stale = dom.window.__rendererDebug.graphTextRasterStale;
  const waitFor = async (pred, label) => {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (pred()) return;
      await new Promise(r => setTimeout(r, 25));
    }
    assert.fail(`timed out waiting for ${label}`);
  };
  const crispEntries = () => [...gg.textCache.map.values()].filter(e => String(e.key).includes('Crisp'));
  const crispFontPxAt = (px) => crispEntries().some(e => e.fontPx === px);

  // The staleness predicate itself: no drift, no work; one notch either way works.
  assert.equal(stale(1, 1, 2048), false, 'same pixel scale is not stale');
  assert.equal(stale(1, 1.05, 2048), false, 'a 5% drift stays within the rasterized tier');
  assert.equal(stale(1, 1.14, 2048), true, 'a zoom-in notch past the settle ratio is stale');
  assert.equal(stale(1.8, 1, 2048), true, 'zooming back out is stale too');
  assert.equal(stale(0, 2, 2048), false, 'never-built text is not stale (the normal build covers it)');
  assert.equal(stale(1, 0.3, 2048), false, 'settling into the 6px raster floor keeps the previous texture (2:1 minification of a floor raster aliases)');
  assert.equal(stale(1, 0.6, 2048), true, 'above the raster floor a zoom-out settle still re-rasterizes');

  // Initial build at scale 1: the 13px node label is rasterized at exactly 13px
  // (jsdom has no parsed outline face, so the Canvas fallback requests the exact size).
  assert.ok(Math.abs((gg.lastTextScale || 0) - 1) < 1e-6, `initial text built at scale 1, got ${gg.lastTextScale}`);
  assert.ok(crispFontPxAt(13), `initial Crisp raster is 13px, got ${JSON.stringify(crispEntries().map(e => e.fontPx))}`);
  const texBefore = gl.__calls.texImage2D;
  const drawsBefore = gl.__calls.drawArrays;

  // One wheel notch in: the preview frame redraws retained textures under the
  // new camera but must not re-rasterize text mid-gesture.
  const wrap = document.getElementById('canvasWrap');
  const rect = wrap.getBoundingClientRect();
  wrap.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -200, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }));
  await waitFor(() => gl.__calls.drawArrays > drawsBefore, 'wheel preview frame');
  assert.equal(gl.__calls.texImage2D, texBefore, 'zoom preview must not re-rasterize label textures');

  // Zoom in further with the buttons (same debounced zoom path), then let the
  // burst settle: exactly at the end, the fonts come back at the final scale.
  document.getElementById('btnZoomIn').click();
  document.getElementById('btnZoomIn').click();
  await waitFor(() => (gg.lastTextScale || 0) > 1.5, 'settled text rebuild at zoomed-in scale');
  const zoomedFontPx = Math.max(6, Math.round(13 * gg.lastTextScale));
  assert.ok(gl.__calls.texImage2D > texBefore, 'settled zoom re-uploads label textures');
  assert.ok(crispFontPxAt(zoomedFontPx), `Crisp re-rasterized at final-zoom ${zoomedFontPx}px (scale ${gg.lastTextScale}), got ${JSON.stringify(crispEntries().map(e => e.fontPx))}`);

  // Zoom back out past the ratio: resolution drops again at settle, instead of
  // keeping the zoomed-in raster forever.
  const texZoomed = gl.__calls.texImage2D;
  const scaleZoomed = gg.lastTextScale;
  document.getElementById('btnZoomOut').click();
  document.getElementById('btnZoomOut').click();
  document.getElementById('btnZoomOut').click();
  await waitFor(() => (gg.lastTextScale || 0) < scaleZoomed / 1.12, 'settled text rebuild at zoomed-out scale');
  const restoredFontPx = Math.max(6, Math.round(13 * gg.lastTextScale));
  assert.ok(gl.__calls.texImage2D > texZoomed, 'settled zoom-out re-uploads label textures');
  assert.ok(restoredFontPx < zoomedFontPx, `font resolution dropped on zoom-out (${zoomedFontPx}px -> ${restoredFontPx}px)`);
  assert.ok(crispFontPxAt(restoredFontPx), `Crisp re-rasterized at ${restoredFontPx}px after zoom-out, got ${JSON.stringify(crispEntries().map(e => e.fontPx))}`);
  dom.window.close();
});

test('WebGL preserves DPR up to 4 and directly redraws retained geometry on pan without a scene FBO', async () => {
  const graph = {
    version: 2,
    title: 'resolution-and-fbo',
    mode: 'select',
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
    nodes: [{ id: 'n1', label: 'Solo', x: 0, y: 0, shape: 'circle', order: 0 }],
    edges: [],
    settings: { renderBackend: 'webgl', graphDefaults: { labelsPolicy: 'off' } },
  };

  // 1. DPR = 3 and fractional DPR = 1.15 (1000 * 1.15 = 1149.9999999999998 in IEEE-754).
  {
    const { dom } = createEditorDom(graph, {}, (window) => {
      installWebGLMock(window);
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 3 });
    });
    const rect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 1000, height: 660, right: 1000, bottom: 660, toJSON() { return this; } });
    dom.window.document.getElementById('graphCanvas').getBoundingClientRect = rect;
    dom.window.document.getElementById('canvasWrap').getBoundingClientRect = rect;
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    await settle(dom.window, 2);
    const canvas = dom.window.document.getElementById('graphGlCanvas');
    assert.equal(canvas.width, 3000, 'DPR 3 preserves full 3x backing-store width');
    assert.equal(canvas.height, 1980, 'DPR 3 preserves full 3x backing-store height');

    Object.defineProperty(dom.window, 'devicePixelRatio', { configurable: true, value: 1.15 });
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    await settle(dom.window, 2);
    assert.equal(canvas.width, 1150, 'fractional DPR 1.15 rounds to 1150 instead of truncating to 1149');
    assert.equal(canvas.height, 759, 'fractional DPR 1.15 rounds height to 759');
    dom.window.close();
  }

  // 2. Odd viewport (1001x661, DPR 1): pure pan stays on the direct retained path,
  //    independent of MAX_TEXTURE_SIZE because there is no intermediate scene texture.
  {
    const { dom } = createEditorDom(graph, {}, (window) => {
      installWebGLMock(window);
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
    });
    const svg = dom.window.document.getElementById('graphCanvas');
    const wrap = dom.window.document.getElementById('canvasWrap');
    const oddRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 1001, height: 661, right: 1001, bottom: 661, toJSON() { return this; } });
    svg.getBoundingClientRect = oddRect;
    wrap.getBoundingClientRect = oddRect;
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    await settle(dom.window, 2);
    const gl = dom.window.document.getElementById('graphGlCanvas').__fakeGl;
    const panOnce = async (dx) => {
      // Middle-button pan triggers pure-pan camera updates without selecting nodes.
      dispatchPointer(dom.window, wrap, 'pointerdown', { button: 1, pointerId: 1, pointerType: 'mouse', clientX: 500, clientY: 330 });
      dispatchPointer(dom.window, wrap, 'pointermove', { button: 1, pointerId: 1, pointerType: 'mouse', clientX: 500 + dx, clientY: 330 });
      dispatchPointer(dom.window, wrap, 'pointerup', { button: 1, pointerId: 1, pointerType: 'mouse', clientX: 500 + dx, clientY: 330 });
      await settle(dom.window, 2);
    };
    const beforePan = { ...gl.__calls };
    await panOnce(40);
    assert.equal(gl.__calls.framebufferCreates, 0, 'pan does not allocate an intermediate framebuffer');
    assert.equal(gl.__calls.framebufferBinds, 0, 'pan never switches away from the visible canvas');
    assert.equal(gl.__calls.fboSizes.length, 0, 'pan does not allocate an intermediate scene texture');
    assert.equal(gl.__calls.fboDrawCalls, beforePan.fboDrawCalls, 'all scene draws target the visible canvas');
    assert.ok(gl.__calls.screenTexDraws > beforePan.screenTexDraws, 'pan redraws the retained textured node directly');

    // Scene rendering no longer depends on the texture-size limit.
    gl._maxTextureSize = 512;
    const beforeFarPan = { ...gl.__calls };
    await panOnce(900);
    assert.equal(gl.__calls.framebufferCreates, 0, 'large pan still allocates no framebuffer');
    assert.equal(gl.__calls.framebufferBinds, 0, 'large pan stays bound to the visible canvas');
    assert.equal(gl.__calls.fboSizes.length, 0, 'large pan still avoids an intermediate scene texture');
    assert.equal(gl.__calls.fboDrawCalls, beforeFarPan.fboDrawCalls, 'large pan draws directly to the visible canvas');
    assert.equal(gl.__calls.screenDrawCalls, beforeFarPan.screenDrawCalls + 1, 'large pan culls the now-offscreen node and submits only the retained WebGL grid');

    // 3. Once DPR-dependent assets are prepared, deep zoom and pan reuse the
    // same retained atlas quads and index buffers; only camera uniforms change.
    Object.defineProperty(dom.window, 'devicePixelRatio', { configurable: true, value: 2 });
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    await settle(dom.window, 2);
    const beforeDeepZoom = { ...gl.__calls };
    for (let i = 0; i < 14; i++) dom.window.document.getElementById('btnZoomIn').click();
    dom.window.dispatchEvent(new dom.window.Event('blur'));
    await settle(dom.window, 2);
    assert.equal(gl.__calls.texImage2D, beforeDeepZoom.texImage2D, 'deep zoom does not recreate atlas textures');
    assert.equal(gl.__calls.bufferData, beforeDeepZoom.bufferData, 'deep zoom does not recreate mesh/index buffers');
    assert.equal(gl.__calls.bufferSubData, beforeDeepZoom.bufferSubData + 1, 'deep zoom uploads only the retained WebGL grid segment');
    const beforeDeepPan = { ...gl.__calls };
    await panOnce(10);
    assert.ok(gl.__calls.clear > beforeDeepPan.clear, 'deep-zoom pan redraws the visible canvas');
    assert.equal(gl.__calls.texImage2D, beforeDeepPan.texImage2D, 'deep-zoom pan keeps textures unchanged');
    assert.equal(gl.__calls.bufferSubData, beforeDeepPan.bufferSubData, 'deep-zoom pan reuses the grid segment within its retained bounds');
    dom.window.close();
  }
});
