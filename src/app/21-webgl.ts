// =========================================================================
// 21-webgl.ts — Optional WebGL rendering backend (opt-in; default 'dom')
// =========================================================================
// The graph canvas, adjacency matrix and edge list all have DOM/SVG renderers
// (the default and the fallback). This file adds genuine WebGL canvas renderers
// for the same three surfaces. It is opt-in; with 'dom' selected, none of
// this runs beyond a one-time availability probe.
//
// Architecture (single file, no runtime dependencies):
//   - One WebGL context per surface, created lazily and only when the backend
//     is actually selected. Availability is probed once; init failures fall
//     back to the DOM backend without touching the document, selection,
//     camera or settings.
//   - A shared glyph atlas (rasterised once via a throwaway 2D canvas and
//     uploaded as a texture) drives all text. The *display* of every surface
//     is WebGL — no DOM nodes are used for WebGL-rendered content. DOM is only
//     used for editable O(n) controls (header label inputs, the cell editor
//     overlay) whose semantics (focus, selection, IME, reflow) cannot be
//     replicated on a canvas.
//   - When WebGL is enabled the SVG canvas and grid layer are hidden entirely:
//     the background grid is drawn inside the same single WebGL pass (as thin
//     textured quads), the canvas is fully opaque (it paints the background
//     colour itself) and no HTML/SVG content composites on top of it.
// =========================================================================

// ---- availability + fallback ----
let webglProbeResult = null;
let webglUnavailable = false;
let webglContextLost = false;

function webglSupported(): boolean {
  if(webglProbeResult !== null) return webglProbeResult;
  try {
    const c = document.createElement('canvas');
    webglProbeResult = Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { webglProbeResult = false; }
  return webglProbeResult;
}
function webglSelected(): boolean {
  return Boolean(state && state.settings && state.settings.renderBackend === 'webgl');
}
function graphCanvasWebGLActive(): boolean {
  return webglSelected() && webglSupported() && !webglUnavailable && !webglContextLost && !!graphCanvas && !!graphCanvasImmediate;
}
function matrixWebGLActive(): boolean {
  return webglSelected() && webglSupported() && !webglUnavailable && !webglContextLost && !!matrixCanvas && !!matrixImmediate;
}
function edgeListWebGLActive(): boolean {
  return webglSelected() && webglSupported() && !webglUnavailable && !webglContextLost && !!edgeListCanvas && !!edgeListImmediate;
}

function fallbackToDom(reason): void {
  if(!webglUnavailable){
    webglUnavailable = true;
    toast(I18N.t('webgl_fallback', { reason: String(reason || 'unavailable') }));
  }
  webglContextLost = false;
  if(state.settings.renderBackend !== 'dom'){
    state.settings.renderBackend = 'dom';
    saveSoon();
  }
  try { syncCanvasWrapDom(); } catch {}
  applyCamera();
  try { renderMatrixAndList(); } catch {}
  try { syncControls(); } catch {}
}

// =========================================================================
// Immediate-mode GL renderer — single pass
// =========================================================================
// Everything a surface draws in a frame (rectangles, circles, "rounded"
// elements, polygons, segments and glyph-atlas text) is rasterised into one
// vertex buffer and submitted with ONE draw call. The shader is a single
// textured-polygon pass: every vertex carries its texture UV (a 1x1 white
// solid cell for plain geometry, the glyph atlas for text), its color and a
// per-vertex alpha-clip threshold, and the fragment shader hard-rejects any
// texture sample whose alpha falls below that threshold (alpha clip). This
// keeps the whole frame to a single draw call, cuts invisible/transparent
// texels instead of blending them, and lets rounded shapes (circles,
// rounded rects) be emitted as one polygon each — never a stack of boxes.
const GLYPH_FONT = 'Inter, ui-sans-serif, Arial, sans-serif';
const GLYPH_CHARS = ('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789' +
  ' .,:;!?()[]{}<>/\\|-_=+*/<>@#$%&*^~`\'"’‘“”…—–#').split('');

function glCompile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if(!gl.getShaderParameter(s, gl.COMPILE_STATUS)){
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error('GL shader: ' + log);
  }
  return s;
}
function glProgram(gl, vsSrc, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, glCompile(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, glCompile(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('GL link: ' + gl.getProgramInfoLog(p));
  return p;
}

// Glyph atlas — one per GL context (the graph canvas, matrix and edge list
// each own a context), created lazily on first use and cached in a Map so a
// context switch never rebuilds textures. Each atlas reserves one extra cell
// row: cell (0, rows) holds a solid white pixel used by non-text geometry.
const glyphAtlases = new Map();
function ensureGlyphAtlas(gl) {
  const cached = glyphAtlases.get(gl);
  if(cached) return cached;
  let atlas = null;
  try {
    const cell = 32;
    const cols = 8;
    const chars = GLYPH_CHARS.slice();
    const rows = Math.ceil(chars.length / cols);
    const totalRows = rows + 1; // last row is the solid geometry cell
    const tw = document.createElement('canvas');
    tw.width = cols * cell; tw.height = totalRows * cell;
    const tctx = tw.getContext('2d', { willReadFrequently: true });
    if(!tctx) throw new Error('2D context unavailable');
    tctx.fillStyle = '#ffffff';
    tctx.textAlign = 'center'; tctx.textBaseline = 'middle';
    tctx.font = '24px ' + GLYPH_FONT;
    const advance = new Array(chars.length);
    for(let i = 0; i < chars.length; i++){
      advance[i] = tctx.measureText(chars[i]).width / 24;
      const cx = (i % cols) * cell + cell / 2;
      const cy = Math.floor(i / cols) * cell + cell / 2;
      tctx.fillText(chars[i], cx, cy);
    }
    // Solid white cell: geometry samples this (single UV point) so the whole
    // frame stays one texture-bound draw call.
    tctx.fillRect(0, rows * cell, cell, cell);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tw);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    atlas = {
      gl, texture: tex, width: tw.width, height: tw.height, cols, rows,
      totalRows, cellW: cell, cellH: cell, chars, advance,
      solid: { u: (0.5 * cell) / tw.width, v: (rows + 0.5) * cell / tw.height },
      indexOf(ch) { for(let i = 0; i < chars.length; i++) if(chars[i] === ch) return i; return -1; },
    };
  } catch (err) { atlas = null; }
  if(!atlas){
    // Robust fallback: a 1x1 solid white texture so geometry always draws;
    // text no-ops (every glyph reports -1).
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    atlas = {
      gl, texture: tex, width: 1, height: 1, cols: 1, rows: 1,
      totalRows: 1, cellW: 1, cellH: 1, chars: [], advance: [],
      solid: { u: 0.5, v: 0.5 },
      indexOf() { return -1; },
    };
  }
  glyphAtlases.set(gl, atlas);
  return atlas;
}

function createImmediate(gl) {
  const prog = glProgram(gl, `
    attribute vec2 aPos;
    attribute vec2 aUV;
    attribute vec4 aColor;
    attribute float aClip;
    uniform vec2 uViewport;
    varying vec2 vUV;
    varying vec4 vColor;
    varying float vClip;
    void main(){
      gl_Position = vec4(aPos.x / uViewport.x * 2.0 - 1.0,
                        1.0 - aPos.y / uViewport.y * 2.0, 0.0, 1.0);
      vUV = aUV; vColor = aColor; vClip = aClip;
    }
  `, `
    precision mediump float;
    uniform sampler2D uAtlas;
    varying vec2 vUV;
    varying vec4 vColor;
    varying float vClip;
    void main(){
      vec4 tex = texture2D(uAtlas, vUV);
      float a = tex.a * vColor.a;
      if(a < vClip) discard; // alpha clip
      gl_FragColor = vec4(tex.rgb * vColor.rgb, a);
    }
  `);
  const vertBuf = gl.createBuffer();
  const aPos = gl.getAttribLocation(prog, 'aPos');
  const aUV = gl.getAttribLocation(prog, 'aUV');
  const aColor = gl.getAttribLocation(prog, 'aColor');
  const aClip = gl.getAttribLocation(prog, 'aClip');
  const uViewport = gl.getUniformLocation(prog, 'uViewport');
  const uAtlas = gl.getUniformLocation(prog, 'uAtlas');
  // On context restore the old textures are gone: force a fresh atlas.
  glyphAtlases.delete(gl);

  let vertCount = 0;
  let capacity = 32768;
  let data = new Float32Array(capacity * 9);
  let solidUV = { u: 0.5, v: 0.5 };

  function beginFrame(){
    vertCount = 0;
    const atlas = ensureGlyphAtlas(gl);
    if(atlas && atlas.solid) solidUV = atlas.solid;
  }

  function ensureCapacity(n){
    if(vertCount + n <= capacity) return;
    capacity = Math.max(capacity * 2, vertCount + n + 512);
    data = new Float32Array(capacity * 9);
  }

  function pushVert(x, y, u, v, r, g, b, a, clip){
    ensureCapacity(1);
    const o = vertCount * 9;
    data[o] = x; data[o+1] = y;
    data[o+2] = u; data[o+3] = v;
    data[o+4] = r; data[o+5] = g; data[o+6] = b; data[o+7] = a;
    data[o+8] = clip;
    vertCount++;
  }

  // The solid UV used by all non-text geometry (one textured point per vertex).
  function clipFor(color){ return (color[3] || 0) < 0.99 ? 0.02 : 0.5; }

  function pushTriangle(ax, ay, bx, by, cx, cy, color, clip){
    const r = color[0], g = color[1], b = color[2], a = color[3];
    const u = solidUV.u, v = solidUV.v;
    pushVert(ax, ay, u, v, r, g, b, a, clip);
    pushVert(bx, by, u, v, r, g, b, a, clip);
    pushVert(cx, cy, u, v, r, g, b, a, clip);
  }

  // One polygon = the fan over `points` (rim or outline), clipped at the
  // caller's alpha-clip threshold. Rounds/rounded rects call this with a
  // single rim and draw as ONE primitive.
  function fillPolygon(points, color){
    if(!points || points.length < 3) return;
    const clip = clipFor(color);
    for(let i = 1; i < points.length - 1; i++){
      pushTriangle(points[0][0], points[0][1], points[i][0], points[i][1], points[i+1][0], points[i+1][1], color, clip);
    }
  }

  function fillCircle(cx, cy, r, color, segments = 20){
    if(r <= 0.1) return;
    const pts = [];
    for(let i = 0; i < segments; i++){
      const a = (i / segments) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    fillPolygon(pts, color);
  }

  function fillRect(x, y, w, h, color){
    if(w <= 0 || h <= 0) return;
    fillPolygon([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], color);
  }

  function fillRoundRect(x, y, w, h, r, color){
    if(w <= 0 || h <= 0) return;
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    if(r < 0.5){ fillRect(x, y, w, h, color); return; }
    const seg = 5;
    const pts = [];
    for(let i = 0; i <= seg; i++){ const a = Math.PI + (i / seg) * (Math.PI / 2); pts.push([x + r + Math.cos(a) * r, y + r + Math.sin(a) * r]); }
    for(let i = 0; i <= seg; i++){ const a = -(i / seg) * (Math.PI / 2);   pts.push([x + w - r + Math.cos(a) * r, y + r + Math.sin(a) * r]); }
    for(let i = 0; i <= seg; i++){ const a = (i / seg) * (Math.PI / 2);      pts.push([x + w - r + Math.cos(a) * r, y + h - r + Math.sin(a) * r]); }
    for(let i = 0; i <= seg; i++){ const a = Math.PI / 2 + (i / seg) * (Math.PI / 2); pts.push([x + r + Math.cos(a) * r, y + h - r + Math.sin(a) * r]); }
    fillPolygon(pts, color);
  }

  function fillSegment(x0, y0, x1, y1, width, color){
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    const hw = Math.max(width / 2, 0.5);
    if(!len || !Number.isFinite(len)){ fillCircle(x0, y0, hw, color, 16); return; }
    const nx = -dy / len, ny = dx / len;
    const clip = clipFor(color);
    const ax = x0 + nx * hw, ay = y0 + ny * hw;
    const bx = x1 + nx * hw, by = y1 + ny * hw;
    const cx = x1 - nx * hw, cy = y1 - ny * hw;
    const dx2 = x0 - nx * hw, dy2 = y0 - ny * hw;
    pushTriangle(ax, ay, bx, by, cx, cy, color, clip);
    pushTriangle(ax, ay, cx, cy, dx2, dy2, color, clip);
    fillCircle(x0, y0, hw, color, 8);
    fillCircle(x1, y1, hw, color, 8);
  }

  function drawText(text, x, y, px, color, align = 'left'){
    if(!text || px <= 0.5) return;
    const atlas = glyphAtlases.get(gl); if(!atlas) return;
    text = String(text);
    const scale = px / 24;
    let total = 0;
    for(const ch of text){
      const idx = atlas.indexOf(ch);
      total += (idx >= 0 ? atlas.advance[idx] : 0.35) * scale;
    }
    let cursor = x;
    if(align === 'center') cursor = x - total / 2;
    else if(align === 'right') cursor = x - total;
    const cellW = atlas.cellW, cellH = atlas.cellH, cols = atlas.cols;
    for(const ch of text){
      const idx = atlas.indexOf(ch);
      const adv = idx >= 0 ? atlas.advance[idx] : 0.35;
      const cellX = idx >= 0 ? (idx % cols) * cellW : 0;
      const cellY = idx >= 0 ? Math.floor(idx / cols) * cellH : 0;
      const gx = cursor;
      const gy = y - (cellH * scale) / 2;
      const w = cellW * scale, h = cellH * scale;
      const u0 = cellX / atlas.width, u1 = (cellX + cellW) / atlas.width;
      const v0 = cellY / atlas.height, v1 = (cellY + cellH) / atlas.height;
      const clip = 0.5; // hard alpha clip for text
      const r = color[0], g = color[1], b = color[2], a = color[3];
      // quad as two triangles, exact same vertex layout as the layer before
      pushVert(gx, gy + h, u0, v1, r, g, b, a, clip);
      pushVert(gx + w, gy + h, u1, v1, r, g, b, a, clip);
      pushVert(gx, gy, u0, v0, r, g, b, a, clip);
      pushVert(gx + w, gy + h, u1, v1, r, g, b, a, clip);
      pushVert(gx + w, gy, u1, v0, r, g, b, a, clip);
      pushVert(gx, gy, u0, v0, r, g, b, a, clip);
      cursor += adv * scale;
    }
  }

  function endFrame(width, height){
    if(width <= 0 || height <= 0) return;
    if(vertCount === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, vertBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, vertCount * 9), gl.DYNAMIC_DRAW);
    gl.useProgram(prog);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(aUV);
    gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, 36, 8);
    gl.enableVertexAttribArray(aColor);
    gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, 36, 16);
    gl.enableVertexAttribArray(aClip);
    gl.vertexAttribPointer(aClip, 1, gl.FLOAT, false, 36, 32);
    gl.uniform2f(uViewport, width, height);
    const atlas = glyphAtlases.get(gl);
    if(atlas && atlas.texture) gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    gl.uniform1i(uAtlas, 0);
    gl.drawArrays(gl.TRIANGLES, 0, vertCount);
  }

  return { beginFrame, fillPolygon, fillSegment, fillRect, fillRoundRect, fillCircle, drawText, endFrame };
}


function hexToRgbaFloat(hex, alpha) {
  const h = String(hex || '#94a3b8').replace('#', '');
  if(h.length !== 6) return [0.58, 0.64, 0.72, alpha];
  const r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
  return [r, g, b, alpha];
}

// =========================================================================
// 3. Graph canvas (WebGL)
// =========================================================================
let graphCanvas = null;
let graphCanvasGl = null;
let graphCanvasImmediate = null;
let graphCanvasDpr = 0;

function ensureGraphCanvas() {
  if(graphCanvas) return graphCanvasGl;
  const wrap = document.getElementById('canvasWrap');
  if(!wrap) return null;
  graphCanvas = document.createElement('canvas');
  graphCanvas.id = 'graphCanvasWebGl';
  graphCanvas.setAttribute('tabindex', '0');
  graphCanvas.setAttribute('role', 'img');
  graphCanvas.setAttribute('aria-label', 'Interactive graph editor canvas (WebGL)');
  graphCanvas.style.position = 'absolute';
  graphCanvas.style.inset = '0';
  graphCanvas.style.width = '100%';
  graphCanvas.style.height = '100%';
  graphCanvas.style.display = 'none';
  graphCanvas.style.touchAction = 'none';
  graphCanvas.style.outline = 'none';
  graphCanvas.style.zIndex = '1';
  // The canvas paints the whole surface itself — opaque background, grid and
  // every layer — so the SVG and grid layers are hidden and nothing composites
  // on top of it. The canvas sits directly after the SVG, above the (hidden)
  // SVG, under the interactive HUD (z-index: 2).
  const svgEl = document.getElementById('graphCanvas');
  if(svgEl && svgEl.parentNode) svgEl.parentNode.insertBefore(graphCanvas, svgEl.nextSibling);
  else wrap.insertBefore(graphCanvas, wrap.firstChild);
  let gl = graphCanvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: false })
    || graphCanvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false });
  if(!gl){ fallbackToDom('context unavailable'); return null; }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  graphCanvasGl = gl;
  graphCanvasImmediate = createImmediate(gl);
  graphCanvasDpr = 0;
  graphCanvas.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
    webglContextLost = true;
    fallbackToDom('context lost');
  }, false);
  graphCanvas.addEventListener('webglcontextrestored', () => {
    webglContextLost = false;
    graphCanvasImmediate = createImmediate(gl);
    sizeGraphCanvas();
    renderGraphCanvasWebGL();
  }, false);
  // Track viewport size changes (window resize, panel split, sheet collapse).
  if(typeof ResizeObserver !== 'undefined'){
    try {
      new ResizeObserver(() => {
        if(!graphCanvasWebGLActive()) return;
        sizeGraphCanvas();
        renderGraphCanvasWebGL();
      }).observe(graphCanvas);
    } catch {}
  }
  return gl;
}

function sizeGraphCanvas() {
  const canvas = graphCanvas; if(!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  const cssW = Math.max(1, Math.round(rect.width));
  const cssH = Math.max(1, Math.round(rect.height));
  const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
  if(canvas.width === bw && canvas.height === bh && graphCanvasDpr === dpr) return;
  canvas.width = bw; canvas.height = bh;
  graphCanvasDpr = dpr;
  if(graphCanvasGl) graphCanvasGl.viewport(0, 0, bw, bh);
}

// The canvas viewport rect. In WebGL mode the SVG is hidden, so the canvas's
// own box (absolute inset:0 inside #canvasWrap) is the viewport.
function graphCanvasViewportRect() {
  if(graphCanvasWebGLActive() && graphCanvas){
    const r = graphCanvas.getBoundingClientRect();
    if(r && r.width && r.height) return r;
  }
  if(svg && typeof svg.getBoundingClientRect === 'function'){
    const sr = svg.getBoundingClientRect();
    if(sr && sr.width && sr.height) return sr;
  }
  if(graphCanvas) return graphCanvas.getBoundingClientRect();
  return { width: 0, height: 0 };
}

function renderGraphCanvasWebGL(_force = false) {
  if(!graphCanvasWebGLActive()){ syncCanvasWrapDom(); return; }
  sizeGraphCanvas();
  const viewportRect = graphCanvasViewportRect();
  if(!viewportRect || !(viewportRect.width > 0) || !(viewportRect.height > 0)) return;
  const dpr = graphCanvasDpr || 1;
  const W = graphCanvas.width, H = graphCanvas.height;
  const gl = graphCanvasGl;
  const immediate = graphCanvasImmediate;
  const cam = currentCamera();
  const pitch = Math.min(viewportRect.width / cam.w, viewportRect.height / cam.h) * dpr;
  const offsetX = (viewportRect.width - cam.w * Math.min(viewportRect.width / cam.w, viewportRect.height / cam.h)) / 2 * dpr;
  const offsetY = (viewportRect.height - cam.h * Math.min(viewportRect.width / cam.w, viewportRect.height / cam.h)) / 2 * dpr;
  // Fully opaque background: the canvas paints the whole surface itself — the
  // SVG and grid layers underneath are hidden — so there is no compositing.
  const bg = hexToRgbaFloat(state.settings.canvasBgColor || '#020617', 1);
  gl.clearColor(bg[0], bg[1], bg[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  immediate.beginFrame();
  drawGraphCanvasContent(immediate, cam, W, H, pitch, offsetX, offsetY, viewportRect.width, viewportRect.height, dpr);
  // stats + status (same text as the DOM path)
  setText($('#statsPill'), I18N.t('n_nodes_m_edges', { n: state.nodes.length, m: state.edges.length }));
  setText($('#statusPill'), statusText());
  // atlas + end
  ensureGlyphAtlas(gl);
  immediate.endFrame(W, H);
}

function worldToCanvasPixel(x, y, cam, pitch, offsetX, offsetY) {
  return [(x - cam.x) * pitch + offsetX, (y - cam.y) * pitch + offsetY];
}

// Drawing routines ----------------------------------------------------
// ---- background grid (drawn INSIDE WebGL) ------------------------------
// Mirrors the DOM grid math exactly (letterbox-inclusive visible window,
// GRID_MIN_PX/GRID_BUCKET/MAX_GRID_LINES decimation, world-cell phase) but
// paints the visible lines straight into the same single immediate-mode pass
// as the rest of the graph — the SVG grid layer is hidden in this backend.
function drawWebGLGrid(immediate, cam, cssW, cssH, pitch, ox, oy, dpr, W, H) {
  const settings = state.settings;
  const gx = settings.gridSizeX || settings.gridSize || 40;
  const gy = settings.gridSizeY || settings.gridSize || 40;
  const pitchCss = pitch / dpr;
  if(!(pitchCss > 0) || !Number.isFinite(pitchCss)) return;
  const offX = (cssW - cam.w * pitchCss) / 2;   // css px letterbox offsets
  const offY = (cssH - cam.h * pitchCss) / 2;
  const visX0 = cam.x - offX / pitchCss, visX1 = cam.x + cam.w + offX / pitchCss;
  const visY0 = cam.y - offY / pitchCss, visY1 = cam.y + cam.h + offY / pitchCss;
  if(![visX0, visX1, visY0, visY1].every(Number.isFinite)) return;
  const spanX = Math.max(1, visX1 - visX0), spanY = Math.max(1, visY1 - visY0);
  const GRID_MIN_PX = 8, GRID_BUCKET = 256, MAX_GRID_LINES = 4000;
  const GRID_INDEX_LIMIT = 1e12;
  const segmentBudget = Math.max(1, MAX_GRID_LINES - 2 * GRID_BUCKET);
  const decimationFactor = (base, span) => {
    const product = base * pitchCss;
    const readable = product > 0 && Number.isFinite(GRID_MIN_PX / product)
      ? Math.ceil(GRID_MIN_PX / product) : 1;
    const budget = Math.ceil((7 * Math.max(1, span)) / (base * segmentBudget));
    return Math.max(1, readable, budget);
  };
  const stepX = gx * decimationFactor(gx, spanX);
  const stepY = gy * decimationFactor(gy, spanY);
  if(!Number.isFinite(stepX) || !Number.isFinite(stepY) || !(stepX > 0) || !(stepY > 0)) return;
  if(Math.max(Math.abs(visX0), Math.abs(visX1)) / stepX > GRID_INDEX_LIMIT ||
     Math.max(Math.abs(visY0), Math.abs(visY1)) / stepY > GRID_INDEX_LIMIT) return;
  const majorX = stepX * Math.max(2, Math.ceil((gx * 5) / stepX));
  const majorY = stepY * Math.max(2, Math.ceil((gy * 5) / stepY));
  const majorEveryX = Math.max(1, Math.round(majorX / stepX));
  const majorEveryY = Math.max(1, Math.round(majorY / stepY));
  const minorCol = hexToRgbaFloat(settings.gridMinorColor, settings.gridMinorAlpha ?? 0.105);
  const majorCol = hexToRgbaFloat(settings.gridMajorColor, settings.gridMajorAlpha ?? 0.16);
  const minorW = 1 * dpr, majorW = 1.3 * dpr;
  const centreTrim = (lo, hi) => {
    // Hard cap on segments, centred on the visible range (same rule as the DOM grid).
    if(hi - lo + 1 <= MAX_GRID_LINES) return [lo, hi];
    const centre = Math.floor((lo + hi) / 2);
    const f = centre - Math.floor(MAX_GRID_LINES / 2);
    return [f, f + MAX_GRID_LINES - 1];
  };
  // Clip to the visible (letterbox-inclusive) world range — no apron needed:
  // every frame redraws in place and lines outside the canvas are moot.
  let [firstX, lastX] = centreTrim(Math.ceil(visX0 / stepX), Math.floor(visX1 / stepX));
  let [firstY, lastY] = centreTrim(Math.ceil(visY0 / stepY), Math.floor(visY1 / stepY));
  for(let k = firstX; k <= lastX; k++){
    const px = (k * stepX - cam.x) * pitch + ox;
    if(px < -4 || px > W + 4) continue;
    const isMajor = k % majorEveryX === 0;
    const w = isMajor ? majorW : minorW;
    immediate.fillPolygon([[px - w / 2, -4], [px + w / 2, -4], [px + w / 2, H + 4], [px - w / 2, H + 4]], isMajor ? majorCol : minorCol);
  }
  for(let k = firstY; k <= lastY; k++){
    const py = (k * stepY - cam.y) * pitch + oy;
    if(py < -4 || py > H + 4) continue;
    const isMajor = k % majorEveryY === 0;
    const w = isMajor ? majorW : minorW;
    immediate.fillPolygon([[-4, py - w / 2], [W + 4, py - w / 2], [W + 4, py + w / 2], [-4, py + w / 2]], isMajor ? majorCol : minorCol);
  }
}

function drawGraphCanvasContent(immediate, cam, _W, _H, pitch, ox, oy, cssW, cssH, dpr) {
  drawWebGLGrid(immediate, cam, cssW, cssH, pitch, ox, oy, dpr, _W, _H);
  const accentSel = hexToRgbaFloat('#22d3ee', 1);
  // ---- selection highlights on edges (drawn behind) ----
  const bulk = accentBudgetExceeded(selectedNodeIds().size, selectedEdgeIds().size);
  // edges
  for(const e of state.edges){
    const a = nodeById(e.from), b = nodeById(e.to);
    if(!a || !b) continue;
    // visible-window skip (keeps very far edges off the canvas)
    if(!isRenderablePoint(a.x, a.y) && !isRenderablePoint(b.x, b.y)) continue;
    const v = edgeVisual(e);
    const [ax, ay] = worldToCanvasPixel(a.x, a.y, cam, pitch, ox, oy);
    const [bx, by] = worldToCanvasPixel(b.x, b.y, cam, pitch, ox, oy);
    const strokeW = Math.max(0.5, (v.strokeSize || 2.4) * pitch);
    const col = hexToRgbaFloat(v.color || '#94a3b8', 1);
    // selection accent (behind)
    const sel = isEdgeSelected(e.id);
    if(sel && !bulk){
      immediate.fillSegment(ax, ay, bx, by, strokeW + SEL_EDGE_HALO * pitch * 0.7, accentSel);
    }
    if(bulk && sel){
      immediate.fillSegment(ax, ay, bx, by, strokeW, [0.13, 0.83, 0.93, 1]);
    }
    immediate.fillSegment(ax, ay, bx, by, strokeW, col);
    // edge label + weight text (visible-midpoint rules, same as the DOM pass)
    const vc = edgeVisual(e);
    const midx = (ax + bx) / 2, midy = (ay + by) / 2;
    const labelOn = (state.settings.graphDefaults && state.settings.graphDefaults.labelsPolicy !== 'off') && e.label;
    if(labelOn){
      const size = Math.max(4, (vc.labelSize || 12) * pitch);
      const col = hexToRgbaFloat(vc.labelColor || '#cbd5e1', 1);
      immediate.drawText(e.label, midx, midy, size, col, 'center');
    }
    // arrowheads (directed / mutual)
    const hasEnd = edgeHasEndArrow(e), hasStart = edgeHasStartArrow(e);
    const ang = Math.atan2(by - ay, bx - ax);
    const arrowLen = Math.max(2, (v.arrowSize || 12) * pitch);
    const hw = arrowLen * (8 / 18);
    if(hasEnd){
      const tipX = bx, tipY = by;
      const bxw = tipX - Math.cos(ang) * arrowLen, byw = tipY - Math.sin(ang) * arrowLen;
      const px = -Math.sin(ang), py = Math.cos(ang);
      const base1 = [bxw + px * hw, byw + py * hw];
      const base2 = [bxw - px * hw, byw - py * hw];
      const colorSel = sel ? accentSel : col;
      immediate.fillPolygon([[tipX, tipY], base1, base2], colorSel);
    }
    if(hasStart){
      const tipX = ax, tipY = ay;
      const ang2 = Math.atan2(ay - by, ax - bx);
      const bxw = tipX - Math.cos(ang2) * arrowLen, byw = tipY - Math.sin(ang2) * arrowLen;
      const px = -Math.sin(ang2), py = Math.cos(ang2);
      const base1 = [bxw + px * hw, byw + py * hw];
      const base2 = [bxw - px * hw, byw - py * hw];
      const colorSel = sel ? accentSel : col;
      immediate.fillPolygon([[tipX, tipY], base1, base2], colorSel);
    }
  }
  // ---- nodes ----
  for(const n of state.nodes){
    if(!isRenderablePoint(n.x, n.y)) continue;
    const v = nodeVisual(n);
    const [cx, cy] = worldToCanvasPixel(n.x, n.y, cam, pitch, ox, oy);
    const w = Math.max(1, (v.width || 50) * pitch);
    const h = Math.max(1, (v.height || 50) * pitch);
    const selected = isNodeSelected(n.id);
    const selColor = hexToRgbaFloat('#22d3ee', 0.9);
    // selection ring (behind)
    if(selected){
      const expand = 5 * 1; // px
      immediate.fillRoundRect(cx - w / 2 - expand, cy - h / 2 - expand, w + 2 * expand, h + 2 * expand, Math.max(w, h) / 2, selColor);
    }
    // shape
    const shape = v.shape || 'circle';
    const col = hexToRgbaFloat(v.color || '#7c3aed', 1);
    const strokeCol = hexToRgbaFloat(v.strokeColor || '#0b1220', 1);
    drawNodeShape(immediate, shape, cx, cy, w, h, col, strokeCol, Math.max(1, (v.strokeSize || 2) * pitch));
    // label
    const label = n.label || n.id || '';
    if(label){
      const lp = v.labelPosition || 'bottom';
      const labSize = Math.max(4, (v.labelSize || 13) * pitch);
      const labColor = hexToRgbaFloat(v.labelColor || '#cbd5e1', 1);
      drawLabel(immediate, label, cx, cy, w, h, lp, labSize, labColor);
    }
  }
  // ---- selection draft (marquee / stroke) ----
  if(selectDraft) drawWebGLSelectionDraft(immediate, selectDraft, cam, pitch, ox, oy);
  // ---- drag line (edge draft) ----
  if(edgeDraft){
    const from = nodeById(edgeDraft.from);
    if(from){
      const [fx, fy] = worldToCanvasPixel(from.x, from.y, cam, pitch, ox, oy);
      const [tx, ty] = worldToCanvasPixel(edgeDraft.x, edgeDraft.y, cam, pitch, ox, oy);
      const lw = 2 * Math.max(1, dprOf(immediate));
      immediate.fillSegment(fx, fy, tx, ty, lw, hexToRgbaFloat('#22d3ee', 1));
    }
  }
  // ---- gizmo ----
  drawGraphGizmo(immediate, cam, pitch, ox, oy);
}
function dprOf(_immediate){ return graphCanvasDpr || 1; }

// shape drawing --------------------------------------------------------
function drawNodeShape(immediate, shape, cx, cy, w, h, fill, strokeCol, strokeW){
  const hw = w / 2, hh = h / 2;
  let pts = [];
  if(shape === 'square'){
    pts = [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]];
  } else if(shape === 'diamond'){
    pts = [[cx, cy - hh], [cx + hw, cy], [cx, cy + hh], [cx - hw, cy]];
  } else if(shape === 'triangleUp'){
    pts = [[cx, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]];
  } else if(shape === 'triangleDown'){
    pts = [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx, cy + hh]];
  } else if(shape === 'hexagon'){
    pts = [];
    for(let i = 0; i < 6; i++){
      const a = Math.PI / 6 + (i / 6) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * hw, cy + Math.sin(a) * hh]);
    }
  } else { // circle/ellipse
    pts = [];
    const seg = 24;
    for(let i = 0; i < seg; i++){
      const a = (i / seg) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * hw, cy + Math.sin(a) * hh]);
    }
  }
  if(pts.length >= 3) immediate.fillPolygon(pts, fill);
  // stroke (outline): draw the polygon edges as segments + slightly expanded
  if(strokeW > 0 && pts.length >= 3){
    for(let i = 0; i < pts.length; i++){
      const j = (i + 1) % pts.length;
      immediate.fillSegment(pts[i][0], pts[i][1], pts[j][0], pts[j][1], strokeW, strokeCol);
    }
  }
}

function drawLabel(immediate, label, cx, cy, w, h, pos, size, color){
  if(pos === 'inside'){
    immediate.drawText(label, cx, cy, size, color, 'center');
  } else if(pos === 'top'){
    immediate.drawText(label, cx, cy - h / 2 - size / 2 - 2, size, color, 'center');
  } else if(pos === 'bottom' || pos === 'below'){
    immediate.drawText(label, cx, cy + h / 2 + size / 2 + 2, size, color, 'center');
  } else if(pos === 'left'){
    immediate.drawText(label, cx - w / 2 - 4, cy, size, color, 'right');
  } else if(pos === 'right'){
    immediate.drawText(label, cx + w / 2 + 4, cy, size, color, 'left');
  } else {
    immediate.drawText(label, cx, cy + h / 2 + size / 2 + 2, size, color, 'center');
  }
}

// ---- selection draft renderer ----------------------------------------
function drawWebGLSelectionDraft(immediate, draft, cam, pitch, ox, oy) {
  const tool = draft.tool;
  const accent = hexToRgbaFloat('#22d3ee', 1);
  const fillA = hexToRgbaFloat('#22d3ee', 0.08);
  const lw = 1.5 * Math.max(1, dprOf(immediate));
  if(tool === 'rect'){
    const p0 = worldToCanvasPixel(draft.start.x, draft.start.y, cam, pitch, ox, oy);
    const p1 = worldToCanvasPixel(draft.end.x, draft.end.y, cam, pitch, ox, oy);
    const x0 = Math.min(p0[0], p1[0]), y0 = Math.min(p0[1], p1[1]);
    const x1 = Math.max(p0[0], p1[0]), y1 = Math.max(p0[1], p1[1]);
    immediate.fillSegment(x0, y0, x1, y0, lw, accent);
    immediate.fillSegment(x0, y1, x1, y1, lw, accent);
    immediate.fillSegment(x0, y0, x0, y1, lw, accent);
    immediate.fillSegment(x1, y0, x1, y1, lw, accent);
    immediate.fillRect(x0, y0, x1 - x0, y1 - y0, fillA);
    return;
  }
  // brush / lasso / line / polygon: stroke the sampled points
  const pts = draft.points.map(p => worldToCanvasPixel(p.x, p.y, cam, pitch, ox, oy));
  if(pts.length < 2) return;
  for(let i = 1; i < pts.length; i++){
    immediate.fillSegment(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], lw, accent);
  }
}

// gizmo -----------------------------------------------------------------
function drawGraphGizmo(immediate, cam, pitch, ox, oy) {
  if(state.mode !== 'select' || !gizmoEnabled || selectDraft || edgeDraft) return;
  const nodes = gizmoTargetNodes();
  if(!nodes || !nodes.length) return;
  const bounds = gizmoNodeBounds(nodes);
  if(!bounds) return;
  const [rx, ry] = worldToCanvasPixel(bounds.minX, bounds.minY, cam, pitch, ox, oy);
  const [rw, rh] = [bounds.w * pitch, bounds.h * pitch];
  const x = rx, y = ry, w = rw, h = rh;
  const tool = gizmoTool;
  const hw = 7; // screen px
  const line = hexToRgbaFloat('#22d3ee', 0.9);
  const fill = hexToRgbaFloat('#0b1220', 1);
  // bounding box
  const lw = 1.5;
  immediate.fillSegment(x, y, x + w, y, lw, line);
  immediate.fillSegment(x, y + h, x + w, y + h, lw, line);
  immediate.fillSegment(x, y, x, y + h, lw, line);
  immediate.fillSegment(x + w, y, x + w, y + h, lw, line);
  // handles
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  for(const [px, py] of corners){
    if(tool === 'rect' || tool === 'scale'){
      immediate.fillRoundRect(px - hw/2, py - hw/2, hw, hw, 1.5, fill);
      immediate.fillSegment(px - hw/2, py, px + hw/2, py, lw, line);
      immediate.fillSegment(px, py - hw/2, px, py + hw/2, lw, line);
    }
  }
  // rotate tool
  if(tool === 'rotate'){
    const mx = x + w / 2, my = y - 24;
    immediate.fillSegment(x + w / 2, y, mx, my, lw, line);
    immediate.fillCircle(mx, my, hw / 2, fill);
    immediate.fillCircle(mx, my, hw / 2 + 3, line);
  }
  // scale/move centre handle
  if(tool === 'move' || tool === 'scale'){
    const mx = x + w / 2, my = y + h / 2;
    immediate.fillCircle(mx, my, hw / 2, fill);
    immediate.fillCircle(mx, my, hw / 2 + 3, line);
  }
  if(tool === 'rect'){
    // centre
    const mx = x + w / 2, my = y + h / 2;
    immediate.fillCircle(mx, my, hw / 2, fill);
    immediate.fillCircle(mx, my, hw / 2 + 3, line);
  }
}

// ---- DOM/SVG switching ----
function syncCanvasWrapDom() {
  const active = graphCanvasWebGLActive();
  const wrap = document.getElementById('canvasWrap');
  if(wrap) wrap.classList.toggle('webgl-active', active);
  // Hide the SVG and grid layer entirely: the WebGL canvas paints the whole
  // surface itself (opaque background + grid + graph). No HTML/SVG content
  // composites on top of it — the HUD and tool controls remain, they are not
  // graph content.
  if(gridLayer) gridLayer.style.display = active ? 'none' : '';
  if(svg){
    svg.style.display = active ? 'none' : '';
    svg.style.pointerEvents = active ? 'none' : '';
    // Remove the SVG as the canvas focus target (the canvas takes focus).
    if(active){ svg.setAttribute('tabindex', '-1'); }
    else { svg.setAttribute('tabindex', '0'); }
  }
  if(graphCanvas){
    graphCanvas.style.display = active ? 'block' : 'none';
  }
}

// =========================================================================
// 5. Adjacency matrix (WebGL)
// =========================================================================
let matrixCanvas = null;
let matrixCanvasGl = null;
let matrixImmediate = null;
let matrixDpr = 0;
let matrixHostReady = false;
const MATRIX_CELL_W = 88, MATRIX_CELL_H = 32, MATRIX_LABEL_W = 160, MATRIX_HEADER_H = 42;

function ensureMatrixCanvas() {
  if(matrixCanvas) return matrixCanvasGl;
  const host = document.getElementById('matrixHost');
  if(!host) return null;
  matrixCanvas = document.createElement('canvas');
  matrixCanvas.id = 'matrixWebCanvas';
  matrixCanvas.setAttribute('role', 'grid');
  matrixCanvas.setAttribute('aria-label', 'Adjacency matrix (WebGL)');
  matrixCanvas.className = 'matrix-web-canvas';
  matrixCanvas.style.display = 'block';
  matrixCanvas.style.touchAction = 'none';
  matrixCanvas.style.outline = 'none';
  matrixCanvas.style.position = 'relative';
  matrixCanvas.tabIndex = 0;
  let gl = matrixCanvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: false })
    || matrixCanvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false });
  if(!gl){ fallbackToDom('matrix context'); return null; }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  matrixCanvasGl = gl;
  matrixImmediate = createImmediate(gl);
  matrixDpr = 0;
  matrixCanvas.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
    webglContextLost = true;
    fallbackToDom('matrix context lost');
  }, false);
  matrixCanvas.addEventListener('webglcontextrestored', () => {
    webglContextLost = false;
    matrixImmediate = createImmediate(gl);
    matrixDpr = 0;
    sizeMatrixCanvas();
    renderMatrixWebGL();
  }, false);
  matrixCanvas.addEventListener('pointerdown', onMatrixPointerDown);
  matrixCanvas.addEventListener('keydown', onMatrixKeyDown);
  return gl;
}

function ensureMatrixHost() {
  const host = document.getElementById('matrixHost');
  if(!host) return;
  // Self-heal: a DOM fallback can wipe or rebuild this host; only reuse the
  // built WebGL layout if the canvas is still present in it.
  if(matrixHostReady && host.querySelector('#matrixWebCanvas')) return;
  matrixHostReady = false;
  host.innerHTML = '';
  host.style.position = 'relative';
  ensureMatrixCanvas();
  host.appendChild(matrixCanvas);
  const table = document.createElement('table');
  table.className = 'webgl-semantic visually-hidden';
  table.setAttribute('role', 'grid');
  table.setAttribute('aria-label', 'Adjacency matrix');
  table.id = 'matrixWebSemantic';
  host.appendChild(table);
  if(!document.getElementById('matrixWebEditor')){
    const editor = document.createElement('input');
    editor.type = 'text';
    editor.id = 'matrixWebEditor';
    editor.className = 'matrix-web-editor';
    editor.style.position = 'absolute';
    editor.style.zIndex = '5';
    editor.style.display = 'none';
    editor.style.background = 'var(--panel, #0b1220)';
    editor.style.border = '1px solid var(--accent, #22d3ee)';
    editor.style.color = 'var(--text, #e2e8f0)';
    editor.style.borderRadius = '4px';
    editor.style.padding = '2px 6px';
    editor.style.fontSize = '12px';
    editor.style.outline = 'none';
    host.appendChild(editor);
    wireMatrixWebEditor(editor);
  }
  matrixHostReady = true;
}

function sizeMatrixCanvas() {
  const canvas = matrixCanvas; if(!canvas) return;
  const host = document.getElementById('matrixHost');
  const nodes = matrixNodes();
  const n = nodes.length;
  const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  const contentW = MATRIX_LABEL_W + n * MATRIX_CELL_W;
  const contentH = MATRIX_HEADER_H + n * MATRIX_CELL_H;
  const scroll = host ? host.getBoundingClientRect() : { width: contentW, height: contentH };
  const cw = Math.max(contentW, (scroll && scroll.width) || 0);
  const ch = Math.max(contentH, 64);
  const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
  if(canvas.width === bw && canvas.height === bh && matrixDpr === dpr) return;
  canvas.width = bw; canvas.height = bh;
  matrixDpr = dpr;
  canvas.style.width = cw + 'px';
  canvas.style.height = ch + 'px';
  if(matrixCanvasGl) matrixCanvasGl.viewport(0, 0, bw, bh);
}

function renderMatrixWebGL() {
  if(!matrixWebGLActive()) return;
  ensureMatrixHost();
  sizeMatrixCanvas();
  const nodes = matrixNodes();
  const n = nodes.length;
  const note = $('#matrixNote');
  if(note) note.textContent = n === 0 ? '' : `${n}×${n}`;
  const dpr = matrixDpr || 1;
  const W = matrixCanvas.width, H = matrixCanvas.height;
  const gl = matrixCanvasGl;
  const immediate = matrixImmediate;
  const cellW = MATRIX_CELL_W * dpr, cellH = MATRIX_CELL_H * dpr, labelW = MATRIX_LABEL_W * dpr, headerH = MATRIX_HEADER_H * dpr;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  immediate.beginFrame();
  const hdrColor = hexToRgbaFloat('#1e293b', 1);
  immediate.fillRoundRect(0, 0, labelW, headerH, 6 * dpr, hdrColor);
  for(let j = 0; j < n; j++){
    const x = labelW + j * cellW;
    immediate.fillRoundRect(x, 0, cellW, headerH, 4 * dpr, hdrColor);
    const label = nodes[j] ? (nodes[j].label || nodes[j].id) : '';
    immediate.drawText(label, x + cellW / 2, headerH / 2, 11 * dpr, hexToRgbaFloat('#e2e8f0', 1), 'center');
  }
  immediate.fillRect(0, headerH - 1, labelW + n * cellW, 1, hexToRgbaFloat('#334155', 1));
  const vals = adjacencyMatrix(nodes);
  const edgeIds = adjacencyMatrixData(nodes).edgeIds;
  const cursor = matrixCanvas.__cursor || null;
  for(let i = 0; i < n; i++){
    const y = headerH + i * cellH;
    const rowNode = nodes[i];
    const rowLabel = rowNode ? (rowNode.label || rowNode.id) : '';
    const zebra = i % 2 === 0 ? hexToRgbaFloat('#0f172a', 1) : hexToRgbaFloat('#1e293b', 1);
    immediate.fillRect(0, y, labelW, cellH, zebra);
    immediate.drawText(rowLabel, labelW / 2, y + cellH / 2, 11 * dpr, hexToRgbaFloat(isNodeSelected(rowNode ? rowNode.id : '') ? '#22d3ee' : '#e2e8f0', 1), 'center');
    immediate.fillRect(labelW - 1, y, 1, cellH, hexToRgbaFloat('#334155', 1));
    for(let j = 0; j < n; j++){
      const x = labelW + j * cellW;
      const cell = vals[i] && vals[i][j] ? vals[i][j] : null;
      const text = cell && cell.length ? cell.join(';') : '';
      const cellEdgeIds = edgeIds[i] && edgeIds[i][j] ? edgeIds[i][j] : null;
      const sel = cellEdgeIds && cellEdgeIds.some(id => isEdgeSelected(id));
      const isCursor = cursor && cursor.row === i && cursor.col === j;
      const bg = isCursor ? hexToRgbaFloat('#22d3ee', 0.35) : sel ? hexToRgbaFloat('#22d3ee', 0.18) : zebra;
      immediate.fillRect(x, y, cellW, cellH, bg);
      immediate.fillRect(x, y, 1, cellH, hexToRgbaFloat('#1e293b', 1));
      immediate.fillRect(x, y, cellW, 1, hexToRgbaFloat('#1e293b', 1));
      immediate.fillRect(x + cellW - 1, y, 1, cellH, hexToRgbaFloat('#334155', 1));
      const col = sel ? hexToRgbaFloat('#22d3ee', 1) : hexToRgbaFloat('#e2e8f0', 1);
      immediate.drawText(text, x + cellW / 2, y + cellH / 2, 11 * dpr, col, 'center');
    }
  }
  ensureGlyphAtlas(matrixCanvasGl);
  matrixImmediate.endFrame(W, H);
  buildMatrixSemanticTable(nodes, vals);
}

function buildMatrixSemanticTable(nodes, vals) {
  const table = document.getElementById('matrixWebSemantic');
  if(!table) return;
  let html = '<thead><tr><th scope="col"></th>';
  for(const node of nodes) html += '<th scope="col">' + esc(node.label || node.id) + '</th>';
  html += '</tr></thead><tbody>';
  for(let i = 0; i < nodes.length; i++){
    html += '<tr><th scope="row">' + esc(nodes[i].label || nodes[i].id) + '</th>';
    for(let j = 0; j < nodes.length; j++){
      const cell = vals[i] && vals[i][j] ? vals[i][j] : [];
      html += '<td>' + esc(cell.join(';')) + '</td>';
    }
    html += '</tr>';
  }
  html += '</tbody>';
  table.innerHTML = html;
}

let matrixWebEditCell = null;
function ensureMatrixWebEditor() {
  const host = document.getElementById('matrixHost');
  if(!host) return null;
  let editor = document.getElementById('matrixWebEditor') as any;
  if(!editor){
    editor = document.createElement('input');
    editor.type = 'text';
    editor.id = 'matrixWebEditor';
    editor.className = 'matrix-web-editor';
    editor.style.position = 'absolute';
    editor.style.zIndex = '5';
    editor.style.display = 'none';
    editor.style.background = 'var(--panel, #0b1220)';
    editor.style.border = '1px solid var(--accent, #22d3ee)';
    editor.style.color = 'var(--text, #e2e8f0)';
    editor.style.borderRadius = '4px';
    editor.style.padding = '2px 6px';
    editor.style.fontSize = '12px';
    editor.style.outline = 'none';
    host.appendChild(editor);
    wireMatrixWebEditor(editor);
  }
  return editor;
}
function closeMatrixWebEditor() {
  const editor = document.getElementById('matrixWebEditor') as any;
  if(editor) editor.style.display = 'none';
  matrixWebEditCell = null;
}
function wireMatrixWebEditor(editor) {
  if(editor._wired) return;
  editor._wired = true;
  editor.addEventListener('blur', () => {
    const edit = matrixWebEditCell;
    if(!edit) return;
    if(edit._prior === editor.value) { closeMatrixWebEditor(); return; }
    if(edit.type === 'cell'){
      setMatrixCell(edit.from, edit.to, editor.value, false);
    }
    closeMatrixWebEditor();
    renderMatrixAndList();
  });
  editor.addEventListener('keydown', (ev) => {
    if(ev.key === 'Enter'){ ev.preventDefault(); editor.blur(); }
    else if(ev.key === 'Escape'){ ev.preventDefault(); matrixWebEditCell = null; closeMatrixWebEditor(); }
  });
}
function openMatrixCellEditor(row, col, priorValue) {
  const editor = ensureMatrixWebEditor();
  if(!editor) return;
  const nodes = matrixNodes();
  const from = nodes[row] && nodes[row].id;
  const to = nodes[col] && nodes[col].id;
  if(!from || !to) return;
  matrixWebEditCell = { type: 'cell', from, to, row, col, _prior: priorValue };
  editor.value = String(priorValue == null ? '' : priorValue);
  editor.style.left = (MATRIX_LABEL_W + col * MATRIX_CELL_W) + 'px';
  editor.style.top = (MATRIX_HEADER_H + row * MATRIX_CELL_H) + 'px';
  editor.style.width = MATRIX_CELL_W + 'px';
  editor.style.height = MATRIX_CELL_H + 'px';
  editor.style.display = 'block';
  editor.focus();
  const len = editor.value.length;
  editor.setSelectionRange(len, len);
}
function onMatrixPointerDown(ev) {
  if(ev.button !== 0) return;
  const canvas = matrixCanvas; if(!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const nodes = matrixNodes();
  const n = nodes.length;
  const xCss = ev.clientX - rect.left, yCss = ev.clientY - rect.top;
  if(xCss < MATRIX_LABEL_W || yCss < MATRIX_HEADER_H) return;
  const col = Math.floor((xCss - MATRIX_LABEL_W) / MATRIX_CELL_W);
  const row = Math.floor((yCss - MATRIX_HEADER_H) / MATRIX_CELL_H);
  if(col < 0 || row < 0 || col >= n || row >= n) return;
  const vals = adjacencyMatrix(nodes);
  const cell = vals[row] && vals[row][col] ? vals[row][col].join(';') : '';
  canvas.__cursor = { row, col };
  ev.preventDefault();
  openMatrixCellEditor(row, col, cell);
}
function onMatrixKeyDown(ev) {
  const canvas = matrixCanvas; if(!canvas) return;
  const nodes = matrixNodes();
  if(!nodes.length) return;
  const editor = document.getElementById('matrixWebEditor') as any;
  const editOpen = editor && editor.style.display !== 'none';
  if(editOpen) return;
  const st = canvas.__cursor || { row: 0, col: 0 };
  if(ev.key === 'ArrowRight') st.col = Math.min(nodes.length - 1, st.col + 1);
  else if(ev.key === 'ArrowLeft') st.col = Math.max(0, st.col - 1);
  else if(ev.key === 'ArrowDown') st.row = Math.min(nodes.length - 1, st.row + 1);
  else if(ev.key === 'ArrowUp') st.row = Math.max(0, st.row - 1);
  else if(ev.key === 'Enter' || ev.key === ' ' || ev.key === 'F2'){
    ev.preventDefault();
    const vals = adjacencyMatrix(nodes);
    const cell = vals[st.row] && vals[st.row][st.col] ? vals[st.row][st.col].join(';') : '';
    canvas.__cursor = st;
    openMatrixCellEditor(st.row, st.col, cell);
    return;
  } else { return; }
  ev.preventDefault();
  canvas.__cursor = st;
  renderMatrixWebGL();
}

// =========================================================================
// 6. Edge list (WebGL)
// =========================================================================
let edgeListCanvas = null;
let edgeListCanvasGl = null;
let edgeListImmediate = null;
let edgeListDpr = 0;
let edgeListHostReady = false;
const EDGE_LIST_ROW_H = 36;
const EDGE_LIST_COLS = [
  { name: 'num', w: 48, head: () => I18N.t('col_num') },
  { name: 'id', w: 150, head: () => I18N.t('col_id') },
  { name: 'from', w: 140, head: () => I18N.t('col_from') },
  { name: 'to', w: 140, head: () => I18N.t('col_to') },
  { name: 'weight', w: 110, head: () => I18N.t('weight') },
  { name: 'label', w: 160, head: () => I18N.t('label') },
  { name: 'dir', w: 110, head: () => I18N.t('col_dir') },
];

function ensureEdgeListCanvas() {
  if(edgeListCanvas) return edgeListCanvasGl;
  const host = document.getElementById('edgeListHost');
  if(!host) return null;
  edgeListCanvas = document.createElement('canvas');
  edgeListCanvas.id = 'edgeListWebCanvas';
  edgeListCanvas.setAttribute('role', 'grid');
  edgeListCanvas.setAttribute('aria-label', 'Edge list (WebGL)');
  edgeListCanvas.tabIndex = 0;
  edgeListCanvas.style.display = 'block';
  edgeListCanvas.style.touchAction = 'pan-y';
  edgeListCanvas.style.outline = 'none';
  edgeListCanvas.style.position = 'relative';
  let gl = edgeListCanvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: false })
    || edgeListCanvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false });
  if(!gl){ fallbackToDom('edge-list context'); return null; }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  edgeListCanvasGl = gl;
  edgeListImmediate = createImmediate(gl);
  edgeListDpr = 0;
  edgeListCanvas.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
    webglContextLost = true;
    fallbackToDom('edge-list context lost');
  }, false);
  edgeListCanvas.addEventListener('webglcontextrestored', () => {
    webglContextLost = false;
    edgeListImmediate = createImmediate(gl);
    edgeListDpr = 0;
    sizeEdgeListCanvas();
    renderEdgeListWebGL();
  }, false);
  edgeListCanvas.addEventListener('pointerdown', onEdgeListPointerDown);
  edgeListCanvas.addEventListener('keydown', onEdgeListKeyDown);
  return gl;
}

function ensureEdgeListHost() {
  const host = document.getElementById('edgeListHost');
  if(!host) return;
  if(edgeListHostReady && host.querySelector('#edgeListWebCanvas')) return;
  edgeListHostReady = false;
  host.innerHTML = '';
  host.style.position = 'relative';
  ensureEdgeListCanvas();
  host.appendChild(edgeListCanvas);
  const table = document.createElement('table');
  table.className = 'webgl-semantic visually-hidden';
  table.setAttribute('role', 'grid');
  table.setAttribute('aria-label', 'Edge list');
  table.id = 'edgeListWebSemantic';
  host.appendChild(table);
  if(!document.getElementById('edgeListWebEditor')){
    const editor = document.createElement('input');
    editor.type = 'text';
    editor.id = 'edgeListWebEditor';
    editor.className = 'matrix-web-editor';
    editor.style.position = 'absolute';
    editor.style.zIndex = '5';
    editor.style.display = 'none';
    editor.style.background = 'var(--panel, #0b1220)';
    editor.style.border = '1px solid var(--accent, #22d3ee)';
    editor.style.color = 'var(--text, #e2e8f0)';
    editor.style.borderRadius = '4px';
    editor.style.padding = '2px 6px';
    editor.style.fontSize = '12px';
    editor.style.outline = 'none';
    host.appendChild(editor);
    wireEdgeListWebEditor(editor);
  }
  edgeListHostReady = true;
}

function sizeEdgeListCanvas() {
  const canvas = edgeListCanvas; if(!canvas) return;
  const host = document.getElementById('edgeListHost');
  if(!host) return;
  const filtered = edgeListVisibleEdges();
  const renderLimit = edgeListRenderLimit || configuredEdgeListPageSize();
  const rows = Math.min(filtered.length, renderLimit);
  const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  const cw = Math.max(host.getBoundingClientRect().width || 640, 640);
  const ch = Math.max(32 + rows * EDGE_LIST_ROW_H + 8, 120);
  const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
  if(canvas.width === bw && canvas.height === bh && edgeListDpr === dpr) return;
  canvas.width = bw; canvas.height = bh;
  edgeListDpr = dpr;
  canvas.style.width = cw + 'px';
  canvas.style.height = ch + 'px';
  if(edgeListCanvasGl) edgeListCanvasGl.viewport(0, 0, bw, bh);
}

function edgeListVisibleEdges() {
  if(!state.edges.length) return [];
  const vr = state.settings.visibleRange || { start: -1, end: -1 };
  const rangeActive = vr.start >= 0 || vr.end >= 0;
  const visIds = rangeActive ? visibleNodeIds() : null;
  return rangeActive ? state.edges.filter(e => visIds.has(e.from) && visIds.has(e.to)) : state.edges;
}

function renderEdgeListWebGL() {
  if(!edgeListWebGLActive()) return;
  ensureEdgeListHost();
  sizeEdgeListCanvas();
  const filtered = edgeListVisibleEdges();
  const renderLimit = edgeListRenderLimit || configuredEdgeListPageSize();
  const rendered = filtered.slice(0, renderLimit);
  const dpr = edgeListDpr || 1;
  const W = edgeListCanvas.width, H = edgeListCanvas.height;
  const note = $('#edgeListNote');
  if(note){
    const total = state.edges.length, shown = filtered.length, renderedN = rendered.length;
    const rangeActive = (state.settings.visibleRange && (state.settings.visibleRange.start >= 0 || state.settings.visibleRange.end >= 0));
    const filterNote = rangeActive ? I18N.t('n_edges_filtered', { n: shown, m: total }) : I18N.t('n_edges', { n: total });
    const pageNote = renderedN < shown ? I18N.t('edge_list_showing', { n: renderedN }) : '';
    note.textContent = filterNote + pageNote;
  }
  const gl = edgeListCanvasGl;
  const immediate = edgeListImmediate;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  immediate.beginFrame();
  const selectedEdges = selectedEdgeIds();
  const rowH = EDGE_LIST_ROW_H * dpr;
  const headerH = 28 * dpr;
  const cols = EDGE_LIST_COLS.map(c => c.w * dpr);
  immediate.fillRect(0, 0, W, headerH, hexToRgbaFloat('#1e293b', 1));
  let x = 0;
  for(let i = 0; i < EDGE_LIST_COLS.length; i++){
    immediate.drawText(EDGE_LIST_COLS[i].head(), x + 6 * dpr, headerH / 2, 10 * dpr, hexToRgbaFloat('#cbd5e1', 1), 'left');
    x += cols[i];
  }
  const cursor = edgeListCanvas.__cursor;
  const cursorRow = cursor ? cursor.row : null;
  for(let i = 0; i < rendered.length; i++){
    const e = rendered[i];
    const y = headerH + i * rowH;
    const sel = selectedEdges.has(e.id);
    const isCursor = cursorRow === i;
    const zebra = i % 2 === 0 ? hexToRgbaFloat('#0f172a', 1) : hexToRgbaFloat('#1e293b', 1);
    immediate.fillRect(0, y, W, rowH, isCursor ? hexToRgbaFloat('#22d3ee', 0.35) : sel ? hexToRgbaFloat('#22d3ee', 0.18) : zebra);
    immediate.fillRect(0, y, 1, rowH, hexToRgbaFloat('#334155', 1));
    immediate.fillRect(0, y, W, 1, hexToRgbaFloat('#334155', 1));
    const a = nodeById(e.from), b = nodeById(e.to);
    const vals = [String(i + 1), e.id, a ? (a.label || a.id) : e.from, b ? (b.label || b.id) : e.to, String(e.weight ?? ''), String(e.label ?? ''), edgeDirection(e)];
    let cx = 0;
    for(let j = 0; j < vals.length; j++){
      if(vals[j] != null && String(vals[j]) !== ''){
        const va = sel || isCursor ? '#22d3ee' : '#e2e8f0';
        immediate.drawText(truncateText(String(vals[j]), cols[j], 11 * dpr), cx + 6 * dpr, y + rowH / 2, 11 * dpr, hexToRgbaFloat(va, 1), 'left');
      }
      cx += cols[j];
    }
  }
  ensureGlyphAtlas(edgeListCanvasGl);
  edgeListImmediate.endFrame(W, H);
  buildEdgeListSemanticTable(rendered);
}

function truncateText(text, widthPx, px) {
  const maxChars = Math.max(2, Math.floor(widthPx / (px * 0.55)));
  return text.length > maxChars ? text.slice(0, maxChars - 1) + '…' : text;
}

function buildEdgeListSemanticTable(edges) {
  const table = document.getElementById('edgeListWebSemantic');
  if(!table) return;
  let html = '<thead><tr><th scope="col">#</th><th scope="col">' + esc(I18N.t('col_id')) + '</th><th scope="col">' + esc(I18N.t('col_from')) + '</th><th scope="col">' + esc(I18N.t('col_to')) + '</th><th scope="col">' + esc(I18N.t('weight')) + '</th><th scope="col">' + esc(I18N.t('label')) + '</th><th scope="col">' + esc(I18N.t('col_dir')) + '</th></tr></thead><tbody>';
  for(let i = 0; i < edges.length; i++){
    const e = edges[i];
    const a = nodeById(e.from), b = nodeById(e.to);
    html += '<tr><td>' + (i + 1) + '</td><td>' + esc(e.id) + '</td><td>' + esc(a ? (a.label || a.id) : e.from) + '</td><td>' + esc(b ? (b.label || b.id) : e.to) + '</td><td>' + esc(String(e.weight ?? '')) + '</td><td>' + esc(String(e.label ?? '')) + '</td><td>' + esc(edgeDirection(e)) + '</td></tr>';
  }
  html += '</tbody>';
  table.innerHTML = html;
}

let edgeListWebEditCell = null;
function ensureEdgeListWebEditor() {
  const host = document.getElementById('edgeListHost');
  if(!host) return null;
  let editor = document.getElementById('edgeListWebEditor') as any;
  if(!editor){
    editor = document.createElement('input');
    editor.type = 'text';
    editor.id = 'edgeListWebEditor';
    editor.className = 'matrix-web-editor';
    editor.style.position = 'absolute';
    editor.style.zIndex = '5';
    editor.style.display = 'none';
    editor.style.background = 'var(--panel, #0b1220)';
    editor.style.border = '1px solid var(--accent, #22d3ee)';
    editor.style.color = 'var(--text, #e2e8f0)';
    editor.style.borderRadius = '4px';
    editor.style.padding = '2px 6px';
    editor.style.fontSize = '12px';
    editor.style.outline = 'none';
    host.appendChild(editor);
    wireEdgeListWebEditor(editor);
  }
  return editor;
}
function closeEdgeListWebEditor() {
  const editor = document.getElementById('edgeListWebEditor') as any;
  if(editor) editor.style.display = 'none';
  edgeListWebEditCell = null;
}
function wireEdgeListWebEditor(editor) {
  if(editor._wired) return;
  editor._wired = true;
  editor.addEventListener('blur', () => {
    const edit = edgeListWebEditCell;
    if(edit) commitEdgeListEdit(edit, editor.value);
    closeEdgeListWebEditor();
    renderMatrixAndList();
  });
  editor.addEventListener('keydown', (ev) => {
    if(ev.key === 'Enter'){ ev.preventDefault(); editor.blur(); }
    else if(ev.key === 'Escape'){ ev.preventDefault(); edgeListWebEditCell = null; closeEdgeListWebEditor(); }
  });
}
function commitEdgeListEdit(edit, raw) {
  const e = edgeById(edit.id);
  if(!e) return;
  if(edit.field === 'id'){ const id = String(raw || '').trim().slice(0, 120); if(id && !state.nodes.some(n => n.id === id) && !state.edges.some(x => x.id === id && x.id !== e.id)) e.id = id; }
  else if(edit.field === 'weight'){ e.weight = String(raw || '').slice(0, 50); }
  else if(edit.field === 'label'){ e.label = String(raw || '').slice(0, 200); }
  else if(edit.field === 'from'){ const id = String(raw || '').trim(); if(id) e.from = id; }
  else if(edit.field === 'to'){ const id = String(raw || '').trim(); if(id) e.to = id; }
  saveSoon();
}
function onEdgeListPointerDown(ev) {
  if(ev.button !== 0) return;
  const canvas = edgeListCanvas; if(!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const filtered = edgeListVisibleEdges();
  const rendered = filtered.slice(0, edgeListRenderLimit || configuredEdgeListPageSize());
  const headerHcss = 28, rowHcss = EDGE_LIST_ROW_H;
  const xCss = ev.clientX - rect.left, yCss = ev.clientY - rect.top;
  if(yCss < headerHcss) return;
  const row = Math.floor((yCss - headerHcss) / rowHcss);
  if(row < 0 || row >= rendered.length) return;
  const e = rendered[row]; if(!e) return;
  let x = 0, field = null, colIdx = -1;
  for(let j = 0; j < EDGE_LIST_COLS.length; j++){
    if(xCss >= x && xCss < x + EDGE_LIST_COLS[j].w){ field = EDGE_LIST_COLS[j].name; colIdx = j; break; }
    x += EDGE_LIST_COLS[j].w;
  }
  if(!field) return;
  ev.preventDefault();
  canvas.__cursor = { row, col: colIdx };
  if(field === 'num' || field === 'dir'){
    setSelection([], [e.id], { type: 'edge', id: e.id }, false);
    renderMatrixAndList();
    return;
  }
  const editor = ensureEdgeListWebEditor();
  if(editor){
    const val = field === 'id' ? e.id : field === 'weight' ? (e.weight ?? '') : field === 'label' ? (e.label ?? '') : field === 'from' ? (e.from) : (e.to);
    edgeListWebEditCell = { id: e.id, field, row };
    editor.value = String(val == null ? '' : val);
    editor.style.left = (x + 4) + 'px';
    editor.style.top = (headerHcss + row * rowHcss + 4) + 'px';
    editor.style.width = (EDGE_LIST_COLS[colIdx].w - 8) + 'px';
    editor.style.height = (rowHcss - 8) + 'px';
    editor.style.display = 'block';
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
  }
  setSelection([], [e.id], { type: 'edge', id: e.id }, false);
}
function onEdgeListKeyDown(ev) {
  const canvas = edgeListCanvas; if(!canvas) return;
  const filtered = edgeListVisibleEdges();
  const rendered = filtered.slice(0, edgeListRenderLimit || configuredEdgeListPageSize());
  if(!rendered.length) return;
  const editor = document.getElementById('edgeListWebEditor') as any;
  const editOpen = editor && editor.style.display !== 'none';
  if(editOpen) return;
  const st = canvas.__cursor || { row: 0, col: 0 };
  if(ev.key === 'ArrowDown') st.row = Math.min(rendered.length - 1, st.row + 1);
  else if(ev.key === 'ArrowUp') st.row = Math.max(0, st.row - 1);
  else if(ev.key === 'Enter' || ev.key === ' '){
    ev.preventDefault();
    const e = rendered[st.row];
    if(e) setSelection([], [e.id], { type: 'edge', id: e.id }, false);
    renderMatrixAndList();
    return;
  } else return;
  ev.preventDefault();
  canvas.__cursor = st;
  const e = rendered[st.row];
  if(e) setSelection([], [e.id], { type: 'edge', id: e.id }, false);
  renderMatrixAndList();
}
// =========================================================================
// 7. Graph canvas interaction (WebGL)
// =========================================================================
// Repaint hook: called by the hot paths. No-op when the WebGL backend is not
// active for the graph canvas.
function webglRepaint() {
  if(!graphCanvasWebGLActive()) return;
  renderGraphCanvasWebGL();
}

function webglNodeHitAt(p) {
  // AABB hit test (approximation of the SVG shape hit); topmost wins.
  for(let i = state.nodes.length - 1; i >= 0; i--) {
    const n = state.nodes[i];
    if(!isRenderablePoint(n.x, n.y)) continue;
    const v = nodeVisual(n);
    const hw = (v.width || 50) / 2 * 1.25, hh = (v.height || 50) / 2 * 1.25; // slightly generous
    if(p.x >= n.x - hw && p.x <= n.x + hw && p.y >= n.y - hh && p.y <= n.y + hh) return n.id;
  }
  return null;
}
function webglNodeCentreHitAt(p) {
  // center-hit mode (only at the exact centre of a node)
  for(let i = state.nodes.length - 1; i >= 0; i--) {
    const n = state.nodes[i];
    if(!isRenderablePoint(n.x, n.y)) continue;
    const v = nodeVisual(n);
    const r = Math.max(2, (Math.max(v.width || 50, v.height || 50) / 3));
    if(Math.hypot(p.x - n.x, p.y - n.y) <= r) return n.id;
  }
  return null;
}
function webglEdgeHitAt(p) {
  for(let i = state.edges.length - 1; i >= 0; i--) {
    const e = state.edges[i];
    const a = nodeById(e.from), b = nodeById(e.to);
    if(!a || !b) continue;
    const d = distToSegment(p, a, b);
    const v = edgeVisual(e);
    const hw = Math.max(4, (v.strokeSize || 2.4) / 2 + 4);
    if(d <= hw) return e.id;
  }
  return null;
}

// Gizmo handle hit test in screen-space (returns the handle kind).
function webglGizmoHitTest(p, cam, pitch, ox, oy) {
  if(state.mode !== 'select' || !gizmoEnabled || selectDraft || edgeDraft) return null;
  const nodes = gizmoTargetNodes();
  if(!nodes || !nodes.length) return null;
  const bounds = gizmoNodeBounds(nodes);
  if(!bounds) return null;
  const [rx, ry] = worldToCanvasPixel(bounds.minX, bounds.minY, cam, pitch, ox, oy);
  const rw = bounds.w * pitch, rh = bounds.h * pitch;
  // screen-px positions of corners
  const corners = [
    ['rect-nw', rx, ry], ['rect-ne', rx + rw, ry],
    ['rect-se', rx + rw, ry + rh], ['rect-sw', rx, ry + rh],
  ];
  const hw = 8 * 1.2; // hit radius (screen px)
  for(const [kind, hx, hy] of corners) {
    if(Math.abs(p[0] - hx) <= hw && Math.abs(p[1] - hy) <= hw) return kind;
  }
  // edges
  const edges = [
    ['rect-n', rx + rw / 2, ry], ['rect-s', rx + rw / 2, ry + rh],
    ['rect-w', rx, ry + rh / 2], ['rect-e', rx + rw, ry + rh / 2],
  ];
  for(const [kind, hx, hy] of edges) {
    if(Math.abs(p[0] - hx) <= hw && Math.abs(p[1] - hy) <= hw) return kind;
  }
  // centre (move/scale)
  const mx = rx + rw / 2, my = ry + rh / 2;
  if(Math.hypot(p[0] - mx, p[1] - my) <= 12) {
    if(gizmoTool === 'rotate') return 'rotate';
    return 'scale-uniform';
  }
  // rotate knob (top centre, above box)
  const ry2 = ry - 24;
  if(Math.hypot(p[0] - (rx + rw / 2), p[1] - ry2) <= 12) return 'rotate';
  // pivot (centre of box, rotate/rect use a pivot marker)
  return null;
}

// ----- wiring ----
function wireWebGLGraphCanvas() {
  if(!graphCanvas) ensureGraphCanvas();
  if(!graphCanvas) return;
  // Events are wired on the WRAP, not the canvas: the pointer capture lives
  // there (a capture on the canvas does not reliably route moves past it in
  // headless Chromium — the moves hit the wrap). The canvas keeps focus
  // itself. onBackend toggle re-wires idempotently.
  const wrap = $('#canvasWrap');
  if(!wrap) return;
  wrap.onpointerdown = onWebGLPointerDown;
  wrap.onpointermove = onWebGLPointerMove;
  wrap.onpointerup = onWebGLPointerUp;
  wrap.onpointercancel = onWebGLPointerUp;
  wrap.onwheel = onWebGLWheel;
  wrap.ondblclick = onWebGLDblClick;
  wrap.onkeydown = onWebGLKeyDown;
}

// pointer event state for the WebGL graph canvas (mirrors canvas gestures)
function canvasWorldFromEvent(ev) {
  const canvas = graphCanvas;
  const rect = canvas.getBoundingClientRect();
  const cam = currentCamera();
  const pitch = Math.min(rect.width / cam.w, rect.height / cam.h);
  const offsetX = (rect.width - cam.w * pitch) / 2;
  const offsetY = (rect.height - cam.h * pitch) / 2;
  return {
    x: (ev.clientX - rect.left - offsetX) / pitch + cam.x,
    y: (ev.clientY - rect.top - offsetY) / pitch + cam.y,
  };
}

function onWebGLPointerDown(ev) {
  if(!graphCanvasWebGLActive()) return;
  if(isCanvasOverlayControl(ev.target)) return; // HUD owns its clicks
  const canvas = graphCanvas;
  canvas.focus();
  try { $('#canvasWrap')?.setPointerCapture(ev.pointerId); } catch {}
  registerPointer(ev); // adopts zoom preview + captures viewport rect
  const p = canvasWorldFromEvent(ev);
  const world = pointFromEvent(ev); // the DOM-math world point (shared with gizmo code)
  if(ev.button === 1 || ev.button === 2 || spaceDown || state.mode === 'move'){
    pendingEdgeFrom = null;
    startPan(ev);
    return;
  }
  if(ev.button !== 0) return;
  if(maybeStartPinch()) return;
  if(state.mode === 'node'){
    pendingEdgeFrom = null;
    if(ev.pointerType === 'touch'){
      const wpt = { x: p.x, y: p.y, id: 'tap' };
      pendingNodeTap = { mode: 'node', pointerId: ev.pointerId, startClientX: ev.clientX, startClientY: ev.clientY, x: wpt.x, y: wpt.y, moved: false };
    } else {
      addNode(world.x, world.y);
    }
    return;
  }
  if(state.mode === 'edge'){
    const hitNodeId = webglNodeHitAt(world);
    const fromTap = pendingEdgeFrom;
    if(fromTap && hitNodeId && hitNodeId !== fromTap){
      pendingEdgeFrom = null; addEdge(fromTap, hitNodeId); return;
    }
    if(fromTap){
      // second click: tap empty canvas → connected-node path (two-tap edge)
      pendingEdgeFrom = null;
      pendingNodeTap = { mode: 'edge', from: fromTap, pointerId: ev.pointerId, startClientX: ev.clientX, startClientY: ev.clientY, x: world.x, y: world.y, moved: false };
      return;
    }
    if(hitNodeId){
      setSelection([hitNodeId], [], { type: 'node', id: hitNodeId }, false, true);
      edgeDraft = { pointerId: ev.pointerId, from: hitNodeId, x: world.x, y: world.y, startClientX: ev.clientX, startClientY: ev.clientY, moved: false };
      gestureActive = true;
      setStatusOnly();
      return;
    }
    pendingNodeTap = { mode: 'edge', pointerId: ev.pointerId, startClientX: ev.clientX, startClientY: ev.clientY, x: world.x, y: world.y, moved: false };
    return;
  }
  if(state.mode === 'select'){
    // gizmo first (handles are on top)
    const cam = currentCamera();
    const rect = graphCanvasViewportRect();
    const pitch = Math.min(rect.width / cam.w, rect.height / cam.h) * (graphCanvasDpr || 1);
    const offsetX = (rect.width - cam.w * Math.min(rect.width / cam.w, rect.height / cam.h)) / 2 * (graphCanvasDpr || 1);
    const offsetY = (rect.height - cam.h * Math.min(rect.width / cam.w, rect.height / cam.h)) / 2 * (graphCanvasDpr || 1);
    const rect0 = canvas.getBoundingClientRect();
    const px = (ev.clientX - rect0.left) * (graphCanvasDpr || 1);
    const py = (ev.clientY - rect0.top) * (graphCanvasDpr || 1);
    const handle = webglGizmoHitTest([px, py], cam, pitch, offsetX, offsetY);
    if(handle){
      const nodes = gizmoTargetNodes();
      if(!nodes.length) return;
      const st = new Map(nodes.map(n => [n.id, { x: n.x, y: n.y }]));
      const pivot = gizmoPivot ? { ...gizmoPivot } : { x: gizmoNodeBounds(nodes).cx, y: gizmoNodeBounds(nodes).cy };
      const affectedEdges = state.edges.filter(e => nodes.some(n => n.id === e.from) || nodes.some(n => n.id === e.to));
      gizmoDrag = {
        pointerId: ev.pointerId, handle, tool: gizmoTool,
        nodes, starts: st, nodeIdSet: new Set(nodes.map(n => n.id)),
        pivot, bounds: gizmoNodeBounds(nodes), startPointer: world, pointer: world,
        unit: gizmoWorldPerPixel(),
        startAngle: Math.atan2(world.y - pivot.y, world.x - pivot.x),
        startDist: Math.hypot(world.x - pivot.x, world.y - pivot.y),
        pivotWas: gizmoPivot ? { ...gizmoPivot } : null,
        moved: false, readout: '', affectedEdges,
        liveEdges: affectedEdges.length <= DRAG_LIVE_EDGE_LIMIT, vc: null,
        historyLabel: 'gizmo ' + gizmoTool,
      };
      gestureActive = true;
      canvas.focus();
      $('#canvasWrap').classList.add('fast-interaction');
      setStatusOnly();
      webglRepaint();
      return;
    }
    // node hit (centre-hit mode degrades to background)
    const hitId = state.settings.hitTestMode === 'center' ? webglNodeCentreHitAt(world) : webglNodeHitAt(world);
    if(hitId){
      const combine = effectiveSelectCombine(ev);
      // subtract mode: remove from selection
      const node = nodeById(hitId);
      if(combine === 'subtract'){
        setSelection([hitId], [], null, 'subtract');
        return;
      }
      const wasSelected = isNodeSelected(hitId);
      if(!wasSelected){
        setSelection([hitId], [], { type: 'node', id: hitId }, combine, true);
      } else {
        if(!state.selected || state.selected.id !== hitId){
          state.selected = { type: 'node', id: hitId };
          syncSelectionDom();
          scheduleSidebarRender();
        }
      }
      const selectedIds = selectedNodeIds();
      let dragNodes = [...selectedIds].map(nodeById).filter(Boolean);
      if(!dragNodes.length) dragNodes = [node];
      const dragStarts = new Map(dragNodes.map(n => [n.id, { x: n.x, y: n.y }]));
      const dragIdSet = new Set(dragNodes.map(n => n.id));
      const affectedEdges = state.edges.filter(e => dragIdSet.has(e.from) || dragIdSet.has(e.to));
      drag = { nodeId: hitId, node: node, nodes: dragNodes, starts: dragStarts, ignoreIds: dragIdSet, startX: node.x, startY: node.y, offsetX: world.x - node.x, offsetY: world.y - node.y, moved: false, affectedEdges, liveEdges: affectedEdges.length <= DRAG_LIVE_EDGE_LIMIT, fastFrame: false, fastNodeId: null, vc: null };
      gestureActive = true;
      return;
    }
    // empty: marquee / single sweep
    if(selectionToolNeedsDrag()){
      pendingEdgeFrom = null;
      selectDraft = { tool: state.selectTool, pointerId: ev.pointerId, start: world, end: world, points: [world], combine: effectiveSelectCombine(ev), moved: false };
      gestureActive = true;
      try { $('#canvasWrap')?.setPointerCapture(ev.pointerId); } catch {}
      $('#canvasWrap').classList.add('fast-interaction');
      setStatusOnly();
      return;
    }
    // single (click) sweep: defer deselect; release decides
    singleSweep = { pointerId: ev.pointerId, startClientX: ev.clientX, startClientY: ev.clientY, moved: false };
    gestureActive = true;
    try { $('#canvasWrap')?.setPointerCapture(ev.pointerId); } catch {}
    return;
  }
}

function onWebGLPointerMove(ev) {
  updatePointer(ev);
  if(pinch){ updatePinch(); return; }
  if(pan){
    const rect = canvasViewportRect(pan.rect);
    const start = pan.startViewBox;
    const scale = Math.min(rect.width / start.w, rect.height / start.h);
    const dx = (ev.clientX - pan.startClientX) / scale;
    const dy = (ev.clientY - pan.startClientY) / scale;
    pan.previewViewBox = boundedCamera({ ...start, x: start.x - dx, y: start.y - dy });
    if(!pan.frame){
      pan.frame = true;
      requestAnimationFrame(() => {
        if(pan){ pan.frame = false; applyPreviewCamera(pan.previewViewBox, pan.rect); }
      });
    }
    return;
  }
  const p = pointFromEvent(ev);
  if(selectDraft){
    sampleSelectionDraftPoint(p);
    webglRepaint();
    return;
  }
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
    webglRepaint();
    return;
  }
  if(gizmoDrag && ev.pointerId === gizmoDrag.pointerId){ updateGizmoDrag(p, ev); return; }
  if(drag){
    const node = drag.node; if(!node) return;
    let x = p.x - drag.offsetX, y = p.y - drag.offsetY;
    ({ x, y } = snapPointToEnabled(x, y, drag.ignoreIds || node.id));
    const dx = x - drag.startX, dy = y - drag.startY;
    if(Math.abs(dx) > .5 || Math.abs(dy) > .5) drag.moved = true;
    for(const dn of (drag.nodes || [node])){
      const st = drag.starts?.get(dn.id) || { x: dn.x, y: dn.y };
      dn.x = st.x + dx; dn.y = st.y + dy;
    }
    scheduleFastNodeMove(node.id);
    webglRepaint();
    return;
  }
}

function onWebGLPointerUp(ev, cancel = false) {
  // cancelled release: just drop the gesture, no selection/history
  if(pinch){
    unregisterPointer(ev);
    if(touchPointers().length < 2) endPinch();
    return;
  }
  if(selectDraft && ev.pointerId === selectDraft.pointerId){
    finishSelectionDraft(cancel);
    unregisterPointer(ev);
    webglRepaint();
    return;
  }
  if(singleSweep && ev.pointerId === singleSweep.pointerId){
    singleSweep = null;
    gestureActive = false;
    try { $('#canvasWrap')?.releasePointerCapture(ev.pointerId); } catch {}
    if(!cancel){
      const world = pointFromEvent(ev);
      const hitNodeId = state.settings.hitTestMode === 'center' ? webglNodeCentreHitAt(world) : webglNodeHitAt(world);
      if(hitNodeId){
        const combine = effectiveSelectCombine(ev);
        setSelection([hitNodeId], [], { type: 'node', id: hitNodeId }, combine);
      } else {
        const hitEdgeId = webglEdgeHitAt(world);
        if(hitEdgeId){
          const combine = effectiveSelectCombine(ev);
          setSelection([], [hitEdgeId], { type: 'edge', id: hitEdgeId }, combine);
        } else {
          deselect();
        }
      }
    }
    unregisterPointer(ev); webglRepaint();
    return;
  }
  if(pendingNodeTap && ev.pointerId === pendingNodeTap.pointerId){
    const tap = pendingNodeTap;
    pendingNodeTap = null;
    gestureActive = false;
    if(!cancel && !tap.moved && tap.mode === state.mode){
      if(tap.mode === 'node') addNode(tap.x, tap.y);
      else if(tap.mode === 'edge' && !webglNodeHitAt(pointFromEvent(ev))){
        const p = pointFromEvent(ev);
        addConnectedNode(tap.from, p.x, p.y);
      }
    }
    unregisterPointer(ev);
    return;
  }
  if(edgeDraft && ev.pointerId === edgeDraft.pointerId){
    const world = pointFromEvent(ev);
    const hitNodeId = webglNodeHitAt(world);
    const to = hitNodeId;
    const from = edgeDraft.from;
    const wasTap = !edgeDraft.moved && Math.hypot(ev.clientX - edgeDraft.startClientX, ev.clientY - edgeDraft.startClientY) <= 8;
    edgeDraft = null;
    if(!cancel && state.mode === 'edge' && to && (!wasTap || to !== from)) addEdge(from, to);
    else if(!cancel && state.mode === 'edge' && !wasTap && !to){
      const p = pointFromEvent(ev);
      addConnectedNode(from, p.x, p.y);
    } else if(!cancel && state.mode === 'edge' && wasTap && to === from && ev.pointerType === 'touch'){
      pendingEdgeFrom = from;
      state.selected = { type: 'node', id: from };
      setStatusOnly();
      toast(I18N.t('source_tap_target'));
      queueRender(false);
    } else queueRender(false);
    unregisterPointer(ev);
    return;
  }
  if(gizmoDrag && ev.pointerId === gizmoDrag.pointerId){
    endGizmoDrag(!cancel);
    unregisterPointer(ev);
    webglRepaint();
    return;
  }
  if(drag){
    if(drag.fastNodeId) moveDragFast();
    const moved = drag.moved, edgesWereLive = drag.liveEdges !== false, frozenEdges = drag.affectedEdges;
    drag = null;
    $('#canvasWrap').classList.remove('fast-interaction');
    if(moved && !edgesWereLive) scheduleFrozenEdgeRefresh(frozenEdges);
    if(moved) pushHistorySoon('move node');
    gestureActive = false;
    unregisterPointer(ev);
    webglRepaint();
    return;
  }
  if(pan){
    const completedPan = pan;
    state.viewBox = { ...completedPan.previewViewBox };
    pan = null;
    applyCamera();
    $('#canvasWrap').classList.remove('panning'); $('#canvasWrap').classList.remove('fast-interaction'); saveSoon(); setStatusOnly();
    gestureActive = false;
    unregisterPointer(ev);
    return;
  }
  gestureActive = false;
  unregisterPointer(ev);
}

function onWebGLWheel(ev) {
  if(!graphCanvasWebGLActive()) return;
  if(isCanvasOverlayControl(ev.target)) return; // HUD owns its wheel
  ev.preventDefault();
  zoomAt(ev.deltaY < 0 ? 0.88 : 1.14, ev.clientX, ev.clientY);
}
function onWebGLDblClick(ev) {
  if(!graphCanvasWebGLActive()) return;
  // hit-test via world point
  const world = pointFromEvent(ev);
  const hitNodeId = webglNodeHitAt(world);
  if(hitNodeId){ editNodeQuick(hitNodeId); return; }
  const hitEdgeId = webglEdgeHitAt(world);
  if(hitEdgeId){ editEdgeQuick(hitEdgeId); return; }
}
function onWebGLKeyDown(_ev) {
  if(!graphCanvasWebGLActive()) return;
  // Global handlers (delete/undo/mode keys) fire via the window listener.
  // The canvas is focusable; keep it referenced.
}

function startWebGLInteractionsIfNeeded() {
  if(!webglGraphActiveOr()) return;
  wireWebGLGraphCanvas();
}

function webglGraphActiveOr() {
  return webglSelected() && webglSupported() && !webglUnavailable && !webglContextLost;
}

// =========================================================================
// 8. Backend toggle — start / stop the WebGL backend
// =========================================================================
let webglWired = false;
function startWebGLBackend() {
  if(state.settings.renderBackend !== 'webgl'){
    // Leaving WebGL: restore the DOM backend untouched. The matrix/edge-list
    // hosts rebuild through the normal debounced queueRender() path — a
    // synchronous rebuild here would race the undo-session logic that depends
    // on the debounce window.
    webglUnavailable = false;
    webglContextLost = false;
    webglWired = false; // rebind on next enter (cheap)
    syncCanvasWrapDom();
    applyCamera();
    return;
  }
  // Entering WebGL — one-time probing/creation.
  if(!webglSelected()) return;
  if(!webglSupported()){ fallbackToDom('unsupported'); return; }
  try { ensureGraphCanvas(); } catch (err) { fallbackToDom('init: ' + (err && (err.message || err))); return; }
  if(!graphCanvasWebGLActive()){ fallbackToDom('init'); return; }
  if(!webglWired){ wireWebGLGraphCanvas(); webglWired = true; }
  syncCanvasWrapDom();
  ensureMatrixHost();
  ensureEdgeListHost();
  renderMatrixWebGL();
  renderEdgeListWebGL();
  renderGraphCanvasWebGL(true);
}

if(typeof window !== 'undefined' && typeof window.addEventListener === 'function'){
  window.addEventListener('resize', () => {
    if(graphCanvasWebGLActive()){ sizeGraphCanvas(); renderGraphCanvasWebGL(); }
    if(matrixWebGLActive()){ sizeMatrixCanvas(); renderMatrixWebGL(); }
    if(edgeListWebGLActive()){ sizeEdgeListCanvas(); renderEdgeListWebGL(); }
  }, { passive: true });
}

function teardownWebGLGraphCanvas() {
  // Keep the canvas node around (cheap) but hide it; the SVG is restored.
  if(graphCanvas) graphCanvas.style.display = 'none';
  if(gridLayer) gridLayer.style.display = '';
  if(svg){ svg.style.display = ''; svg.style.pointerEvents = ''; svg.setAttribute('tabindex', '0'); }
}
