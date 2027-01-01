  // === Optional WebGL/Canvas rendering backend =========================
  // The SVG/DOM renderer remains the default and the fallback. This module
  // provides an opt-in WebGL renderer for the graph canvas and canvas renderers
  // for the adjacency matrix and edge list. It never takes over unless the
  // user selects it AND initialization succeeds.

  type RenderBackendName = 'svg' | 'webgl';

  function requestedRenderBackend(): RenderBackendName {
    return state?.settings?.renderBackend === 'webgl' ? 'webgl' : 'svg';
  }

  function webglSupported(): boolean {
    try {
      const c = document.createElement('canvas');
      return Boolean(c && (c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch {
      return false;
    }
  }

  function getGraphGlCanvas(): HTMLCanvasElement | null {
    return document.getElementById('graphGlCanvas') as HTMLCanvasElement | null;
  }
  function getGraphA11yLayer(): HTMLElement | null {
    return document.getElementById('graphA11yLayer');
  }

  function setRenderBackendStatus(text: string, tone: 'muted' | 'warn' | 'ok' = 'muted'): void {
    const el = document.getElementById('renderBackendStatus');
    if (!el) return;
    el.textContent = text;
    (el as HTMLElement).style.color = tone === 'warn' ? '#fbbf24' : tone === 'ok' ? '#86efac' : '';
  }

  function graphViewportSize(): { width: number; height: number } {
    const rect = canvasViewportRect();
    const width = Math.max(1, Math.floor((rect && rect.width) || svg?.clientWidth || 1));
    const height = Math.max(1, Math.floor((rect && rect.height) || svg?.clientHeight || 1));
    return { width, height };
  }

  function graphCanvasDpr(): number {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
    return clamp(Number.isFinite(dpr) ? dpr : 1, 1, 4);
  }

  // --- Shared camera mapping (matches SVG camera + reference viewBox) ---
  type GraphCameraMapping = {
    refX: number; refY: number; refW: number; refH: number;
    vpW: number; vpH: number; dpr: number;
    // maps rawRenderX/rawRenderY (world-origin local space) to CSS pixels in the canvas element
    scale: number; tx: number; ty: number;
    // maps CSS pixel to clip space for WebGL
    clipScaleX: number; clipScaleY: number; clipTx: number; clipTy: number;
  };

  function graphCameraMapping(camera: any = currentCamera()): GraphCameraMapping {
    const viewport = graphViewportSize();
    const dpr = graphCanvasDpr();
    const cam = renderCamera(camera);
    const M = cameraDeltaMatrix(cam, REFERENCE_VIEWBOX, viewport);
    // SVG viewBox meet mapping
    const basePixels = Math.min(viewport.width / REFERENCE_VIEWBOX.w, viewport.height / REFERENCE_VIEWBOX.h);
    const offX = (viewport.width - REFERENCE_VIEWBOX.w * basePixels) / 2;
    const offY = (viewport.height - REFERENCE_VIEWBOX.h * basePixels) / 2;
    // Combined affine from local (rawRenderX/Y) to CSS pixels:
    // ref = M.scale * local + M.t
    // px = offX + (ref.x - REFERENCE_VIEWBOX.x) * basePixels
    const scale = M.scale * basePixels;
    const tx = offX + (M.tx - REFERENCE_VIEWBOX.x) * basePixels;
    const ty = offY + (M.ty - REFERENCE_VIEWBOX.y) * basePixels;
    // Clip space: x in [-1,1], y in [1,-1]
    const clipScaleX = 2 / viewport.width;
    const clipScaleY = -2 / viewport.height;
    const clipTx = -1;
    const clipTy = 1;
    return {
      refX: REFERENCE_VIEWBOX.x, refY: REFERENCE_VIEWBOX.y, refW: REFERENCE_VIEWBOX.w, refH: REFERENCE_VIEWBOX.h,
      vpW: viewport.width, vpH: viewport.height, dpr,
      scale, tx, ty,
      clipScaleX, clipScaleY, clipTx, clipTy
    };
  }

  function mapLocalToCss(_m: GraphCameraMapping, x: number, y: number): { x: number; y: number } {
    // Render-space coords (GL uniform handles camera transform).
    return { x, y };
  }
  function mapWorldToCss(_m: GraphCameraMapping, x: number, y: number): { x: number; y: number } {
    // Render-space coords (GL uniform handles camera transform).
    return { x: rawRenderX(x), y: rawRenderY(y) };
  }

  // --- Minimal WebGL 2D renderer for graph canvas ---
  type GlProg = { prog: WebGLProgram; aPos: number; aColorUv: number; aUv: number; solidOnly: boolean; uClip: WebGLUniformLocation | null; uUseTex: WebGLUniformLocation | null; uTex: WebGLUniformLocation | null; uPalette: WebGLUniformLocation | null; uPaletteSize: WebGLUniformLocation | null; uPointSize: WebGLUniformLocation | null; };
  type GlTextBatchProg = { prog: WebGLProgram; aPos: number; aUv: number; aTextureIndex: number; uClip: WebGLUniformLocation | null; uTextures: Array<WebGLUniformLocation | null>; };

  function glCreateShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
    const sh = gl.createShader(type);
    if (!sh) throw new Error('shader');
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const msg = gl.getShaderInfoLog(sh) || 'shader compile failed';
      gl.deleteShader(sh);
      throw new Error(msg);
    }
    return sh;
  }
  function glCreateProgram(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram {
    const p = gl.createProgram();
    if (!p) throw new Error('program');
    const v = glCreateShader(gl, gl.VERTEX_SHADER, vs);
    const f = glCreateShader(gl, gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
    gl.deleteShader(v); gl.deleteShader(f);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const msg = gl.getProgramInfoLog(p) || 'program link failed';
      gl.deleteProgram(p);
      throw new Error(msg);
    }
    return p;
  }

  interface GlGridLineProg {
    prog: WebGLProgram;
    uClip: WebGLUniformLocation | null;
    uVisBounds: WebGLUniformLocation | null;
    uGridStep: WebGLUniformLocation | null;
    uGridPhase: WebGLUniformLocation | null;
    uMajorEvery: WebGLUniformLocation | null;
    uVertLineCount: WebGLUniformLocation | null;
    uMinorColor: WebGLUniformLocation | null;
    uMajorColor: WebGLUniformLocation | null;
  }
  interface GlGridFragProg {
    prog: WebGLProgram;
    uCellsPerClip: WebGLUniformLocation | null;
    uCellOffset: WebGLUniformLocation | null;
    uMajorEvery: WebGLUniformLocation | null;
    uMinorColor: WebGLUniformLocation | null;
    uMajorColor: WebGLUniformLocation | null;
  }

  // Close-zoom GPU grid: pure vertex shader using gl_VertexID, NO vertex buffer.
  // Every line position is computed entirely on the GPU from uVisBounds/uGridStep/uGridPhase.
  function makeGraphGlGridLineProgram(gl: WebGLRenderingContext): GlGridLineProg {
    const vs = `#version 300 es
precision highp float;
uniform vec4 uClip;
uniform vec4 uVisBounds;
uniform vec2 uGridStep;
uniform vec2 uGridPhase;
uniform vec2 uMajorEvery;
uniform int uVertLineCount;
uniform vec4 uMinorColor;
uniform vec4 uMajorColor;
out vec4 vColor;
void main() {
  int lineIdx = gl_VertexID >> 1;
  int endIdx = gl_VertexID & 1;
  vec2 pos;
  bool isMajor;
  if (lineIdx < uVertLineCount) {
    float firstK = floor((uVisBounds.x + uGridPhase.x) / uGridStep.x);
    float k = firstK + float(lineIdx);
    float x = k * uGridStep.x - uGridPhase.x;
    float y = (endIdx == 0) ? uVisBounds.y : uVisBounds.w;
    pos = vec2(x, y);
    float m = abs(mod(k, uMajorEvery.x));
    isMajor = (m < 0.5) || (uMajorEvery.x - m < 0.5);
  } else {
    float firstK = floor((uVisBounds.y + uGridPhase.y) / uGridStep.y);
    float k = firstK + float(lineIdx - uVertLineCount);
    float y = k * uGridStep.y - uGridPhase.y;
    float x = (endIdx == 0) ? uVisBounds.x : uVisBounds.z;
    pos = vec2(x, y);
    float m = abs(mod(k, uMajorEvery.y));
    isMajor = (m < 0.5) || (uMajorEvery.y - m < 0.5);
  }
  vec2 clip = vec2(pos.x * uClip.x + uClip.z, pos.y * uClip.y + uClip.w);
  gl_Position = vec4(clip, 0.0, 1.0);
  vec4 col = isMajor ? uMajorColor : uMinorColor;
  vColor = vec4(col.rgb * col.a, col.a);
}`;
    const fs = `#version 300 es
precision mediump float;
in vec4 vColor;
out vec4 fragColor;
void main() {
  fragColor = vColor;
}`;
    const prog = glCreateProgram(gl, vs, fs);
    return {
      prog,
      uClip: gl.getUniformLocation(prog, 'uClip'),
      uVisBounds: gl.getUniformLocation(prog, 'uVisBounds'),
      uGridStep: gl.getUniformLocation(prog, 'uGridStep'),
      uGridPhase: gl.getUniformLocation(prog, 'uGridPhase'),
      uMajorEvery: gl.getUniformLocation(prog, 'uMajorEvery'),
      uVertLineCount: gl.getUniformLocation(prog, 'uVertLineCount'),
      uMinorColor: gl.getUniformLocation(prog, 'uMinorColor'),
      uMajorColor: gl.getUniformLocation(prog, 'uMajorColor'),
    };
  }

  // Far-zoom (high unzoom) GPU grid: fullscreen triangle via gl_VertexID, NO vertex buffer.
  // Lines are computed entirely in the fragment shader using fwidth derivatives.
  // Uses pre-reduced float64 cell coordinates (uCellsPerClip, uCellOffset) so the GPU
  // never divides by tiny uClip.xy or subtracts large world coordinates -> ZERO drift.
  function makeGraphGlGridFragProgram(gl: WebGLRenderingContext): GlGridFragProg {
    const vs = `#version 300 es
precision highp float;
out vec2 vClip;
void main() {
  float x = float((gl_VertexID & 1) << 2) - 1.0;
  float y = float((gl_VertexID & 2) << 1) - 1.0;
  vClip = vec2(x, y);
  gl_Position = vec4(x, y, 0.0, 1.0);
}`;
    const fs = `#version 300 es
precision highp float;
in vec2 vClip;
uniform vec2 uCellsPerClip;
uniform vec2 uCellOffset;
uniform vec2 uMajorEvery;
uniform vec4 uMinorColor;
uniform vec4 uMajorColor;
out vec4 fragColor;
void main() {
  vec2 coord = vClip * uCellsPerClip + uCellOffset;
  vec2 deriv = max(fwidth(coord), vec2(1e-6));
  vec2 grid = abs(fract(coord - 0.5) - 0.5) / deriv;
  float minorLine = 1.0 - min(min(grid.x, grid.y), 1.0);
  vec2 mCoord = coord / uMajorEvery;
  vec2 mDeriv = max(fwidth(mCoord), vec2(1e-6));
  vec2 mGrid = abs(fract(mCoord - 0.5) - 0.5) / mDeriv;
  float majorLine = 1.0 - min(min(mGrid.x, mGrid.y), 1.0);
  vec4 minorCol = vec4(uMinorColor.rgb * uMinorColor.a, uMinorColor.a) * minorLine;
  vec4 majorCol = vec4(uMajorColor.rgb * uMajorColor.a, uMajorColor.a) * majorLine;
  fragColor = majorCol + minorCol * (1.0 - majorCol.a);
  if (fragColor.a <= 0.001) discard;
}`;
    const prog = glCreateProgram(gl, vs, fs);
    return {
      prog,
      uCellsPerClip: gl.getUniformLocation(prog, 'uCellsPerClip'),
      uCellOffset: gl.getUniformLocation(prog, 'uCellOffset'),
      uMajorEvery: gl.getUniformLocation(prog, 'uMajorEvery'),
      uMinorColor: gl.getUniformLocation(prog, 'uMinorColor'),
      uMajorColor: gl.getUniformLocation(prog, 'uMajorColor'),
    };
  }

  // Palette colors are addressed through a second UV pair. The palette is a
  // linear RGBA texture 256 texels wide; palette coordinates encode both row and column.
  function makeGraphGlProgram(gl: WebGLRenderingContext, solidOnly = false): GlProg {
    const vs = `
      attribute vec2 aPos;
      attribute vec2 aColorUv;
      attribute vec2 aUv;
      uniform vec4 uClip; // sx, sy, tx, ty
      uniform float uPointSize;
      varying vec2 vColorUv;
      varying vec2 vUv;
      void main(){
        vec2 c = vec2(aPos.x * uClip.x + uClip.z, aPos.y * uClip.y + uClip.w);
        gl_Position = vec4(c, 0.0, 1.0);
        gl_PointSize = max(1.0, uPointSize);
        vColorUv = aColorUv;
        vUv = aUv;
      }`;
    const fs = solidOnly ? `
      precision mediump float;
      varying vec2 vColorUv;
      uniform sampler2D uPalette;
      uniform float uPaletteInvHeight;
      vec4 paletteColor(vec2 colorUv) {
        float row = floor(colorUv.y * 256.0);
        return texture2D(uPalette, vec2(colorUv.x, (row + 0.5) * uPaletteInvHeight));
      }
      void main(){ vec4 c = paletteColor(vColorUv); gl_FragColor = vec4(c.rgb * c.a, c.a); }
    ` : `
      precision mediump float;
      varying vec2 vColorUv;
      varying vec2 vUv;
      uniform sampler2D uTex;
      uniform sampler2D uPalette;
      uniform float uPaletteInvHeight;
      vec4 paletteColor(vec2 colorUv) {
        float row = floor(colorUv.y * 256.0);
        return texture2D(uPalette, vec2(colorUv.x, (row + 0.5) * uPaletteInvHeight));
      }
      void main(){
        vec4 c = paletteColor(vColorUv);
        vec4 t = texture2D(uTex, vUv);
        // Canvas textures are uploaded as premultiplied alpha; output premultiplied.
        gl_FragColor = vec4(t.rgb * c.rgb, t.a * c.a);
      }`;
    const prog = glCreateProgram(gl, vs, fs);
    return {
      prog,
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aColorUv: gl.getAttribLocation(prog, 'aColorUv'),
      aUv: gl.getAttribLocation(prog, 'aUv'),
      solidOnly,
      uClip: gl.getUniformLocation(prog, 'uClip'),
      uUseTex: gl.getUniformLocation(prog, 'uUseTex'),
      uTex: gl.getUniformLocation(prog, 'uTex'),
      uPalette: gl.getUniformLocation(prog, 'uPalette'),
      uPaletteSize: gl.getUniformLocation(prog, 'uPaletteInvHeight'),
      uPointSize: gl.getUniformLocation(prog, 'uPointSize'),
    };
  }

  function makeGraphGlTextBatchProgram(gl: WebGLRenderingContext): GlTextBatchProg {
    const vs = `
      attribute vec2 aPos;
      attribute vec2 aUv;
      attribute float aTextureIndex;
      uniform vec4 uClip;
      varying vec2 vUv;
      varying float vTextureIndex;
      void main(){
        vec2 c = vec2(aPos.x * uClip.x + uClip.z, aPos.y * uClip.y + uClip.w);
        gl_Position = vec4(c, 0.0, 1.0);
        vUv = aUv;
        vTextureIndex = aTextureIndex;
      }`;
    const fs = `
      precision mediump float;
      varying vec2 vUv;
      varying float vTextureIndex;
      uniform sampler2D uTex0;
      uniform sampler2D uTex1;
      uniform sampler2D uTex2;
      void main(){
        if (vTextureIndex < 0.5) gl_FragColor = texture2D(uTex0, vUv);
        else if (vTextureIndex < 1.5) gl_FragColor = texture2D(uTex1, vUv);
        else gl_FragColor = texture2D(uTex2, vUv);
      }`;
    const prog = glCreateProgram(gl, vs, fs);
    return {
      prog,
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aUv: gl.getAttribLocation(prog, 'aUv'),
      aTextureIndex: gl.getAttribLocation(prog, 'aTextureIndex'),
      uClip: gl.getUniformLocation(prog, 'uClip'),
      uTextures: ['uTex0', 'uTex1', 'uTex2'].map(name => gl.getUniformLocation(prog, name)),
    };
  }

  const cssColorCache = new Map<string, [number,number,number,number]>();
  const cssVarColorCache = new Map<string, [number,number,number,number]>();
  function hexByteAt(s: string, i: number): number {
    const hi = s.charCodeAt(i), lo = s.charCodeAt(i + 1);
    const a = (hi >= 48 && hi <= 57) ? hi - 48 : (hi >= 65 && hi <= 70) ? hi - 55 : (hi >= 97 && hi <= 102) ? hi - 87 : -1;
    const b = (lo >= 48 && lo <= 57) ? lo - 48 : (lo >= 65 && lo <= 70) ? lo - 55 : (lo >= 97 && lo <= 102) ? lo - 87 : -1;
    if (a < 0 || b < 0) return -1;
    return (a << 4) | b;
  }
  function parseCssColorToRgba(input: string, fallback = '#94a3b8'): [number,number,number,number] {
    let s = typeof input === 'string' ? input.trim() : String(input || '').trim();
    if (!s) s = fallback;
    const isVar = s.charCodeAt(0) === 118 && s.startsWith('var('); // 'v'
    const cache = isVar ? cssVarColorCache : cssColorCache;
    const cached = cache.get(s);
    if (cached) return cached;
    const cacheKey = s;
    // Fast path for #rrggbb (avoids 2D canvas fillStyle write/read round-trip).
    if (!isVar && s.charCodeAt(0) === 35 && s.length === 7) {
      const r = hexByteAt(s, 1), g = hexByteAt(s, 3), b = hexByteAt(s, 5);
      if (r >= 0 && g >= 0 && b >= 0) {
        const out: [number,number,number,number] = [r / 255, g / 255, b / 255, 1];
        if (cache.size >= 512) cache.clear();
        cache.set(cacheKey, out);
        return out;
      }
    }
    const store = (out: [number,number,number,number]) => {
      if (cache.size >= 512) cache.clear();
      cache.set(cacheKey, out);
      return out;
    };
    // var(...) not resolved here; resolve from computed style when possible
    if (isVar) {
      const m = s.match(/var\((--[^,)]+)(?:,\s*([^)]+))?\)/);
      if (m) {
        try {
          const v = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
          if (v) s = v;
          else if (m[2]) s = m[2].trim();
        } catch { if (m[2]) s = m[2].trim(); }
      }
      if (s.charCodeAt(0) === 35 && s.length === 7) {
        const r = hexByteAt(s, 1), g = hexByteAt(s, 3), b = hexByteAt(s, 5);
        if (r >= 0 && g >= 0 && b >= 0) return store([r / 255, g / 255, b / 255, 1]);
      }
    }
    const ctx = (parseCssColorToRgba as any)._ctx || ((parseCssColorToRgba as any)._ctx = (() => {
      try { const c = document.createElement('canvas'); c.width = c.height = 1; return c.getContext('2d'); } catch { return null; }
    })());
    if (ctx) {
      ctx.fillStyle = '#000000';
      ctx.fillStyle = s;
      const v = String(ctx.fillStyle || '');
      // ctx.fillStyle returns #rrggbb or rgba(...)
      if (v.startsWith('#')) {
        const hex = v.slice(1);
        if (hex.length === 6) {
          const r = parseInt(hex.slice(0,2),16)/255, g = parseInt(hex.slice(2,4),16)/255, b = parseInt(hex.slice(4,6),16)/255;
          return store([r,g,b,1]);
        }
        if (hex.length === 8) {
          const r = parseInt(hex.slice(0,2),16)/255, g = parseInt(hex.slice(2,4),16)/255, b = parseInt(hex.slice(4,6),16)/255, a = parseInt(hex.slice(6,8),16)/255;
          return store([r,g,b,a]);
        }
      }
      const m = v.match(/rgba?\(([^)]+)\)/);
      if (m) {
        const parts = m[1].split(',').map(x => parseFloat(x.trim()));
        if (parts.length >= 3) return store([parts[0]/255, parts[1]/255, parts[2]/255, (parts[3] ?? 1)]);
      }
    }
    // hex fallback
    const hex = s.startsWith('#') ? s.slice(1) : '';
    if (hex.length === 6) return store([parseInt(hex.slice(0,2),16)/255, parseInt(hex.slice(2,4),16)/255, parseInt(hex.slice(4,6),16)/255, 1]);
    return store([0.58,0.64,0.72,1]);
  }
  (parseCssColorToRgba as any)._ctx = null as CanvasRenderingContext2D | null;

  function colorWithAlpha(c: [number,number,number,number], a: number): [number,number,number,number] {
    return [c[0], c[1], c[2], c[3] * a];
  }

  const GL_VERTEX_FLOATS = 6; // x, y, palette UV, texture UV; color rides in the UV pair.
  const GL_QUAD_FLOATS = GL_VERTEX_FLOATS * 4;
  const glPaletteByKey = new Map<string, number>();
  const glPaletteBytes: number[] = [];
  function paletteIndexFor(c: [number,number,number,number]): number {
    const r = Math.max(0, Math.min(255, Math.round(c[0] * 255)));
    const g = Math.max(0, Math.min(255, Math.round(c[1] * 255)));
    const b = Math.max(0, Math.min(255, Math.round(c[2] * 255)));
    const a = Math.max(0, Math.min(255, Math.round(c[3] * 255)));
    const key = `${r},${g},${b},${a}`;
    const old = glPaletteByKey.get(key);
    if (old !== undefined) return old;
    const index = glPaletteBytes.length / 4;
    glPaletteByKey.set(key, index);
    glPaletteBytes.push(r, g, b, a);
    return index;
  }

  function paletteUvFor(index: number): [number,number] {
    const col = index % 256, row = Math.floor(index / 256);
    return [(col + 0.5) / 256, (row + 0.5) / 256];
  }

  class GlMeshBuilder {
    buf: Float32Array;
    len = 0; // float count
    indexed: boolean;
    indices: number[] = [];
    private vertexLookup = new Map<string, number>();
    constructor(initialFloats = 1024, indexed = false) { this.buf = new Float32Array(initialFloats); this.indexed = indexed; }
    clear() { this.len = 0; this.indices.length = 0; this.vertexLookup.clear(); }
    ensure(extraFloats: number) {
      const need = this.len + extraFloats;
      if (need <= this.buf.length) return;
      let cap = this.buf.length || 1024;
      while (cap < need) cap *= 2;
      const next = new Float32Array(cap);
      next.set(this.buf);
      this.buf = next;
    }
    pushVert(x: number, y: number, c: [number,number,number,number], u = 0, v = 0) {
      const i = this.len;
      this.ensure(GL_VERTEX_FLOATS);
      const b = this.buf;
      const colorUv = paletteUvFor(paletteIndexFor(c));
      b[i]=x; b[i+1]=y; b[i+2]=colorUv[0]; b[i+3]=colorUv[1]; b[i+4]=u; b[i+5]=v;
      this.len = i + GL_VERTEX_FLOATS;
    }
    pushRaw(vals: ArrayLike<number>) {
      const n = vals.length;
      this.ensure(n);
      this.buf.set(vals as any, this.len);
      this.len += n;
    }
    private pushIndexedVert(x:number, y:number, c:[number,number,number,number], u=0, v=0): number {
      const key = `${x},${y},${c[0]},${c[1]},${c[2]},${c[3]},${u},${v}`;
      const found = this.vertexLookup.get(key);
      if (found !== undefined) return found;
      const index = this.vertexCount;
      this.pushVert(x, y, c, u, v);
      this.vertexLookup.set(key, index);
      return index;
    }
    toIndexArray(): Uint32Array { return Uint32Array.from(this.indices); }
    pushTexturedQuad(x0:number,y0:number,x1:number,y1:number,c:[number,number,number,number],u0:number,v0:number,u1:number,v1:number): void {
      if (!this.indexed) {
        this.pushVert(x0,y0,c,u0,v0); this.pushVert(x1,y0,c,u1,v0); this.pushVert(x1,y1,c,u1,v1);
        this.pushVert(x0,y0,c,u0,v0); this.pushVert(x1,y1,c,u1,v1); this.pushVert(x0,y1,c,u0,v1);
        return;
      }
      const a=this.pushIndexedVert(x0,y0,c,u0,v0), b=this.pushIndexedVert(x1,y0,c,u1,v0);
      const d=this.pushIndexedVert(x0,y1,c,u0,v1), e=this.pushIndexedVert(x1,y1,c,u1,v1);
      this.indices.push(a,b,e,a,e,d);
    }
    toFloat32Array(): Float32Array {
      return this.buf.slice(0, this.len);
    }
    view(): Float32Array {
      return this.buf.subarray(0, this.len);
    }
    get vertexCount() { return (this.len / GL_VERTEX_FLOATS) | 0; }
    pushPoint(x:number, y:number, c:[number,number,number,number]): void {
      // Keep one vertex per point so the retained node-id -> vertex-slot map
      // remains stable, but submit the point through the segment EBO.
      const index = this.vertexCount;
      this.pushVert(x, y, c);
      this.indices.push(index);
    }
    pushLineSegment(x1:number,y1:number,x2:number,y2:number,c:[number,number,number,number]): void {
      if (this.indexed) {
        this.indices.push(this.pushIndexedVert(x1,y1,c), this.pushIndexedVert(x2,y2,c));
      } else {
        const first = this.vertexCount;
        this.pushVert(x1,y1,c); this.pushVert(x2,y2,c);
        this.indices.push(first, first + 1);
      }
    }
    pushTri(x1:number,y1:number,x2:number,y2:number,x3:number,y3:number,c:[number,number,number,number]) {
      if (this.indexed) {
        this.indices.push(this.pushIndexedVert(x1,y1,c), this.pushIndexedVert(x2,y2,c), this.pushIndexedVert(x3,y3,c));
      } else {
        this.pushVert(x1,y1,c); this.pushVert(x2,y2,c); this.pushVert(x3,y3,c);
      }
    }
    pushQuad(x1:number,y1:number,x2:number,y2:number,x3:number,y3:number,x4:number,y4:number,c:[number,number,number,number]) {
      this.pushTri(x1,y1,x2,y2,x3,y3,c); this.pushTri(x1,y1,x3,y3,x4,y4,c);
    }
    pushLine(x1:number,y1:number,x2:number,y2:number,thickness:number,c:[number,number,number,number]) {
      const dx = x2-x1, dy = y2-y1;
      const len = Math.hypot(dx,dy) || 1;
      const nx = -dy / len * (thickness/2);
      const ny = dx / len * (thickness/2);
      this.pushQuad(x1-nx,y1-ny, x2-nx,y2-ny, x2+nx,y2+ny, x1+nx,y1+ny, c);
    }
    pushPolyline(points: Array<{x:number;y:number}>, thickness:number, c:[number,number,number,number], closed=false) {
      const n = points.length;
      if (n < 2) return;
      for (let i = 0; i < n - 1; i++) {
        const a = points[i], b = points[i+1];
        this.pushLine(a.x,a.y,b.x,b.y,thickness,c);
      }
      if (closed && n > 2) {
        const a = points[n-1], b = points[0];
        this.pushLine(a.x,a.y,b.x,b.y,thickness,c);
      }
      // round joins (simple circles) to avoid gaps
      for (let i = (closed?0:1); i < (closed?n:n-1); i++) {
        const p = points[i];
        this.pushCircle(p.x,p.y,thickness/2,c,8);
      }
    }
    pushCircle(cx:number,cy:number,r:number,c:[number,number,number,number],segments=24) {
      const pts = new Array<{x:number;y:number}>(segments);
      for (let i=0;i<segments;i++) {
        const a = (i/segments)*Math.PI*2;
        pts[i] = { x: cx + Math.cos(a)*r, y: cy + Math.sin(a)*r };
      }
      for (let i=0;i<segments;i++) {
        const a = pts[i], b = pts[(i+1)%segments];
        this.pushTri(cx,cy, a.x,a.y, b.x,b.y, c);
      }
    }
    pushEllipse(cx:number,cy:number,rx:number,ry:number,c:[number,number,number,number],segments=28) {
      const pts = new Array<{x:number;y:number}>(segments);
      for (let i=0;i<segments;i++) {
        const a = (i/segments)*Math.PI*2;
        pts[i] = { x: cx + Math.cos(a)*rx, y: cy + Math.sin(a)*ry };
      }
      // Generate a single center and one perimeter vertex per step. Indexed
      // builders share these directly across the fan triangles.
      for (let i=0;i<segments;i++) {
        const a = pts[i], b = pts[(i+1)%segments];
        this.pushTri(cx,cy, a.x,a.y, b.x,b.y, c);
      }
    }
    pushEllipseStroke(cx:number,cy:number,rx:number,ry:number,thickness:number,c:[number,number,number,number],segments=40) {
      const half = Math.max(0, thickness) / 2;
      const inner = new Array<{x:number;y:number}>(segments);
      const path = new Array<{x:number;y:number}>(segments);
      const outer = new Array<{x:number;y:number}>(segments);
      for (let i=0;i<segments;i++) {
        const a = (i/segments)*Math.PI*2, co=Math.cos(a), si=Math.sin(a);
        const px=cx+co*rx, py=cy+si*ry;
        const nx0=rx>1e-9 ? co/rx : co, ny0=ry>1e-9 ? si/ry : si;
        const nl=Math.hypot(nx0,ny0) || 1, nx=nx0/nl, ny=ny0/nl;
        path[i] = { x:px, y:py };
        inner[i] = { x:px-nx*half, y:py-ny*half };
        outer[i] = { x:px+nx*half, y:py+ny*half };
      }
      // Tessellate as two indexed strips around the ellipse centerline. Each
      // segment reuses adjacent inner/path/outer vertices; the centerline
      // coordinates match the fill perimeter generated by pushEllipse.
      for (let i=0;i<segments;i++) {
        const j=(i+1)%segments;
        this.pushQuad(inner[i].x,inner[i].y, path[i].x,path[i].y, path[j].x,path[j].y, inner[j].x,inner[j].y, c);
        this.pushQuad(path[i].x,path[i].y, outer[i].x,outer[i].y, outer[j].x,outer[j].y, path[j].x,path[j].y, c);
      }
    }
    pushRect(cx:number,cy:number,w:number,h:number,c:[number,number,number,number]) {
      const x0=cx-w/2, y0=cy-h/2, x1=cx+w/2, y1=cy+h/2;
      this.pushQuad(x0,y0,x1,y0,x1,y1,x0,y1,c);
    }
    pushRectStroke(cx:number,cy:number,w:number,h:number,thickness:number,c:[number,number,number,number]) {
      // Sharp (miter) corners: each edge quad extends thickness/2 past its
      // endpoints so adjacent quads overlap into a crisp right angle. The old
      // pushPolyline path dropped a round-join circle on every corner, which
      // rounded the rect outline (radius grew with stroke width/zoom).
      const x0=cx-w/2, y0=cy-h/2, x1=cx+w/2, y1=cy+h/2;
      const e = thickness/2;
      this.pushLine(x0-e,y0, x1+e,y0, thickness,c);
      this.pushLine(x1,y0-e, x1,y1+e, thickness,c);
      this.pushLine(x1+e,y1, x0-e,y1, thickness,c);
      this.pushLine(x0,y1+e, x0,y0-e, thickness,c);
    }
    pushPolygon(points: Array<{x:number;y:number}>, c:[number,number,number,number]) {
      if (points.length < 3) return;
      // simple fan (works for convex shapes we use: diamond/triangle/hexagon)
      for (let i=1;i<points.length-1;i++) this.pushTri(points[0].x,points[0].y,points[i].x,points[i].y,points[i+1].x,points[i+1].y,c);
    }
    pushPolygonStroke(input: Array<{x:number;y:number}>, thickness:number, c:[number,number,number,number]) {
      if (input.length < 3 || thickness <= 0) return;
      // Drop near-duplicate corners before offsetting. Tiny edges make the two
      // adjacent miter intersections numerically unstable and can leave visible
      // pinholes after conversion to the Float32 vertex buffer.
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of input) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const extent = Math.max(maxX - minX, maxY - minY, thickness, 1);
      const epsilon = Math.max(1e-7, extent * 1e-6);
      const epsilon2 = epsilon * epsilon;
      const points: Array<{x:number;y:number}> = [];
      for (const p of input) {
        const last = points[points.length - 1];
        if (!last || (p.x - last.x) ** 2 + (p.y - last.y) ** 2 > epsilon2) points.push(p);
      }
      if (points.length > 2) {
        const first = points[0], last = points[points.length - 1];
        if ((first.x - last.x) ** 2 + (first.y - last.y) ** 2 <= epsilon2) points.pop();
      }
      const n = points.length;
      if (n < 3) return;
      const half = thickness / 2;
      // Miter, append the corner's two vertices, and emit the incoming edge as
      // soon as both endpoint pairs are known. Each corner is visited once and
      // owns exactly one shared inner/outer pair, so no spatial map, per-edge
      // duplicate vertices, or second geometry pass is needed.
      let firstOuter = -1, firstInner = -1, prevOuter = -1, prevInner = -1;
      let firstOuterX = 0, firstOuterY = 0, firstInnerX = 0, firstInnerY = 0;
      let prevOuterX = 0, prevOuterY = 0, prevInnerX = 0, prevInnerY = 0;
      for (let i = 0; i < n; i++) {
        const prev = points[(i + n - 1) % n], p = points[i], next = points[(i + 1) % n];
        const pLen = Math.hypot(p.x - prev.x, p.y - prev.y);
        const nLen = Math.hypot(next.x - p.x, next.y - p.y);
        if (pLen <= epsilon || nLen <= epsilon) return;
        const d0x = (p.x - prev.x) / pLen, d0y = (p.y - prev.y) / pLen;
        const d1x = (next.x - p.x) / nLen, d1y = (next.y - p.y) / nLen;
        const n0x = -d0y, n0y = d0x, n1x = -d1y, n1y = d1x;
        const denom = d0x * d1y - d0y * d1x;
        let mx: number, my: number;
        if (Math.abs(denom) < 1e-8) {
          mx = n0x * half; my = n0y * half;
        } else {
          const ox = (n1x - n0x) * half, oy = (n1y - n0y) * half;
          const t = (ox * d1y - oy * d1x) / denom;
          mx = n0x * half + d0x * t;
          my = n0y * half + d0y * t;
        }
        const outerX = p.x - mx, outerY = p.y - my;
        const innerX = p.x + mx, innerY = p.y + my;
        const outer = this.indexed ? this.pushIndexedVert(outerX, outerY, c) : -1;
        const inner = this.indexed ? this.pushIndexedVert(innerX, innerY, c) : -1;
        if (i === 0) {
          firstOuter = prevOuter = outer; firstInner = prevInner = inner;
          firstOuterX = prevOuterX = outerX; firstOuterY = prevOuterY = outerY;
          firstInnerX = prevInnerX = innerX; firstInnerY = prevInnerY = innerY;
          continue;
        }
        if (this.indexed) {
          this.indices.push(prevOuter, prevInner, inner, prevOuter, inner, outer);
        } else {
          this.pushQuad(prevOuterX, prevOuterY, prevInnerX, prevInnerY, innerX, innerY, outerX, outerY, c);
        }
        prevOuter = outer; prevInner = inner;
        prevOuterX = outerX; prevOuterY = outerY;
        prevInnerX = innerX; prevInnerY = innerY;
      }
      // Close the final edge back to the first corner, reusing its exact pair.
      if (this.indexed) {
        this.indices.push(prevOuter, prevInner, firstInner, prevOuter, firstInner, firstOuter);
      } else {
        this.pushQuad(prevOuterX, prevOuterY, prevInnerX, prevInnerY,
          firstInnerX, firstInnerY, firstOuterX, firstOuterY, c);
      }
    }
    pushDashedPolyline(points: Array<{x:number;y:number}>, thickness:number, c:[number,number,number,number], pattern: number[]) {
      // walk the polyline and draw dash segments
      if (points.length < 2) return;
      // flatten segments with lengths
      const segs: Array<{x1:number;y1:number;x2:number;y2:number;len:number}> = [];
      for (let i=0;i<points.length-1;i++){
        const a=points[i], b=points[i+1]; const len=Math.hypot(b.x-a.x,b.y-a.y);
        if (len > 0) segs.push({x1:a.x,y1:a.y,x2:b.x,y2:b.y,len});
      }
      if (!segs.length) return;
      let patIdx = 0;
      let patRemaining = Math.max(0.1, pattern[0] || 4);
      let draw = true; // patterns start with dash
      for (const s of segs) {
        let t = 0;
        while (t < s.len - 1e-6) {
          const step = Math.min(patRemaining, s.len - t);
          const t0 = t / s.len;
          const t1 = (t + step) / s.len;
          if (draw) {
            this.pushLine(s.x1 + (s.x2-s.x1)*t0, s.y1 + (s.y2-s.y1)*t0, s.x1 + (s.x2-s.x1)*t1, s.y1 + (s.y2-s.y1)*t1, thickness, c);
          }
          t += step;
          patRemaining -= step;
          if (patRemaining <= 1e-6) {
            draw = !draw;
            patIdx = (patIdx + 1) % pattern.length;
            patRemaining = Math.max(0.1, pattern[patIdx] || 2);
          }
        }
      }
    }
  }

  function pointLineDistance(p:{x:number;y:number}, a:{x:number;y:number}, b:{x:number;y:number}): number {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
    return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
  }
  function tessellateQuad(p0:{x:number;y:number}, p1:{x:number;y:number}, p2:{x:number;y:number}, steps?:number, tolerance=0.75): Array<{x:number;y:number}> {
    if (steps > 0) {
      const fixed: Array<{x:number;y:number}> = [];
      for (let i=0;i<=steps;i++) {
        const t=i/steps, mt=1-t;
        fixed.push({ x: mt*mt*p0.x + 2*mt*t*p1.x + t*t*p2.x, y: mt*mt*p0.y + 2*mt*t*p1.y + t*t*p2.y });
      }
      return fixed;
    }
    // Subdivide only while the control point deviates from the chord beyond
    // the screen-space error budget. Straight/near-straight curves therefore
    // produce only their endpoints instead of a fixed four-vertex minimum.
    const out: Array<{x:number;y:number}> = [p0];
    const split = (a:{x:number;y:number}, b:{x:number;y:number}, c:{x:number;y:number}, depth:number) => {
      if (depth >= 10 || pointLineDistance(b, a, c) <= tolerance) { out.push(c); return; }
      const ab = { x:(a.x+b.x)/2, y:(a.y+b.y)/2 };
      const bc = { x:(b.x+c.x)/2, y:(b.y+c.y)/2 };
      const mid = { x:(ab.x+bc.x)/2, y:(ab.y+bc.y)/2 };
      split(a, ab, mid, depth+1);
      split(mid, bc, c, depth+1);
    };
    split(p0, p1, p2, 0);
    return out;
  }
  function tessellateCubic(p0:{x:number;y:number}, p1:{x:number;y:number}, p2:{x:number;y:number}, p3:{x:number;y:number}, steps?:number, tolerance=0.75): Array<{x:number;y:number}> {
    if (steps > 0) {
      const fixed: Array<{x:number;y:number}> = [];
      for (let i=0;i<=steps;i++) {
        const t=i/steps, mt=1-t;
        fixed.push({ x: mt*mt*mt*p0.x + 3*mt*mt*t*p1.x + 3*mt*t*t*p2.x + t*t*t*p3.x, y: mt*mt*mt*p0.y + 3*mt*mt*t*p1.y + 3*mt*t*t*p2.y + t*t*t*p3.y });
      }
      return fixed;
    }
    const out: Array<{x:number;y:number}> = [p0];
    const split = (a:{x:number;y:number}, b:{x:number;y:number}, c:{x:number;y:number}, d:{x:number;y:number}, depth:number) => {
      if (depth >= 10 || Math.max(pointLineDistance(b,a,d), pointLineDistance(c,a,d)) <= tolerance) { out.push(d); return; }
      const ab={x:(a.x+b.x)/2,y:(a.y+b.y)/2}, bc={x:(b.x+c.x)/2,y:(b.y+c.y)/2}, cd={x:(c.x+d.x)/2,y:(c.y+d.y)/2};
      const abc={x:(ab.x+bc.x)/2,y:(ab.y+bc.y)/2}, bcd={x:(bc.x+cd.x)/2,y:(bc.y+cd.y)/2};
      const mid={x:(abc.x+bcd.x)/2,y:(abc.y+bcd.y)/2};
      split(a,ab,abc,mid,depth+1);
      split(mid,bcd,cd,d,depth+1);
    };
    split(p0,p1,p2,p3,0);
    return out;
  }

  type RuntimeFontRecord = { family: string; weight: number; font: any | null; bytes: ArrayBuffer | null; nearest: boolean; fontFace?: FontFace | null; };
  const sessionFonts: RuntimeFontRecord[] = [];
  const detectedSystemFontFamilies: string[] = [];
  const runtimeParsedFonts = new Map<string, any | null>();
  const runtimeFontResolution = new Map<string, RuntimeFontRecord | null>();
  const runtimeBitmapStrikeSizes = new WeakMap<RuntimeFontRecord, number[]>();

  function canonicalFontFamily(value: string): string {
    return String(value || '').split(',')[0].trim().replace(/^["']|["']$/g, '').toLocaleLowerCase();
  }
  function cssFontFamilyList(value: string): string {
    return String(value || 'Inter, sans-serif').split(',').map(part => {
      const name = part.trim().replace(/^["']|["']$/g, '');
      return name ? JSON.stringify(name) : 'sans-serif';
    }).join(', ');
  }
  // Read only bitmap strike-size metadata; never guess strike sizes from a
  // bitmap font's outlines. EBLC/CBLC size records and sbix strike records are
  // the OpenType sources relevant to the Canvas-backed label path.
  function bitmapFontStrikeSizes(bytes: ArrayBuffer | null): number[] {
    if (!bytes || bytes.byteLength < 12) return [];
    try {
      const view = new DataView(bytes);
      const tableCount = Math.min(view.getUint16(4), Math.floor((bytes.byteLength - 12) / 16));
      const strikes = new Set<number>();
      const tables = new Map<string, { offset: number; length: number }>();
      for (let i = 0; i < tableCount; i++) {
        const at = 12 + i * 16;
        const tag = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
        const offset = view.getUint32(at + 8), length = view.getUint32(at + 12);
        if (offset <= bytes.byteLength && length <= bytes.byteLength - offset) tables.set(tag, { offset, length });
      }
      for (const [tag, dataTag] of [['EBLC', 'EBDT'], ['CBLC', 'CBDT']] as const) {
        const table = tables.get(tag);
        if (!table || !tables.has(dataTag) || table.length < 8) continue;
        const count = Math.min(view.getUint32(table.offset + 4), Math.floor((table.length - 8) / 48), 256);
        for (let i = 0; i < count; i++) {
          const at = table.offset + 8 + i * 48;
          const px = view.getUint8(at + 44), py = view.getUint8(at + 45);
          const size = px > 0 && py > 0 ? Math.min(px, py) : Math.max(px, py);
          if (size > 0) strikes.add(size);
        }
      }
      const sbix = tables.get('sbix');
      if (sbix && sbix.length >= 8) {
        const count = Math.min(view.getUint32(sbix.offset + 4), Math.floor((sbix.length - 8) / 4), 256);
        for (let i = 0; i < count; i++) {
          const strikeOffset = view.getUint32(sbix.offset + 8 + i * 4);
          if (strikeOffset <= sbix.length - 4) {
            const size = view.getUint16(sbix.offset + strikeOffset);
            if (size > 0) strikes.add(size);
          }
        }
      }
      return Array.from(strikes).sort((a, b) => a - b);
    } catch { return []; }
  }
  function bitmapFontStrikesForRecord(record: RuntimeFontRecord | null): number[] {
    if (!record) return [];
    const cached = runtimeBitmapStrikeSizes.get(record);
    if (cached) return cached;
    const sizes = bitmapFontStrikeSizes(record.bytes);
    runtimeBitmapStrikeSizes.set(record, sizes);
    return sizes;
  }
  function selectBitmapFontStrike(sizes: number[], requestedPx: number): number | null {
    const wanted = Math.max(1, Math.ceil(Number(requestedPx) || 1));
    for (const size of sizes) if (Number.isFinite(size) && size >= wanted) return size;
    return null;
  }
  const fontOutlineProblemCache = new WeakMap<object, Map<string, string | null>>();
  // Text layout is re-requested at several zoom sizes, while outline coverage
  // for one face/string is invariant. Memoize this validation so tier changes
  // do not repeatedly walk every code point and COLR layer.
  function fontOutlineProblem(font: any, text: string): string | null {
    if (!font || typeof font !== 'object') return computeFontOutlineProblem(font, text);
    const key = String(text || '');
    let cache = fontOutlineProblemCache.get(font);
    if (cache?.has(key)) {
      const result = cache.get(key) ?? null;
      cache.delete(key);
      cache.set(key, result);
      return result;
    }
    const result = computeFontOutlineProblem(font, key);
    if (!cache) {
      cache = new Map();
      fontOutlineProblemCache.set(font, cache);
    }
    if (cache.size >= 1024) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, result);
    return result;
  }

  // The tessellated glyph path needs a face we parsed ourselves (opentype.js
  // reads TTF/OTF/WOFF but not WOFF2) whose outlines cover every glyph in the
  // string. Returns null when usable, otherwise the explicit fallback reason.
  function computeFontOutlineProblem(font: any, text: string): string | null {
    if (!font || typeof font.forEachGlyph !== 'function' || typeof font.getAdvanceWidth !== 'function') return 'face-metrics';
    if (!(Number(font.unitsPerEm) > 0) || !Number.isFinite(Number(font.ascender)) || !Number.isFinite(Number(font.descender))) return 'face-metrics';
    let glyphs: any[] = [];
    try { glyphs = font.stringToGlyphs(String(text || '')); } catch { return 'glyph-coverage'; }
    if (String(text || '').length && !glyphs.length) return 'glyph-coverage';
    // stringToGlyphs is one glyph per code point (no shaping), so it zips with
    // the text's code points: a glyph with no outline at all — bitmap-only
    // emoji faces, ZWJ joiners, and the empty base glyphs COLR colour faces
    // use — has nothing to tessellate and must take the Canvas fallback
    // instead of rasterising blank. Whitespace carries no outline by design
    // and is exempt, or every label with a space would fall back. A glyph
    // with a colour-layer map is covered when any of its layer outlines can
    // be tessellated: those layers, not the empty base, are what paint it.
    const chars = Array.from(String(text || ''));
    const colorMap = font && font.__gepColor;
    for (let i = 0; i < glyphs.length; i++) {
      const glyph = glyphs[i];
      if (!glyph || glyph.index === 0 || typeof glyph.getPath !== 'function') return 'glyph-coverage';
      const ch = chars[i];
      if (ch !== undefined && /\s/u.test(ch)) continue;
      const colorLayers = colorMap && typeof colorMap.get === 'function' ? colorMap.get(glyph.index) : null;
      if (colorLayers && colorLayers.length) {
        let covered = false;
        for (const layer of colorLayers) {
          if (!layer) continue;
          const lg = font.glyphs && typeof font.glyphs.get === 'function' ? font.glyphs.get(layer.gid) : null;
          if (!lg) continue;
          const lp = typeof lg.path === 'function' ? lg.path() : lg.path;
          if (lp && lp.commands && lp.commands.length) { covered = true; break; }
        }
        if (covered) continue;
        return 'glyph-coverage';
      }
      const outline = typeof glyph.path === 'function' ? glyph.path() : glyph.path;
      if (!outline || !outline.commands || !outline.commands.length) return 'glyph-coverage';
    }
    return null;
  }
  function nearestSamplingFace(font: any): boolean {
    if (!font || font.numGlyphs > 4096 || !Number.isFinite(font.tables?.head?.lowestRecPPEM) || font.tables.head.lowestRecPPEM < 6) return false;
    for (let i = 1; i < font.numGlyphs; i++) {
      const commands = font.glyphs.get(i)?.path?.commands || [];
      for (const command of commands) if (command.type !== 'M' && command.type !== 'L' && command.type !== 'Z') return false;
    }
    return true;
  }
  function registerRuntimeFontFace(record: RuntimeFontRecord): Promise<boolean> {
    if (typeof FontFace === 'undefined' || !document.fonts) return Promise.resolve(false);
    if (record.fontFace) return record.fontFace.status === 'loaded' ? Promise.resolve(true) : record.fontFace.load().then(() => true, () => false);
    try {
      if (!record.bytes) return Promise.resolve(false);
      const face = new FontFace(record.family, record.bytes, { weight: String(record.weight || 400) });
      record.fontFace = face;
      document.fonts.add(face);
      return face.load().then(() => { invalidateRuntimeFontCaches(); return true; }, () => false);
    } catch { return Promise.resolve(false); }
  }
  // === COLR/CPAL colour layers ==============================================
  // opentype.js reads outlines but not the colour tables, so the two tables
  // that carry layered vector colour are read straight from the face bytes:
  // COLR v0 lists, per base glyph, the layer glyphs in paint order with a
  // palette index, and CPAL stores the palette as BGRA bytes (palette 0 is
  // the default). Index 0xFFFF means "use the text foreground colour", which
  // the rasteriser resolves against the label colour at draw time. The result
  // attaches to the parsed face as `__gepColor`: glyph index -> layer list.
  type ColorGrad = { k: number; p: number[]; e: number; s: Array<{ o: number; fg?: boolean; r?: number; g?: number; b?: number; a?: number }> };
  type GlyphColorLayer = { gid: number; fg?: boolean; r?: number; g?: number; b?: number; a?: number; m?: number[]; grad?: ColorGrad };
  type GlyphColorPart = { gid?: number; m: number[]; fg?: boolean; r?: number; g?: number; b?: number; a?: number; grad?: ColorGrad };
  type GlyphColorMap = Map<number, GlyphColorLayer[]>;
  type ColorTableRef = { dv: DataView; off: number; len: number };

  function parseColorFont(bytes: ArrayBuffer): GlyphColorMap | null {
    try {
      const view = new DataView(bytes);
      const tagAt = (off: number): string =>
        String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
      let colr: ColorTableRef | null = null;
      let cpal: ColorTableRef | null = null;
      const readEntry = (dv: DataView, tag: string, off: number, len: number) => {
        if (tag === 'COLR') colr = { dv, off, len };
        else if (tag === 'CPAL') cpal = { dv, off, len };
      };
      const sig = tagAt(0);
      if (sig === String.fromCharCode(0, 1, 0, 0) || sig === 'true' || sig === 'OTTO' || sig === 'typ1') {
        // sfnt container (TTF/OTF):16-byte directory records from offset 12.
        const numTables = view.getUint16(4);
        if (numTables > 4096 || 12 + numTables * 16 > bytes.byteLength) return null;
        for (let i = 0; i < numTables; i++) {
          const rec = 12 + i * 16;
          readEntry(view, tagAt(rec), view.getUint32(rec + 8), view.getUint32(rec + 12));
        }
      } else if (sig === 'wOFF') {
        // WOFF1:20-byte records from offset44; compressed tables inflate with
        // the same zlib-framed deflate opentype.js uses. WOFF2 never reaches
        // here — opentype.js cannot parse it, so the face falls back first.
        const numTables = view.getUint16(12);
        if (numTables > 4096 || 44 + numTables * 20 > bytes.byteLength) return null;
        for (let i = 0; i < numTables; i++) {
          const rec = 44 + i * 20;
          const tag = tagAt(rec);
          if (tag !== 'COLR' && tag !== 'CPAL') continue;
          const offset = view.getUint32(rec + 4);
          const compLength = view.getUint32(rec + 8);
          const origLength = view.getUint32(rec + 12);
          if (offset + compLength > bytes.byteLength || origLength > 1 << 24) return null;
          if (compLength < origLength) {
            const out = new Uint8Array(origLength);
            GepOpenTypeModule.inflate(new Uint8Array(bytes, offset + 2, compLength - 2), out);
            readEntry(new DataView(out.buffer), tag, 0, origLength);
          } else {
            readEntry(view, tag, offset, origLength);
          }
        }
      } else {
        return null;
      }
      if (!colr || !cpal) return null;
      const co = colr, cp = cpal;
      const u16 = (t: ColorTableRef, at: number): number => t.dv.getUint16(t.off + at);
      const u32 = (t: ColorTableRef, at: number): number => t.dv.getUint32(t.off + at);
      const u8a = (t: ColorTableRef, at: number): number => t.dv.getUint8(t.off + at);
      const i16 = (t: ColorTableRef, at: number): number => t.dv.getInt16(t.off + at);
      const f2d14 = (t: ColorTableRef, at: number): number => t.dv.getInt16(t.off + at) / 16384;
      // CPAL: version, numPaletteEntries, numPalettes, numColorRecords,
      // offsetFirstColorRecord, colorRecordIndices[]. v1 only appends fields
      // after the indices, so the v0 header reads the same either way.
      if (cp.len < 14) return null;
      const numPaletteEntries = u16(cp, 2);
      const numPalettes = u16(cp, 4);
      const numColorRecords = u16(cp, 6);
      const firstColorRecord = u32(cp, 8);
      if (!numPaletteEntries || !numPalettes || !numColorRecords) return null;
      if (cp.len < 12 + numPalettes * 2) return null;
      const palette0 = cp.dv.getUint16(cp.off + 12); // colorRecordIndices[0]
      const colorAt = (index: number): [number, number, number, number] | null => {
        if (index >= numPaletteEntries) return null;
        const rec = firstColorRecord + (palette0 + index) * 4;
        if (rec + 4 > cp.len) return null;
        const b = cp.dv.getUint8(cp.off + rec);
        const g = cp.dv.getUint8(cp.off + rec + 1);
        const r = cp.dv.getUint8(cp.off + rec + 2);
        const a = cp.dv.getUint8(cp.off + rec + 3);
        return [r, g, b, a];
      };
      // COLR v1 stores a paint DAG per base glyph instead of flat records.
      // The graph is evaluated once, at parse time, into the same flat layer
      // list v0 produces: a glyph outline, the accumulated transform (font
      // design space, y-up; omitted for identity) and a colour — solid,
      // foreground, or a gradient whose parameters stay in the glyph's local
      // space (the rasteriser maps pixels back through the inverse matrix).
      // Variable paints, composites, sweeps and colr-glyph references are not
      // evaluated; those base glyphs are left out, so they keep the existing
      // monochrome/Canvas fallback.
      const readColorLine = (cl: number): { e: number; s: ColorGrad['s'] } | null => {
        if (cl < 0 || cl + 3 > co.len) return null;
        const e = u8a(co, cl);
        const count = u16(co, cl + 1);
        if (cl + 3 + count * 6 > co.len) return null;
        const stops: ColorGrad['s'] = [];
        for (let i = 0; i < count; i++) {
          const at = cl + 3 + i * 6;
          const o = f2d14(co, at);
          const pal = u16(co, at + 2);
          const alpha = f2d14(co, at + 4);
          // Foreground stops keep the label colour at sample time; the alpha
          // multiplier is stored in the rasteriser's 0..255 convention.
          if (pal === 0xffff) { stops.push({ o, fg: true, a: alpha * 255 }); continue; }
          const c = colorAt(pal);
          stops.push(c ? { o, r: c[0], g: c[1], b: c[2], a: c[3] * alpha } : { o, r: 0, g: 0, b: 0, a: 0 });
        }
        stops.sort((x, y) => x.o - y.o);
        return { e, s: stops };
      };
      const evalColorV1 = (off: number, m: number[], depth: number, onPath: Set<number>): GlyphColorPart[] => {
        if (depth > 30 || off < 0 || off >= co.len || onPath.has(off)) return [];
        const f = u8a(co, off);
        const u24 = (at: number): number => (u8a(co, at) << 16) | (u8a(co, at + 1) << 8) | u8a(co, at + 2);
        const mul = (a: number[], b: number[]): number[] => [
          a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
          a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
          a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
        ];
        const descend = (child: number, mm: number[]): GlyphColorPart[] => {
          onPath.add(off);
          const parts = evalColorV1(child, mm, depth + 1, onPath);
          onPath.delete(off);
          return parts;
        };
        switch (f) {
          case 1: { // PaintColrLayers: layer list entries in bottom-up paint order
            const n = u8a(co, off + 1);
            const first = u32(co, off + 2);
            const layerListOff = u32(co, 18);
            const out: GlyphColorPart[] = [];
            for (let i = 0; i < n; i++) {
              const entry = layerListOff + 4 + (first + i) * 4;
              if (!layerListOff || entry + 4 > co.len) return [];
              out.push(...descend(layerListOff + u32(co, entry), m));
            }
            return out;
          }
          case 2: { // PaintSolid
            const part: GlyphColorPart = { m };
            const pal = u16(co, off + 1);
            const alpha = f2d14(co, off + 3);
            // Foreground paints take the label colour, but their own alpha
            // multiplier still applies — keep it (0..255) on the part.
            if (pal === 0xffff) { part.fg = true; part.a = alpha * 255; }
            else {
              const c = colorAt(pal);
              if (c) { part.r = c[0]; part.g = c[1]; part.b = c[2]; part.a = c[3] * alpha; }
              else { part.r = 0; part.g = 0; part.b = 0; part.a = 0; }
            }
            return [part];
          }
          case 4: case 6: { // PaintLinearGradient / PaintRadialGradient
            const line = readColorLine(off + u24(off + 1));
            if (!line) return [];
            const p: number[] = [];
            for (let i = 0; i < 6; i++) p.push(i16(co, off + 4 + i * 2));
            return [{ m, grad: { k: f === 4 ? 0 : 1, p, e: line.e, s: line.s } }];
          }
          case 10: { // PaintGlyph: colour below, this glyph's outline as the shape
            const parts = descend(off + u24(off + 1), m);
            const gid = u16(co, off + 4);
            const out: GlyphColorPart[] = [];
            for (const p of parts) if (p.gid === undefined) out.push({ ...p, gid });
            return out;
          }
          case 12: { // PaintTransform: Affine2x3 of 16.16 Fixed, order xx,yx,xy,yy,dx,dy
            const tr = off + u24(off + 4);
            if (tr + 24 > co.len) return [];
            const b = co.off + tr;
            const A = [0, 1, 2, 3, 4, 5].map(i => co.dv.getInt32(b + i * 4) / 65536);
            return descend(off + u24(off + 1), mul(m, A));
          }
          case 14: // PaintTranslate: int16 dx, dy
            return descend(off + u24(off + 1), mul(m, [1, 0, 0, 1, i16(co, off + 4), i16(co, off + 6)]));
          case 16: { // PaintScale: F2Dot14 scaleX, scaleY
            const sx = f2d14(co, off + 4), sy = f2d14(co, off + 6);
            return descend(off + u24(off + 1), mul(m, [sx, 0, 0, sy, 0, 0]));
          }
          case 18: { // PaintScaleAroundCenter: F2Dot14 scales, int16 centre
            const sx = f2d14(co, off + 4), sy = f2d14(co, off + 6);
            const cx = i16(co, off + 8), cy = i16(co, off + 10);
            return descend(off + u24(off + 1), mul(m, [sx, 0, 0, sy, cx * (1 - sx), cy * (1 - sy)]));
          }
          default: return []; // Var*, sweep, composite, colr-glyph: unsupported
        }
      };
      // COLR v0 header: version, numBaseGlyphRecords, offsets to the base and
      // layer record arrays, numLayerRecords — v1 keeps this v0 header intact
      // (numBaseGlyphRecords is 0 on v1-only faces) and appends the paint-DAG
      // list offsets after it, so both layouts are read from one header.
      if (co.len < 14) return null;
      const version = u16(co, 0);
      const numBase = u16(co, 2);
      const offBase = u32(co, 4);
      const offLayer = u32(co, 8);
      const numLayer = u16(co, 12);
      if (version > 1) return null;
      const map: GlyphColorMap = new Map();
      if (numBase) {
        if (offBase + numBase * 6 > co.len || offLayer + numLayer * 4 > co.len) return null;
        for (let i = 0; i < numBase; i++) {
          const base = co.off + offBase + i * 6;
          const gid = co.dv.getUint16(base);
          const first = co.dv.getUint16(base + 2);
          const count = co.dv.getUint16(base + 4);
          if (first + count > numLayer) continue; // malformed record: skip glyph
          const layers: GlyphColorLayer[] = [];
          for (let j = 0; j < count; j++) {
            const rec = co.off + offLayer + (first + j) * 4;
            const lgid = co.dv.getUint16(rec);
            const paletteIndex = co.dv.getUint16(rec + 2);
            if (paletteIndex === 0xffff) { layers.push({ gid: lgid, fg: true }); continue; }
            const rgba = colorAt(paletteIndex);
            if (rgba) layers.push({ gid: lgid, r: rgba[0], g: rgba[1], b: rgba[2], a: rgba[3] });
          }
          if (layers.length) map.set(gid, layers);
        }
      }
      if (version === 1 && co.len >= 18) {
        const baseListOff = u32(co, 14);
        if (baseListOff && baseListOff + 4 <= co.len) {
          const countV1 = u32(co, baseListOff);
          if (baseListOff + 4 + countV1 * 6 <= co.len) {
            for (let i = 0; i < countV1; i++) {
              const rec = baseListOff + 4 + i * 6;
              const gid = u16(co, rec);
              const parts = evalColorV1(baseListOff + u32(co, rec + 2), [1, 0, 0, 1, 0, 0], 0, new Set());
              const layers: GlyphColorLayer[] = [];
              for (const p of parts) {
                if (p.gid === undefined) continue;
                const layer: GlyphColorLayer = { gid: p.gid };
                const mm = p.m;
                if (mm[0] !== 1 || mm[1] !== 0 || mm[2] !== 0 || mm[3] !== 1 || mm[4] !== 0 || mm[5] !== 0) layer.m = mm;
                if (p.fg) { layer.fg = true; if (p.a !== undefined) layer.a = p.a; }
                else if (p.grad) layer.grad = p.grad;
                else { layer.r = p.r; layer.g = p.g; layer.b = p.b; layer.a = p.a; }
                layers.push(layer);
              }
              if (layers.length) map.set(gid, layers);
            }
          }
        }
      }
      return map.size ? map : null;
    } catch {
      return null; // colour tables are optional; never fail the face over them
    }
  }

  function parseRuntimeFont(record: RuntimeFontRecord): any | null {
    const id = `${record.family.toLowerCase()}:${record.weight}`;
    if (runtimeParsedFonts.has(id)) {
      const cached = runtimeParsedFonts.get(id) || null;
      record.font = cached;
      if (cached) record.nearest = nearestSamplingFace(cached);
      return cached;
    }
    try {
      const parsed = record.bytes ? GepOpenTypeModule.parse(record.bytes, { lowMemory: true }) : null;
      if (parsed && record.bytes) {
        const colorMap = parseColorFont(record.bytes);
        if (colorMap) parsed.__gepColor = colorMap;
      }
      record.font = parsed;
      record.nearest = nearestSamplingFace(parsed);
      runtimeParsedFonts.set(id, parsed);
      return parsed;
    } catch {
      runtimeParsedFonts.set(id, null);
      return null;
    }
  }
  function runtimeFontCandidates(family: string, weight: number): RuntimeFontRecord[] {
    const wanted = canonicalFontFamily(family);
    return sessionFonts.filter(record => canonicalFontFamily(record.family) === wanted)
      .sort((a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight));
  }
  function ensureRuntimeFont(family: string, weight: number, text: string): RuntimeFontRecord | null {
    const resolutionKey = `${canonicalFontFamily(family)}|${weight}|${text}`;
    if (runtimeFontResolution.has(resolutionKey)) return runtimeFontResolution.get(resolutionKey) || null;
    const candidates = runtimeFontCandidates(family, weight);
    for (const record of candidates) void registerRuntimeFontFace(record);
    for (const record of candidates) {
      const font = parseRuntimeFont(record);
      if (font) {
        const indices = font.stringToGlyphs(text);
        if (!indices.some((glyph: any) => !glyph || glyph.index === 0)) {
          cacheRuntimeFontResolution(resolutionKey, record);
          return record;
        }
      } else {
        cacheRuntimeFontResolution(resolutionKey, record);
        return record;
      }
    }
    cacheRuntimeFontResolution(resolutionKey, null);
    return null;
  }
  function cacheRuntimeFontResolution(key: string, record: RuntimeFontRecord | null): void {
    if (runtimeFontResolution.size >= 4096 && !runtimeFontResolution.has(key)) {
      const oldest = runtimeFontResolution.keys().next().value;
      if (oldest !== undefined) runtimeFontResolution.delete(oldest);
    }
    runtimeFontResolution.set(key, record);
  }
  function invalidateRuntimeFontCaches(): void {
    if (typeof invalidateLabelMetrics === 'function') invalidateLabelMetrics();
    const cache = graphGl.textCache;
    if (cache) cache.clear();
    graphGl.lastSceneKey = '';
    const gAny: any = graphGl as any;
    gAny.lastFpNodeCount = -1;
    gAny.fpCleanAppendCount = 0;
    gAny.lastCheapSceneKey = '';
    gAny.lastSceneKeyFull = '';
    gAny.incValid = false;
    gAny.fpHashValid = false;
    if (typeof queueRender === 'function') queueRender(true);
    scheduleGraphGlRender();
  }
  function runtimeFontAliasFromParsed(font: any): string {
    return String(font?.names?.fontFamily?.en || font?.names?.preferredFamily?.en || font?.names?.fullName?.en || '').trim().slice(0, 80);
  }
  function allAvailableFontFamilies(): string[] {
    return [...new Set([...FONT_FAMILIES, ...detectedSystemFontFamilies, ...sessionFonts.map(face => face.family)])]
      .filter(name => Boolean(String(name).trim()))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }
  function renderAvailableFontList(): void {
    const host = document.getElementById('systemFontList');
    if (!host) return;
    const fragment = document.createDocumentFragment();
    const families = [...new Set([...detectedSystemFontFamilies, ...sessionFonts.map(face => face.family)])]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    for (const family of families) {
      const row = document.createElement('div');
      row.className = 'available-font-row';
      row.setAttribute('role', 'listitem');
      const name = document.createElement('code');
      name.textContent = family;
      const sample = document.createElement('span');
      sample.className = 'available-font-sample';
      sample.textContent = I18N.t('system_font_sample');
      sample.style.fontFamily = `${JSON.stringify(family)}, sans-serif`;
      row.append(name, sample);
      fragment.append(row);
    }
    host.replaceChildren(fragment);
  }
  function renderSessionFontList(): void {
    const host = document.getElementById('sessionFontList');
    if (!host) return;
    host.replaceChildren();
    for (const record of sessionFonts) {
      const row = document.createElement('div');
      row.className = 'session-font-row';
      const label = document.createElement('span');
      label.textContent = `${record.family} · ${record.weight}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn small';
      remove.textContent = I18N.t('session_font_remove');
      remove.addEventListener('click', () => {
        const index = sessionFonts.indexOf(record);
        if (index >= 0) sessionFonts.splice(index, 1);
        if (record.fontFace && document.fonts) document.fonts.delete(record.fontFace);
        runtimeFontResolution.clear(); runtimeParsedFonts.clear();
        renderSessionFontList();
        renderAvailableFontList();
        if (typeof populateStyleSelects === 'function') populateStyleSelects();
        invalidateRuntimeFontCaches();
      });
      row.append(label, remove);
      host.append(row);
    }
  }
  function wireSessionFontControls(): void {
    renderAvailableFontList();
    const scanButton = document.getElementById('scanSystemFonts') as HTMLButtonElement | null;
    if (scanButton && !scanButton.dataset.fontScanWired) {
      scanButton.dataset.fontScanWired = '1';
      scanButton.addEventListener('click', async () => {
        const status = document.getElementById('systemFontStatus');
        const queryLocalFonts = (window as any).queryLocalFonts;
        if (typeof queryLocalFonts !== 'function') {
          if (status) status.textContent = I18N.t('system_fonts_unsupported');
          return;
        }
        scanButton.disabled = true;
        if (status) status.textContent = I18N.t('system_fonts_scanning');
        try {
          const faces = await queryLocalFonts.call(window);
          const families = new Map<string, string>();
          for (const face of faces || []) {
            const family = String(face?.family || '').trim().slice(0, 120);
            const key = canonicalFontFamily(family);
            if (family && key && !families.has(key)) families.set(key, family);
          }
          detectedSystemFontFamilies.splice(0, detectedSystemFontFamilies.length, ...families.values());
          renderAvailableFontList();
          if (typeof populateStyleSelects === 'function') populateStyleSelects();
          if (status) status.textContent = families.size
            ? I18N.t('system_fonts_count', { count: families.size })
            : I18N.t('system_fonts_none');
        } catch {
          if (status) status.textContent = I18N.t('system_fonts_denied');
        } finally {
          scanButton.disabled = false;
        }
      });
    }
    const fileInput = document.getElementById('sessionFontFile') as HTMLInputElement | null;
    if (!fileInput || fileInput.dataset.fontWired) return;
    fileInput.dataset.fontWired = '1';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      const status = document.getElementById('sessionFontStatus');
      if (!file) return;
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error('Font file exceeds 20 MiB');
        const bytes = await file.arrayBuffer();
        let parsed: any = null;
        try { parsed = GepOpenTypeModule.parse(bytes, { lowMemory: true }); } catch { /* WOFF2 and some CFF fonts remain browser-shaped. */ }
        const alias = (document.getElementById('sessionFontFamily') as HTMLInputElement | null)?.value.trim().slice(0, 80);
        const family = alias || runtimeFontAliasFromParsed(parsed) || file.name.replace(/\.[^.]+$/, '').slice(0, 80);
        const weight = Math.max(1, Math.min(1000, Number(parsed?.tables?.os2?.usWeightClass) || 400));
        const forceNearest = Boolean((document.getElementById('sessionFontNearest') as HTMLInputElement | null)?.checked);
        const record: RuntimeFontRecord = { family, weight, font: parsed, bytes, nearest: forceNearest || nearestSamplingFace(parsed) };
        const loaded = await registerRuntimeFontFace(record);
        if (!loaded) {
          if (status) status.textContent = I18N.t('session_font_error');
          return;
        }
        for (let i = sessionFonts.length - 1; i >= 0; i--) {
          if (canonicalFontFamily(sessionFonts[i].family) === canonicalFontFamily(family) && sessionFonts[i].weight === weight) {
            if (sessionFonts[i].fontFace && document.fonts) document.fonts.delete(sessionFonts[i].fontFace);
            sessionFonts.splice(i, 1);
          }
        }
        sessionFonts.push(record);
        runtimeFontResolution.clear(); runtimeParsedFonts.clear();
        renderSessionFontList();
        renderAvailableFontList();
        if (typeof populateStyleSelects === 'function') populateStyleSelects();
        if (status) status.textContent = I18N.t('session_font_ready', { family });
        invalidateRuntimeFontCaches();
      } catch {
        if (status) status.textContent = I18N.t('session_font_error');
      } finally {
        fileInput.value = '';
      }
    });
  }
  // NOTE: glyph rasterisation moved to src/app/22-glyph-tessellation.ts.
  // Supported faces are flattened, triangulated and coverage-rasterised there;
  // the browser's text/path rasteriser is only the explicit fallback.

  type TextGlyphPart = { tex: TextTex; dx: number; dy: number; };
  type TextTex = { tex: WebGLTexture; w: number; h: number; textW: number; pad: number; fontPx: number; u0: number; v0: number; u1: number; v1: number; key: string; lastUse: number; layoutW?: number; layoutH?: number; cropX?: number; cropY?: number; standalone?: boolean; glyphs?: TextGlyphPart[]; glyphRefs?: TextTex[]; glyphCount?: number; glyphComposite?: boolean; opaquePlate?: boolean; canvasSource?: HTMLCanvasElement; sourceX?: number; sourceY?: number; };
  function cropGlyphRasterPixels(pixels: GlyphRasterPixels): { pixels: GlyphRasterPixels; x: number; y: number } | null {
    const { data, width, height } = pixels;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0, i = (y * width) * 4; x < width; x++, i += 4) {
        if (data[i + 3] === 0) continue;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x + 1 > x1) x1 = x + 1;
        if (y + 1 > y1) y1 = y + 1;
      }
    }
    if (x1 <= x0 || y1 <= y0) {
      return { pixels: { data: new Uint8ClampedArray(4), width: 1, height: 1 }, x: 0, y: 0 };
    }
    const croppedWidth = x1 - x0, croppedHeight = y1 - y0;
    if (x0 === 0 && y0 === 0 && croppedWidth === width && croppedHeight === height) return { pixels, x: 0, y: 0 };
    const cropped = new Uint8ClampedArray(croppedWidth * croppedHeight * 4);
    for (let y = 0; y < croppedHeight; y++) {
      const src = ((y0 + y) * width + x0) * 4;
      cropped.set(data.subarray(src, src + croppedWidth * 4), y * croppedWidth * 4);
    }
    return { pixels: { data: cropped, width: croppedWidth, height: croppedHeight }, x: x0, y: y0 };
  }

  type TextAtlasPage = {
    canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: WebGLTexture;
    size: number; x: number; y: number; rowH: number; dirty: boolean;
    dirtyX0: number; dirtyY0: number; dirtyX1: number; dirtyY1: number;
  };
  // Outline-backed labels are rasterized into a bounded set of supersampled
  // size tiers. Several small zoom increments therefore reuse the same cached
  // label raster instead of rebuilding a whole long string on every wheel event. Nearest-sampled/pixel-style faces
  // keep the exact requested size; bitmap-strike selection from font metadata
  // remains a separate requirement and is not implemented by this tiering.
  function glyphRasterTier(targetPx: number, maxPx: number): number {
    const target = Math.max(6, Math.ceil(Number(targetPx) || 6));
    const tier = Math.ceil(6 * Math.pow(1.25, Math.ceil(Math.log(target / 6) / Math.log(1.25))));
    return Math.max(target, Math.min(maxPx, tier));
  }

  // Settled-zoom text resolution. While a zoom preview is in flight the
  // retained label textures are simply magnified by the camera uniform (the
  // fast path in graphGlRender), so a long zoom-in leaves text badly
  // undersampled. That is the right trade mid-gesture, but once the zoom
  // settles the labels must be re-rasterized at the final scale. This decides
  // whether the textures built at `lastPixelScale` (= scale x dpr of the last
  // text build) are stale at `pixelScale`: either the pixel scale moved by
  // more than one wheel notch's worth either way, or a smaller move crossed
  // a glyphRasterTier boundary for the default label sizes (node 13px, edge
  // 12px — the same sizes makeNodeLabelEntry/makeEdgeLabelEntry request), in
  // which case the tier — the size actually rasterized — has changed even
  // though the scale ratio alone looks small.
  const GRAPH_TEXT_SETTLE_RATIO = 1.12;
  function graphTextRasterStale(lastPixelScale: number, pixelScale: number, maxTexPx: number): boolean {
    if (!(lastPixelScale > 0) || !(pixelScale > 0) || !Number.isFinite(lastPixelScale) || !Number.isFinite(pixelScale)) return false;
    const ceiling = maxTexPx > 0 && Number.isFinite(maxTexPx) ? maxTexPx : 2048;
    const tierAt = (labelPx: number, ps: number) => glyphRasterTier(Math.max(6, Math.round(labelPx * ps)), ceiling);
    // Never settle-rasterize INTO the 6px raster floor. Down there a label is
    // drawn at ~3px on screen from a 6px texture: quad geometry stays
    // tier-invariant (tex.w / fontPx is constant across tiers), but 2:1
    // minification without mipmaps makes the painted ink alias erratically
    // (measured across the point-LOD boundary at identical scale: ink width
    // 14px -> 21px), while the retained larger raster minifies smoothly.
    // Keeping the previous texture matches the pre-settle behaviour in this
    // zone; staleness above the floor is still measured against that older
    // build, so zooming back in re-rasterizes as soon as it matters.
    if (tierAt(13, pixelScale) <= 6 && tierAt(12, pixelScale) <= 6) return false;
    const ratio = pixelScale / lastPixelScale;
    if (ratio >= GRAPH_TEXT_SETTLE_RATIO || ratio <= 1 / GRAPH_TEXT_SETTLE_RATIO) return true;
    for (const labelPx of [13, 12]) {
      if (tierAt(labelPx, pixelScale) !== tierAt(labelPx, lastPixelScale)) return true;
    }
    return false;
  }

  class GlTextCache {
    gl: WebGLRenderingContext;
    canvas: HTMLCanvasElement | null;
    ctx: CanvasRenderingContext2D | null;
    private tmpCanvas: HTMLCanvasElement | null = null;
    private standaloneCanvas: HTMLCanvasElement | null = null;
    map: Map<string, TextTex> = new Map();
    // Separate shelf-packed atlas pools for linear and nearest-filtered fonts
    // so all ordinary labels batch into a single draw call and never thrash
    // past an 800-texture cap, while pixel fonts keep NEAREST sampling.
    // Memory ceiling: maxTexSize is clamped to 2048 (not raw MAX_TEXTURE_SIZE),
    // page 0 starts at min(1024, maxTexSize) (4 MiB RGBA), and pages 1..7 are
    // 2048x2048 (16 MiB RGBA) -> worst-case 116 MiB of GL texture per pool
    // (232 MiB if both linear and nearest pools fill all 8 pages), plus a
    // matching 2D backing <canvas> per page for dirty-rect flush(). Typical
    // graphs use a single 1024x1024 page (4 MiB); ~11k unique labels use ~5
    // linear pages. beginFullFrame() clears once page 8 exceeds 90% height.
    linearPages: TextAtlasPage[] = [];
    nearestPages: TextAtlasPage[] = [];
    // Whole-run composition atlases are isolated from the long-lived glyph-mask
    // cache and recycled at outline raster-tier boundaries. This keeps the
    // current zoom tier compact instead of accumulating every label at every
    // historical size and forcing a full cache reset mid-interaction.
    runLinearPages: TextAtlasPage[] = [];
    runNearestPages: TextAtlasPage[] = [];
    runTierKey = '';
    maxRunPagesPerPool = 16;
    maxPagesPerPool = 8;
    maxTexSize = 1024;
    standaloneCount = 0;
    generation = 0;
    frameTick = 0;
    tick = 0;
    disabled = false;
    constructor(gl: WebGLRenderingContext) {
      this.gl = gl;
      try {
        const mt = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 1024;
        this.maxTexSize = Math.max(256, Math.min(2048, mt));
      } catch {
        this.maxTexSize = 1024;
      }
      this.canvas = document.createElement('canvas');
      this.canvas.width = 256; this.canvas.height = 64;
      const ctx = this.canvas.getContext('2d');
      if (!ctx) {
        // 2D canvas not available (e.g. jsdom without canvas package). Disable text
        // rendering but keep the WebGL backend alive for shapes/edges/nodes.
        this.ctx = null;
        this.canvas = null;
        this.disabled = true;
        return;
      }
      this.ctx = ctx;
      if (typeof document.fonts !== 'undefined') document.fonts.addEventListener('loadingdone', this.onFontsLoaded);
    }
    private onFontsLoaded = () => {
      if (this.map.size) invalidateRuntimeFontCaches();
    };
    beginRunTier(key: string) {
      if (key === this.runTierKey) return;
      this.resetRunPages();
      this.runTierKey = key;
      this.generation++;
    }
    private resetRunPages() {
      // Keep the bounded GPU pages allocated across raster tiers. Repacking at
      // (0,0) avoids repeated full-size texImage allocations and driver stalls;
      // old pixels are unreachable because composite map entries are evicted,
      // and each new slot clears its own gutter before it is referenced.
      for (const p of this.runLinearPages) { p.x = 0; p.y = 0; p.rowH = 0; }
      for (const p of this.runNearestPages) { p.x = 0; p.y = 0; p.rowH = 0; }
      for (const [key, entry] of this.map) if (entry.glyphComposite) this.map.delete(key);
    }
    beginFullFrame() {
      // Reclaim atlas memory only between full rebuilds if a pool is saturated
      // (e.g. after many zoom-bucket changes), never mid-frame while labels are
      // still being collected.
      const poolFull = (pool: TextAtlasPage[]) => {
        if (pool.length < this.maxPagesPerPool) return false;
        const last = pool[pool.length - 1];
        return (last.y + last.rowH) > last.size * 0.9;
      };
      if (poolFull(this.linearPages) || poolFull(this.nearestPages)) this.clear();
      this.frameTick = this.tick;
    }
    clear() {
      for (const p of this.linearPages) { try { this.gl.deleteTexture(p.tex); } catch {} }
      for (const p of this.nearestPages) { try { this.gl.deleteTexture(p.tex); } catch {} }
      for (const p of this.runLinearPages) { try { this.gl.deleteTexture(p.tex); } catch {} }
      for (const p of this.runNearestPages) { try { this.gl.deleteTexture(p.tex); } catch {} }
      for (const v of this.map.values()) { if (v.standalone) { try { this.gl.deleteTexture(v.tex); } catch {} } }
      this.linearPages = [];
      this.nearestPages = [];
      this.runLinearPages = [];
      this.runNearestPages = [];
      this.runTierKey = '';
      this.map.clear();
      this.standaloneCount = 0;
      this.generation++;
    }
    dispose() {
      this.clear();
      if (typeof document.fonts !== 'undefined') document.fonts.removeEventListener('loadingdone', this.onFontsLoaded);
    }
    get(key: string): TextTex | null { return this.map.get(key) || null; }
    private addPage(pool: TextAtlasPage[], nearest: boolean, pageLimit = this.maxPagesPerPool): TextAtlasPage | null {
      if (pool.length >= pageLimit) return null;
      // Keep the first page compact (1024px) for fast startup on small graphs;
      // grow subsequent pages up to 2048px so large graphs fit easily.
      const size = pool.length === 0 ? Math.min(1024, this.maxTexSize) : this.maxTexSize;
      const canvas = document.createElement('canvas');
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.clearRect(0, 0, size, size);
      const gl = this.gl;
      const tex = gl.createTexture();
      if (!tex) return null;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const page: TextAtlasPage = { canvas, ctx, tex, size, x: 0, y: 0, rowH: 0, dirty: false, dirtyX0: 1e9, dirtyY0: 1e9, dirtyX1: -1e9, dirtyY1: -1e9 };
      pool.push(page);
      return page;
    }
    private allocFromPool(w: number, h: number, nearest: boolean, pool: TextAtlasPage[], pageLimit: number): { page: TextAtlasPage; x: number; y: number } | null {
      const gutter = 2;
      const W = w + gutter * 2;
      const H = h + gutter * 2;
      if (W > this.maxTexSize || H > this.maxTexSize) return null;
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (W > p.size || H > p.size) continue;
        let nx = p.x, ny = p.y, nrowH = p.rowH;
        if (nx + W > p.size) { nx = 0; ny += nrowH; nrowH = 0; }
        if (ny + H > p.size) continue;
        const x = nx + gutter, y = ny + gutter;
        p.x = nx + W; p.y = ny; p.rowH = H > nrowH ? H : nrowH;
        return { page: p, x, y };
      }
      const p = this.addPage(pool, nearest, pageLimit);
      if (!p || W > p.size || H > p.size) return null;
      const x = gutter, y = gutter;
      p.x = W; p.rowH = H;
      return { page: p, x, y };
    }
    private alloc(w: number, h: number, nearest: boolean): { page: TextAtlasPage; x: number; y: number } | null {
      return this.allocFromPool(w, h, nearest, nearest ? this.nearestPages : this.linearPages, this.maxPagesPerPool);
    }
    private allocRun(w: number, h: number, nearest: boolean): { page: TextAtlasPage; x: number; y: number } | null {
      return this.allocFromPool(w, h, nearest, nearest ? this.runNearestPages : this.runLinearPages, this.maxRunPagesPerPool);
    }
    private markDirty(p: TextAtlasPage, x: number, y: number, w: number, h: number) {
      p.dirty = true;
      if (x < p.dirtyX0) p.dirtyX0 = x;
      if (y < p.dirtyY0) p.dirtyY0 = y;
      if (x + w > p.dirtyX1) p.dirtyX1 = x + w;
      if (y + h > p.dirtyY1) p.dirtyY1 = y + h;
    }
    flush() {
      const gl = this.gl;
      const flushPool = (pool: TextAtlasPage[]) => {
        for (const p of pool) {
          if (!p.dirty) continue;
          gl.bindTexture(gl.TEXTURE_2D, p.tex);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
          const x0 = Math.max(0, Math.floor(p.dirtyX0));
          const y0 = Math.max(0, Math.floor(p.dirtyY0));
          const x1 = Math.min(p.size, Math.ceil(p.dirtyX1));
          const y1 = Math.min(p.size, Math.ceil(p.dirtyY1));
          const dw = x1 - x0, dh = y1 - y0;
          if (typeof gl.texSubImage2D === 'function' && dw > 0 && dh > 0 && (dw < p.size || dh < p.size)) {
            const tmp = this.tmpCanvas || (this.tmpCanvas = document.createElement('canvas'));
            if (tmp.width !== dw) tmp.width = dw;
            if (tmp.height !== dh) tmp.height = dh;
            const tctx = tmp.getContext('2d');
            if (tctx) {
              tctx.clearRect(0, 0, dw, dh);
              tctx.drawImage(p.canvas, x0, y0, dw, dh, 0, 0, dw, dh);
              gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
            } else {
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p.canvas);
            }
          } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p.canvas);
          }
          gl.bindTexture(gl.TEXTURE_2D, null);
          p.dirty = false;
          p.dirtyX0 = 1e9; p.dirtyY0 = 1e9; p.dirtyX1 = -1e9; p.dirtyY1 = -1e9;
        }
      };
      flushPool(this.linearPages);
      flushPool(this.nearestPages);
    }
    private touch(entry: TextTex): TextTex {
      entry.lastUse = this.tick;
      if (entry.glyphs) for (const part of entry.glyphs) part.tex.lastUse = this.tick;
      if (entry.glyphRefs) for (const glyph of entry.glyphRefs) glyph.lastUse = this.tick;
      return entry;
    }
    make(key: string, text: string, fontPx: number, fontFamily: string, color: string, outlineMode: string, outlineColor: string, outlineWidthPx: number, weight = 400, useRasterTier = false, useGlyphCache = false, rasterPhaseX = 0): TextTex | null {
      if (this.disabled || !this.ctx || !this.canvas) return null;
      const requestedFontPx = fontPx;
      let cacheKey = `${key}|weight:${weight}`;
      this.tick++;
      let existing = this.map.get(cacheKey);
      if (existing) return this.touch(existing);
      const opaquePlate = outlineMode === 'plate';
      const ctx = this.ctx;
      const record = ensureRuntimeFont(fontFamily, weight, text);
      const parsed = record ? parseRuntimeFont(record) : null;
      // Supported path: a face we parsed ourselves whose outlines cover every
      // glyph. Anything else takes the explicit Canvas fallback below, with the
      // reason recorded in glyphRasterStats.fallbackReason so the fallback
      // stays visible and bounded instead of silent.
      const outlineProblem = parsed ? fontOutlineProblem(parsed, text) : null;
      const tessFont = parsed && !outlineProblem ? parsed : null;
      if (!tessFont) glyphFallback(!parsed ? (record ? 'face-not-parseable' : 'no-font-face') : (outlineProblem || 'glyph-coverage'));
      if (useRasterTier) {
        const strikes = bitmapFontStrikesForRecord(record);
        let selectedRasterPx = requestedFontPx;
        if (strikes.length) {
          const strike = selectBitmapFontStrike(strikes, requestedFontPx);
          if (strike !== null) selectedRasterPx = strike;
          else glyphFallback('bitmap-strike-too-small');
        } else if (tessFont && !record?.nearest) {
          selectedRasterPx = glyphRasterTier(requestedFontPx, this.maxTexSize);
        }
        if (selectedRasterPx !== requestedFontPx) {
          fontPx = selectedRasterPx;
          const rasterScale = fontPx / requestedFontPx;
          outlineWidthPx *= rasterScale;
          const tierKey = key.replace(`|${requestedFontPx}|`, `|${fontPx}|`)
            .replace(/\|[-+]?\d*\.?\d+(?:e[-+]?\d+)?$/i, `|${outlineWidthPx}`);
          cacheKey = `${tierKey}|weight:${weight}`;
          existing = this.map.get(cacheKey);
          if (existing) return this.touch(existing);
        }
      }
      const family = cssFontFamilyList(fontFamily || 'Inter, sans-serif');
      const font = `${weight} ${fontPx}px ${family}`;
      let cachedGlyphRunWidth: number | null = null;
      if (tessFont && useGlyphCache && outlineMode !== 'plate') {
        const characters = Array.from(String(text || ''));
        if (characters.length >= 8) {
          const pad = Math.ceil(Math.max(2, Math.ceil(fontPx * 0.35) + outlineWidthPx * 1.5 + fontPx * 0.2));
          const h = Math.max(2, Math.ceil(fontPx * 1.6 + pad * 2));
          if (!(h <= this.maxTexSize)) {
            glyphFallback('label-too-large');
            return null;
          }
          const placements: Array<{ glyph: any; x: number; y: number; char: string }> = [];
          let charIndex = 0;
          let advanceWidth = NaN;
          let measuredAdvance = false;
          try {
            // forEachGlyph returns the same kerning-aware advance as
            // getAdvanceWidth while also providing the positions needed below.
            advanceWidth = tessFont.forEachGlyph(String(text || ''), 0, 0, fontPx, { kerning: true }, (glyph: any, gx: number, gy: number) => {
              const char = characters[charIndex++] || '';
              // Long runs remain renderable without a giant label texture:
              // keep positioned glyphs, then use the composite tile when it
              // fits or fall back to one cached mask quad per glyph.
              placements.push({ glyph, x: gx, y: gy, char });
            });
            measuredAdvance = true;
          } catch {}
          const textW = measuredAdvance
            ? Math.ceil(Math.max(1, advanceWidth))
            : Math.ceil(Math.max(1, tessFont.getAdvanceWidth(text, fontPx, { kerning: true })));
          cachedGlyphRunWidth = textW;
          const w = Math.max(2, textW + pad * 2);
          // Only the per-glyph mask height is a single-texture bound. A long
          // label may exceed MAX_TEXTURE_SIZE horizontally; it still has a
          // bounded fallback representation as positioned glyph quads below.
          // forEachGlyph already expands the string into glyphs; its callback
          // count is the required one-code-point-per-glyph check. Unexpected
          // glyph counts still take the existing non-composite fallback.
          if (placements.length === characters.length) {
            const parts: TextGlyphPart[] = [];
            const glyphFamily = canonicalFontFamily(fontFamily);
            const phase = 0;
            const phaseKey = '0';
            let complete = true;
            for (const item of placements) {
              // Cache one local mask per glyph/size/style. The floating
              // placement remains in the quad offset, where linear atlas
              // sampling supplies smooth fractional positioning.
              const glyphKey = `glyph:${glyphFamily}|${weight}|${item.glyph.index}|${item.char}|${fontPx}|${color}|${outlineMode}|${outlineColor}|${outlineWidthPx}|${phaseKey}`;
              const glyphTex = this.make(glyphKey, item.char, fontPx, fontFamily, color, outlineMode, outlineColor, outlineWidthPx, weight, false, false, phase);
              if (!glyphTex) { complete = false; break; }
              parts.push({ tex: glyphTex, dx: item.x, dy: item.y });
            }
            if (complete && parts.length) {
              // Recompose cached per-glyph masks into a single label atlas tile.
              // This keeps zoom-tier tessellation at glyph granularity but avoids
              // submitting one textured quad per character on every camera frame.
              const composable = parts.every(part => part.tex.canvasSource
                && Number.isFinite(part.tex.sourceX) && Number.isFinite(part.tex.sourceY));
              let cropLeft = w, cropTop = h, cropRight = 0, cropBottom = 0;
              if (composable) for (const part of parts) {
                const gx = pad + part.dx + (part.tex.cropX || 0);
                const gy = part.dy + (part.tex.cropY || 0);
                cropLeft = Math.min(cropLeft, Math.floor(gx));
                cropTop = Math.min(cropTop, Math.floor(gy));
                cropRight = Math.max(cropRight, Math.ceil(gx + part.tex.w));
                cropBottom = Math.max(cropBottom, Math.ceil(gy + part.tex.h));
              }
              cropLeft = Math.max(0, Math.min(w - 1, cropLeft));
              cropTop = Math.max(0, Math.min(h - 1, cropTop));
              cropRight = Math.max(cropLeft + 1, Math.min(w, cropRight));
              cropBottom = Math.max(cropTop + 1, Math.min(h, cropBottom));
              const compositeW = cropRight - cropLeft, compositeH = cropBottom - cropTop;
              const slot = composable ? this.allocRun(compositeW, compositeH, Boolean(record?.nearest)) : null;
              if (slot) {
                const { page, x, y } = slot;
                // Glyph masks live in the separate long-lived atlas pools, so
                // composite straight into the run page. This avoids clearing a
                // full-size scratch canvas and an extra full-label drawImage.
                page.ctx.save();
                page.ctx.setTransform(1, 0, 0, 1, 0, 0);
                page.ctx.clearRect(x - 2, y - 2, compositeW + 4, compositeH + 4);
                for (const part of parts) {
                  const glyph = part.tex;
                  page.ctx.drawImage(glyph.canvasSource!, glyph.sourceX!, glyph.sourceY!, glyph.w, glyph.h,
                    x + pad + part.dx + (glyph.cropX || 0) - cropLeft,
                    y + part.dy + (glyph.cropY || 0) - cropTop,
                    glyph.w, glyph.h);
                }
                page.ctx.restore();
                this.markDirty(page, x - 2, y - 2, compositeW + 4, compositeH + 4);
                // The composite only needs to keep its unique source masks hot;
                // retaining a positioned object for every repeated character
                // inflated per-tier garbage and cache memory.
                const glyphRefs: TextTex[] = [];
                for (const part of parts) if (!glyphRefs.includes(part.tex)) glyphRefs.push(part.tex);
                const entry: TextTex = {
                  tex: page.tex, w: compositeW, h: compositeH, textW, pad, fontPx,
                  u0: x / page.size, v0: y / page.size,
                  u1: (x + compositeW) / page.size, v1: (y + compositeH) / page.size,
                  key: cacheKey, lastUse: this.tick, layoutW: w, layoutH: h, cropX: cropLeft, cropY: cropTop, glyphRefs, glyphCount: parts.length, glyphComposite: true, opaquePlate,
                  canvasSource: page.canvas, sourceX: x, sourceY: y,
                };
                this.map.set(cacheKey, entry);
                return entry;
              }
              const first = parts[0].tex;
              const entry: TextTex = {
                tex: first.tex, w, h, textW, pad, fontPx,
                u0: first.u0, v0: first.v0, u1: first.u1, v1: first.v1,
                key: cacheKey, lastUse: this.tick, glyphs: parts, opaquePlate,
              };
              this.map.set(cacheKey, entry);
              return entry;
            }
          }
        }
      }
      let metrics: TextMetrics | null = null;
      if (!tessFont) {
        ctx.font = font;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        metrics = ctx.measureText(text);
      }
      // Advances and kerning come from the face itself on the supported path,
      // exactly as the previous vector path did, so placement is unchanged.
      const textW = cachedGlyphRunWidth ?? Math.ceil(Math.max(1, tessFont
        ? tessFont.getAdvanceWidth(text, fontPx, { kerning: true })
        : ((metrics && typeof metrics.width === 'number') ? metrics.width : text.length * fontPx * 0.6)));
      const overhang = tessFont
        ? Math.ceil(fontPx * 0.35)
        : Math.max((metrics && metrics.actualBoundingBoxLeft) || 0, ((metrics && metrics.actualBoundingBoxRight) || 0) - textW);
      let pad = Math.ceil(Math.max(2, overhang + outlineWidthPx * 1.5 + fontPx * 0.2));
      let w = Math.max(2, textW + pad * 2);
      let h = Math.max(2, Math.ceil(fontPx * 1.6 + pad * 2));
      let layoutW = w, layoutH = h;
      // Bounded whole-label path: the box must fit a texture (maxTexSize is
      // clamped to 2048) before anything is allocated for it. Without this
      // preflight a long label at deep zoom or high DPR could size the raster
      // intermediates and standalone backing canvas from the raw box. Parsed
      // outline fonts with glyph caching take the per-symbol path above and
      // remain renderable when their total run is wider than one texture. The negated
      // comparisons also reject NaN dimensions.
      if (!(w <= this.maxTexSize) || !(h <= this.maxTexSize) || !(w * h <= this.maxTexSize * this.maxTexSize)) {
        glyphFallback('label-too-large');
        return null;
      }
      const nearest = Boolean(record?.nearest);
      const wantOutline = outlineMode === 'outline' && outlineWidthPx > 0;

      // Tessellated pixels for this box: contours -> triangles -> analytic
      // coverage -> RGBA. Null means the Canvas fallback paints below.
      let tessPixels: GlyphRasterPixels | null = null;
      if (tessFont) {
        const baseline = h / 2 + ((tessFont.ascender + tessFont.descender) / 2) * fontPx / tessFont.unitsPerEm;
        if (Number.isFinite(baseline)) {
          const toRgba255 = (value: string, fallbackColor: string): [number, number, number, number] => {
            const c = parseCssColorToRgba(value, fallbackColor);
            return [c[0] * 255, c[1] * 255, c[2] * 255, c[3] * 255];
          };
          tessPixels = rasterizeTessellatedGlyphText({
            font: tessFont,
            text,
            fontPx,
            width: w,
            height: h,
            originX: pad + (Number.isFinite(rasterPhaseX) ? rasterPhaseX : 0),
            originY: baseline,
            fill: toRgba255(color || '#f8fafc', '#f8fafc'),
            outline: wantOutline ? toRgba255(outlineColor || '#020617', '#020617') : null,
            outlineWidth: wantOutline ? outlineWidthPx : 0,
          });
        }
        if (!tessPixels) glyphFallback('tessellate-failed');
      }
      let cropX = 0, cropY = 0;
      if (tessPixels) {
        const cropped = cropGlyphRasterPixels(tessPixels);
        if (cropped) {
          tessPixels = cropped.pixels;
          cropX = cropped.x;
          cropY = cropped.y;
          w = tessPixels.width;
          h = tessPixels.height;
        }
      }
      if (opaquePlate) {
        // Bake the opaque plate into the label texture, so a single text quad
        // draws both background and ink (without a separate plate pass).
        const rasterPad = pad;
        const plateDpr = Math.max(1, graphGl.lastDpr || 1);
        const cellPad = Math.ceil(Math.max(2 * plateDpr, outlineWidthPx * 0.8));
        const cellW = Math.max(2, Math.ceil(textW) + cellPad * 2);
        const cellH = Math.max(2, Math.ceil(fontPx * 1.6) + cellPad * 2);
        const bg = parseCssColorToRgba(outlineColor || '#020617', '#020617');
        const pixels = new Uint8ClampedArray(cellW * cellH * 4);
        const br = Math.round(bg[0] * 255), bgc = Math.round(bg[1] * 255), bb = Math.round(bg[2] * 255);
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = br; pixels[i + 1] = bgc; pixels[i + 2] = bb; pixels[i + 3] = 255;
        }
        let source = tessPixels;
        if (!source) {
          const glyphCanvas = document.createElement('canvas');
          glyphCanvas.width = w; glyphCanvas.height = h;
          const glyphCtx = glyphCanvas.getContext('2d');
          if (glyphCtx) {
            glyphCtx.font = font;
            glyphCtx.textBaseline = 'middle';
            glyphCtx.textAlign = 'left';
            glyphCtx.fillStyle = color || '#f8fafc';
            glyphCtx.fillText(text, pad, h / 2);
            const image = glyphCtx.getImageData(0, 0, w, h);
            source = { data: image.data, width: w, height: h };
          }
        }
        if (source) {
          const src = source.data;
          for (let sy = 0; sy < source.height; sy++) {
            const dy = sy + cropY - rasterPad + cellPad;
            if (dy < 0 || dy >= cellH) continue;
            for (let sx = 0; sx < source.width; sx++) {
              const dx = sx + cropX - rasterPad + cellPad;
              if (dx < 0 || dx >= cellW) continue;
              const si = (sy * source.width + sx) * 4, di = (dy * cellW + dx) * 4;
              const a = src[si + 3] / 255, keep = 1 - a;
              pixels[di] = Math.round(src[si] * a + br * keep);
              pixels[di + 1] = Math.round(src[si + 1] * a + bgc * keep);
              pixels[di + 2] = Math.round(src[si + 2] * a + bb * keep);
            }
          }
          tessPixels = { data: pixels, width: cellW, height: cellH };
        }
        w = cellW; h = cellH; pad = cellPad; layoutW = cellW; layoutH = cellH; cropX = 0; cropY = 0;
      }
      // Staging only: the pixels were produced by the tessellation rasteriser,
      // putImageData merely copies them into the atlas/standalone backing store
      // that flush() uploads to WebGL.
      const blitTessellated = (c2: CanvasRenderingContext2D, absX: number, absY: number): boolean => {
        if (!tessPixels) return false;
        const image = glyphImageData(c2, tessPixels.data, tessPixels.width, tessPixels.height);
        if (!image) { glyphFallback('pixel-staging'); return false; }
        c2.putImageData(image, absX, absY);
        glyphRasterStats.tessellated++;
        return true;
      };

      const paintGlyph = (c2: CanvasRenderingContext2D) => {
        // Explicit fallback for faces without obtainable outlines only.
        c2.font = font;
        c2.textBaseline = 'middle';
        c2.textAlign = 'left';
        const x = pad;
        const y = h / 2;
        if (outlineMode === 'plate') {
          c2.fillStyle = outlineColor || '#020617';
          c2.fillRect(0, 0, w, h);
        } else if (wantOutline) {
          c2.lineJoin = 'round';
          c2.miterLimit = 2;
          c2.strokeStyle = outlineColor || '#020617';
          c2.lineWidth = outlineWidthPx;
          c2.strokeText(text, x, y);
        }
        c2.fillStyle = color || '#f8fafc';
        c2.fillText(text, x, y);
      };

      const slot = (w <= 512 && h <= 256) ? this.alloc(w, h, nearest) : null;
      if (slot) {
        const { page: p, x: ox, y: oy } = slot;
        p.ctx.save();
        p.ctx.setTransform(1, 0, 0, 1, 0, 0);
        p.ctx.clearRect(ox - 2, oy - 2, w + 4, h + 4);
        if (!blitTessellated(p.ctx, ox, oy)) {
          p.ctx.beginPath();
          p.ctx.rect(ox, oy, w, h);
          p.ctx.clip();
          p.ctx.translate(ox, oy);
          paintGlyph(p.ctx);
        }
        p.ctx.restore();
        this.markDirty(p, ox - 2, oy - 2, w + 4, h + 4);
        const entry: TextTex = {
          tex: p.tex, w, h, textW, pad, fontPx,
          u0: ox / p.size, v0: oy / p.size,
          u1: (ox + w) / p.size, v1: (oy + h) / p.size,
          key: cacheKey, lastUse: this.tick, layoutW, layoutH, cropX, cropY, standalone: false, opaquePlate,
          canvasSource: p.canvas, sourceX: ox, sourceY: oy,
        };
        this.map.set(cacheKey, entry);
        return entry;
      }

      // Fallback for oversized labels or when the atlas pool is full.
      const sc = this.standaloneCanvas || (this.standaloneCanvas = document.createElement('canvas'));
      if (sc.width !== w) sc.width = w;
      if (sc.height !== h) sc.height = h;
      const c2 = sc.getContext('2d');
      if (!c2) return null;
      c2.clearRect(0, 0, w, h);
      if (!blitTessellated(c2, 0, 0)) paintGlyph(c2);
      const gl = this.gl;
      const tex = gl.createTexture();
      if (!tex) return null;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      // Upload premultiplied: the canvas backing store is premultiplied, the
      // shader outputs premultiplied colour and the blend is
      // ONE, ONE_MINUS_SRC_ALPHA. Un-premultiplying here (flag 0) made every
      // partial-alpha texel blend at full brightness (halo fringes).
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sc);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const entry: TextTex = { tex, w, h, textW, pad, fontPx, u0: 0, v0: 0, u1: 1, v1: 1, key: cacheKey, lastUse: this.tick, layoutW, layoutH, cropX, cropY, standalone: true, opaquePlate };
      this.map.set(cacheKey, entry);
      this.standaloneCount++;
      const standaloneCap = Math.max(800, (typeof state !== 'undefined' ? (state.nodes.length + state.edges.length) * 2 : 0));
      if (this.standaloneCount > standaloneCap) {
        const old: TextTex[] = [];
        for (const v of this.map.values()) { if (v.standalone && v.lastUse <= this.frameTick) old.push(v); }
        old.sort((a, b) => a.lastUse - b.lastUse);
        const drop = Math.min(200, old.length);
        for (let i = 0; i < drop; i++) {
          try { gl.deleteTexture(old[i].tex); } catch {}
          this.map.delete(old[i].key);
          this.standaloneCount--;
        }
        if (drop > 0) this.generation++;
      }
      return entry;
    }
  }

  type ShapeAtlasEntry = { tex: WebGLTexture; page: number; u0:number; v0:number; u1:number; v1:number; w:number; h:number; lastUse:number; key:string; };
  type ShapeAtlasPage = {
    canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: WebGLTexture;
    x: number; y: number; rowH: number; dirty: boolean;
    // Dirty rectangle (inclusive-exclusive), kept so flush() can upload only
    // the changed area instead of the whole 1024x1024 page.
    dirtyX0: number; dirtyY0: number; dirtyX1: number; dirtyY1: number;
  };
  class GlShapeAtlas {
    gl: WebGLRenderingContext;
    // Sprites are capped at 512px and alloc() needs a 2px gutter on each edge.
    // A 520² clamped/linear page fits the maximum sprite while using ~1/4 the
    // RGBA texels of the former 1024² page; per-sprite raster scale is unchanged.
    pageSize = 520;
    maxPages = 8;
    pages: ShapeAtlasPage[] = [];
    map: Map<string, ShapeAtlasEntry> = new Map();
    tick = 0;
    generation = 0;
    disabled = false;
    private tmpCanvas: HTMLCanvasElement | null = null;
    constructor(gl: WebGLRenderingContext) {
      this.gl = gl;
      this.addPage();
    }
    clear() {
      this.generation++;
      for (const p of this.pages) { try { this.gl.deleteTexture(p.tex); } catch {} }
      this.pages = [];
      this.map.clear();
      this.addPage();
    }
    private addPage() {
      const canvas = document.createElement('canvas');
      canvas.width = this.pageSize; canvas.height = this.pageSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) { this.disabled = true; return null; }
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 4, 4);
      const tex = this.gl.createTexture();
      if (!tex) { this.disabled = true; return null; }
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      // Premultiplied upload to match the premultiplied shader/blend path
      // (see GlTextCache.make).
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.pageSize, this.pageSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const page: ShapeAtlasPage = { canvas, ctx, tex, x: 4, y: 0, rowH: 4, dirty: true, dirtyX0: 0, dirtyY0: 0, dirtyX1: 4, dirtyY1: 4 };
      this.pages.push(page);
      return page;
    }
    alloc(w: number, h: number) {
      const pad = 2;
      const W = Math.ceil(w) + pad * 2;
      const H = Math.ceil(h) + pad * 2;
      if (W > this.pageSize || H > this.pageSize) return null;
      for (let i = 0; i < this.pages.length; i++) {
        const p = this.pages[i];
        let nx = p.x, ny = p.y, nrowH = p.rowH;
        if (nx + W > this.pageSize) { nx = 0; ny += nrowH; nrowH = 0; }
        if (ny + H > this.pageSize) continue;
        const x = nx + pad, y = ny + pad;
        p.x = nx + W; p.y = ny; p.rowH = Math.max(nrowH, H);
        return { pageIndex: i, x, y, W, H };
      }
      // Add a new page if we haven't exceeded the cap.
      if (this.pages.length >= this.maxPages) return null;
      const p = this.addPage();
      if (!p) return null;
      const i = this.pages.length - 1;
      if (p.x + W > this.pageSize) { p.x = 0; p.y += p.rowH; p.rowH = 0; }
      if (p.y + H > this.pageSize) return null;
      const x = p.x + pad, y = p.y + pad;
      p.x += W; p.rowH = Math.max(p.rowH, H);
      return { pageIndex: i, x, y, W, H };
    }
    markDirty(p: ShapeAtlasPage, x: number, y: number, w: number, h: number) {
      p.dirty = true;
      if (x < p.dirtyX0) p.dirtyX0 = x;
      if (y < p.dirtyY0) p.dirtyY0 = y;
      if (x + w > p.dirtyX1) p.dirtyX1 = x + w;
      if (y + h > p.dirtyY1) p.dirtyY1 = y + h;
    }
    flush() {
      const gl = this.gl;
      for (const p of this.pages) {
        if (!p.dirty) continue;
        gl.bindTexture(gl.TEXTURE_2D, p.tex);
        // Premultiplied upload to match the premultiplied shader/blend path
        // (see GlTextCache.make).
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
        const x0 = Math.max(0, Math.floor(p.dirtyX0));
        const y0 = Math.max(0, Math.floor(p.dirtyY0));
        const x1 = Math.min(this.pageSize, Math.ceil(p.dirtyX1));
        const y1 = Math.min(this.pageSize, Math.ceil(p.dirtyY1));
        const dw = x1 - x0, dh = y1 - y0;
        if (typeof gl.texSubImage2D === 'function' && dw > 0 && dh > 0 && (dw < this.pageSize || dh < this.pageSize)) {
          // Upload just the dirty rectangle: crop through a scratch canvas and
          // texSubImage it. A full-page texImage2D re-uploads 4MB per page.
          const tmp = this.tmpCanvas || (this.tmpCanvas = document.createElement('canvas'));
          tmp.width = dw; tmp.height = dh;
          const tctx = tmp.getContext('2d');
          if (tctx) {
            tctx.clearRect(0, 0, dw, dh);
            tctx.drawImage(p.canvas, x0, y0, dw, dh, 0, 0, dw, dh);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
          } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p.canvas);
          }
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p.canvas);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        p.dirty = false;
        p.dirtyX0 = 1e9; p.dirtyY0 = 1e9; p.dirtyX1 = -1e9; p.dirtyY1 = -1e9;
      }
    }
  }

  let shapeAtlas: GlShapeAtlas | null = null;
  function getShapeAtlas(): GlShapeAtlas | null {
    if (shapeAtlas && shapeAtlas.gl === graphGl.gl && !shapeAtlas.disabled) return shapeAtlas;
    if (!graphGl.gl) return null;
    try { shapeAtlas = new GlShapeAtlas(graphGl.gl); } catch { shapeAtlas = null; }
    return shapeAtlas;
  }

  function drawNodeShapePath(ctx: CanvasRenderingContext2D, shape: string, cx: number, cy: number, w: number, h: number) {
    const hw = w/2, hh = h/2;
    ctx.beginPath();
    if (shape === 'circle' || shape === 'ellipse') {
      if (typeof (ctx as any).ellipse === 'function') {
        ctx.ellipse(cx, cy, Math.max(0.5,hw), Math.max(0.5,hh), 0, 0, Math.PI*2);
      } else {
        // Fallback for environments without ellipse()
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(Math.max(0.5,hw), Math.max(0.5,hh));
        ctx.arc(0, 0, 1, 0, Math.PI*2);
        ctx.restore();
      }
    } else if (shape === 'diamond') {
      ctx.moveTo(cx, cy-hh); ctx.lineTo(cx+hw, cy); ctx.lineTo(cx, cy+hh); ctx.lineTo(cx-hw, cy); ctx.closePath();
    } else if (shape === 'triangleUp') {
      ctx.moveTo(cx, cy-hh); ctx.lineTo(cx+hw, cy+hh); ctx.lineTo(cx-hw, cy+hh); ctx.closePath();
    } else if (shape === 'triangleDown') {
      ctx.moveTo(cx, cy+hh); ctx.lineTo(cx+hw, cy-hh); ctx.lineTo(cx-hw, cy-hh); ctx.closePath();
    } else if (shape === 'hexagon') {
      const q=w/4;
      ctx.moveTo(cx-hw+q, cy-hh); ctx.lineTo(cx+hw-q, cy-hh); ctx.lineTo(cx+hw, cy);
      ctx.lineTo(cx+hw-q, cy+hh); ctx.lineTo(cx-hw+q, cy+hh); ctx.lineTo(cx-hw, cy); ctx.closePath();
    } else if (shape === 'square' || shape === 'rect') {
      ctx.rect(cx-hw, cy-hh, w, h);
    } else if (shape === 'roundrect' || shape === 'rounded') {
      const r = Math.min(10, hw, hh);
      if (typeof (ctx as any).roundRect === 'function') {
        (ctx as any).roundRect(cx-hw, cy-hh, w, h, r);
      } else {
        ctx.moveTo(cx-hw+r, cy-hh);
        ctx.arcTo(cx+hw, cy-hh, cx+hw, cy+hh, r);
        ctx.arcTo(cx+hw, cy+hh, cx-hw, cy+hh, r);
        ctx.arcTo(cx-hw, cy+hh, cx-hw, cy-hh, r);
        ctx.arcTo(cx-hw, cy-hh, cx+hw, cy-hh, r);
        ctx.closePath();
      }
    } else {
      // default: ellipse/circle (matches mesh fallback)
      if (typeof (ctx as any).ellipse === 'function') {
        ctx.ellipse(cx, cy, Math.max(0.5,hw), Math.max(0.5,hh), 0, 0, Math.PI*2);
      } else {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(Math.max(0.5,hw), Math.max(0.5,hh));
        ctx.arc(0, 0, 1, 0, Math.PI*2);
        ctx.restore();
      }
    }
  }

  const SHAPE_ATLAS_VECTOR_PS = 999;
  function quantizeShapePs(pixelScale: number): number {
    if (pixelScale <= 0.5) return 0.5;
    // Round up so atlas bitmaps never drop below native device resolution.
    if (pixelScale <= 4) return Math.ceil(pixelScale * 4) / 4;
    if (pixelScale <= 8) return Math.ceil(pixelScale * 2) / 2;
    return SHAPE_ATLAS_VECTOR_PS;
  }

  function getShapeAtlasEntry(shape: string, w: number, h: number, fillCss: string, strokeCss: string, strokeW: number, strokeStyle: string, selected: boolean, pixelScale: number): ShapeAtlasEntry | null {
    const ps = quantizeShapePs(pixelScale);
    if (ps > 8) return null;
    const atlas = getShapeAtlas();
    if (!atlas || atlas.disabled) return null;
    // Quantize to reduce atlas explosion (nodes often share sizes/styles).
    const qw = Math.max(4, Math.round(w * 2) / 2);
    const qh = Math.max(4, Math.round(h * 2) / 2);
    const qsw = Math.round(strokeW * 10) / 10;
    // Rasterize at or above screen resolution (quantized) so shapes stay crisp when zoomed.
    const key = `s:${shape}|${qw}x${qh}|f:${fillCss}|st:${strokeCss}|sw:${qsw}|ss:${strokeStyle||'solid'}|sel:${selected?1:0}|ps:${ps}`;
    const existing = atlas.map.get(key);
    if (existing) { existing.lastUse = ++atlas.tick; return existing; }

    // Bound the sprite to the actual stroke/selection extents plus two raster
    // pixels of antialias/filter safety. The former 1.5x stroke + fixed
    // selection padding left a large transparent border that the masked-tri
    // shader still had to rasterize.
    const padW = Math.max(2 / ps, qsw * 0.5 + 2 / ps, selected ? 5 + 2 / ps : 0);
    const worldW = qw + padW * 2;
    const worldH = qh + padW * 2;
    let bw = Math.max(4, Math.ceil(worldW * ps));
    let bh = Math.max(4, Math.ceil(worldH * ps));
    // Fall back to GPU vector geometry instead of downscaling oversized bitmaps.
    const MAX_TEX = 512;
    const hasVectorFallback = shape !== 'roundrect' && shape !== 'rounded';
    if (hasVectorFallback && (bw > MAX_TEX || bh > MAX_TEX)) return null;
    const cap = Math.min(1, MAX_TEX / Math.max(bw, bh));
    const rs = ps * cap;
    bw = Math.max(4, Math.ceil(worldW * rs));
    bh = Math.max(4, Math.ceil(worldH * rs));

    // Allocate space in atlas. alloc() adds its own 2px gutter.
    const slot = (atlas as any).alloc(bw, bh);
    if (!slot) return null;
    const p = atlas.pages[slot.pageIndex];
    const ox = slot.x; // inner origin (alloc already inset by its pad)
    const oy = slot.y;
    p.ctx.save();
    // Clear the full reserved block (including gutter) to avoid edge bleeding.
    p.ctx.setTransform(1, 0, 0, 1, 0, 0);
    p.ctx.clearRect(ox - 2, oy - 2, bw + 4, bh + 4);
    // Draw in world units scaled to bitmap pixels.
    p.ctx.translate(ox + bw / 2, oy + bh / 2);
    p.ctx.scale(rs, rs);

    // selection ring
    if (selected) {
      p.ctx.save();
      drawNodeShapePath(p.ctx, shape, 0, 0, qw + 6, qh + 6);
      p.ctx.strokeStyle = 'rgba(34,211,238,0.95)';
      p.ctx.lineWidth = 4;
      p.ctx.setLineDash([]);
      p.ctx.stroke();
      p.ctx.restore();
    }
    // fill
    drawNodeShapePath(p.ctx, shape, 0, 0, qw, qh);
    p.ctx.fillStyle = fillCss || '#0ea5e9';
    p.ctx.fill();
    // stroke
    if (qsw > 0 && strokeStyle !== 'none') {
      p.ctx.strokeStyle = strokeCss || '#94a3b8';
      p.ctx.lineWidth = qsw;
      if (strokeStyle && strokeStyle !== 'solid') {
        const dash = edgeDashPatternFor(strokeStyle, qsw) || [4, 2];
        try { p.ctx.setLineDash(dash.map((v: number) => Math.max(0.5, v * qsw))); } catch {}
      } else {
        try { p.ctx.setLineDash([]); } catch {}
      }
      p.ctx.stroke();
      try { p.ctx.setLineDash([]); } catch {}
    }
    p.ctx.restore();
    atlas.markDirty(p, ox - 2, oy - 2, bw + 4, bh + 4);
    const entry: ShapeAtlasEntry = {
      tex: p.tex, page: slot.pageIndex,
      u0: ox / atlas.pageSize, v0: oy / atlas.pageSize,
      u1: (ox + bw) / atlas.pageSize, v1: (oy + bh) / atlas.pageSize,
      w: worldW, h: worldH, lastUse: atlas.tick, key
    };
    atlas.map.set(key, entry);
    // Simple eviction of map entries (texture space is not reclaimed; page count is bounded by alloc).
    if (atlas.map.size > 1500) {
      const entries = [...atlas.map.values()].sort((a, b) => a.lastUse - b.lastUse);
      for (let i = 0; i < 400 && i < entries.length; i++) atlas.map.delete(entries[i].key);
    }
    return entry;
  }

  function drawAtlasQuad(builder: GlMeshBuilder, cx: number, cy: number, w: number, h: number, entry: ShapeAtlasEntry, alpha=1) {
    const hw = w/2, hh = h/2;
    const x0=cx-hw, y0=cy-hh, x1=cx+hw, y1=cy+hh;
    // The fragment shader multiplies the (premultiplied) texture by this tint
    // and outputs the result as premultiplied colour, so the tint has to be
    // premultiplied too: a straight [a,a,a,a] darkens every node to a quarter
    // of its brightness with the canvas' ONE, ONE_MINUS_SRC_ALPHA blending.
    const c:[number,number,number,number] = [alpha,alpha,alpha,alpha];
    // use uvs from atlas; tint is stored once in the palette, not on each vertex.
    builder.pushVert(x0,y0,c,entry.u0,entry.v0);
    builder.pushVert(x1,y0,c,entry.u1,entry.v0);
    builder.pushVert(x1,y1,c,entry.u1,entry.v1);
    builder.pushVert(x0,y0,c,entry.u0,entry.v0);
    builder.pushVert(x1,y1,c,entry.u1,entry.v1);
    builder.pushVert(x0,y1,c,entry.u0,entry.v1);
  }

  function mapRenderPointToCss(_m: GraphCameraMapping, x: number, y: number): { x: number; y: number } {
    // VBO coords are render-space; the GL uniform maps render-space -> clip.
    return { x, y };
  }
  function mapRenderLenToCss(_m: GraphCameraMapping, v: number): number {
    return v;
  }

  function cssLineWidth(_m: GraphCameraMapping, worldUnits: number): number {
    // World units -> render-space units (camera scale is in the GL uniform).
    // Kept in render space so the stroke width scales WITH the camera like SVG
    // does; screen-pixel conversion here would make edges shrink with zoom.
    return Math.max(0, worldUnits * glRs());
  }

  type GlBufSeg = { vbo: WebGLBuffer|null; data: Float32Array|null; gpuBytes:number; vertCount:number; key:string; opaqueCacheDirty?: boolean; opaqueCacheKnown?: boolean; opaqueCacheValue?: boolean; indexMaxDirty?: boolean; indexMaxKnown?: boolean; indexMaxCache?: number; elementBuffer?: WebGLBuffer|null; indexData?: Uint32Array|null; indexData16?: Uint16Array|null; indexGpuBytes?: number; indexCount?: number; indexDirty?: boolean; indexDirtyRanges?: number[]; fallbackVbo?: WebGLBuffer|null; fallbackData?: Float32Array|null; fallbackGpuBytes?: number; fallbackElementBuffer?: WebGLBuffer|null; fallbackIndexData?: Uint16Array|null; fallbackIndexGpuBytes?: number; };
  type GlNodeQuadSeg = { vbo: WebGLBuffer|null; data: Float32Array|null; gpuBytes:number; vertCount:number; key:string; nodeSlot: Map<string,number>; slots:number; itemCount:number; };
  type GraphGlRenderer = {
    opacityScanCalls: number;
    opacityScanVertices: number;
    indexScanCalls: number;
    indexScanEntries: number;
    canvas: HTMLCanvasElement | null;
    gl: WebGLRenderingContext | null;
    prog: GlProg | null;
    solidProg: GlProg | null;
    textBatchProg: GlTextBatchProg | null;
    textBatchTextureBuffer: WebGLBuffer | null;
    textBatchTextureData: Float32Array | null;
    textBatchTextureSignature: string;
    textBatchTexturesOpaque: boolean;
    textBatchTextures: WebGLTexture[];
    textBatchTextureUnits: number[];
    vbo: WebGLBuffer | null; // legacy/shared temp
    textCache: GlTextCache | null;
    textBuilder: GlMeshBuilder;
    shapeBuilder: GlMeshBuilder;
    ready: boolean;
    contextLost: boolean;
    lastDpr: number;
    lastW: number;
    lastH: number;
    onLost: ((e: Event) => void) | null;
    onRestored: ((e: Event) => void) | null;
    // retained geometry buffers (edited by range when possible)
    isWebGL2: boolean;
    gridLineProg: GlGridLineProg | null;
    gridFragProg: GlGridFragProg | null;
    gridSeg: GlBufSeg;
    edgesSeg: GlBufSeg;
    edgeSelSeg: GlBufSeg;
    nodeSolidSeg: GlBufSeg;
    nodeMixSeg: GlBufSeg;
    overlaySeg: GlBufSeg;
    nodeQuadSeg: GlNodeQuadSeg;
    nodeQuadIndexBuffer: WebGLBuffer | null;
    nodeQuadIndexData: Uint16Array;
    nodeQuadIndexBytes: number;
    textIndexBuffer: WebGLBuffer | null;
    textIndexData: Uint16Array;
    textIndexBytes: number;
    textSeg: GlBufSeg;
  };

  function makeGlSeg(): GlBufSeg { return { vbo:null, data:null, gpuBytes:0, vertCount:0, key:'', opaqueCacheDirty:true, opaqueCacheKnown:false, opaqueCacheValue:false, indexMaxDirty:true, indexMaxKnown:false, indexMaxCache:0 }; }
  function makeGlNodeQuadSeg(): GlNodeQuadSeg { return { vbo:null, data:null, gpuBytes:0, vertCount:0, key:'', nodeSlot:new Map(), slots:0, itemCount:0 }; }

  const graphGl: GraphGlRenderer & { lastSceneKey:string; lastCameraKey:string; lastZoomKey:string; lastQuadTexBySlot: Array<WebGLTexture|null>; lastQuadVisibleBySlot: Uint8Array|null; lastNodeCount:number; lastQuadSlotCount:number; lastTextBatches: Array<{tex:WebGLTexture; startVert:number; vertCount:number; opaque?:boolean}>; nodeMixBatches: Array<{tex:WebGLTexture|null; startIndex:number; indexCount:number}>; nodeMixNodeMeta: Array<{id:string; startVert:number; vertexCount:number; startIndex:number; indexCount:number; tex:WebGLTexture|null}>; nodeMixDirty:boolean; nodeMixDirtyIds:Set<string>; } = {
    opacityScanCalls: 0, opacityScanVertices: 0,
    indexScanCalls: 0, indexScanEntries: 0,
    canvas: null, gl: null, prog: null, solidProg: null, textBatchProg: null,
    textBatchTextureBuffer: null, textBatchTextureData: null, textBatchTextureSignature: '', textBatchTexturesOpaque: false, textBatchTextures: [], textBatchTextureUnits: [],
    vbo: null, textCache: null,
    textBuilder: new GlMeshBuilder(1024, true), shapeBuilder: new GlMeshBuilder(1024, true),
    ready: false, contextLost: false, lastDpr: 1, lastW: 0, lastH: 0,
    onLost: null, onRestored: null,
    isWebGL2: false,
    gridLineProg: null,
    gridFragProg: null,
    gridSeg: makeGlSeg(),
    edgesSeg: makeGlSeg(),
    edgeSelSeg: makeGlSeg(),
    nodeSolidSeg: makeGlSeg(),
    nodeMixSeg: makeGlSeg(),
    overlaySeg: makeGlSeg(),
    nodeQuadSeg: makeGlNodeQuadSeg(),
    nodeQuadIndexBuffer: null,
    nodeQuadIndexData: new Uint16Array(0),
    nodeQuadIndexBytes: 0,
    textIndexBuffer: null,
    textIndexData: new Uint16Array(0),
    textIndexBytes: 0,
    textSeg: makeGlSeg(),
    lastSceneKey: '',
    lastCameraKey: '',
    lastZoomKey: '',
    lastQuadTexBySlot: [],
    lastQuadVisibleBySlot: null,
    lastNodeCount: 0,
    lastQuadSlotCount: 0,
    lastTextBatches: [],
    nodeMixBatches: [],
    nodeMixNodeMeta: [],
    nodeMixDirty: true,
    nodeMixDirtyIds: new Set(),
  };

  let graphGlRaf = 0;
  function cancelScheduledGraphGlRender() {
    if (graphGlRaf) { cancelAnimationFrame(graphGlRaf); graphGlRaf = 0; }
  }
  // Debounced "zoom has ended" signal for text re-rasterization. Preview
  // frames (wheel/pinch) keep resetting this instead of re-rasterizing labels
  // per tick; when it finally fires with the pixel scale still drifted from
  // the last text build, graphGlRender re-rasters text once at the settled
  // scale. The explicit settled render from the zoom commit is the normal
  // path — this timer is the safety net for preview paths that end without
  // one, and it cancels itself (and does nothing) once a settled render has
  // already brought the text resolution current.
  let graphGlTextSettleTimer: ReturnType<typeof setTimeout> | null = null;
  function cancelGraphGlTextSettle() {
    if (graphGlTextSettleTimer !== null) { clearTimeout(graphGlTextSettleTimer); graphGlTextSettleTimer = null; }
  }
  function scheduleGraphGlTextSettle() {
    cancelGraphGlTextSettle();
    graphGlTextSettleTimer = setTimeout(() => {
      graphGlTextSettleTimer = null;
      if (requestedRenderBackend() !== 'webgl') return;
      try {
        const mm = graphCameraMapping(currentCamera());
        const gAny: any = graphGl as any;
        const lastScale = Number(gAny.lastTextScale) || 0;
        const lastDpr = Number(gAny.lastTextDpr) || 0;
        if (!shouldShowLabels() || (mm.scale * 25) < 3) return;
        if (!graphTextRasterStale(lastScale * lastDpr, mm.scale * ((mm as any).dpr || graphGl.lastDpr || 1), graphGl.textCache?.maxTexSize || 2048)) return;
        graphGlRender(currentCamera(), false, { zoomSettled: true });
      } catch (err) { console.warn('WebGL settled-zoom text re-raster failed', err); }
    }, 220);
  }
  function resetGlSeg(seg: GlBufSeg) { seg.data = null; seg.gpuBytes = 0; seg.vertCount = 0; seg.key = ''; seg.opaqueCacheDirty = true; seg.opaqueCacheKnown = false; seg.opaqueCacheValue = false; seg.indexMaxDirty = true; seg.indexMaxKnown = false; seg.indexMaxCache = 0; seg.vbo = null; seg.elementBuffer = null; seg.indexData = null; seg.indexData16 = null; seg.indexGpuBytes = 0; seg.indexCount = 0; seg.indexDirty = false; seg.indexDirtyRanges = []; seg.fallbackVbo = null; seg.fallbackData = null; seg.fallbackGpuBytes = 0; seg.fallbackElementBuffer = null; seg.fallbackIndexData = null; seg.fallbackIndexGpuBytes = 0; }
  function resetGlNodeQuadSeg(seg: GlNodeQuadSeg) { seg.data = null; seg.gpuBytes = 0; seg.vertCount = 0; seg.key = ''; seg.vbo = null; seg.nodeSlot = new Map(); seg.slots = 0; seg.itemCount = 0; }
  function disposeGraphGl() {
    if (graphGl.gl) {
      const gl = graphGl.gl;
      try { if (graphGl.textCache) graphGl.textCache.dispose(); } catch {}
      try { if (shapeAtlas) shapeAtlas.clear(); } catch {}
      try { if (graphGl.vbo) gl.deleteBuffer(graphGl.vbo); } catch {}
      try { if (graphGl.nodeQuadIndexBuffer) gl.deleteBuffer(graphGl.nodeQuadIndexBuffer); } catch {}
      try { if (graphGl.textIndexBuffer) gl.deleteBuffer(graphGl.textIndexBuffer); } catch {}
      try { if (graphGl.textBatchTextureBuffer) gl.deleteBuffer(graphGl.textBatchTextureBuffer); } catch {}
      try { if ((graphGl as any).textIndex32Buffer) gl.deleteBuffer((graphGl as any).textIndex32Buffer); } catch {}
      const extra: any = (graphGl as any).textPlateSeg;
      for (const seg of [graphGl.gridSeg, graphGl.edgesSeg, graphGl.edgeSelSeg, graphGl.nodeSolidSeg, graphGl.nodeMixSeg, graphGl.overlaySeg, graphGl.nodeQuadSeg, graphGl.textSeg, extra].filter(Boolean)) {
        try { if ((seg as any).vbo) gl.deleteBuffer((seg as any).vbo); } catch {}
        try { if ((seg as any).elementBuffer) gl.deleteBuffer((seg as any).elementBuffer); } catch {}
        try { if ((seg as any).fallbackVbo) gl.deleteBuffer((seg as any).fallbackVbo); } catch {}
        try { if ((seg as any).fallbackElementBuffer) gl.deleteBuffer((seg as any).fallbackElementBuffer); } catch {}
      }
      try { if (graphGl.prog) gl.deleteProgram(graphGl.prog.prog); } catch {}
      try { if (graphGl.solidProg) gl.deleteProgram(graphGl.solidProg.prog); } catch {}
      try { if (graphGl.textBatchProg) gl.deleteProgram(graphGl.textBatchProg.prog); } catch {}
      try { if (graphGl.gridLineProg) gl.deleteProgram(graphGl.gridLineProg.prog); } catch {}
      try { if (graphGl.gridFragProg) gl.deleteProgram(graphGl.gridFragProg.prog); } catch {}
    }
    shapeAtlas = null;
    graphGl.gl = null; graphGl.prog = null; graphGl.solidProg = null; graphGl.textBatchProg = null;
    graphGl.isWebGL2 = false; graphGl.gridLineProg = null; graphGl.gridFragProg = null;
    graphGl.textBatchTextureBuffer = null; graphGl.textBatchTextureData = null;
    graphGl.textBatchTextureSignature = ''; graphGl.textBatchTexturesOpaque = false;
    graphGl.textBatchTextures = []; graphGl.textBatchTextureUnits = [];
    graphGl.vbo = null; graphGl.textCache = null;
    resetGlSeg(graphGl.gridSeg); resetGlSeg(graphGl.edgesSeg); resetGlSeg(graphGl.edgeSelSeg); resetGlSeg(graphGl.nodeSolidSeg); resetGlSeg(graphGl.nodeMixSeg); resetGlSeg(graphGl.overlaySeg); resetGlSeg(graphGl.textSeg);
    resetGlNodeQuadSeg(graphGl.nodeQuadSeg);
    graphGl.nodeQuadIndexBuffer = null;
    graphGl.nodeQuadIndexData = new Uint16Array(0);
    graphGl.nodeQuadIndexBytes = 0;
    graphGl.textIndexBuffer = null;
    graphGl.textIndexData = new Uint16Array(0);
    graphGl.textIndexBytes = 0;
    (graphGl as any).textIndex32Buffer = null;
    (graphGl as any).textIndex32Data = new Uint32Array(0);
    (graphGl as any).textIndex32Bytes = 0;
    (graphGl as any).textVisibilityCache = null;
    if ((graphGl as any).textPlateSeg) resetGlSeg((graphGl as any).textPlateSeg);
    graphGl.lastSceneKey = '';
    graphGl.lastCameraKey = '';
    graphGl.lastZoomKey = '';
    graphGl.lastQuadTexBySlot = [];
    graphGl.lastQuadVisibleBySlot = null;
    graphGl.lastNodeCount = 0;
    graphGl.lastQuadSlotCount = 0;
    graphGl.lastTextBatches = [];
    graphGl.nodeMixBatches = [];
    graphGl.nodeMixNodeMeta = [];
    graphGl.nodeMixDirty = true;
    graphGl.nodeMixDirtyIds.clear();
    const gAny: any = graphGl as any;
    cancelScheduledGraphGlRender();
    cancelGraphGlTextSettle();
    gAny.lastFpNodeCount = -1; gAny.lastFpNodeH1 = 0; gAny.lastFpNodeH2 = 0;
    gAny.lastFpEdgeCount = -1; gAny.lastFpEdgeH1 = 0; gAny.lastFpEdgeH2 = 0;
    gAny.lastNodeSettingsKey = ''; gAny.lastEdgeSettingsKey = '';
    gAny.lastNodePsBucket = -1; gAny.lastTextScale = -1; gAny.lastTextDpr = -1; gAny.lastTextCacheGen = -1;
    gAny.lastEdgeData = null; gAny.lastEdgeDataKey = '';
    gAny.solidNodeIds = null; gAny.solidRectRingOff = null; gAny.pointNodeSlot = null;
    gAny.lastCheapSceneKey = ''; gAny.lastCheapBaseKey = ''; gAny.lastSceneKeyFull = '';
    gAny.lastSelNodeKey = undefined; gAny.lastSelEdgeKey = undefined;
    gAny.lastSelNodeIds = null; gAny.lastSelEdgeIds = null;
    gAny.lastGridBuildKey = ''; gAny.lastDraftKey = undefined;
    gAny.lastPointMode = undefined; gAny.lastTextZoomBucket = -999; gAny.lastBulk = false;
    gAny.lastNodeIdsH1 = undefined; gAny.lastNodeIdsH2 = undefined;
    gAny.fpNodesRef = null; gAny.fpEdgesRef = null; gAny.fpTailNode = null; gAny.fpHeadEdge = null;
    gAny.fpCleanAppendCount = 0; gAny.fpDocRev = -1; gAny.fpStyleRev = -1; gAny.fpGraphRev = -1;
    gAny.fpPrefixGeomHash = 0;
    gAny.fpHashValid = false;
    gAny.incValid = false; gAny.incRangeActive = false; gAny.incAtlasGen = -1; gAny.incSceneGen = 0;
    gAny.incNodeMap = null; gAny.incEdgeMap = null; gAny.incNodeArr = null; gAny.incEdgeArr = null; gAny.incEdgesByNode = null;
    gAny.edgesPool = null; gAny.solidPool = null; gAny.textPlatePool = null; gAny.textPool = null;
    gAny.deadQuadSlots = 0; gAny.lastA11yText = '';
    glSegAnchor.clear();
    graphGl.ready = false; graphGl.contextLost = false;
    gAny.screenDirty = true;
  }

  function initGraphGl(): boolean {
    const canvas = getGraphGlCanvas();
    if (!canvas) return false;
    if (graphGl.ready && graphGl.canvas === canvas && graphGl.gl && !graphGl.contextLost) return true;
    disposeGraphGl();
    graphGl.canvas = canvas;
    // The backing store is already device-pixel sized; avoid the additional
    // multisample surface at every DPR. At DPR 1 this is a deliberate quality /
    // throughput tradeoff: SwiftShader measurements showed MSAA nearly doubled
    // retained camera GPU time for the 100-node, 180-edge 640x480 workload.
    // The grid layer already defines the canvas background. An opaque drawing
    // buffer avoids blending the entire full-size WebGL surface over that DOM
    // layer on every presentation.
    const contextOptions = { alpha: false, antialias: false, premultipliedAlpha: false };
    const gl2 = canvas.getContext('webgl2', contextOptions) as WebGL2RenderingContext | null;
    const gl = (gl2 || canvas.getContext('webgl', contextOptions)
      || canvas.getContext('experimental-webgl', contextOptions)) as WebGLRenderingContext | null;
    if (!gl) return false;
    graphGl.isWebGL2 = Boolean(gl2 && typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext);
    // A palette texture belongs to its WebGL context; rebuild it from retained
    // CPU palette data after context replacement/restoration.
    glPaletteTexture = null;
    glPaletteUploadedCount = -1;
    // Attach the context before allocating resources so the failure cleanup can
    // release any buffers/programs created during partial initialization.
    graphGl.gl = gl;
    try {
      graphGl.prog = makeGraphGlProgram(gl);
      graphGl.solidProg = makeGraphGlProgram(gl, true);
      graphGl.textBatchProg = makeGraphGlTextBatchProgram(gl);
      if (graphGl.isWebGL2) {
        try {
          graphGl.gridLineProg = makeGraphGlGridLineProgram(gl);
          graphGl.gridFragProg = makeGraphGlGridFragProgram(gl);
        } catch (gridErr) {
          console.warn('GPU grid shader init failed, falling back to retained grid buffer', gridErr);
          graphGl.gridLineProg = null;
          graphGl.gridFragProg = null;
        }
      }
      const maxTextureUnits = Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)) || 0;
      graphGl.textBatchTextureUnits = [0, 1, 2].filter(unit => unit < maxTextureUnits);
      graphGl.vbo = gl.createBuffer();
      graphGl.textBatchTextureBuffer = gl.createBuffer();
      if (!graphGl.textBatchTextureBuffer) throw new Error('text batch texture-index buffer allocation');
      graphGl.nodeQuadIndexBuffer = gl.createBuffer();
      if (!graphGl.vbo || !graphGl.nodeQuadIndexBuffer) throw new Error('buffer allocation');
      // A static canonical quad index pattern is shared by node sprites and
      // text. Camera culling/zoom never regenerates or uploads the EBO.
      const quadIndices = new Uint16Array(MAX_INDEXED_QUAD_SLOTS * 6);
      for (let slot = 0; slot < MAX_INDEXED_QUAD_SLOTS; slot++) {
        const first = slot * 4, at = slot * 6;
        quadIndices[at] = first; quadIndices[at + 1] = first + 1; quadIndices[at + 2] = first + 2;
        quadIndices[at + 3] = first; quadIndices[at + 4] = first + 2; quadIndices[at + 5] = first + 3;
      }
      graphGl.nodeQuadIndexData = quadIndices;
      graphGl.nodeQuadIndexBytes = quadIndices.byteLength;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, graphGl.nodeQuadIndexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, quadIndices, gl.STATIC_DRAW);
      graphGl.textCache = new GlTextCache(gl);
    } catch (err) {
      console.warn('WebGL graph renderer init failed', err);
      disposeGraphGl();
      return false;
    }
    graphGl.ready = true;
    graphGl.contextLost = false;
    (graphGl as any).screenDirty = true;
    bindGraphGlContextEvents(canvas);
    syncGraphGlCanvasSize();
    return true;
  }

  function bindGraphGlContextEvents(canvas: HTMLCanvasElement) {
    if (graphGl.onLost) canvas.removeEventListener('webglcontextlost', graphGl.onLost as any);
    if (graphGl.onRestored) canvas.removeEventListener('webglcontextrestored', graphGl.onRestored as any);
    graphGl.onLost = (e: Event) => {
      e.preventDefault();
      graphGl.contextLost = true;
      graphGl.ready = false;
      if (requestedRenderBackend() === 'webgl') {
        setRenderBackendStatus(I18N.t('render_backend_context_lost'), 'warn');
        toast(I18N.t('render_backend_context_lost'));
        applyRenderBackend('svg', { reason: 'context-lost', silent: true });
        if (typeof renderMatrixAndList === 'function') { try { renderMatrixAndList(); } catch {} }
        if (typeof queueRender === 'function') queueRender(true);
      }
    };
    graphGl.onRestored = (_e: Event) => {
      // Try to re-init if the user still wants webgl
      graphGl.contextLost = false;
      disposeGraphGl();
      if (requestedRenderBackend() === 'webgl') {
        const ok = initGraphGl();
        if (ok) {
          applyRenderBackend('webgl', { reason: 'restored', silent: false });
          toast(I18N.t('render_backend_restored'));
          if (typeof renderMatrixAndList === 'function') { try { renderMatrixAndList(); } catch {} }
          if (typeof queueRender === 'function') queueRender(true);
        } else {
          applyRenderBackend('svg', { reason: 'restore-failed', silent: false });
          if (typeof renderMatrixAndList === 'function') { try { renderMatrixAndList(); } catch {} }
          if (typeof queueRender === 'function') queueRender(true);
        }
      }
    };
    canvas.addEventListener('webglcontextlost', graphGl.onLost as any, false);
    canvas.addEventListener('webglcontextrestored', graphGl.onRestored as any, false);
  }

  function syncGraphGlCanvasSize(): boolean {
    const canvas = graphGl.canvas;
    if (!canvas) return false;
    const { width, height } = graphViewportSize();
    const dpr = graphCanvasDpr();
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    let changed = false;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      changed = true;
      // Assigning width/height clears the drawing buffer: force a repaint.
      (graphGl as any).screenDirty = true;
    }
    if (canvas.style.width !== width + 'px') { canvas.style.width = width + 'px'; changed = true; }
    if (canvas.style.height !== height + 'px') { canvas.style.height = height + 'px'; changed = true; }
    if (changed || graphGl.lastDpr !== dpr) {
      graphGl.lastDpr = dpr; graphGl.lastW = w; graphGl.lastH = h;
      if (graphGl.gl) graphGl.gl.viewport(0, 0, w, h);
    }
    return changed;
  }

  function pushEdgePath(builder: GlMeshBuilder, m: GraphCameraMapping, d: any, thicknessCss: number, color: [number,number,number,number], dashPattern: number[] | null) {
    if (!d || d.kind === 'none') return;
    let pts: Array<{x:number;y:number}> = [];
    // Tessellate in graph coordinates with a deliberately coarse, view-invariant
    // error budget. Raising the tolerance 16x from the former ~0.5-unit budget
    // cuts adaptive curve segments to roughly one quarter (deviation scales
    // quadratically with segment length), without rebuilding meshes on zoom/DPI.
    const edgeCurveTolerance = 8;
    if (d.kind === 'line') {
      pts = [mapRenderPointToCss(m, d.sx, d.sy), mapRenderPointToCss(m, d.ex, d.ey)];
    } else if (d.kind === 'quad') {
      pts = tessellateQuad({ x: d.sx, y: d.sy }, { x: d.cx, y: d.cy }, { x: d.ex, y: d.ey }, undefined, edgeCurveTolerance)
        .map(p => mapRenderPointToCss(m, p.x, p.y));
    } else if (d.kind === 'cubic') {
      pts = tessellateCubic({ x: d.sx, y: d.sy }, { x: d.c1x, y: d.c1y }, { x: d.c2x, y: d.c2y }, { x: d.ex, y: d.ey }, undefined, edgeCurveTolerance)
        .map(p => mapRenderPointToCss(m, p.x, p.y));
    } else {
      // Fallback: parse simple path? shouldn't happen
      return;
    }
    if (pts.length < 2) return;
    if (dashPattern && dashPattern.length) {
      // pattern values are in stroke-width units like SVG logic
      const scaled = dashPattern.map(v => Math.max(0.5, v * thicknessCss));
      builder.pushDashedPolyline(pts, thicknessCss, color, scaled);
    } else {
      // draw as polyline
      for (let i=0;i<pts.length-1;i++) builder.pushLine(pts[i].x,pts[i].y,pts[i+1].x,pts[i+1].y,thicknessCss,color);
      // round caps/joins
      for (let i=1;i<pts.length-1;i++) builder.pushCircle(pts[i].x,pts[i].y,thicknessCss/2,color,6);
    }
  }

  function edgeDashPatternFor(style: string, _size: number): number[] | null {
    if (!style || style === 'solid' || style === 'none') return null;
    const patterns: any = {
      dashed: [4, 2],
      dotted: [1, 2],
      dashdot: [4, 2, 1, 2],
      dashdotdot: [4, 2, 1, 2, 1, 2]
    };
    return patterns[style] || null;
  }

  function drawArrowHead(builder: GlMeshBuilder, m: GraphCameraMapping, tipX: number, tipY: number, angle: number, arrowSize: number, color: [number,number,number,number]) {
    const tip = mapRenderPointToCss(m, tipX, tipY); // render-space
    const len = arrowSize * glRs(); // world units -> render-space (camera in uniform)
    const hw = len * (ARROW_HW / ARROW_LEN);
    const baseX = tip.x - Math.cos(angle) * len;
    const baseY = tip.y - Math.sin(angle) * len;
    const nx = -Math.sin(angle) * hw;
    const ny = Math.cos(angle) * hw;
    builder.pushTri(tip.x, tip.y, baseX + nx, baseY + ny, baseX - nx, baseY - ny, color);
  }

  function drawSelectionArrowHead(builder: GlMeshBuilder, m: GraphCameraMapping, tipX: number, tipY: number, angle: number, arrowSize: number, color: [number,number,number,number]) {
    // scale like SEL_TIP_SCALE = 1.75 about centroid
    const tip = mapRenderPointToCss(m, tipX, tipY);
    const len = arrowSize * glRs();
    const hw = len * (ARROW_HW / ARROW_LEN);
    const baseX = tip.x - Math.cos(angle) * len;
    const baseY = tip.y - Math.sin(angle) * len;
    const nx = -Math.sin(angle) * hw;
    const ny = Math.cos(angle) * hw;
    const p1 = {x: tip.x, y: tip.y};
    const p2 = {x: baseX + nx, y: baseY + ny};
    const p3 = {x: baseX - nx, y: baseY - ny};
    const cx = (p1.x + p2.x + p3.x) / 3;
    const cy = (p1.y + p2.y + p3.y) / 3;
    const s = SEL_TIP_SCALE;
    builder.pushTri(cx + (p1.x-cx)*s, cy + (p1.y-cy)*s, cx + (p2.x-cx)*s, cy + (p2.y-cy)*s, cx + (p3.x-cx)*s, cy + (p3.y-cy)*s, color);
  }

  function drawNodeShape(builder: GlMeshBuilder, _m: GraphCameraMapping, shape: string, cx: number, cy: number, w: number, h: number, fill: [number,number,number,number], stroke: [number,number,number,number] | null, strokeW: number, strokeStyle: string, selected: boolean) {
    const hw = w/2, hh = h/2;
    const screenR = Math.max(hw, hh) * (_m.scale * (_m.dpr || 1)) / Math.max(1e-9, glRs());
    const sagitta = Math.min(0.95, 0.5 / Math.max(1, screenR));
    const ellipseSegs = Math.max(12, Math.min(192, Math.ceil(Math.PI / Math.acos(1 - sagitta))));
    const pushFillStroke = (drawFill: () => void, drawStroke: () => void) => {
      // Reserve the ring triangles even when unselected. Zero-alpha colors
      // keep mesh topology stable so selection edits only patch that node's
      // vertex range instead of shifting every following mesh in the batch.
      const ringColor = selected ? parseCssColorToRgba('rgba(34,211,238,0.95)', '#22d3ee') : [0, 0, 0, 0] as [number,number,number,number];
      const rs = SEL_RING_SCALE;
      // draw ring scaled
      const drawRing = () => {
        if (shape === 'circle' || shape === 'ellipse') {
          builder.pushEllipse(cx,cy,hw*rs,hh*rs, ringColor, ellipseSegs);
        } else if (shape === 'square' || shape === 'rect') {
          builder.pushRect(cx,cy,w*rs,h*rs, ringColor);
        } else {
          // polygon ring
          const pts = nodeShapePoints(shape, cx, cy, w*rs, h*rs);
          builder.pushPolygon(pts, ringColor);
        }
      };
      drawRing();
      drawFill();
      if (stroke && strokeW > 0 && strokeStyle !== 'none') drawStroke();
    };

    if (shape === 'square' || shape === 'rect') {
      pushFillStroke(
        () => builder.pushRect(cx,cy,w,h,fill),
        () => {
          if (!stroke) return;
          if (strokeStyle && strokeStyle !== 'solid') {
            const pts = [{x:cx-hw,y:cy-hh},{x:cx+hw,y:cy-hh},{x:cx+hw,y:cy+hh},{x:cx-hw,y:cy+hh},{x:cx-hw,y:cy-hh}];
            builder.pushDashedPolyline(pts, strokeW, stroke, (edgeDashPatternFor(strokeStyle, strokeW) || [4,2]).map(v=>Math.max(0.5,v*strokeW)));
          } else {
            builder.pushRectStroke(cx,cy,w,h,strokeW,stroke);
          }
        }
      );
    } else if (shape === 'diamond' || shape === 'triangleUp' || shape === 'triangleDown' || shape === 'hexagon') {
      const pts = nodeShapePoints(shape, cx, cy, w, h);
      pushFillStroke(
        () => builder.pushPolygon(pts, fill),
        () => { if (stroke) { if (strokeStyle && strokeStyle !== 'solid') builder.pushDashedPolyline([...pts, pts[0]], strokeW, stroke, (edgeDashPatternFor(strokeStyle, strokeW) || [4,2]).map(v=>Math.max(0.5,v*strokeW))); else builder.pushPolygonStroke(pts, strokeW, stroke); } }
      );
    } else {
      // circle/ellipse
      pushFillStroke(
        () => builder.pushEllipse(cx,cy,hw,hh,fill,ellipseSegs),
        () => { if (stroke) { if (strokeStyle && strokeStyle !== 'solid') { // approximate dashed ellipse by polyline
            const pts: Array<{x:number;y:number}> = [];
            for (let i=0;i<=ellipseSegs;i++){ const a=i/ellipseSegs*Math.PI*2; pts.push({x:cx+Math.cos(a)*hw,y:cy+Math.sin(a)*hh}); }
            builder.pushDashedPolyline(pts, strokeW, stroke, (edgeDashPatternFor(strokeStyle, strokeW) || [4,2]).map(v=>Math.max(0.5,v*strokeW)));
          } else builder.pushEllipseStroke(cx,cy,hw,hh,strokeW,stroke,ellipseSegs); } }
      );
    }
  }

  function nodeShapePoints(shape: string, cx:number, cy:number, w:number, h:number): Array<{x:number;y:number}> {
    const hw=w/2, hh=h/2;
    if (shape === 'diamond') return [{x:cx, y:cy-hh}, {x:cx+hw, y:cy}, {x:cx, y:cy+hh}, {x:cx-hw, y:cy}];
    if (shape === 'triangleUp') return [{x:cx, y:cy-hh}, {x:cx+hw, y:cy+hh}, {x:cx-hw, y:cy+hh}];
    if (shape === 'triangleDown') return [{x:cx, y:cy+hh}, {x:cx+hw, y:cy-hh}, {x:cx-hw, y:cy-hh}];
    if (shape === 'hexagon') {
      const q = w/4;
      return [
        {x:cx-hw+q, y:cy-hh}, {x:cx+hw-q, y:cy-hh}, {x:cx+hw, y:cy},
        {x:cx+hw-q, y:cy+hh}, {x:cx-hw+q, y:cy+hh}, {x:cx-hw, y:cy}
      ];
    }
    // fallback rect
    return [{x:cx-hw,y:cy-hh},{x:cx+hw,y:cy-hh},{x:cx+hw,y:cy+hh},{x:cx-hw,y:cy+hh}];
  }

  function glRs(): number { return (typeof renderScale === 'number' && renderScale) ? renderScale : 1; }
  // Convert world units to render-space units (the coordinate space stored in VBOs).
  function glW(v: number): number { return v * glRs(); }

  // Uniform that turns a render-space VBO coordinate into clip space.
  // `local` is any render-space point that must land on `css` (screen pixels);
  // anchoring the translation on it keeps the uniform exact for large floating
  // origins instead of relying on two big numbers cancelling in float32.
  function graphGlClipUniform(m: GraphCameraMapping, local: { x: number; y: number } = { x: 0, y: 0 }, css: { x: number; y: number } = { x: m.tx, y: m.ty }) {
    const rs = glRs();
    return {
      sx: (m.scale / rs) * (2 / m.vpW),
      sy: -(m.scale / rs) * (2 / m.vpH),
      tx: css.x * 2 / m.vpW - 1 - local.x * (m.scale / rs) * (2 / m.vpW),
      ty: -(css.y * 2 / m.vpH) + 1 + local.y * (m.scale / rs) * (2 / m.vpH),
    };
  }

  // Uploads happen per segment; keep a shadow of the last geometry each segment
  // was built from so the clip uniform can be anchored near it (see
  // graphGlClipUniform). Only a coarse screen-space anchor is needed, and one
  // bounding box per segment is far cheaper than one per draw call.
  const glSegAnchor = new Map<string, { minX: number; minY: number; maxX: number; maxY: number }>();
  function boundsOfBuilder(builder: GlMeshBuilder) {
    const d = builder.buf;
    const n = builder.len;
    if (!n) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i += GL_VERTEX_FLOATS) {
      const x = d[i], y = d[i + 1];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
  }
  function noteGlSegBounds(key: string, builder: GlMeshBuilder): void {
    const bounds = boundsOfBuilder(builder);
    if (!bounds) { glSegAnchor.delete(key); return; }
    glSegAnchor.set(key, bounds);
  }
  function expandGlSegBounds(key: string, data: Float32Array, len: number): void {
    if (!len) return;
    const b = glSegAnchor.get(key);
    let minX = b ? b.minX : Infinity, minY = b ? b.minY : Infinity;
    let maxX = b ? b.maxX : -Infinity, maxY = b ? b.maxY : -Infinity;
    for (let i = 0; i < len; i += GL_VERTEX_FLOATS) {
      const x = data[i], y = data[i + 1];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    glSegAnchor.set(key, { minX, minY, maxX, maxY });
  }
  // Pick the anchor for `currentSegKey`. Text segments are sub-ranged per-glyph
  // batch, so the anchor is approximate there; it only has to be close.
  let currentSegKey = '';
  function clipUniformForVertexRange(m: GraphCameraMapping) {
    const b = glSegAnchor.get(currentSegKey);
    if (!b) return graphGlClipUniform(m);
    const rs = glRs();
    const midX = (b.minX + b.maxX) / 2, midY = (b.minY + b.maxY) / 2;
    return graphGlClipUniform(m, { x: midX, y: midY }, { x: m.tx + midX * m.scale / rs, y: m.ty + midY * m.scale / rs });
  }

  // `mode` defaults to -1 rather than 0: gl.POINTS *is* 0, so a falsy fallback
  // (`mode || gl.TRIANGLES`) turned every zoomed-out LOD point draw into a
  // degenerate 2-vertex triangle — the whole scene vanished when zoomed out
  // while the a11y summary still said "zoomed out".
  let glPaletteTexture: WebGLTexture | null = null;
  let glPaletteUploadedCount = -1;
  function bindGraphPalette(gl: WebGLRenderingContext, prog: GlProg): void {
    if (!glPaletteTexture) glPaletteTexture = gl.createTexture();
    if (!glPaletteTexture) return;
    if (glPaletteUploadedCount !== glPaletteBytes.length / 4) {
      const count = glPaletteBytes.length / 4;
      const height = Math.max(1, Math.ceil(count / 256));
      const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      if (height > maxSize) throw new Error('WebGL color palette exceeds maximum texture size');
      const pixels = new Uint8Array(256 * height * 4);
      pixels.set(glPaletteBytes);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, glPaletteTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      glPaletteUploadedCount = count;
    } else {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, glPaletteTexture);
    }
    gl.uniform1i(prog.uPalette, 1);
    gl.uniform1f(prog.uPaletteSize, 1 / Math.max(1, Math.ceil(glPaletteBytes.length / 4 / 256)));
  }

  function glDrawPrepared(gl: WebGLRenderingContext, prog: GlProg, vbo: WebGLBuffer, vertCount: number, m: GraphCameraMapping, useTex: boolean, tex?: WebGLTexture | null, firstVert = 0, mode: number = -1, pointSize = 1, elementOffset: number | null = null, elementType?: number) {
    if (!vertCount) return;
    const drawProg = !useTex ? (graphGl.solidProg || prog) : prog;
    gl.useProgram(drawProg.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = GL_VERTEX_FLOATS * 4;
    gl.enableVertexAttribArray(drawProg.aPos);
    const vertexOffset = elementOffset !== null ? firstVert * stride : 0;
    gl.vertexAttribPointer(drawProg.aPos, 2, gl.FLOAT, false, stride, vertexOffset);
    gl.enableVertexAttribArray(drawProg.aColorUv);
    gl.vertexAttribPointer(drawProg.aColorUv, 2, gl.FLOAT, false, stride, vertexOffset + 2 * 4);
    if (drawProg.aUv >= 0) {
      gl.enableVertexAttribArray(drawProg.aUv);
      gl.vertexAttribPointer(drawProg.aUv, 2, gl.FLOAT, false, stride, vertexOffset + 4 * 4);
    }
    const u = clipUniformForVertexRange(m);
    gl.uniform4f(drawProg.uClip, u.sx, u.sy, u.tx, u.ty);
    if (drawProg.uUseTex) gl.uniform1f(drawProg.uUseTex, useTex ? 1 : 0);
    if (drawProg.uPointSize) gl.uniform1f(drawProg.uPointSize, pointSize);
    bindGraphPalette(gl, drawProg);
    if (useTex && tex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(drawProg.uTex, 0);
    }
    if (elementOffset === null) {
      gl.drawArrays(mode >= 0 ? mode : gl.TRIANGLES, firstVert, vertCount);
      return;
    }
    gl.drawElements(mode >= 0 ? mode : gl.TRIANGLES, vertCount, elementType ?? gl.UNSIGNED_SHORT, elementOffset);
  }

  function glDrawTextMultiBatch(m: GraphCameraMapping, batches: Array<{ tex: WebGLTexture; startVert: number; vertCount: number }>): boolean {
    const gl = graphGl.gl, seg = graphGl.textSeg, prog = graphGl.textBatchProg;
    const vbo = seg.vbo, indexBuffer = graphGl.nodeQuadIndexBuffer, textureIndexBuffer = graphGl.textBatchTextureBuffer;
    if (!gl || !prog || !vbo || !indexBuffer || !textureIndexBuffer || !seg.vertCount || seg.vertCount % 4 !== 0) return false;
    const slotCount = seg.vertCount / 4;
    // The canonical EBO uses four vertices per quad and 16-bit indices.
    if (slotCount > MAX_INDEXED_QUAD_SLOTS || !batches.length) return false;
    const textureUnits = graphGl.textBatchTextureUnits;
    const textures: WebGLTexture[] = [];
    const ranges: string[] = [];
    let covered = 0;
    for (const batch of batches) {
      if (!batch.tex || batch.startVert !== covered || batch.vertCount <= 0) return false;
      let textureIndex = textures.indexOf(batch.tex);
      if (textureIndex < 0) { textureIndex = textures.length; textures.push(batch.tex); }
      covered += batch.vertCount;
      ranges.push(`${batch.startVert}:${batch.vertCount}:${textureIndex}`);
    }
    // Sparse text slots and very large/cullable batches retain the conservative
    // per-texture path; the multi-sampler path is for dense, ordinary pages.
    if (covered !== seg.vertCount || textures.length > 3 || textures.length > textureUnits.length) return false;
    const poolVersion = Number((graphGl as any).textPool?.version) || 0;
    const signature = `${poolVersion}|${ranges.join('|')}`;
    const sameTextures = textures.length === graphGl.textBatchTextures.length
      && textures.every((tex, i) => tex === graphGl.textBatchTextures[i]);
    if (signature !== graphGl.textBatchTextureSignature || !sameTextures || graphGl.textBatchTextureData?.length !== seg.vertCount) {
      const textureIndices = new Float32Array(seg.vertCount);
      const textData = seg.data;
      let allOpaque = Boolean(textData);
      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        const textureIndex = textures.indexOf(batch.tex);
        textureIndices.fill(textureIndex, batch.startVert, batch.startVert + batch.vertCount);
        // The text cache stores premultiplied color in its atlas. The fast
        // multi-sampler shader can output that texel directly only when the
        // per-quad opacity is one; transparent text uses the palette shader.
        if (allOpaque && textData) {
          const end = batch.startVert + batch.vertCount;
          for (let vertex = batch.startVert; vertex < end; vertex += 4) {
            const off = vertex * GL_VERTEX_FLOATS;
            const colorIndex = Math.floor(textData[off + 2] * 256) + Math.floor(textData[off + 3] * 256) * 256;
            if (glPaletteBytes[colorIndex * 4 + 3] !== 255) { allOpaque = false; break; }
          }
        }
      }
      graphGl.textBatchTextureData = textureIndices;
      graphGl.textBatchTextureSignature = signature;
      graphGl.textBatchTexturesOpaque = allOpaque;
      graphGl.textBatchTextures = textures.slice();
      if (allOpaque) {
        gl.bindBuffer(gl.ARRAY_BUFFER, textureIndexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, textureIndices, gl.STATIC_DRAW);
      }
    }
    if (!graphGl.textBatchTexturesOpaque) return false;
    gl.useProgram(prog.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = GL_VERTEX_FLOATS * 4;
    gl.enableVertexAttribArray(prog.aPos);
    gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(prog.aUv);
    gl.vertexAttribPointer(prog.aUv, 2, gl.FLOAT, false, stride, 4 * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, textureIndexBuffer);
    gl.enableVertexAttribArray(prog.aTextureIndex);
    gl.vertexAttribPointer(prog.aTextureIndex, 1, gl.FLOAT, false, 4, 0);
    const u = clipUniformForVertexRange(m);
    gl.uniform4f(prog.uClip, u.sx, u.sy, u.tx, u.ty);
    for (let i = 0; i < prog.uTextures.length; i++) {
      const unit = textureUnits[i] ?? textureUnits[0];
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[i] || textures[0]);
      gl.uniform1i(prog.uTextures[i], unit);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.drawElements(gl.TRIANGLES, slotCount * 6, gl.UNSIGNED_SHORT, 0);
    return true;
  }

  function glDrawMeshSeg(gl: WebGLRenderingContext, prog: GlProg, seg: GlBufSeg, m: GraphCameraMapping, mode: number = gl.TRIANGLES, useTex = false, tex: WebGLTexture | null = null, firstIndex = 0, requestedCount?: number, pointSize = 1): void {
    const totalCount = seg.indexCount || 0;
    const indices = seg.indexData;
    const count = Math.max(0, Math.min(requestedCount ?? (totalCount - firstIndex), totalCount - firstIndex));
    if (!count || !indices || !seg.vbo) return;
    const fullIndexRange = firstIndex === 0 && count === totalCount;
    let maxIndex = 0;
    if (fullIndexRange && seg.indexMaxKnown && !seg.indexMaxDirty) {
      maxIndex = seg.indexMaxCache || 0;
    } else {
      for (let i = firstIndex; i < firstIndex + count; i++) if (indices[i] > maxIndex) maxIndex = indices[i];
      graphGl.indexScanCalls++;
      graphGl.indexScanEntries += count;
      if (fullIndexRange) {
        seg.indexMaxCache = maxIndex;
        seg.indexMaxKnown = true;
        seg.indexMaxDirty = false;
      }
    }
    if (maxIndex <= 0xffff) {
      let data16 = seg.indexData16;
      let fullUpload = !seg.elementBuffer;
      if (!data16 || data16.length < totalCount) {
        let cap = Math.max(1024, data16?.length || 0);
        while (cap < totalCount) cap *= 2;
        data16 = new Uint16Array(cap);
        seg.indexData16 = data16;
        seg.indexDirty = true;
        fullUpload = true;
      }
      if (!seg.elementBuffer) seg.elementBuffer = gl.createBuffer();
      if (!seg.elementBuffer) return;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, seg.elementBuffer);
      const bytes = data16.length * Uint16Array.BYTES_PER_ELEMENT;
      if ((seg.indexGpuBytes || 0) < bytes) {
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
        seg.indexGpuBytes = bytes;
        fullUpload = true;
      }
      if (seg.indexDirty || fullUpload) {
        const ranges = fullUpload || !seg.indexDirtyRanges?.length ? [0, totalCount] : seg.indexDirtyRanges;
        for (let r = 0; r < ranges.length; r += 2) {
          const start = Math.max(0, Math.min(totalCount, ranges[r]));
          const end = Math.max(start, Math.min(totalCount, ranges[r + 1]));
          for (let i = start; i < end; i++) data16[i] = indices[i];
          if (end > start) gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, start * Uint16Array.BYTES_PER_ELEMENT, data16.subarray(start, end));
        }
        seg.indexDirty = false;
        seg.indexDirtyRanges = [];
      }
      glDrawPrepared(gl, prog, seg.vbo, count, m, useTex, tex, 0, mode, pointSize, firstIndex * Uint16Array.BYTES_PER_ELEMENT, gl.UNSIGNED_SHORT);
      return;
    }
    if (gl.getExtension('OES_element_index_uint')) {
      let fullUpload = !seg.elementBuffer;
      if (!seg.elementBuffer) seg.elementBuffer = gl.createBuffer();
      if (!seg.elementBuffer) return;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, seg.elementBuffer);
      const bytes = indices.length * Uint32Array.BYTES_PER_ELEMENT;
      if ((seg.indexGpuBytes || 0) < bytes) {
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
        seg.indexGpuBytes = bytes;
        fullUpload = true;
      }
      if (seg.indexDirty || fullUpload) {
        const ranges = fullUpload || !seg.indexDirtyRanges?.length ? [0, totalCount] : seg.indexDirtyRanges;
        for (let r = 0; r < ranges.length; r += 2) {
          const start = Math.max(0, Math.min(totalCount, ranges[r]));
          const end = Math.max(start, Math.min(totalCount, ranges[r + 1]));
          if (end > start) gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, start * Uint32Array.BYTES_PER_ELEMENT, indices.subarray(start, end));
        }
        seg.indexDirty = false;
        seg.indexDirtyRanges = [];
      }
      glDrawPrepared(gl, prog, seg.vbo, count, m, useTex, tex, 0, mode, pointSize, firstIndex * Uint32Array.BYTES_PER_ELEMENT, gl.UNSIGNED_INT);
      return;
    }
    // WebGL 1 without OES_element_index_uint: remap each primitive chunk to
    // local 16-bit vertex ids and keep the mesh indexed. This avoids the old
    // expanded-vertex fallback while retaining shared vertices per chunk.
    const source = seg.data;
    if (!source) return;
    const primitiveSize = mode === gl.TRIANGLES ? 3 : mode === gl.LINES ? 2 : 1;
    const maxChunkIndices = Math.floor(0xffff / primitiveSize) * primitiveSize;
    const expandedCapacity = maxChunkIndices * GL_VERTEX_FLOATS;
    let expanded = seg.fallbackData;
    if (!expanded || expanded.length < expandedCapacity) {
      let cap = Math.max(1024, expanded?.length || 0);
      while (cap < expandedCapacity) cap *= 2;
      expanded = new Float32Array(cap);
      seg.fallbackData = expanded;
    }
    let localIndices = seg.fallbackIndexData;
    if (!localIndices || localIndices.length < maxChunkIndices) {
      let cap = Math.max(1024, localIndices?.length || 0);
      while (cap < maxChunkIndices) cap *= 2;
      localIndices = new Uint16Array(cap);
      seg.fallbackIndexData = localIndices;
    }
    if (!seg.fallbackVbo) seg.fallbackVbo = gl.createBuffer();
    if (!seg.fallbackElementBuffer) seg.fallbackElementBuffer = gl.createBuffer();
    if (!seg.fallbackVbo || !seg.fallbackElementBuffer) return;

    const vertexMap = new Map<number, number>();
    for (let chunkStart = 0; chunkStart < count; chunkStart += maxChunkIndices) {
      const chunkCount = Math.min(maxChunkIndices, count - chunkStart);
      vertexMap.clear();
      let vertexCount = 0;
      for (let i = 0; i < chunkCount; i++) {
        const sourceIndex = indices[firstIndex + chunkStart + i];
        let localIndex = vertexMap.get(sourceIndex);
        if (localIndex === undefined) {
          localIndex = vertexCount++;
          vertexMap.set(sourceIndex, localIndex);
          const sourceOffset = sourceIndex * GL_VERTEX_FLOATS;
          expanded.set(source.subarray(sourceOffset, sourceOffset + GL_VERTEX_FLOATS), localIndex * GL_VERTEX_FLOATS);
        }
        localIndices[i] = localIndex;
      }
      const vertexFloats = vertexCount * GL_VERTEX_FLOATS;
      gl.bindBuffer(gl.ARRAY_BUFFER, seg.fallbackVbo);
      if (seg.fallbackGpuBytes < vertexFloats * Float32Array.BYTES_PER_ELEMENT) {
        gl.bufferData(gl.ARRAY_BUFFER, expanded.subarray(0, vertexFloats), gl.DYNAMIC_DRAW);
        seg.fallbackGpuBytes = vertexFloats * Float32Array.BYTES_PER_ELEMENT;
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, expanded.subarray(0, vertexFloats));
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, seg.fallbackElementBuffer);
      const indexBytes = chunkCount * Uint16Array.BYTES_PER_ELEMENT;
      if ((seg.fallbackIndexGpuBytes || 0) < indexBytes) {
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexBytes, gl.DYNAMIC_DRAW);
        seg.fallbackIndexGpuBytes = indexBytes;
      }
      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, localIndices.subarray(0, chunkCount));
      glDrawPrepared(gl, prog, seg.fallbackVbo, chunkCount, m, useTex, tex, 0, mode, pointSize,
        0, gl.UNSIGNED_SHORT);
    }
  }

  // Quad for one cached label texture. Coordinates are render-space (the vertex
  // shader applies the camera), and `@param scale` is already render-space per
  // texture pixel — the caller derives it from the object's label size.
  function graphGlDrawText(builder: GlMeshBuilder, tex: TextTex, cx: number, cy: number, anchor: string, baseline: string, scale: number, alpha = 1) {
    const w = tex.w * scale;
    const h = tex.h * scale;
    const pad = tex.pad * scale;
    let x = cx - w/2;
    if (anchor === 'middle') x = cx - w/2;
    else if (anchor === 'start' || anchor === 'left') x = cx - pad;
    else if (anchor === 'end' || anchor === 'right') x = cx - w + pad;
    let y = cy - h/2;
    if (baseline === 'middle') y = cy - h/2;
    else if (baseline === 'auto' || baseline === 'alphabetic' || baseline === 'bottom') y = cy - h/2 - tex.fontPx * 0.15 * scale;
    else if (baseline === 'hanging' || baseline === 'top') y = cy - h/2 + tex.fontPx * 0.15 * scale;
    const color: [number,number,number,number] = [alpha,alpha,alpha,alpha];
    const x1 = x + w, y1 = y + h;
    const u0 = tex.u0, v0 = tex.v0, u1 = tex.u1, v1 = tex.v1;
    builder.pushTexturedQuad(x, y, x1, y1, color, u0, v0, u1, v1);
  }

  function ensureGraphGlReady(): boolean {
    if (!graphGl.ready || !graphGl.gl || !graphGl.prog || !graphGl.vbo || graphGl.contextLost) {
      return initGraphGl();
    }
    return true;
  }

  function graphGlClear(bg?: [number,number,number,number]) {
    const gl = graphGl.gl;
    if (!gl) return;
    syncGraphGlCanvasSize();
    gl.viewport(0, 0, graphGl.canvas!.width, graphGl.canvas!.height);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied-alpha geometry over the opaque canvas
    const c = bg || parseCssColorToRgba(state.settings?.canvasBgColor || '#020617', '#020617');
    gl.clearColor(c[0], c[1], c[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function glRenderTexturedQuads(m: GraphCameraMapping, quads: Array<{tex: TextTex; x:number; y:number; anchor:string; baseline:string; scale:number; alpha:number}>) {
    if (!graphGl.gl || !graphGl.prog || !quads.length) {
      // keep retained segment empty
      if (graphGl.textSeg.vertCount > 0) {
        graphGl.textSeg.vertCount = 0;
        graphGl.textSeg.key = 'text-empty';
        glSegAnchor.delete('text');
      }
      graphGl.lastTextBatches = [];
      return;
    }
    if (graphGl.textCache) { try { graphGl.textCache.flush(); } catch {} }
    // Batch by texture and upload as one retained buffer (content-diffed / range-updated).
    const byTex = new Map<WebGLTexture, Array<any>>();
    const order: WebGLTexture[] = [];
    for (const q of quads) {
      const parts = textQuadParts(q.tex, q.x, q.y, q.anchor, q.baseline, q.scale, q.alpha);
      for (const part of parts) {
        let arr = byTex.get(part.tex.tex);
        if (!arr) { arr = []; byTex.set(part.tex.tex, arr); order.push(part.tex.tex); }
        arr.push(part);
      }
    }
    const b = graphGl.textBuilder;
    b.clear();
    const batches: Array<{tex: WebGLTexture; startVert: number; vertCount: number; startIndex: number; indexCount: number}> = [];
    for (const tex of order) {
      const arr = byTex.get(tex)!;
      const startVert = b.len / GL_VERTEX_FLOATS;
      const startIndex = b.indices.length;
      for (const q of arr) graphGlDrawText(b, q.tex, q.cx, q.cy, q.anchor, q.baseline, q.scale, q.alpha);
      const vertCount = (b.len / GL_VERTEX_FLOATS) - startVert;
      const indexCount = b.indices.length - startIndex;
      if (vertCount > 0) batches.push({ tex, startVert, vertCount, startIndex, indexCount });
    }
    glUploadSeg(graphGl.textSeg, graphGl.gl, b, 'text');
    graphGl.lastTextBatches = batches;
    if (!graphGl.textSeg.vbo || graphGl.textSeg.vertCount <= 0) return;
    currentSegKey = 'text';
    for (const batch of batches) {
      glDrawMeshSeg(graphGl.gl, graphGl.prog!, graphGl.textSeg, m, graphGl.gl.TRIANGLES, true, batch.tex, batch.startIndex, batch.indexCount);
    }
  }

  function glUploadIndexArray(seg: GlBufSeg, _gl: WebGLRenderingContext, indices: ArrayLike<number>): boolean {
    if (!indices.length) {
      const changed = (seg.indexCount || 0) !== 0;
      if (changed) seg.indexMaxDirty = true;
      seg.indexCount = 0;
      seg.indexDirty = changed;
      if (changed) seg.indexDirtyRanges = [0, 0];
      return changed;
    }
    let changed = !seg.indexData || (seg.indexCount || 0) !== indices.length;
    if (!changed && seg.indexData) {
      for (let i = 0; i < indices.length; i++) if (seg.indexData[i] !== indices[i]) { changed = true; break; }
    }
    if (!changed) return false;
    seg.indexMaxDirty = true;
    let data = seg.indexData;
    if (!data || data.length < indices.length) {
      let cap = Math.max(256, data?.length || 0);
      while (cap < indices.length) cap *= 2;
      data = new Uint32Array(cap);
    }
    for (let i = 0; i < indices.length; i++) data[i] = indices[i];
    seg.indexData = data;
    seg.indexCount = indices.length;
    seg.indexDirty = true;
    seg.indexDirtyRanges = [0, indices.length];
    return true;
  }

  function glUploadSeg(seg: GlBufSeg, gl: WebGLRenderingContext, builder: GlMeshBuilder, key: string): boolean {
    seg.opaqueCacheDirty = true;
    const indexChanged = glUploadIndexArray(seg, gl, builder.indices);
    const view = builder.view();
    const len = view.length;
    if (len === 0) {
      if (seg.key && seg.key !== key) glSegAnchor.delete(seg.key);
      glSegAnchor.delete(key);
      seg.vertCount = 0;
      seg.key = key;
      return indexChanged;
    }
    noteGlSegBounds(key, builder);
    const dataBytes = view.byteLength;
    const prevLen = seg.vertCount * GL_VERTEX_FLOATS;
    if (!seg.vbo) seg.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
    if (seg.data && seg.data.length >= len && seg.gpuBytes >= dataBytes && prevLen === len) {
      // Retained buffer: find changed range and upload only that range.
      let first = -1;
      let last = -1;
      const prev = seg.data;
      for (let i = 0; i < len; i++) {
        if (view[i] !== prev[i]) { if (first === -1) first = i; last = i; }
      }
      if (first === -1) {
        // Content identical - skip GPU upload, keep retained buffer.
        seg.key = key;
        return indexChanged;
      }
      // Copy and upload only the changed float range.
      prev.set(view.subarray(first, last + 1), first);
      gl.bufferSubData(gl.ARRAY_BUFFER, first * 4, prev.subarray(first, last + 1));
    } else if (seg.data && seg.data.length >= len && seg.gpuBytes >= dataBytes) {
      // Buffer is big enough (spare capacity) and vertex count changed: copy and upload used range.
      seg.data.set(view);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, seg.data.subarray(0, len));
    } else {
      // Grow/reallocate retained GPU buffer geometrically so subsequent appends use bufferSubData.
      let cap = Math.max(256, seg.data ? seg.data.length : 0);
      while (cap < len) cap *= 2;
      const next = new Float32Array(cap);
      next.set(view);
      gl.bufferData(gl.ARRAY_BUFFER, next, gl.DYNAMIC_DRAW);
      seg.data = next;
      seg.gpuBytes = next.byteLength;
    }
    seg.vertCount = (len / GL_VERTEX_FLOATS) | 0;
    seg.key = key;
    return true;
  }

  function glAppendFloatsToSeg(seg: GlBufSeg, gl: WebGLRenderingContext, extra: Float32Array, extraLen: number, key: string, appendSequentialIndices = false): void {
    if (extraLen <= 0) return;
    seg.opaqueCacheDirty = true;
    if (appendSequentialIndices) seg.indexMaxDirty = true;
    const usedFloats = seg.vertCount * GL_VERTEX_FLOATS;
    const needFloats = usedFloats + extraLen;
    if (!seg.vbo) seg.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
    const slice = extra.subarray(0, extraLen);
    if (!seg.data || seg.data.length < needFloats || seg.gpuBytes < needFloats * 4) {
      let cap = Math.max(512, seg.data ? seg.data.length : 0);
      while (cap < needFloats) cap *= 2;
      const next = new Float32Array(cap);
      if (seg.data && usedFloats > 0) next.set(seg.data.subarray(0, usedFloats));
      next.set(slice, usedFloats);
      gl.bufferData(gl.ARRAY_BUFFER, next, gl.DYNAMIC_DRAW);
      seg.data = next;
      seg.gpuBytes = next.byteLength;
    } else {
      seg.data.set(slice, usedFloats);
      gl.bufferSubData(gl.ARRAY_BUFFER, usedFloats * 4, slice);
    }
    seg.vertCount = (needFloats / GL_VERTEX_FLOATS) | 0;
    if (appendSequentialIndices) {
      const previousIndexCount = seg.indexCount || 0;
      const nextIndexCount = seg.vertCount;
      let indices = seg.indexData;
      if (!indices || indices.length < nextIndexCount) {
        let capacity = Math.max(256, indices?.length || 0);
        while (capacity < nextIndexCount) capacity *= 2;
        indices = new Uint32Array(capacity);
        if (previousIndexCount) indices.set(seg.indexData!.subarray(0, previousIndexCount));
        seg.indexData = indices;
        seg.indexDirty = true;
        seg.indexDirtyRanges = [0, nextIndexCount];
      } else {
        for (let i = previousIndexCount; i < nextIndexCount; i++) indices[i] = i;
        if (nextIndexCount > previousIndexCount) {
          seg.indexDirty = true;
          seg.indexDirtyRanges.push(previousIndexCount, nextIndexCount);
        }
      }
      seg.indexCount = nextIndexCount;
    }
    seg.key = key;
    expandGlSegBounds(key, extra, extraLen);
  }

  function glEnsureVbo(seg: {vbo: WebGLBuffer|null}, gl: WebGLRenderingContext): WebGLBuffer {
    if (!seg.vbo) seg.vbo = gl.createBuffer();
    return seg.vbo!;
  }

  const _fpF64 = new Float64Array(1);
  const _fpU32 = new Uint32Array(_fpF64.buffer);
  let _fpH1 = 0;
  let _fpH2 = 0;

  function _fpMixNum(v: any): void {
    const n = typeof v === 'number' ? v : Number(v);
    if ((n | 0) === n) {
      // Tag 1 for 32-bit ints (-0 normalizes to 0); keeps ints disjoint from IEEE-754 pairs.
      const iv = n | 0;
      const h1 = Math.imul(_fpH1 ^ 1, 16777619) >>> 0;
      const h2 = (Math.imul(_fpH2, 33) ^ 1) >>> 0;
      _fpH1 = Math.imul(h1 ^ iv, 16777619) >>> 0;
      _fpH2 = (Math.imul(h2, 33) ^ iv) >>> 0;
      return;
    }
    if (!Number.isFinite(n)) {
      _fpH1 = Math.imul(_fpH1 ^ 0x3c3c3c3c, 16777619) >>> 0;
      _fpH2 = (Math.imul(_fpH2, 33) ^ 0x3c3c3c3c) >>> 0;
      return;
    }
    _fpF64[0] = n;
    const lo = _fpU32[0], hi = _fpU32[1];
    let h1 = Math.imul(_fpH1 ^ 2, 16777619) >>> 0;
    let h2 = (Math.imul(_fpH2, 33) ^ 2) >>> 0;
    h1 = Math.imul(h1 ^ lo, 16777619) >>> 0;
    h2 = (Math.imul(h2, 33) ^ lo) >>> 0;
    _fpH1 = Math.imul(h1 ^ hi, 16777619) >>> 0;
    _fpH2 = (Math.imul(h2, 33) ^ hi) >>> 0;
  }

  function _fpMixStr(s: any): void {
    const str = typeof s === 'string' ? s : String(s);
    const len = str.length;
    let h1 = Math.imul(_fpH1 ^ len, 16777619) >>> 0;
    let h2 = (Math.imul(_fpH2, 33) ^ len) >>> 0;
    for (let k = 0; k < len; k++) {
      const c = str.charCodeAt(k);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = (Math.imul(h2, 33) ^ c) >>> 0;
    }
    _fpH1 = h1;
    _fpH2 = h2;
  }

  function graphGlHashNodesRange(nodes: any[], start: number, end: number, seedH1 = 2166136261, seedH2 = 5381): [number, number] {
    _fpH1 = seedH1 >>> 0;
    _fpH2 = seedH2 >>> 0;
    for (let i = start; i < end; i++) {
      const n: any = nodes[i];
      let mask = 0;
      if (n.id != null && n.id !== '') mask |= 1 << 19;
      if (n.x != null) mask |= 1 << 17;
      if (n.y != null) mask |= 1 << 18;
      if (n.width != null) mask |= 1;
      if (n.w != null) mask |= 2;
      if (n.height != null) mask |= 4;
      if (n.h != null) mask |= 8;
      if (n.type) mask |= 16;
      if (n.shape) mask |= 32;
      if (n.color) mask |= 64;
      if (n.strokeColor) mask |= 128;
      if (n.strokeStyle) mask |= 256;
      if (n.strokeSize != null) mask |= 512;
      if (n.label != null && n.label !== '') mask |= 1024;
      if (n.labelPosition) mask |= 2048;
      if (n.labelColor) mask |= 4096;
      if (n.labelFont) mask |= 8192;
      if (n.labelSize != null) mask |= 16384;
      if (n.order != null) mask |= 32768;
      if (n.hidden) mask |= 65536;
      _fpH1 = Math.imul(_fpH1 ^ mask, 16777619) >>> 0;
      _fpH2 = (Math.imul(_fpH2, 33) ^ mask) >>> 0;
      if (mask & (1 << 19)) _fpMixStr(n.id);
      if (mask & (1 << 17)) _fpMixNum(n.x);
      if (mask & (1 << 18)) _fpMixNum(n.y);
      if (mask & 1023) {
        if (mask & 1) _fpMixNum(n.width);
        if (mask & 2) _fpMixNum(n.w);
        if (mask & 4) _fpMixNum(n.height);
        if (mask & 8) _fpMixNum(n.h);
        if (mask & 16) _fpMixStr(n.type);
        if (mask & 32) _fpMixStr(n.shape);
        if (mask & 64) _fpMixStr(n.color);
        if (mask & 128) _fpMixStr(n.strokeColor);
        if (mask & 256) _fpMixStr(n.strokeStyle);
        if (mask & 512) _fpMixNum(n.strokeSize);
      }
      if (mask & 1024) _fpMixStr(n.label);
      if (mask & 30720) {
        if (mask & 2048) _fpMixStr(n.labelPosition);
        if (mask & 4096) _fpMixStr(n.labelColor);
        if (mask & 8192) _fpMixStr(n.labelFont);
        if (mask & 16384) _fpMixNum(n.labelSize);
      }
      if (mask & 32768) _fpMixNum(n.order);
    }
    return [_fpH1 >>> 0, _fpH2 >>> 0];
  }

  function graphGlHashEdges(edges: any[]): [number, number] {
    const len = edges.length;
    _fpH1 = Math.imul((2166136261 >>> 0) ^ len, 16777619) >>> 0;
    _fpH2 = (Math.imul(5381 >>> 0, 33) ^ len) >>> 0;
    for (let i = 0; i < len; i++) {
      const e: any = edges[i];
      let mask = 0;
      if (e.id != null && e.id !== '') mask |= 1 << 13;
      if (e.from != null && e.from !== '') mask |= 1 << 14;
      if (e.to != null && e.to !== '') mask |= 1 << 15;
      if (e.direction) mask |= 1;
      if (e.directed) mask |= 2;
      if (e.type) mask |= 4;
      if (e.color) mask |= 8;
      if (e.strokeStyle) mask |= 16;
      if (e.strokeSize != null && e.strokeSize !== '') mask |= 32;
      if (e.arrowSize != null && e.arrowSize !== '') mask |= 64;
      if (e.label != null && e.label !== '') mask |= 128;
      if (e.labelColor) mask |= 256;
      if (e.labelSize != null && e.labelSize !== '') mask |= 512;
      if (e.labelFont) mask |= 1024;
      if (e.weight != null && e.weight !== '') mask |= 2048;
      if (e.hidden) mask |= 4096;
      _fpH1 = Math.imul(_fpH1 ^ mask, 16777619) >>> 0;
      _fpH2 = (Math.imul(_fpH2, 33) ^ mask) >>> 0;
      if (mask & (1 << 13)) _fpMixStr(e.id);
      if (mask & (1 << 14)) _fpMixStr(e.from);
      if (mask & (1 << 15)) _fpMixStr(e.to);
      if (mask & 4093) {
        if (mask & 1) _fpMixStr(e.direction);
        if (mask & 4) _fpMixStr(e.type);
        if (mask & 8) _fpMixStr(e.color);
        if (mask & 16) _fpMixStr(e.strokeStyle);
        if (mask & 32) _fpMixNum(e.strokeSize);
        if (mask & 64) _fpMixNum(e.arrowSize);
        if (mask & 128) _fpMixStr(e.label);
        if (mask & 256) _fpMixStr(e.labelColor);
        if (mask & 512) _fpMixNum(e.labelSize);
        if (mask & 1024) _fpMixStr(e.labelFont);
        if (mask & 2048) _fpMixStr(e.weight);
      }
    }
    return [_fpH1 >>> 0, _fpH2 >>> 0];
  }

  // Tracks clean tail-only node appends (currently wired for addNode and
  // addNodeFromMatrix) across pushHistory + queueRender so graphGlRender can
  // take B2 (and extend any cached prefix hash) in O(added) instead of scanning
  // all existing nodes and edges. endGraphGlNodesAppend accepts arbitrary batch
  // sizes and accumulates across back-to-back calls before a render; any
  // intervening style/document/graph revision or array change invalidates it.
  // Unbracketed multi-add/paste flows in steady-state incremental mode still
  // skip the upfront full hash via canDeferToInc (deferredFp = true) and run
  // B4's direct field diff.
  function beginGraphGlNodesAppend(prevLen: number): boolean {
    if (!isWebglBackendActive()) return false;
    const gAny: any = graphGl as any;
    const curDocRev = typeof documentRev !== 'undefined' ? documentRev : 0;
    const curStyleRev = typeof styleRev !== 'undefined' ? styleRev : 0;
    const baseN = typeof gAny.lastFpNodeCount === 'number' ? gAny.lastFpNodeCount : -1;
    const pending = gAny.fpCleanAppendCount || 0;
    if (baseN > 0 && prevLen === baseN + pending
      && state.nodes === gAny.fpNodesRef && state.edges === gAny.fpEdgesRef
      && state.edges.length === gAny.lastFpEdgeCount
      && curDocRev === gAny.fpDocRev && curStyleRev === gAny.fpStyleRev && graphRev === gAny.fpGraphRev) {
      gAny._appendExpectDoc = curDocRev + 1;
      gAny._appendExpectStyle = curStyleRev + 1;
      gAny._appendExpectGraph = graphRev;
      gAny._appendExpectPrevLen = prevLen;
      gAny._appendExpectBaseN = baseN;
      return true;
    }
    gAny.fpCleanAppendCount = 0;
    return false;
  }

  function endGraphGlNodesAppend(added: number): void {
    const gAny: any = graphGl as any;
    const curDocRev = typeof documentRev !== 'undefined' ? documentRev : 0;
    const curStyleRev = typeof styleRev !== 'undefined' ? styleRev : 0;
    if (added > 0
      && gAny.lastFpNodeCount === gAny._appendExpectBaseN
      && state.nodes === gAny.fpNodesRef && state.edges === gAny.fpEdgesRef
      && state.nodes.length === gAny._appendExpectPrevLen + added
      && state.edges.length === gAny.lastFpEdgeCount
      && curDocRev === gAny._appendExpectDoc && curStyleRev === gAny._appendExpectStyle && graphRev === gAny._appendExpectGraph) {
      gAny.fpCleanAppendCount = (gAny.fpCleanAppendCount || 0) + added;
      gAny.fpDocRev = curDocRev;
      gAny.fpStyleRev = curStyleRev;
      gAny.fpGraphRev = graphRev;
    } else {
      gAny.fpCleanAppendCount = 0;
    }
  }

  function graphGlSettingsKeys(showLabels: boolean, nodePointMode: boolean): { nodeSettingsKey: string; edgeSettingsKey: string } {
    const s = state.settings || ({} as any);
    const vr = s.visibleRange || { start: -1, end: -1 };
    // Include grid presence (not pan-varying extents/line counts) so the
    // initial empty->ready transition triggers a rebuild while pans reuse it.
    const grid = (typeof getWebglGridGeom === 'function') ? getWebglGridGeom() : null;
    // Include exact renderOriginX/Y and renderScale so floating-origin rebases
    // (Fit / pan across 1e6 cells) always invalidate retained meshes.
    const common = `${vr.start ?? -9999}|${vr.end ?? -9999}|${showLabels ? 1 : 0}|${nodePointMode ? 'P' : 'N'}|${s.canvasBgColor || ''}|${s.labelOutlineMode || ''}|${s.labelOutlineColor || ''}|${Number(s.labelOutlineWidth) || 0}|${s.gridMode || ''}|${(Number(s.gridSizeX) || 0) * 10}|${(Number(s.gridSizeY) || 0) * 10}|${s.gridColor || ''}|${grid ? 1 : -7}|${renderScale || 1}|${Number(renderOriginX) || 0}|${Number(renderOriginY) || 0}`;
    // styleFingerprint covers graphDefaults (labelsPolicy, labelOutline*,
    // edgeWeight*), node/edge defaults, and all per-type style maps — so once
    // settings keys match, raw node/edge fields uniquely determine resolved style.
    const nodeStyle = typeof styleFingerprint === 'function' ? styleFingerprint('node') : '';
    const edgeStyle = typeof styleFingerprint === 'function' ? styleFingerprint('edge') : '';
    return {
      nodeSettingsKey: `${common}|${nodeStyle}`,
      edgeSettingsKey: `${common}|${Number(s.edgeArrowScale) || 0}|${edgeStyle}`,
    };
  }

  const MAX_INDEXED_QUAD_SLOTS = Math.floor(0x10000 / 4);
  function glGeometryIsOpaque(seg: GlBufSeg): boolean {
    if (seg.opaqueCacheKnown && !seg.opaqueCacheDirty) return Boolean(seg.opaqueCacheValue);
    const data = seg.data;
    let opaque = Boolean(data && seg.vertCount > 0);
    if (opaque && data) {
      for (let i = 0; i < seg.vertCount; i++) {
        const colorU = data[i * GL_VERTEX_FLOATS + 2];
        const colorV = data[i * GL_VERTEX_FLOATS + 3];
        const index = Math.floor(colorU * 256) + Math.floor(colorV * 256) * 256;
        if (glPaletteBytes[index * 4 + 3] !== 255) { opaque = false; break; }
      }
    }
    graphGl.opacityScanCalls++;
    graphGl.opacityScanVertices += seg.vertCount;
    seg.opaqueCacheKnown = true;
    seg.opaqueCacheValue = opaque;
    seg.opaqueCacheDirty = false;
    return opaque;
  }

  function glQuadSlotVisible(data: Float32Array, slot: number, m: GraphCameraMapping, vertexStride = GL_QUAD_FLOATS): boolean {
    // Text and node-atlas quads are axis-aligned and store four unique corners.
    // Read opposite corners rather than transforming every vertex for culling.
    const off = slot * vertexStride;
    const farCorner = GL_VERTEX_FLOATS * 2;
    const scale = m.scale / glRs();
    const x0 = data[off] * scale + m.tx;
    const y0 = data[off + 1] * scale + m.ty;
    const x1 = data[off + farCorner] * scale + m.tx;
    const y1 = data[off + farCorner + 1] * scale + m.ty;
    return Math.max(x0, x1) > 0 && Math.min(x0, x1) < m.vpW
      && Math.max(y0, y1) > 0 && Math.min(y0, y1) < m.vpH;
  }

  // GPU-only grid renderer (WebGL2, zero vertex buffers, zero CPU line positions):
  // - Low zoom / close case (large cells on screen, few lines): pure vertex shader with gl_VertexID (gl.LINES)
  // - High unzoom / far case (small cells on screen, many lines): pure fragment shader fullscreen triangle with gl_VertexID
  function graphGlDrawGpuGrid(gl: WebGLRenderingContext, m: GraphCameraMapping): boolean {
    const lineProg = graphGl.gridLineProg;
    const fragProg = graphGl.gridFragProg;
    if (!lineProg || !fragProg) return false;
    const grid = (typeof getWebglGridGeom === 'function') ? getWebglGridGeom() : null;
    if (!grid) return true; // grid disabled/empty
    const stepX = Number(grid.stepX) || 0;
    const stepY = Number(grid.stepY) || 0;
    if (!(stepX > 0 && stepY > 0 && Number.isFinite(stepX) && Number.isFinite(stepY))) return true;
    const rs = glRs();
    const gStepX = stepX * rs;
    const gStepY = stepY * rs;
    const majorEveryX = Math.max(1, Number(grid.majorEveryX) || 5);
    const majorEveryY = Math.max(1, Number(grid.majorEveryY) || 5);
    const phaseX = (typeof worldGridPhase === 'function')
      ? worldGridPhase(renderOriginX, stepX * majorEveryX) * rs : 0;
    const phaseY = (typeof worldGridPhase === 'function')
      ? worldGridPhase(renderOriginY, stepY * majorEveryY) * rs : 0;
    const minor = parseCssColorToRgba(grid.minorColor || 'rgba(148,163,184,0.105)', '#94a3b8');
    const major = parseCssColorToRgba(grid.majorColor || 'rgba(148,163,184,0.16)', '#94a3b8');
    // Use the un-anchored clip uniform directly so the grid is never shifted
    // by a stale segment anchor from the previous draw call.
    currentSegKey = 'grid';
    const u = graphGlClipUniform(m);
    if (!Number.isFinite(u.sx) || !Number.isFinite(u.sy) || u.sx === 0 || u.sy === 0) return true;
    const visX0 = (-1 - u.tx) / u.sx;
    const visX1 = (1 - u.tx) / u.sx;
    const visY0 = (1 - u.ty) / u.sy;
    const visY1 = (-1 - u.ty) / u.sy;
    const minX = Math.min(visX0, visX1), maxX = Math.max(visX0, visX1);
    const minY = Math.min(visY0, visY1), maxY = Math.max(visY0, visY1);
    const nV = Math.max(0, Math.floor((maxX + phaseX) / gStepX) - Math.floor((minX + phaseX) / gStepX) + 1);
    const nH = Math.max(0, Math.floor((maxY + phaseY) / gStepY) - Math.floor((minY + phaseY) / gStepY) + 1);
    const totalLines = nV + nH;
    // Screen pixel size of a single grid cell determines close vs far path.
    const cellPx = Math.min(gStepX * Math.abs(u.sx) * m.vpW * 0.5, gStepY * Math.abs(u.sy) * m.vpH * 0.5);
    const useCloseVertexShader = cellPx >= 16 && totalLines <= 128 && totalLines > 0;
    // Unbind any array buffer so no vertex buffer is used by either path.
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    if (useCloseVertexShader) {
      gl.useProgram(lineProg.prog);
      gl.uniform4f(lineProg.uClip, u.sx, u.sy, u.tx, u.ty);
      gl.uniform4f(lineProg.uVisBounds, minX, minY, maxX, maxY);
      gl.uniform2f(lineProg.uGridStep, gStepX, gStepY);
      gl.uniform2f(lineProg.uGridPhase, phaseX, phaseY);
      gl.uniform2f(lineProg.uMajorEvery, majorEveryX, majorEveryY);
      gl.uniform1i(lineProg.uVertLineCount, nV);
      gl.uniform4f(lineProg.uMinorColor, minor[0], minor[1], minor[2], minor[3]);
      gl.uniform4f(lineProg.uMajorColor, major[0], major[1], major[2], major[3]);
      gl.drawArrays(gl.LINES, 0, totalLines * 2);
    } else {
      // Pre-reduce clip->cell mapping in float64 modulo majorStep so the
      // fragment shader operates strictly on small numbers near 0 (zero drift).
      const cellsPerClipX = 1 / (u.sx * gStepX);
      const cellsPerClipY = 1 / (u.sy * gStepY);
      const majorStepX = gStepX * majorEveryX;
      const majorStepY = gStepY * majorEveryY;
      const originX = (-u.tx / u.sx) + phaseX;
      const originY = (-u.ty / u.sy) + phaseY;
      const offX = (((originX % majorStepX) + majorStepX) % majorStepX) / gStepX;
      const offY = (((originY % majorStepY) + majorStepY) % majorStepY) / gStepY;
      gl.useProgram(fragProg.prog);
      gl.uniform2f(fragProg.uCellsPerClip, cellsPerClipX, cellsPerClipY);
      gl.uniform2f(fragProg.uCellOffset, offX, offY);
      gl.uniform2f(fragProg.uMajorEvery, majorEveryX, majorEveryY);
      gl.uniform4f(fragProg.uMinorColor, minor[0], minor[1], minor[2], minor[3]);
      gl.uniform4f(fragProg.uMajorColor, major[0], major[1], major[2], major[3]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return true;
  }

  function graphGlDrawRetained(m: GraphCameraMapping) {
    const gl = graphGl.gl; const prog = graphGl.prog;
    if (!gl || !prog) return;
    // Draw the world-space grid entirely on GPU first so graph geometry paints over it.
    if (!graphGlDrawGpuGrid(gl, m)) {
      gl.useProgram(prog.prog);
      if (graphGl.gridSeg.vbo && graphGl.gridSeg.vertCount > 0) {
        currentSegKey = 'grid';
        glDrawPrepared(gl, prog, graphGl.gridSeg.vbo, graphGl.gridSeg.vertCount, m, false, null);
      }
    }
    gl.useProgram(prog.prog);
    const pointMode = !!(graphGl as any).lastPointMode;
    // edges (selection halos sit in edgeSelSeg directly beneath edge bodies)
    if (!pointMode && graphGl.edgeSelSeg.vbo && graphGl.edgeSelSeg.vertCount > 0) {
      currentSegKey = 'edges-sel';
      glDrawMeshSeg(gl, prog, graphGl.edgeSelSeg, m, gl.TRIANGLES);
    }
    if (graphGl.edgesSeg.vbo && graphGl.edgesSeg.vertCount > 0) {
      currentSegKey = pointMode ? 'edges-lines' : 'edges';
      const opaqueEdges = glGeometryIsOpaque(graphGl.edgesSeg);
      if (opaqueEdges) gl.disable(gl.BLEND);
      if (pointMode) glDrawMeshSeg(gl, prog, graphGl.edgesSeg, m, gl.LINES);
      else glDrawMeshSeg(gl, prog, graphGl.edgesSeg, m, gl.TRIANGLES);
      if (opaqueEdges) gl.enable(gl.BLEND);
    }
    if (pointMode) {
      // nodes as GL_POINTS (no textured quads / no thick node meshes)
      if (graphGl.nodeSolidSeg.vbo && graphGl.nodeSolidSeg.vertCount > 0) {
        const psize = Math.max(1, Math.min(64, Math.round(m.scale * 50 * (m.dpr || graphGl.lastDpr || 1)))); // ~node diameter in device px
        currentSegKey = 'nodes-points';
        glDrawMeshSeg(gl, prog, graphGl.nodeSolidSeg, m, gl.POINTS, false, null, 0, undefined, psize);
      }
    } else {
      // Ellipse sprites and all polygonal node meshes share a triangle stream.
      // Mesh UVs sample the atlas' reserved white swatch, so contiguous sprite
      // and mesh geometry on the same page is submitted in one draw call.
      const nodeMixSeg = graphGl.nodeMixSeg;
      const nodeBounds = glSegAnchor.get('node-mixed');
      const nodeMixVisible = Boolean(nodeBounds
        && m.tx + nodeBounds.maxX * m.scale >= 0 && m.tx + nodeBounds.minX * m.scale <= m.vpW
        && m.ty + nodeBounds.maxY * m.scale >= 0 && m.ty + nodeBounds.minY * m.scale <= m.vpH);
      if (nodeMixVisible && nodeMixSeg.vbo && nodeMixSeg.vertCount > 0) {
        for (const batch of graphGl.nodeMixBatches) {
          currentSegKey = 'node-mixed';
          glDrawMeshSeg(gl, prog, nodeMixSeg, m, gl.TRIANGLES, Boolean(batch.tex), batch.tex, batch.startIndex, batch.indexCount);
        }
      }
      // Text and node sprites share the same immutable canonical quad EBO.
      // Draw whole texture batches and let viewport clipping discard offscreen
      // fragments; camera movement never rewrites a visibility index list.
      if (graphGl.textSeg.vbo && graphGl.textSeg.vertCount > 0 && graphGl.lastTextBatches?.length) {
        const indexBuffer = graphGl.nodeQuadIndexBuffer;
        if (!indexBuffer) throw new Error('Quad index buffer is unavailable');
        const chunkSlots = MAX_INDEXED_QUAD_SLOTS;
        const textData = graphGl.textSeg.data;
        const graphDefaults = state.settings?.graphDefaults || {};
        const wantsLabelCulling = graphDefaults.labelOcclusionCulling !== false;
        const canBatchText = !wantsLabelCulling || !textData
          || !graphGl.lastTextBatches.some(batch => batch.vertCount / 4 > 512);
        currentSegKey = 'text';
        if (!(canBatchText && glDrawTextMultiBatch(m, graphGl.lastTextBatches))) {
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
          for (const batch of graphGl.lastTextBatches) {
            let slot = batch.startVert / 4;
            const endSlot = slot + batch.vertCount / 4;
            // Per-glyph culling can fragment one texture batch into many tiny
            // draws when visible/offscreen labels interleave. For ordinary-sized
            // pages, submit the indexed batch and let viewport clipping discard
            // fragments; reserve CPU culling for large batches where it pays off.
            const cullThisBatch = wantsLabelCulling && Boolean(textData)
              && (endSlot - slot) > 512;
            while (slot < endSlot) {
              if (cullThisBatch && textData && !glQuadSlotVisible(textData, slot, m)) { slot++; continue; }
              const chunkStart = Math.floor(slot / chunkSlots) * chunkSlots;
              const chunkEnd = Math.min(endSlot, chunkStart + chunkSlots);
              const runStart = slot;
              let runEnd = slot + 1;
              while (runEnd < chunkEnd && (!cullThisBatch || !textData || glQuadSlotVisible(textData, runEnd, m))) runEnd++;
              currentSegKey = 'text';
              glDrawPrepared(gl, prog, graphGl.textSeg.vbo, (runEnd - runStart) * 6, m, true, batch.tex,
                chunkStart * 4, gl.TRIANGLES, 1,
                (runStart - chunkStart) * 6 * Uint16Array.BYTES_PER_ELEMENT, gl.UNSIGNED_SHORT);
              slot = runEnd;
            }
          }
        }
      }
    }
    // overlay (selection/drag) - triangles (skipped in point LOD mode)
    if (!pointMode && graphGl.overlaySeg.vbo && graphGl.overlaySeg.vertCount > 0) { currentSegKey = (graphGl.overlaySeg.key || 'overlay'); glDrawMeshSeg(gl, prog, graphGl.overlaySeg, m, gl.TRIANGLES); }
  }

  // Edge-draft line and selection-draft shapes (rubber band / lasso / brush /
  // polygon). Small enough to rebuild per frame; extracted so the draft-only
  // fast path in graphGlRender can rebuild just this segment while a draft is
  // being dragged, instead of the whole scene.
  function buildGraphGlOverlay(b: GlMeshBuilder, m: GraphCameraMapping, rs: number, inv: number): void {
    if (edgeDraft && typeof edgeDraft.x === 'number') {
      const from = nodeById(edgeDraft.from);
      if (from) {
        const a = mapWorldToCss(m, from.x, from.y); // render-space
        const bb = mapWorldToCss(m, edgeDraft.x, edgeDraft.y);
        const draftTarget = (edgeDraft as any).targetNodeId;
        const draftColor = parseCssColorToRgba('#22d3ee', '#22d3ee');
        const draftW = Math.max(1.5 * inv, (draftTarget ? 3 : 2) * inv);
        b.pushLine(a.x,a.y,bb.x,bb.y, draftW, draftColor);
        const ang = Math.atan2(bb.y-a.y, bb.x-a.x);
        const ah = (draftTarget ? 12 : 10) * rs;
        const baseX = bb.x - Math.cos(ang)*ah;
        const baseY = bb.y - Math.sin(ang)*ah;
        const nx = -Math.sin(ang)*ah*0.45;
        const ny = Math.cos(ang)*ah*0.45;
        b.pushTri(bb.x,bb.y, baseX+nx, baseY+ny, baseX-nx, baseY-ny, draftColor);
      }
    }
    if (selectDraft) {
      const color = parseCssColorToRgba('rgba(34,211,238,0.85)', '#22d3ee');
      const fill = parseCssColorToRgba('rgba(34,211,238,0.10)', '#22d3ee');
      const strokeW = Math.max(1, 1.5) * rs / Math.max(0.001, m.scale);
      if (selectDraft.tool === 'rect') {
        const x0 = Math.min(selectDraft.start.x, selectDraft.end.x);
        const y0 = Math.min(selectDraft.start.y, selectDraft.end.y);
        const x1 = Math.max(selectDraft.start.x, selectDraft.end.x);
        const y1 = Math.max(selectDraft.start.y, selectDraft.end.y);
        const p0 = mapWorldToCss(m, x0, y0), p1 = mapWorldToCss(m, x1, y1);
        const cx = (p0.x+p1.x)/2, cy = (p0.y+p1.y)/2, w = Math.abs(p1.x-p0.x), h = Math.abs(p1.y-p0.y);
        b.pushRect(cx,cy,w,h,fill);
        b.pushRectStroke(cx,cy,w,h,strokeW,color);
      } else if (selectDraft.tool === 'line') {
        const a = mapWorldToCss(m, selectDraft.start.x, selectDraft.start.y);
        const bb = mapWorldToCss(m, selectDraft.end.x, selectDraft.end.y);
        b.pushLine(a.x,a.y,bb.x,bb.y,strokeW,color);
      } else if (selectDraft.tool === 'brush') {
        const c = mapWorldToCss(m, selectDraft.end.x, selectDraft.end.y);
        const r = ((state.settings.brushDiameter || 80) / 2) * rs;
        b.pushCircle(c.x,c.y,r,fill,32);
        b.pushEllipseStroke(c.x,c.y,r,r,strokeW,color,32);
      } else if (selectDraft.tool === 'polygon') {
        const pts = (selectDraft.points || []).map((p:any) => mapWorldToCss(m, p.x, p.y));
        if (pts.length >= 2) {
          b.pushPolyline(pts, strokeW, color, false);
          if (selectDraft.end && selectDraft.points && selectDraft.points.length) {
            const last = mapWorldToCss(m, selectDraft.points[selectDraft.points.length-1].x, selectDraft.points[selectDraft.points.length-1].y);
            const cur = mapWorldToCss(m, selectDraft.end.x, selectDraft.end.y);
            b.pushLine(last.x,last.y,cur.x,cur.y,strokeW,color);
          }
        }
      } else {
        const pts = (selectDraft.points || []).map((p:any) => mapWorldToCss(m, p.x, p.y));
        if (pts.length >= 3) {
          b.pushPolygon(pts, fill);
          b.pushPolyline(pts, strokeW, color, true);
        } else if (pts.length === 2) {
          b.pushLine(pts[0].x,pts[0].y,pts[1].x,pts[1].y,strokeW,color);
        }
      }
    }
  }


  function nodeLabelPlacement(v: any, p: {x:number;y:number}, rs: number) {
    let anchor = 'middle', baseline = 'middle';
    let lx = 0, ly = 0;
    const offset = (Math.max(v.width || 50, v.height || 50) / 2 + (v.labelSize || 13) * 0.7) * rs;
    if (v.labelPosition === 'top') { ly = -offset; baseline = 'auto'; }
    else if (v.labelPosition === 'bottom') { ly = offset; baseline = 'hanging'; }
    else if (v.labelPosition === 'left') { lx = -offset; anchor = 'end'; }
    else if (v.labelPosition === 'right') { lx = offset; anchor = 'start'; }
    return { tx: p.x + lx, ty: p.y + ly, anchor, baseline };
  }

  function pushNodeLabelPlate(b: GlMeshBuilder, n: any, v: any, p: {x:number;y:number}, m: GraphCameraMapping, rs: number, inv: number, outlineConf: any): void {
    const fontSizeScreen = (v.labelSize || 13) * m.scale;
    const fontSizeRS = fontSizeScreen * inv;
    const dpr = (m as any).dpr || graphGl.lastDpr || 1;
    const fontPxRaster = Math.max(6, Math.round(fontSizeScreen * dpr));
    const fontFamily = v.labelFont || 'Inter, sans-serif';
    const labelColor = v.labelColor || '#f8fafc';
    const outlineWRS = labelOutlineThickness(outlineConf, v.labelSize || 13) * m.scale * inv;
    const { tx, ty, anchor, baseline } = nodeLabelPlacement(v, p, rs);
    const key = `t:${n.label}|${fontPxRaster}|${fontFamily}|${labelColor}|none|${outlineConf.color}|0`;
    const tex = graphGl.textCache?.make(key, n.label, fontPxRaster, fontFamily, labelColor, 'none', outlineConf.color, 0, 800, true, true);
    if (!tex) return;
    const platePad = Math.max(2 * rs, outlineWRS * 0.8);
    const plateW = tex.textW * (fontSizeRS / tex.fontPx) + platePad * 2;
    const plateH = fontSizeRS * 1.12 + platePad;
    let px = tx - plateW / 2, py = ty - plateH / 2;
    if (anchor === 'start') px = tx - platePad;
    else if (anchor === 'end') px = tx - plateW + platePad;
    if (baseline === 'auto') py = ty - plateH + fontSizeRS * 0.2;
    else if (baseline === 'hanging') py = ty - fontSizeRS * 0.2;
    b.pushRect(px + plateW / 2, py + plateH / 2, plateW, plateH, parseCssColorToRgba(outlineConf.color, '#020617'));
  }

  // --- Incremental retained-mesh pools (shared by edges, solid nodes, text plates, and labels) ---
  function glCollapseVerts(data: Float32Array, off: number, floatCount: number, ax: number, ay: number): void {
    const cx = Number.isFinite(ax) ? ax : 0;
    const cy = Number.isFinite(ay) ? ay : 0;
    const end = off + floatCount;
    for (let k = off; k < end; k += GL_VERTEX_FLOATS) {
      data[k] = cx; data[k + 1] = cy;
      data[k + 2] = 0; data[k + 3] = 0; data[k + 4] = 0; data[k + 5] = 0;
    }
  }

  function glUploadCoalescedRanges(gl: WebGLRenderingContext, data: Float32Array, pairs: number[], gapFloats: number): void {
    const pLen = pairs.length;
    if (pLen === 0) return;
    if (pLen === 2) {
      gl.bufferSubData(gl.ARRAY_BUFFER, pairs[0] * 4, data.subarray(pairs[0], pairs[1]));
      return;
    }
    const count = pLen >> 1;
    // Insertion sort in place on tiny dirty lists; otherwise index sort.
    const order = new Int32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    order.sort((a, b) => pairs[a << 1] - pairs[b << 1]);
    let rs = pairs[order[0] << 1];
    let re = pairs[(order[0] << 1) + 1];
    for (let i = 1; i < count; i++) {
      const idx = order[i] << 1;
      const s = pairs[idx], e = pairs[idx + 1];
      if (s <= re + gapFloats) {
        if (e > re) re = e;
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, rs * 4, data.subarray(rs, re));
        rs = s; re = e;
      }
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, rs * 4, data.subarray(rs, re));
  }

  function glUploadCoalescedSlots(gl: WebGLRenderingContext, data: Float32Array, slots: number[], floatsPerSlot: number, gapSlots = 16): void {
    const n = slots.length;
    if (n === 0) return;
    if (n > 1) slots.sort((a, b) => a - b);
    let rs = slots[0], re = slots[0];
    for (let i = 1; i < n; i++) {
      const s = slots[i];
      if (s <= re + gapSlots) {
        if (s > re) re = s;
      } else {
        const sf = rs * floatsPerSlot, ef = (re + 1) * floatsPerSlot;
        gl.bufferSubData(gl.ARRAY_BUFFER, sf * 4, data.subarray(sf, ef));
        rs = s; re = s;
      }
    }
    const sf = rs * floatsPerSlot, ef = (re + 1) * floatsPerSlot;
    gl.bufferSubData(gl.ARRAY_BUFFER, sf * 4, data.subarray(sf, ef));
  }

  type GlSlotEntry = { off: number; len: number; cap: number; ax: number; ay: number; indexOff?: number; indexLen?: number; indexCap?: number };
  class GlSlotPool {
    entries = new Map<string, GlSlotEntry>();
    usedFloats = 0;
    usedIndices = 0;
    deadFloats = 0;
    needFullUpload = false;
    bulkMode = false;
    dirty: number[] = [];
    indexData: Uint32Array | null = null;
    indexDirty = false;
    indexDirtyRanges: number[] = [];
    private key: string;
    constructor(key: string) { this.key = key; }
    clear(seg: GlBufSeg): void {
      seg.opaqueCacheDirty = true;
      seg.indexMaxDirty = true;
      this.entries.clear();
      this.usedFloats = 0;
      this.usedIndices = 0;
      this.deadFloats = 0;
      this.needFullUpload = false;
      this.indexDirty = false;
      this.indexDirtyRanges.length = 0;
      seg.indexCount = 0;
      this.bulkMode = false;
      this.dirty.length = 0;
      seg.vertCount = 0;
      glSegAnchor.delete(this.key);
    }
    beginBulk(seg: GlBufSeg): void {
      this.clear(seg);
      this.bulkMode = true;
    }
    endBulk(): void {
      this.bulkMode = false;
      this.dirty.length = 0;
      if (!this.needFullUpload && this.usedFloats > 0) this.dirty.push(0, this.usedFloats);
    }
    set(seg: GlBufSeg, id: string, src: Float32Array, len: number, ax: number, ay: number, srcIndices?: ArrayLike<number> | null): void {
      if (len <= 0) { this.remove(seg, id); return; }
      const cx = Number.isFinite(ax) ? ax : 0;
      const cy = Number.isFinite(ay) ? ay : 0;
      if (!seg.data) {
        let cap = 1024;
        while (cap < len) cap *= 2;
        seg.data = new Float32Array(cap);
        this.needFullUpload = true;
      }
      const prev = this.entries.get(id);
      let vertexOff = prev?.off ?? this.usedFloats;
      let entry = prev;
      if (prev && len <= prev.cap) {
        const d = seg.data;
        d.set(src.subarray(0, len), prev.off);
        if (len < prev.cap) glCollapseVerts(d, prev.off + len, prev.cap - len, cx, cy);
        prev.len = len; prev.ax = cx; prev.ay = cy;
        if (!this.needFullUpload) this.dirty.push(prev.off, prev.off + prev.cap);
      } else {
        if (prev) {
          glCollapseVerts(seg.data, prev.off, prev.cap, prev.ax, prev.ay);
          if (!this.needFullUpload) this.dirty.push(prev.off, prev.off + prev.cap);
          this.deadFloats += prev.cap;
          this.collapseIndices(prev, Math.floor(prev.off / GL_VERTEX_FLOATS));
        }
        const off = this.usedFloats;
        const need = off + len;
        if (seg.data.length < need) {
          let cap = Math.max(1024, seg.data.length);
          while (cap < need) cap *= 2;
          const next = new Float32Array(cap);
          if (off > 0) next.set(seg.data.subarray(0, off));
          seg.data = next;
          this.needFullUpload = true;
          this.dirty.length = 0;
        }
        seg.data.set(src.subarray(0, len), off);
        this.usedFloats = need;
        vertexOff = off;
        entry = { off, len, cap: len, ax: cx, ay: cy };
        this.entries.set(id, entry);
        if (!this.needFullUpload && !this.bulkMode) this.dirty.push(off, need);
      }
      if (srcIndices && srcIndices.length > 0 && entry) this.setIndices(entry, srcIndices, Math.floor(vertexOff / GL_VERTEX_FLOATS));
      expandGlSegBounds(this.key, src, len);
    }
    private setIndices(entry: GlSlotEntry, src: ArrayLike<number>, baseVertex: number): void {
      if (!this.indexData) this.indexData = new Uint32Array(1024);
      if (entry.indexOff !== undefined && entry.indexCap !== undefined && src.length <= entry.indexCap) {
        for (let i = 0; i < entry.indexCap; i++) this.indexData[entry.indexOff + i] = baseVertex + (i < src.length ? src[i] : 0);
        entry.indexLen = src.length;
        this.indexDirty = true;
        this.indexDirtyRanges.push(entry.indexOff, entry.indexOff + entry.indexCap);
        return;
      }
      this.collapseIndices(entry, baseVertex);
      const off = this.usedIndices;
      const need = off + src.length;
      if (this.indexData.length < need) {
        let cap = Math.max(1024, this.indexData.length);
        while (cap < need) cap *= 2;
        const next = new Uint32Array(cap);
        if (off) next.set(this.indexData.subarray(0, off));
        this.indexData = next;
      }
      for (let i = 0; i < src.length; i++) this.indexData[off + i] = baseVertex + src[i];
      entry.indexOff = off; entry.indexLen = src.length; entry.indexCap = src.length;
      this.usedIndices = need;
      this.indexDirty = true;
      this.indexDirtyRanges.push(off, need);
    }
    private collapseIndices(entry: GlSlotEntry, baseVertex: number): void {
      if (entry.indexOff === undefined || entry.indexCap === undefined || !this.indexData) return;
      this.indexData.fill(baseVertex, entry.indexOff, entry.indexOff + entry.indexCap);
      this.indexDirty = true;
      this.indexDirtyRanges.push(entry.indexOff, entry.indexOff + entry.indexCap);
      entry.indexOff = undefined; entry.indexLen = undefined; entry.indexCap = undefined;
    }
    remove(seg: GlBufSeg, id: string): void {
      const prev = this.entries.get(id);
      if (!prev) return;
      this.entries.delete(id);
      if (seg.data) {
        glCollapseVerts(seg.data, prev.off, prev.cap, prev.ax, prev.ay);
        if (!this.needFullUpload) this.dirty.push(prev.off, prev.off + prev.cap);
      }
      this.collapseIndices(prev, Math.floor(prev.off / GL_VERTEX_FLOATS));
      this.deadFloats += prev.cap;
    }
    flush(seg: GlBufSeg, gl: WebGLRenderingContext): void {
      seg.opaqueCacheDirty = true;
      seg.indexMaxDirty = true;
      seg.key = this.key;
      if (this.entries.size === 0 || this.usedFloats === 0) {
        this.usedFloats = 0; this.usedIndices = 0; this.deadFloats = 0;
        this.dirty.length = 0; this.needFullUpload = false;
        this.indexDirty = false;
        this.indexDirtyRanges.length = 0;
        seg.indexDirtyRanges = [];
        seg.vertCount = 0; seg.indexCount = 0;
        glSegAnchor.delete(this.key);
        return;
      }
      seg.vertCount = (this.usedFloats / GL_VERTEX_FLOATS) | 0;
      const data = seg.data;
      if (!data) return;
      if (!seg.vbo) { seg.vbo = gl.createBuffer(); this.needFullUpload = true; }
      if (seg.gpuBytes < data.byteLength) this.needFullUpload = true;
      if (this.needFullUpload) {
        gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        seg.gpuBytes = data.byteLength;
        this.needFullUpload = false;
        this.dirty.length = 0;
      } else if (this.dirty.length > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
        glUploadCoalescedRanges(gl, data, this.dirty, 256);
        this.dirty.length = 0;
      }
      seg.indexCount = this.usedIndices;
      if (this.usedIndices > 0 && this.indexData) {
        seg.indexData = this.indexData;
        if (this.indexDirty) {
          seg.indexDirty = true;
          const ranges = this.indexDirtyRanges;
          seg.indexDirtyRanges = ranges.slice();
        }
        this.indexDirty = false;
        this.indexDirtyRanges.length = 0;
      }
    }
    needsCompact(): boolean {
      return this.deadFloats > 8192 && this.deadFloats * 2 > this.usedFloats;
    }
  }

  function writeTextQuadFloats(out: Float32Array, off: number, tex: TextTex, cx: number, cy: number, anchor: string, baseline: string, scale: number, alpha = 1): void {
    const w = tex.w * scale;
    const h = tex.h * scale;
    const layoutW = (tex.layoutW ?? tex.w) * scale;
    const layoutH = (tex.layoutH ?? tex.h) * scale;
    const pad = tex.pad * scale;
    let x = cx - layoutW / 2;
    if (anchor === 'start' || anchor === 'left') x = cx - pad;
    else if (anchor === 'end' || anchor === 'right') x = cx - layoutW + pad;
    x += (tex.cropX || 0) * scale;
    let y = cy - layoutH / 2;
    if (baseline === 'auto' || baseline === 'alphabetic' || baseline === 'bottom') y = cy - layoutH / 2 - tex.fontPx * 0.15 * scale;
    else if (baseline === 'hanging' || baseline === 'top') y = cy - layoutH / 2 + tex.fontPx * 0.15 * scale;
    y += (tex.cropY || 0) * scale;
    const u0 = tex.u0, v0 = tex.v0;
    let k = off;
    const x1 = x + w, y1 = y + h, u1 = tex.u1, v1 = tex.v1;
    const vertex = (px: number, py: number, u: number, v: number) => {
      const colorUv = paletteUvFor(paletteIndexFor([alpha,alpha,alpha,alpha]));
      out[k++]=px; out[k++]=py; out[k++]=colorUv[0]; out[k++]=colorUv[1]; out[k++]=u; out[k++]=v;
    };
    // Store each quad once (TL, TR, BR, BL); the text element buffer expands
    // these four corners into the standard two-triangle pattern at draw time.
    vertex(x, y, u0, v0); vertex(x1, y, u1, v0);
    vertex(x1, y1, u1, v1); vertex(x, y1, u0, v1);
  }

  type TextQuadPart = { tex: TextTex; cx: number; cy: number; anchor: string; baseline: string; scale: number; alpha: number; };
  function textQuadParts(tex: TextTex, cx: number, cy: number, anchor: string, baseline: string, scale: number, alpha: number): TextQuadPart[] {
    if (!tex.glyphs || tex.glyphComposite) return [{ tex, cx, cy, anchor, baseline, scale, alpha }];
    const textWidth = tex.textW * scale;
    const originX = (anchor === 'start' || anchor === 'left') ? cx
      : (anchor === 'end' || anchor === 'right') ? cx - textWidth
        : cx - textWidth / 2;
    return tex.glyphs.map(part => ({
      tex: part.tex,
      cx: originX + part.dx * scale,
      cy: cy + part.dy * scale,
      anchor: 'start', baseline, scale, alpha,
    }));
  }
  class GlTextPool {
    version = 0;
    keyToSlot = new Map<string, number>();
    labelSlots = new Map<string, number[]>();
    slotTex: Array<WebGLTexture | null> = [];
    slotCount = 0;
    deadSlots = 0;
    dirtySlots: number[] = [];
    needFullUpload = false;
    batchesDirty = false;
    clear(seg: GlBufSeg): void {
      this.version++;
      this.keyToSlot.clear();
      this.labelSlots.clear();
      this.slotTex.length = 0;
      this.slotCount = 0;
      this.deadSlots = 0;
      this.dirtySlots.length = 0;
      this.needFullUpload = false;
      this.batchesDirty = true;
      seg.vertCount = 0;
      seg.key = 'text-empty';
      glSegAnchor.delete('text');
      graphGl.lastTextBatches = [];
    }
    set(seg: GlBufSeg, key: string, tex: TextTex, cx: number, cy: number, anchor: string, baseline: string, scale: number, alpha = 1): void {
      this.version++;
      const parts = textQuadParts(tex, cx, cy, anchor, baseline, scale, alpha);
      if (!parts.length) { this.remove(key); return; }
      let slots = this.labelSlots.get(key);
      if (slots && slots.length !== parts.length) { this.remove(key); slots = undefined; }
      const oldCount = this.slotCount;
      if (!slots) {
        slots = [];
        for (let i = 0; i < parts.length; i++) {
          const slot = this.slotCount++;
          slots.push(slot);
          this.keyToSlot.set(`${key}::glyph:${i}`, slot);
          this.slotTex.push(null);
        }
        this.labelSlots.set(key, slots);
      }
      const needFloats = this.slotCount * GL_QUAD_FLOATS;
      if (!seg.data || seg.data.length < needFloats) {
        let cap = Math.max(64 * GL_QUAD_FLOATS, seg.data ? seg.data.length : 0);
        while (cap < needFloats) cap *= 2;
        const next = new Float32Array(cap);
        if (seg.data && oldCount > 0) next.set(seg.data.subarray(0, oldCount * GL_QUAD_FLOATS));
        seg.data = next;
        this.needFullUpload = true;
        this.dirtySlots.length = 0;
      }
      for (let i = 0; i < parts.length; i++) {
        const slot = slots[i], part = parts[i], off = slot * GL_QUAD_FLOATS;
        writeTextQuadFloats(seg.data, off, part.tex, part.cx, part.cy, part.anchor, part.baseline, part.scale, part.alpha);
        expandGlSegBounds('text', seg.data.subarray(off, off + GL_QUAD_FLOATS), GL_QUAD_FLOATS);
        if (this.slotTex[slot] !== part.tex.tex) {
          this.slotTex[slot] = part.tex.tex;
          this.batchesDirty = true;
        }
        if (!this.needFullUpload) this.dirtySlots.push(slot);
      }
    }
    remove(key: string): void {
      const slots = this.labelSlots.get(key);
      if (!slots) return;
      this.version++;
      this.labelSlots.delete(key);
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        this.keyToSlot.delete(`${key}::glyph:${i}`);
        if (this.slotTex[slot] !== null) {
          this.slotTex[slot] = null;
          this.batchesDirty = true;
        }
        this.deadSlots++;
      }
    }
    loadGrouped(seg: GlBufSeg, gl: WebGLRenderingContext, quads: Array<{key: string; tex: TextTex; x:number; y:number; anchor:string; baseline:string; scale:number; alpha:number}>): void {
      this.clear(seg);
      if (!quads.length) return;
      const byTex = new Map<WebGLTexture, Array<any>>();
      const order: WebGLTexture[] = [];
      let total = 0;
      for (let i = 0; i < quads.length; i++) {
        const q = quads[i];
        const parts = textQuadParts(q.tex, q.x, q.y, q.anchor, q.baseline, q.scale, q.alpha);
        const slots = new Array<number>(parts.length);
        this.labelSlots.set(q.key, slots);
        total += parts.length;
        for (let pi = 0; pi < parts.length; pi++) {
          const part = parts[pi];
          let arr = byTex.get(part.tex.tex);
          if (!arr) { arr = []; byTex.set(part.tex.tex, arr); order.push(part.tex.tex); }
          arr.push({ ...part, labelKey: q.key, partIndex: pi });
        }
      }
      const needFloats = total * GL_QUAD_FLOATS;
      if (!seg.data || seg.data.length < needFloats) {
        let cap = Math.max(64 * GL_QUAD_FLOATS, seg.data ? seg.data.length : 0);
        while (cap < needFloats) cap *= 2;
        seg.data = new Float32Array(cap);
        this.needFullUpload = true;
      }
      const data = seg.data;
      const batches: Array<{tex: WebGLTexture; startVert: number; vertCount: number}> = [];
      let slot = 0;
      for (let oi = 0; oi < order.length; oi++) {
        const tex = order[oi];
        const arr = byTex.get(tex)!;
        const startVert = slot * 4;
        for (let ai = 0; ai < arr.length; ai++) {
          const q = arr[ai];
          const off = slot * GL_QUAD_FLOATS;
          writeTextQuadFloats(data, off, q.tex, q.cx, q.cy, q.anchor, q.baseline, q.scale, q.alpha);
          this.keyToSlot.set(`${q.labelKey}::glyph:${q.partIndex}`, slot);
          this.labelSlots.get(q.labelKey)![q.partIndex] = slot;
          this.slotTex.push(tex);
          slot++;
        }
        batches.push({ tex, startVert, vertCount: arr.length * 4 });
      }
      this.slotCount = slot;
      this.batchesDirty = false;
      seg.vertCount = slot * 4;
      seg.key = 'text';
      expandGlSegBounds('text', data, needFloats);
      if (!seg.vbo) { seg.vbo = gl.createBuffer(); this.needFullUpload = true; }
      gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
      if (this.needFullUpload || seg.gpuBytes < data.byteLength) {
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        seg.gpuBytes = data.byteLength;
        this.needFullUpload = false;
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, needFloats));
      }
      this.dirtySlots.length = 0;
      graphGl.lastTextBatches = batches;
    }
    flush(seg: GlBufSeg, gl: WebGLRenderingContext): void {
      if (this.labelSlots.size === 0 || this.slotCount === 0) {
        this.clear(seg);
        return;
      }
      seg.vertCount = this.slotCount * 4;
      seg.key = 'text';
      const data = seg.data;
      if (data) {
        if (!seg.vbo) { seg.vbo = gl.createBuffer(); this.needFullUpload = true; }
        if (seg.gpuBytes < data.byteLength) this.needFullUpload = true;
        if (this.needFullUpload) {
          gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
          seg.gpuBytes = data.byteLength;
          this.needFullUpload = false;
          this.dirtySlots.length = 0;
        } else if (this.dirtySlots.length > 0) {
          gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
          glUploadCoalescedSlots(gl, data, this.dirtySlots, GL_QUAD_FLOATS, 16);
          this.dirtySlots.length = 0;
        }
      }
      if (this.batchesDirty) {
        const batches: Array<{tex: WebGLTexture; startVert: number; vertCount: number}> = [];
        const sc = this.slotCount;
        const st = this.slotTex;
        let i = 0;
        while (i < sc) {
          const tex = st[i];
          if (!tex) { i++; continue; }
          let j = i + 1;
          while (j < sc && st[j] === tex) j++;
          batches.push({ tex, startVert: i * 4, vertCount: (j - i) * 4 });
          i = j;
        }
        graphGl.lastTextBatches = batches;
        this.batchesDirty = false;
      }
    }
    needsCompact(): boolean {
      return (this.deadSlots > 128 && this.deadSlots * 2 > this.slotCount)
        || (graphGl.lastTextBatches.length > 24 && this.labelSlots.size > 64);
    }
  }

  type GlIncNodeRec = {
    id: string;
    slot: number;
    // Last-painted primitive/string fields for exact, hash-free diffing.
    x: any; y: any; width: any; w: any; height: any; h: any; shape: any; type: any;
    selRing: boolean; color: any; strokeColor: any; strokeStyle: any; strokeSize: any;
    label: any; labelPosition: any; labelColor: any; labelFont: any; labelSize: any;
    seq: number;
    seen: number;
  };
  type GlIncEdgeRec = {
    id: string;
    from: string;
    to: string;
    lane: number; directed: any; direction: any; rawFrom: any; rawTo: any;
    arrowSize: any; strokeSize: any; type: any;
    selBulk: boolean; color: any; strokeStyle: any;
    label: any; weight: any; labelColor: any; labelSize: any; labelFont: any;
    d: any;
    v: any;
    seq: number;
    seen: number;
  };

  function makeIncNodeRec(id: string, slot: number, n: any, selRing: boolean, seq: number): GlIncNodeRec {
    return {
      id, slot,
      x: n.x, y: n.y, width: n.width, w: n.w, height: n.height, h: n.h, shape: n.shape, type: n.type,
      selRing, color: n.color, strokeColor: n.strokeColor, strokeStyle: n.strokeStyle, strokeSize: n.strokeSize,
      label: n.label, labelPosition: n.labelPosition, labelColor: n.labelColor, labelFont: n.labelFont, labelSize: n.labelSize,
      seq, seen: 0,
    };
  }
  function stampIncNodeRec(rec: GlIncNodeRec, n: any, selRing: boolean): void {
    rec.x = n.x; rec.y = n.y; rec.width = n.width; rec.w = n.w; rec.height = n.height; rec.h = n.h; rec.shape = n.shape; rec.type = n.type;
    rec.selRing = selRing; rec.color = n.color; rec.strokeColor = n.strokeColor; rec.strokeStyle = n.strokeStyle; rec.strokeSize = n.strokeSize;
    rec.label = n.label; rec.labelPosition = n.labelPosition; rec.labelColor = n.labelColor; rec.labelFont = n.labelFont; rec.labelSize = n.labelSize;
  }
  function incNodeGeomChanged(rec: GlIncNodeRec, n: any): boolean {
    return rec.x !== n.x || rec.y !== n.y || rec.width !== n.width || rec.w !== n.w
      || rec.height !== n.height || rec.h !== n.h || rec.shape !== n.shape || rec.type !== n.type;
  }
  function diffIncNodeRec(rec: GlIncNodeRec, n: any, selRing: boolean): number {
    if (rec.x !== n.x || rec.y !== n.y || rec.width !== n.width || rec.w !== n.w
      || rec.height !== n.height || rec.h !== n.h || rec.shape !== n.shape || rec.type !== n.type) {
      return 7;
    }
    let flags = 0;
    if (rec.selRing !== selRing || rec.color !== n.color || rec.strokeColor !== n.strokeColor
      || rec.strokeStyle !== n.strokeStyle || rec.strokeSize !== n.strokeSize) {
      flags |= 2;
    }
    if (rec.label !== n.label || rec.labelPosition !== n.labelPosition || rec.labelColor !== n.labelColor
      || rec.labelFont !== n.labelFont || rec.labelSize !== n.labelSize) {
      flags |= 4;
    }
    return flags;
  }
  function makeIncEdgeRec(id: string, from: string, to: string, e: any, lane: number, selBulk: boolean, d: any, v: any, seq: number): GlIncEdgeRec {
    return {
      id, from, to,
      lane, directed: e.directed, direction: e.direction, rawFrom: e.from, rawTo: e.to,
      arrowSize: e.arrowSize, strokeSize: e.strokeSize, type: e.type,
      selBulk, color: e.color, strokeStyle: e.strokeStyle,
      label: e.label, weight: e.weight, labelColor: e.labelColor, labelSize: e.labelSize, labelFont: e.labelFont,
      d, v, seq, seen: 0,
    };
  }
  function stampIncEdgeRec(rec: GlIncEdgeRec, e: any, lane: number, selBulk: boolean): void {
    rec.lane = lane; rec.directed = e.directed; rec.direction = e.direction; rec.rawFrom = e.from; rec.rawTo = e.to;
    rec.arrowSize = e.arrowSize; rec.strokeSize = e.strokeSize; rec.type = e.type;
    rec.selBulk = selBulk; rec.color = e.color; rec.strokeStyle = e.strokeStyle;
    rec.label = e.label; rec.weight = e.weight; rec.labelColor = e.labelColor; rec.labelSize = e.labelSize; rec.labelFont = e.labelFont;
  }
  function diffIncEdgeRec(rec: GlIncEdgeRec, e: any, lane: number, selBulk: boolean): number {
    let flags = 0;
    const sharedChanged = rec.directed !== e.directed || rec.direction !== e.direction
      || rec.arrowSize !== e.arrowSize || rec.strokeSize !== e.strokeSize || rec.type !== e.type;
    if (sharedChanged) flags |= 3;
    else {
      if (rec.lane !== lane || rec.rawFrom !== e.from || rec.rawTo !== e.to) flags |= 1;
      if (rec.selBulk !== selBulk || rec.color !== e.color || rec.strokeStyle !== e.strokeStyle) flags |= 2;
    }
    if (rec.label !== e.label || rec.weight !== e.weight || rec.labelColor !== e.labelColor
      || rec.labelSize !== e.labelSize || rec.labelFont !== e.labelFont || rec.type !== e.type) {
      flags |= 4;
    }
    return flags;
  }

  function incAttachEdge(byNode: Map<string, Set<string>>, from: string, to: string, eid: string): void {
    let sf = byNode.get(from);
    if (!sf) { sf = new Set(); byNode.set(from, sf); }
    sf.add(eid);
    if (to !== from) {
      let st = byNode.get(to);
      if (!st) { st = new Set(); byNode.set(to, st); }
      st.add(eid);
    }
  }
  function incDetachEdge(byNode: Map<string, Set<string>>, from: string, to: string, eid: string): void {
    const sf = byNode.get(from);
    if (sf) { sf.delete(eid); if (sf.size === 0) byNode.delete(from); }
    if (to !== from) {
      const st = byNode.get(to);
      if (st) { st.delete(eid); if (st.size === 0) byNode.delete(to); }
    }
  }

  function emitEdgeBodyToPool(eid: string, e: any, d: any, v: any, selBulk: boolean, m: GraphCameraMapping, pool: GlSlotPool): void {
    if (!d || d.kind === 'none' || !v) { pool.remove(graphGl.edgesSeg, eid); return; }
    const b = graphGl.shapeBuilder;
    b.clear();
    const strokeSize = (v.strokeSize ?? 2.4);
    const color = parseCssColorToRgba(selBulk ? SEL_EDGE_COLOR : v.color, '#94a3b8');
    if (v.strokeStyle !== 'none') {
      const dash = edgeDashPatternFor(v.strokeStyle, strokeSize);
      pushEdgePath(b, m, d, cssLineWidth(m, strokeSize), color, dash);
    }
    if (hasEdgeTip(e, d) && d.tipX != null) {
      drawArrowHead(b, m, d.tipX, d.tipY, d.arrowAngle, v.arrowSize || DEFAULT_ARROW_SIZE, color);
    }
    if (hasEdgeStartTip(e, d) && d.startTipX != null) {
      drawArrowHead(b, m, d.startTipX, d.startTipY, d.startArrowAngle, v.arrowSize || DEFAULT_ARROW_SIZE, color);
    }
    const ax = b.len >= 2 ? b.buf[0] : 0;
    const ay = b.len >= 2 ? b.buf[1] : 0;
    pool.set(graphGl.edgesSeg, eid, b.buf, b.len, ax, ay, b.indices);
  }

  function rebuildEdgeSelSeg(selectedEdges: Set<string>, bulk: boolean, incEdgeMap: Map<string, GlIncEdgeRec>, edgeMap: Map<string, any> | null, m: GraphCameraMapping, rs: number, gl: WebGLRenderingContext): void {
    if (bulk || selectedEdges.size === 0) {
      if (graphGl.edgeSelSeg.vertCount > 0 || graphGl.edgeSelSeg.key !== 'edges-sel-empty') {
        graphGl.edgeSelSeg.vertCount = 0;
        graphGl.edgeSelSeg.key = 'edges-sel-empty';
        glSegAnchor.delete('edges-sel');
      }
      return;
    }
    const selEdgeColor = parseCssColorToRgba(SEL_EDGE_COLOR, '#22d3ee');
    const items: Array<{ e: any; rec: GlIncEdgeRec }> = [];
    for (const eid of selectedEdges) {
      const rec = incEdgeMap.get(eid);
      if (!rec || !rec.d || !rec.v) continue;
      const e = edgeMap ? edgeMap.get(eid) : edgeById(eid);
      if (e) items.push({ e, rec });
    }
    if (items.length > 1) items.sort((a, b) => a.rec.seq - b.rec.seq);
    const b = graphGl.shapeBuilder;
    b.clear();
    for (let i = 0; i < items.length; i++) {
      const { e, rec } = items[i];
      const selW = Math.max(SEL_EDGE_MIN, (rec.v.strokeSize || 2) + SEL_EDGE_HALO) * rs;
      pushEdgePath(b, m, rec.d, selW, selEdgeColor, null);
      if (hasEdgeTip(e, rec.d) && rec.d.tipX != null) {
        drawSelectionArrowHead(b, m, rec.d.tipX, rec.d.tipY, rec.d.arrowAngle, rec.v.arrowSize || DEFAULT_ARROW_SIZE, selEdgeColor);
      }
      if (hasEdgeStartTip(e, rec.d) && rec.d.startTipX != null) {
        drawSelectionArrowHead(b, m, rec.d.startTipX, rec.d.startTipY, rec.d.startArrowAngle, rec.v.arrowSize || DEFAULT_ARROW_SIZE, selEdgeColor);
      }
    }
    glUploadSeg(graphGl.edgeSelSeg, gl, b, 'edges-sel');
  }

  function makeEdgeLabelEntry(txt: string, yOff: number, lp: {x:number;y:number}, v: any, m: GraphCameraMapping, _rs: number, inv: number, outlineConf: any): { tex: TextTex; x: number; y: number; scale: number; plateW: number; plateH: number } | null {
    // Keep the target size tied to the model font size. The atlas raster has a
    // 6px floor for glyph quality, but applying that floor to the quad scale
    // makes labels jump larger when normal rendering is rebuilt after point LOD.
    const fontSizeCss = (v.labelSize || 12) * m.scale;
    const fontSizeRS = fontSizeCss * inv;
    const fontFamily = v.labelFont || 'Inter, sans-serif';
    const labelColor = v.labelColor || '#dbeafe';
    const outlineWScreen = labelOutlineThickness(outlineConf, v.labelSize || 12) * m.scale;
    const dpr = (m as any).dpr || graphGl.lastDpr || 1;
    const fontPxRaster = Math.max(6, Math.round(fontSizeCss * dpr));
    const outlineWRaster = outlineWScreen * dpr;
    const mode = outlineConf.mode === 'plate' ? 'plate'
      : (outlineConf.mode === 'outline' && outlineWRaster > 0) ? 'outline' : 'none';
    const key = `t:${txt}|${fontPxRaster}|${fontFamily}|${labelColor}|${mode}|${outlineConf.color}|${outlineWRaster}`;
    const tex = graphGl.textCache?.make(key, txt, fontPxRaster, fontFamily, labelColor, mode, outlineConf.color, outlineWRaster, 400, true, true);
    if (!tex) return null;
    return { tex, x: lp.x, y: lp.y + yOff, scale: fontSizeRS / tex.fontPx, plateW: 0, plateH: 0 };
  }

  function makeNodeLabelEntry(n: any, v: any, p: {x:number;y:number}, m: GraphCameraMapping, rs: number, inv: number, outlineConf: any): { tex: TextTex; x: number; y: number; anchor: string; baseline: string; scale: number } | null {
    if (!n.label) return null;
    // Rasterize tiny labels at a readable minimum, while scaling their quads to
    // the true world-space font size. Otherwise rebuilding after point LOD
    // clamps them to 6 CSS pixels and they visibly grow at the LOD boundary.
    const fontSizeScreen = (v.labelSize || 13) * m.scale;
    const fontSizeRS = fontSizeScreen * inv;
    const dpr = (m as any).dpr || graphGl.lastDpr || 1;
    const fontPxRaster = Math.max(6, Math.round(fontSizeScreen * dpr));
    const fontFamily = v.labelFont || 'Inter, sans-serif';
    const labelColor = v.labelColor || '#f8fafc';
    const outlineWRaster = labelOutlineThickness(outlineConf, v.labelSize || 13) * m.scale * dpr;
    const { tx, ty, anchor, baseline } = nodeLabelPlacement(v, p, rs);
    const mode = outlineConf.mode === 'plate' ? 'plate'
      : (outlineConf.mode === 'outline' && outlineWRaster > 0) ? 'outline' : 'none';
    const ow = mode === 'outline' ? outlineWRaster : 0;
    const key = `t:${n.label}|${fontPxRaster}|${fontFamily}|${labelColor}|${mode}|${outlineConf.color}|${ow}`;
    const tex = graphGl.textCache?.make(key, n.label, fontPxRaster, fontFamily, labelColor, mode, outlineConf.color, ow, 800, true, true);
    if (!tex) return null;
    return { tex, x: tx, y: ty, anchor, baseline, scale: fontSizeRS / tex.fontPx };
  }

  function syncEdgeLabelsInPool(eid: string, e: any, d: any, v: any, m: GraphCameraMapping, rs: number, inv: number, outlineConf: any, textPool: GlTextPool, platePool: GlSlotPool, plateSeg: GlBufSeg): void {
    const lk = 'el:' + eid, wk = 'ew:' + eid;
    if (!d || d.kind === 'none' || !v) {
      textPool.remove(lk); textPool.remove(wk);
      platePool.remove(plateSeg, lk); platePool.remove(plateSeg, wk);
      return;
    }
    const texts = edgeLabelWeightText(e, true);
    const lp = mapRenderPointToCss(m, d.labelX, d.labelY);
    const hasBoth = Boolean(texts.labelText && texts.weightText);
    const labelOffsetY = hasBoth ? -((v.labelSize || 12) * 0.75 + 2) * rs : 0;
    const isPlate = outlineConf.mode === 'plate';
    const putOne = (k: string, txt: string, yOff: number) => {
      if (!txt) { textPool.remove(k); platePool.remove(plateSeg, k); return; }
      const entry = makeEdgeLabelEntry(txt, yOff, lp, v, m, rs, inv, outlineConf);
      if (!entry) { textPool.remove(k); platePool.remove(plateSeg, k); return; }
      textPool.set(graphGl.textSeg, k, entry.tex, entry.x, entry.y, 'middle', 'middle', entry.scale, 1);
      if (isPlate && entry.plateW > 0) {
        const pb = graphGl.shapeBuilder; pb.clear();
        pb.pushRect(entry.x, entry.y, entry.plateW, entry.plateH, parseCssColorToRgba(outlineConf.color, '#020617'));
        platePool.set(plateSeg, k, pb.buf, pb.len, entry.x, entry.y, pb.indices);
      } else {
        platePool.remove(plateSeg, k);
      }
    };
    putOne(lk, texts.labelText, labelOffsetY);
    putOne(wk, texts.weightText, 0);
  }

  function graphGlSyncGrid(_m: GraphCameraMapping, inv: number, gl: WebGLRenderingContext): void {
    // When GPU grid shaders (WebGL2) are active, grid lines are computed entirely
    // on the GPU with zero vertex buffers and zero CPU line uploads.
    if (graphGl.gridLineProg && graphGl.gridFragProg) return;
    const grid = (typeof getWebglGridGeom === 'function') ? getWebglGridGeom() : null;
    const gridBuildKey = grid ? `${(grid as any).__key || ''}|${inv.toFixed(6)}` : 'none';
    if (gridBuildKey === (graphGl as any).lastGridBuildKey) return;
    const b = new GlMeshBuilder();
    if (grid) {
      const minor = parseCssColorToRgba(grid.minorColor || 'rgba(148,163,184,0.105)', '#94a3b8');
      const major = parseCssColorToRgba(grid.majorColor || 'rgba(148,163,184,0.16)', '#94a3b8');
      const y0 = grid.y0, y1 = grid.y1, x0 = grid.x0, x1 = grid.x1;
      const lineW = inv;
      const lineWMajor = 1.25 * inv;
      for (const x of (grid.vMinor || [])) b.pushLine(x, y0, x, y1, lineW, minor);
      for (const y of (grid.hMinor || [])) b.pushLine(x0, y, x1, y, lineW, minor);
      for (const x of (grid.vMajor || [])) b.pushLine(x, y0, x, y1, lineWMajor, major);
      for (const y of (grid.hMajor || [])) b.pushLine(x0, y, x1, y, lineWMajor, major);
    }
    glUploadSeg(graphGl.gridSeg, gl, b, gridBuildKey);
    (graphGl as any).lastGridBuildKey = gridBuildKey;
  }

  function graphGlSetA11y(text: string): void {
    const gAny: any = graphGl as any;
    if (gAny.lastA11yText === text) return;
    gAny.lastA11yText = text;
    try {
      const a11y = getGraphA11yLayer();
      if (a11y) a11y.textContent = text;
    } catch {}
  }

  function graphGlRender(camera: any = currentCamera(), cameraOnlyHint = false, opts?: { zoomSettled?: boolean }) {
    if (requestedRenderBackend() !== 'webgl') return;
    if (!ensureGraphGlReady()) return;
    cancelScheduledGraphGlRender();
    // A settled render answers the pending settle timer; a preview render
    // (re)schedules it below once its pixel scale is known to have drifted.
    // Non-preview renders count as settled: they are gesture commits (pinch
    // end, Fit, numeric camera) or scene edits, never in-flight zoom frames,
    // and the staleness ratio below keeps the extra flag free of re-rasters
    // when the scale has not actually moved.
    const zoomSettled = Boolean(opts && opts.zoomSettled) || !cameraOnlyHint;
    if (zoomSettled) cancelGraphGlTextSettle();
    if (cssVarColorCache.size > 0) cssVarColorCache.clear();
    const gl = graphGl.gl!;
    try {
      const m = graphCameraMapping(camera);
      const rs = glRs();
      // screen px -> render-space: one screen pixel spans 1/scale world units,
      // and a world unit is rs render units (rs shrinks for huge cameras).
      const inv = rs / Math.max(0.001, m.scale);
      const showLabels = shouldShowLabels();
      const vr = state.settings.visibleRange || {start:-1, end:-1};
      const rangeActive = vr.start >= 0 || vr.end >= 0;
      const visIds = rangeActive ? visibleNodeIds() : null;
      const selectedNodes = selectedNodeIds();
      const selectedEdges = selectedEdgeIds();
      const bulk = accentBudgetExceeded(selectedNodes.size, selectedEdges.size);
      const hashIdSet = (ids: Set<string>): string => {
        let h = 2166136261 >>> 0;
        for (const id of ids) { let ih = 0; for (let i = 0; i < id.length; i++) { ih = ((ih * 31) + id.charCodeAt(i)) | 0; } h = (h ^ (ih + 0x9e3779b9 + ((h << 6) >>> 0) + (h >>> 2))) >>> 0; }
        return (h >>> 0).toString(36) + ':' + ids.size;
      };
      const selNodeKey = hashIdSet(selectedNodes);
      const selEdgeKey = hashIdSet(selectedEdges);
      const gAny: any = graphGl as any;
      const prevBulk = !!gAny.lastBulk;
      const bulkChanged = (gAny.lastSelNodeKey !== undefined) && (bulk !== prevBulk);

      // Fast path: on camera-only (pan/zoom, scene unchanged) skip geometry rebuilds
      // and redraw retained buffers with the new uniform.
      const cameraKey = `${m.tx.toFixed(3)}|${m.ty.toFixed(3)}|${m.scale.toFixed(6)}|${m.vpW}|${m.vpH}|${m.dpr}`;
      const zoomKey = `${m.scale.toFixed(6)}|${m.vpW}|${m.vpH}|${m.dpr}`;
      const nodePointMode = (m.scale * 25) < 3;
      const prevPointMode = gAny.lastPointMode;
      // Decide, before any camera-only fast path, whether the retained label
      // textures are stale at this frame's pixel scale (scale x dpr). During
      // a zoom preview they stay stale on purpose — the retained quads are
      // magnified with the camera — and the settle timer above is pushed out
      // so the re-raster lands once, at the end of the gesture. On the
      // settled frame the staleness blocks every camera-only shortcut below
      // and forces exactly one text rebuild at the final resolution.
      const pixelScale = m.scale * (m.dpr || graphGl.lastDpr || 1);
      const psBucket = quantizeShapePs(pixelScale);
      const textZoomBucket = Math.ceil(Math.log2(Math.max(0.01, pixelScale)) * 4);
      const lastTextScale = Number(gAny.lastTextScale) || 0;
      const lastTextDpr = Number(gAny.lastTextDpr) || 0;
      const textRasterStale = showLabels && !nodePointMode
        && graphTextRasterStale((lastTextScale > 0 && lastTextDpr > 0) ? lastTextScale * lastTextDpr : 0, pixelScale, graphGl.textCache?.maxTexSize || 2048);
      const settledTextNeedsReraster = zoomSettled && textRasterStale;
      if (cameraOnlyHint && !zoomSettled && textRasterStale) scheduleGraphGlTextSettle();
      const cameraSceneStable = cameraOnlyHint && !settledTextNeedsReraster
        && !gAny.screenDirty && !edgeDraft && !selectDraft
        && !!gAny.lastSceneKeyFull && !!gAny.fpHashValid
        && state.nodes === gAny.fpNodesRef && state.edges === gAny.fpEdgesRef
        && state.nodes.length === gAny.lastFpNodeCount && state.edges.length === gAny.lastFpEdgeCount
        && (typeof documentRev !== 'undefined' ? documentRev : 0) === gAny.fpDocRev
        && (typeof styleRev !== 'undefined' ? styleRev : 0) === gAny.fpStyleRev
        && graphRev === gAny.fpGraphRev
        && m.dpr === graphGl.lastDpr
        && Math.round(m.vpW * m.dpr) === graphGl.lastW && Math.round(m.vpH * m.dpr) === graphGl.lastH
        && selNodeKey === gAny.lastSelNodeKey && selEdgeKey === gAny.lastSelEdgeKey
        && nodePointMode === prevPointMode;
      if (cameraSceneStable) {
        graphGlClear();
        gAny.screenDirty = false;
        graphGl.lastCameraKey = cameraKey;
        graphGl.lastZoomKey = zoomKey;
        graphGlSyncGrid(m, inv, gl);
        graphGlDrawRetained(m);
        return;
      }
      // Track the desired LOD only after the stable camera fast path has ruled
      // out a topology transition.
      gAny.lastPointMode = nodePointMode;
      // Re-rasterize text and atlas shapes when raising DPR past a
      // bucket (zooming out keeps the higher-res downscale without rebuilding).
      const lastRasterDpr = Number(gAny.lastRasterDpr) || graphGl.lastDpr || 1;
      const dprChanged = m.dpr !== lastRasterDpr;
      // Mid-gesture camera zoom only changes the sampling transform. At zoom
      // end (settledTextNeedsReraster above) the label textures are rebuilt
      // at the final pixel scale so the font resolution matches the zoom the
      // user stopped at, in both directions; the pre-existing DPR bucket
      // raise keeps its immediate re-raster.
      const textNeedsReraster = settledTextNeedsReraster
        || (dprChanged && showLabels && !nodePointMode
          && textZoomBucket > ((gAny.lastTextZoomBucket ?? -999) as number));
      const atlasObj = nodePointMode ? null : getShapeAtlas();
      const shapeNeedsReraster = dprChanged && !nodePointMode && state.nodes.length > 0
        && Boolean(atlasObj && !atlasObj.disabled)
        && psBucket > (Number(gAny.lastNodePsBucket) || 0);
      const anyNeedsReraster = textNeedsReraster || shapeNeedsReraster;
      // Cheap scene-key guard: skip the O(N+E) fingerprint scan on camera-only
      // frames (zoom/pan) when no graph/style/origin/draft change happened.
      // Includes a numeric node-geometry hash so position/size drags (which do not
      // bump graphRev) still invalidate the cached full fingerprint.
      const vrS = (state.settings as any)?.visibleRange;
      const prevFpNodeCount = (typeof gAny.lastFpNodeCount === 'number') ? gAny.lastFpNodeCount : -1;
      const _nodesForKey: any[] = state.nodes;
      const _nodesForKeyLen = _nodesForKey.length;
      const nodeCount = _nodesForKeyLen;
      const edgeCount = state.edges.length;
      const curDocRev = typeof documentRev !== 'undefined' ? documentRev : 0;
      const curStyleRev = typeof styleRev !== 'undefined' ? styleRev : 0;
      const cheapBaseKey = `${graphRev}|${curStyleRev}|${renderScale}|${renderOriginX}|${renderOriginY}|${showLabels?1:0}|${nodePointMode?'P':'N'}|${vrS?.start??-9999}|${vrS?.end??-9999}|${nodeCount}|${edgeCount}`;
      // Preview-camera gestures cannot edit graph content. When the graph
      // revisions, array identities, and viewport are unchanged, reuse the
      // last geometry hash instead of walking every node on each pan frame.
      // This hint is only supplied by the camera preview path; ordinary renders
      // still scan the scene so out-of-band geometry edits remain detectable.
      const cameraOnlyStable = cameraOnlyHint
        && cameraKey !== graphGl.lastCameraKey
        && !rangeActive
        && Boolean(gAny.lastSceneKeyFull && gAny.fpHashValid)
        && _nodesForKey === gAny.fpNodesRef && state.edges === gAny.fpEdgesRef
        && nodeCount === gAny.lastFpNodeCount && edgeCount === gAny.lastFpEdgeCount
        && curDocRev === gAny.fpDocRev && curStyleRev === gAny.fpStyleRev && graphRev === gAny.fpGraphRev
        && m.dpr === graphGl.lastDpr
        && Math.round(m.vpW * m.dpr) === graphGl.lastW && Math.round(m.vpH * m.dpr) === graphGl.lastH
        && cheapBaseKey === gAny.lastCheapBaseKey;
      let geomHash = cameraOnlyStable ? (Number(gAny.lastGeomHash) || 0) : 0;
      let prefixGeomHash = 0;
      if (!cameraOnlyStable) {
        for (let _ni = 0; _ni < _nodesForKeyLen; _ni++) {
          if (_ni === prevFpNodeCount) prefixGeomHash = geomHash;
          const _nd: any = _nodesForKey[_ni];
          const _nx = typeof _nd.x === 'number' ? _nd.x : (Number(_nd.x) || 0);
          const _ny = typeof _nd.y === 'number' ? _nd.y : (Number(_nd.y) || 0);
          const _nwRaw = _nd.width !== undefined ? _nd.width : _nd.w;
          const _nhRaw = _nd.height !== undefined ? _nd.height : _nd.h;
          const _nw = typeof _nwRaw === 'number' ? _nwRaw : (Number(_nwRaw) || 0);
          const _nh = typeof _nhRaw === 'number' ? _nhRaw : (Number(_nhRaw) || 0);
          geomHash = (Math.imul(geomHash, 31) + ((_nx * 10) | 0)) | 0;
          geomHash = (Math.imul(geomHash, 31) + ((_ny * 10) | 0)) | 0;
          geomHash = (Math.imul(geomHash, 31) + ((_nw * 10) | 0)) | 0;
          geomHash = (Math.imul(geomHash, 31) + ((_nh * 10) | 0)) | 0;
          const _shape = _nd.shape || '';
          geomHash = (Math.imul(geomHash, 31) + _shape.length) | 0;
        }
        if (_nodesForKeyLen === prevFpNodeCount) prefixGeomHash = geomHash;
      }
      gAny.lastGeomHashNodesVisited = cameraOnlyStable ? 0 : nodeCount;
      if (!cameraOnlyStable) gAny.geomHashNodesVisitedTotal = (gAny.geomHashNodesVisitedTotal || 0) + nodeCount;
      if (cameraOnlyStable) gAny.cameraOnlyGeomHashSkips = (gAny.cameraOnlyGeomHashSkips || 0) + 1;
      const cheapSceneKey = `${cheapBaseKey}|${geomHash}`;
      // Draft overlays are keyed separately from the scene fingerprint: they
      // only rebuild the small overlay segment (draft-only fast path below), so
      // moving a rubber-band/lasso/edge draft no longer rebuilds the world.
      const draftKey = (typeof edgeDraft !== 'undefined' && edgeDraft)
        ? `E|${(edgeDraft as any).from}|${(edgeDraft as any).x}|${(edgeDraft as any).y}|${(edgeDraft as any).targetNodeId || ''}`
        : (typeof selectDraft !== 'undefined' && selectDraft)
          ? (() => {
              const d: any = selectDraft;
              const pts: any[] = d.points || [];
              const last = pts.length ? pts[pts.length - 1] : null;
              return `S|${d.tool}|${d.start && d.start.x}|${d.start && d.start.y}|${d.end && d.end.x}|${d.end && d.end.y}|${pts.length}|${last && last.x}|${last && last.y}`;
            })()
          : '';
      let sceneKey: string;
      let fpComputed = false;
      let deferredFp = false;
      let fpNodeH1 = 0, fpNodeH2 = 0, fpEdgeH1 = 0, fpEdgeH2 = 0;
      let fpNodeSettingsKey = '', fpEdgeSettingsKey = '';
      let prevNodePrefixSame = false;
      let nodesDataSame = false;
      let edgesRawSame = false;
      let edgesDataSame = false;
      let wasCleanAppend = false;
      let posOnlyChange = false;
      const prevNodeSettingsKey = gAny.lastNodeSettingsKey || '';
      const prevEdgeSettingsKey = gAny.lastEdgeSettingsKey || '';
      const prevFpHashValid = !!gAny.fpHashValid;
      if (cheapSceneKey === gAny.lastCheapSceneKey && gAny.lastSceneKeyFull) {
        sceneKey = gAny.lastSceneKeyFull;
      } else {
        posOnlyChange = !!gAny.lastSceneKeyFull && gAny.lastCheapBaseKey === cheapBaseKey && gAny.lastGeomHash !== geomHash;
        if (posOnlyChange) {
          // Position/size-only mutation (node drag, gizmo gesture, nudge — these
          // bypass queueRender and touch nothing else): skip the O(N+E)
          // fingerprint scan; the incremental diff below reads live state, and
          // the next static frame fingerprints normally.
          sceneKey = 'G:' + cheapSceneKey;
          gAny.lastFpNodeCount = -1;
          gAny.fpCleanAppendCount = 0;
          gAny.fpHashValid = false;
        } else {
          const sk = graphGlSettingsKeys(showLabels, nodePointMode);
          fpNodeSettingsKey = sk.nodeSettingsKey;
          fpEdgeSettingsKey = sk.edgeSettingsKey;
          const cleanAppend = prevFpNodeCount > 0
            && (gAny.fpCleanAppendCount || 0) > 0
            && nodeCount === prevFpNodeCount + gAny.fpCleanAppendCount
            && _nodesForKey === gAny.fpNodesRef
            && state.edges === gAny.fpEdgesRef
            && edgeCount === gAny.lastFpEdgeCount
            && curDocRev === gAny.fpDocRev
            && curStyleRev === gAny.fpStyleRev
            && graphRev === gAny.fpGraphRev
            && prefixGeomHash === gAny.fpPrefixGeomHash
            && _nodesForKey[prevFpNodeCount - 1] === gAny.fpTailNode
            && (edgeCount === 0 || state.edges[0] === gAny.fpHeadEdge)
            && (prevFpHashValid || (!nodePointMode && !!gAny.incValid));
          wasCleanAppend = cleanAppend;
          const settingsMatch = fpNodeSettingsKey === prevNodeSettingsKey && fpEdgeSettingsKey === prevEdgeSettingsKey;
          const canDeferToInc = !nodePointMode && prevPointMode === false && !!gAny.incValid
            && !rangeActive && !gAny.incRangeActive && !bulkChanged && !anyNeedsReraster && settingsMatch;
          if (cleanAppend) {
            prevNodePrefixSame = (fpNodeSettingsKey === prevNodeSettingsKey);
            if (prevFpHashValid) {
              const [nh1, nh2] = graphGlHashNodesRange(_nodesForKey, prevFpNodeCount, nodeCount, gAny.lastFpNodeH1, gAny.lastFpNodeH2);
              fpNodeH1 = nh1; fpNodeH2 = nh2;
              fpEdgeH1 = gAny.lastFpEdgeH1; fpEdgeH2 = gAny.lastFpEdgeH2;
              fpComputed = true;
            } else {
              // Prior frame was an incremental edit that skipped the redundant
              // full-scene hash; B2 will validate and update incNodeMap directly.
              deferredFp = true;
            }
          } else if (canDeferToInc) {
            // Skip graphGlHashNodesRange/graphGlHashEdges upfront when the
            // incremental diff (B4) is about to hash each node and edge once.
            deferredFp = true;
          } else {
            if (prevFpHashValid && prevFpNodeCount > 0 && nodeCount > prevFpNodeCount) {
              const [prefH1, prefH2] = graphGlHashNodesRange(_nodesForKey, 0, prevFpNodeCount, 2166136261, 5381);
              prevNodePrefixSame = (prefH1 === gAny.lastFpNodeH1 && prefH2 === gAny.lastFpNodeH2 && fpNodeSettingsKey === prevNodeSettingsKey);
              const [nh1, nh2] = graphGlHashNodesRange(_nodesForKey, prevFpNodeCount, nodeCount, prefH1, prefH2);
              fpNodeH1 = nh1; fpNodeH2 = nh2;
            } else {
              const [nh1, nh2] = graphGlHashNodesRange(_nodesForKey, 0, nodeCount, 2166136261, 5381);
              fpNodeH1 = nh1; fpNodeH2 = nh2;
            }
            const [eh1, eh2] = graphGlHashEdges(state.edges);
            fpEdgeH1 = eh1; fpEdgeH2 = eh2;
            fpComputed = true;
          }
          gAny.fpCleanAppendCount = 0;
          if (fpComputed) {
            nodesDataSame = prevFpHashValid && prevFpNodeCount === nodeCount && fpNodeH1 === gAny.lastFpNodeH1 && fpNodeH2 === gAny.lastFpNodeH2 && fpNodeSettingsKey === prevNodeSettingsKey;
            edgesRawSame = prevFpHashValid && fpEdgeSettingsKey === prevEdgeSettingsKey
              && edgeCount === gAny.lastFpEdgeCount
              && fpEdgeH1 === gAny.lastFpEdgeH1
              && fpEdgeH2 === gAny.lastFpEdgeH2;
            edgesDataSame = (prevNodePrefixSame || nodesDataSame) && edgesRawSame;
            sceneKey = `${fpNodeH1.toString(36)}-${fpNodeH2.toString(36)}-${fpEdgeH1.toString(36)}-${fpEdgeH2.toString(36)}:${nodeCount}:${edgeCount}|${fpNodeSettingsKey}|${fpEdgeSettingsKey}`;
          } else {
            sceneKey = `I:${(gAny.incSceneGen = (gAny.incSceneGen || 0) + 1)}`;
          }
        }
        gAny.lastCheapSceneKey = cheapSceneKey;
        gAny.lastCheapBaseKey = cheapBaseKey;
        gAny.lastGeomHash = geomHash;
        gAny.lastSceneKeyFull = sceneKey;
      }
      const selNodeChanged = selNodeKey !== gAny.lastSelNodeKey;
      const selEdgeChanged = selEdgeKey !== gAny.lastSelEdgeKey;
      const selChanged = selNodeChanged || selEdgeChanged;
      const draftChanged = draftKey !== gAny.lastDraftKey;
      const dataSame = sceneKey === graphGl.lastSceneKey;
      const cameraSame = cameraKey === graphGl.lastCameraKey;

      const repaintOnly = dataSame && !draftChanged && !selChanged && !anyNeedsReraster && cameraSame;
      if (repaintOnly && !gAny.screenDirty) {
        // Grid styling has its own retained buffer key. Re-upload only that
        // segment on color-only edits, then redraw the retained scene without
        // rebuilding node/edge/text geometry.
        const grid = (typeof getWebglGridGeom === 'function') ? getWebglGridGeom() : null;
        const expectedGridKey = grid ? `${(grid as any).__key || ''}|${inv.toFixed(6)}` : 'none';
        if (expectedGridKey !== (graphGl as any).lastGridBuildKey) {
          graphGlClear();
          gAny.screenDirty = false;
          graphGlSyncGrid(m, inv, gl);
          graphGlDrawRetained(m);
        }
        return;
      }
      // Clear the opaque drawing buffer to the selected canvas background; the
      // retained WebGL grid and graph geometry are then drawn over that color.
      graphGlClear();
      gAny.screenDirty = false;
      if (repaintOnly) {
        graphGlDrawRetained(m);
        return;
      }
      if (dataSame && draftChanged && !selChanged && !anyNeedsReraster) {
        // Draft-only change: rebuild just the overlay segment and redraw the
        // retained scene. Camera may also have moved (drag out a rubber band
        // while panning): retained buffers are camera-independent, so the
        // direct redraw lands at the current camera.
        graphGl.lastCameraKey = cameraKey;
        graphGl.lastZoomKey = zoomKey;
        gAny.lastDraftKey = draftKey;
        const ob = new GlMeshBuilder(1024, true);
        buildGraphGlOverlay(ob, m, rs, inv);
        glUploadSeg(graphGl.overlaySeg, gl, ob, 'overlay');
        graphGlDrawRetained(m);
        return;
      }
      if (dataSame && !draftChanged && !selChanged && !anyNeedsReraster && !cameraSame) {
        // Camera-only movement is a direct redraw of retained geometry. Avoid
        // an offscreen scene FBO and its second compositing pass; the same
        // buffers are transformed by the current camera uniform.
        graphGl.lastCameraKey = cameraKey;
        graphGl.lastZoomKey = zoomKey;
        graphGlSyncGrid(m, inv, gl);
        graphGlDrawRetained(m);
        return;
      }

      // Scene, selection, or text changed; rebuild only the affected retained data.
      const prevSelNodes: Set<string> | null = gAny.lastSelNodeIds || null;
      const prevSelEdges: Set<string> | null = gAny.lastSelEdgeIds || null;
      const prevTextCacheGen = (typeof gAny.lastTextCacheGen === 'number') ? gAny.lastTextCacheGen : -1;
      const prevN = prevFpNodeCount;

      const selOnlyNode = dataSame && cameraSame && !anyNeedsReraster && !nodePointMode && !draftChanged && selNodeChanged && !selEdgeChanged && !bulkChanged;
      const selOnlyEdge = dataSame && cameraSame && !anyNeedsReraster && !nodePointMode && !draftChanged && selEdgeChanged && !selNodeChanged && !bulkChanged;
      const selOnlyCombined = dataSame && cameraSame && !anyNeedsReraster && !nodePointMode && !draftChanged && selNodeChanged && selEdgeChanged && !bulkChanged && !bulk;
      const selOnly = selOnlyNode || selOnlyEdge || selOnlyCombined;
      const atlasGen = atlasObj ? atlasObj.generation : -1;
      const canAppendLod = nodePointMode && fpComputed && prevNodePrefixSame && prevN > 0
        && !rangeActive && !bulkChanged && !posOnlyChange && prevPointMode === true
        && graphGl.nodeSolidSeg.key === 'nodes-points'
        && !!graphGl.nodeSolidSeg.vbo && !!graphGl.nodeSolidSeg.data
        && gAny.pointNodeSlot instanceof Map && gAny.pointNodeSlot.size === prevN
        && graphGl.nodeSolidSeg.vertCount === prevN;

      const diffIdSets = (cur: Set<string>, prev: Set<string> | null): Set<string> | null => {
        if (!prev) return null;
        const out = new Set<string>();
        for (const id of cur) { if (!prev.has(id)) out.add(id); }
        for (const id of prev) { if (!cur.has(id)) out.add(id); }
        return out;
      };
      const selAffectedNodes: Set<string> | null = (selNodeChanged || canAppendLod) ? diffIdSets(selectedNodes, prevSelNodes) : null;
      const selAffectedEdges: Set<string> | null = selEdgeChanged ? diffIdSets(selectedEdges, prevSelEdges) : null;

      const prevIncValid = !!gAny.incValid;
      const prevIncRangeActive = !!gAny.incRangeActive;
      const prevAtlasGen = typeof gAny.incAtlasGen === 'number' ? gAny.incAtlasGen : -1;
      const prevNodePsBucket = typeof gAny.lastNodePsBucket === 'number' ? gAny.lastNodePsBucket : -1;
      const sameNodeSettings = (fpComputed || deferredFp) ? (fpNodeSettingsKey === prevNodeSettingsKey) : (posOnlyChange || dataSame);
      const sameEdgeSettings = (fpComputed || deferredFp) ? (fpEdgeSettingsKey === prevEdgeSettingsKey) : (posOnlyChange || dataSame);

      graphGl.lastSceneKey = sceneKey;
      graphGl.lastCameraKey = cameraKey;
      graphGl.lastZoomKey = zoomKey;
      const prevTextZoomBucket = gAny.lastTextZoomBucket;
      if (showLabels && !nodePointMode) gAny.lastTextZoomBucket = textZoomBucket;
      gAny.lastSelNodeKey = selNodeKey;
      gAny.lastSelEdgeKey = selEdgeKey;
      gAny.lastSelNodeIds = new Set(selectedNodes);
      gAny.lastSelEdgeIds = new Set(selectedEdges);
      gAny.lastBulk = bulk;
      gAny.lastDraftKey = draftKey;
      if (fpComputed) {
        gAny.lastFpNodeCount = nodeCount;
        gAny.lastFpNodeH1 = fpNodeH1;
        gAny.lastFpNodeH2 = fpNodeH2;
        gAny.lastFpEdgeCount = edgeCount;
        gAny.lastFpEdgeH1 = fpEdgeH1;
        gAny.lastFpEdgeH2 = fpEdgeH2;
        gAny.lastNodeSettingsKey = fpNodeSettingsKey;
        gAny.lastEdgeSettingsKey = fpEdgeSettingsKey;
        gAny.fpDocRev = curDocRev;
        gAny.fpStyleRev = curStyleRev;
        gAny.fpGraphRev = graphRev;
        gAny.fpNodesRef = _nodesForKey;
        gAny.fpEdgesRef = state.edges;
        gAny.fpPrefixGeomHash = geomHash;
        gAny.fpTailNode = nodeCount > 0 ? _nodesForKey[nodeCount - 1] : null;
        gAny.fpHeadEdge = edgeCount > 0 ? state.edges[0] : null;
        gAny.fpCleanAppendCount = 0;
        gAny.fpHashValid = true;
      } else if (deferredFp) {
        // Keep clean-append metadata current so an addNode right after an
        // incremental edit (e.g. addEdge -> addNode) still takes fast path B2.
        gAny.lastFpNodeCount = nodeCount;
        gAny.lastFpEdgeCount = edgeCount;
        gAny.lastNodeSettingsKey = fpNodeSettingsKey;
        gAny.lastEdgeSettingsKey = fpEdgeSettingsKey;
        gAny.fpDocRev = curDocRev;
        gAny.fpStyleRev = curStyleRev;
        gAny.fpGraphRev = graphRev;
        gAny.fpNodesRef = _nodesForKey;
        gAny.fpEdgesRef = state.edges;
        gAny.fpPrefixGeomHash = geomHash;
        gAny.fpTailNode = nodeCount > 0 ? _nodesForKey[nodeCount - 1] : null;
        gAny.fpHeadEdge = edgeCount > 0 ? state.edges[0] : null;
        gAny.fpCleanAppendCount = 0;
        gAny.fpHashValid = false;
      }

      const localVC = newVisualCache();
      const nodeMap: Map<string, any> | null = (typeof indexFor === 'function' && typeof nodeIndex !== 'undefined') ? indexFor(nodeIndex, _nodesForKey) : null;
      const getNode = (id: any) => nodeMap ? nodeMap.get(id) : nodeById(id);

      // --- GRID (retained GPU buffer) ---
      if (!selOnly) graphGlSyncGrid(m, inv, gl);

      if (nodePointMode) {
        // Zoomed out LOD: draw edges as GL_LINES and nodes as GL_POINTS only.
        // Skips textured node quads + text + triangle overlay passes.
        gAny.incValid = false;
        gAny.lastEdgeData = null;
        gAny.lastEdgeDataKey = '';
        gAny.solidNodeIds = null;
        gAny.solidRectRingOff = null;
        if (graphGl.edgeSelSeg.vertCount > 0 || graphGl.edgeSelSeg.key !== 'edges-sel-empty') {
          graphGl.edgeSelSeg.vertCount = 0;
          graphGl.edgeSelSeg.key = 'edges-sel-empty';
          glSegAnchor.delete('edges-sel');
        }
        if (!(canAppendLod && edgesDataSame && graphGl.edgesSeg.key === 'edges-lines')) {
          const b = new GlMeshBuilder(1024, true);
          const edges = state.edges;
          for (let i = 0; i < edges.length; i++) {
            const e: any = edges[i];
            const a = getNode(e.from), bb = getNode(e.to);
            if (!a || !bb) continue;
            if (rangeActive && visIds && (!visIds.has(e.from) || !visIds.has(e.to))) continue;
            const v = edgeRenderStyleC ? edgeRenderStyleC(e, localVC) : edgeRenderStyle(e);
            if (v.strokeStyle === 'none') continue;
            const color = parseCssColorToRgba(v.color || '#94a3b8', '#94a3b8');
            const pa = mapWorldToCss(m, a.x, a.y);
            const pb = mapWorldToCss(m, bb.x, bb.y);
            b.pushLineSegment(pa.x, pa.y, pb.x, pb.y, color);
          }
          glUploadSeg(graphGl.edgesSeg, gl, b, 'edges-lines');
        }
        if (canAppendLod) {
          const pSlot: Map<string, number> = gAny.pointNodeSlot;
          const seg = graphGl.nodeSolidSeg;
          const data = seg.data!;
          if (selAffectedNodes && selAffectedNodes.size > 0) {
            let bound = false;
            for (const nid of selAffectedNodes) {
              const slot = pSlot.get(nid);
              if (slot === undefined || slot >= prevN) continue;
              const n: any = _nodesForKey[slot];
              if (!n) continue;
              const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
              const color = parseCssColorToRgba(selectedNodes.has(nid) ? '#22d3ee' : (v.color || '#0ea5e9'), '#0ea5e9');
              const cOff = slot * GL_VERTEX_FLOATS + 2;
              const colorUv = paletteUvFor(paletteIndexFor(color));
              data[cOff] = colorUv[0]; data[cOff + 1] = colorUv[1];
              if (!bound) { gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo!); bound = true; }
              gl.bufferSubData(gl.ARRAY_BUFFER, cOff * 4, data.subarray(cOff, cOff + 2));
            }
          }
          const pb = graphGl.shapeBuilder;
          pb.clear();
          for (let i = prevN; i < nodeCount; i++) {
            const n: any = _nodesForKey[i];
            const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
            const color = parseCssColorToRgba(selectedNodes.has(n.id) ? '#22d3ee' : (v.color || '#0ea5e9'), '#0ea5e9');
            const p = mapWorldToCss(m, n.x, n.y);
            pb.pushPoint(p.x, p.y, color);
            pSlot.set(n.id, i);
          }
          if (pb.len > 0) glAppendFloatsToSeg(seg, gl, pb.buf, pb.len, 'nodes-points', true);
        } else {
          const b = new GlMeshBuilder(1024, true);
          const pSlot = new Map<string, number>();
          for (let i = 0; i < nodeCount; i++) {
            const n: any = _nodesForKey[i];
            if (rangeActive && visIds && !visIds.has(n.id)) continue;
            const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
            const selected = selectedNodes.has(n.id);
            const color = parseCssColorToRgba(selected ? '#22d3ee' : (v.color || '#0ea5e9'), '#0ea5e9');
            const p = mapWorldToCss(m, n.x, n.y);
            pSlot.set(n.id, b.vertexCount);
            b.pushPoint(p.x, p.y, color);
          }
          glUploadSeg(graphGl.nodeSolidSeg, gl, b, 'nodes-points');
          gAny.pointNodeSlot = pSlot;
        }
        // Clear textured/text/overlay segments so retained draw doesn't show stale normal-mode data.
        if (graphGl.nodeQuadSeg.vertCount > 0 || graphGl.nodeQuadSeg.data || graphGl.nodeQuadSeg.key) {
          graphGl.nodeQuadSeg.data = null;
          graphGl.nodeQuadSeg.vertCount = 0;
          graphGl.nodeQuadSeg.key = '';
          graphGl.nodeQuadSeg.slots = 0;
          graphGl.nodeQuadSeg.nodeSlot = new Map();
          (graphGl.nodeQuadSeg as any)._hashes = null;
          graphGl.lastQuadVisibleBySlot = null;
          graphGl.lastQuadTexBySlot = [];
          graphGl.lastNodeCount = 0;
          graphGl.lastQuadSlotCount = 0;
          gAny.lastNodeIdsH1 = undefined;
          gAny.lastNodeIdsH2 = undefined;
        }
        if (graphGl.textSeg.vertCount > 0 || graphGl.textSeg.key !== 'text-empty') {
          graphGl.textSeg.vertCount = 0;
          graphGl.textSeg.key = 'text-empty';
          glSegAnchor.delete('text');
          graphGl.lastTextBatches = [];
        }
        const tps: GlBufSeg | null = gAny.textPlateSeg || null;
        if (tps && (tps.vertCount > 0 || tps.key !== 'text-plates-empty')) {
          tps.vertCount = 0;
          tps.key = 'text-plates-empty';
          glSegAnchor.delete('text-plates');
        }
        if (graphGl.overlaySeg.vertCount > 0 || graphGl.overlaySeg.key !== 'overlay-empty') {
          graphGl.overlaySeg.vertCount = 0;
          graphGl.overlaySeg.key = 'overlay-empty';
          glSegAnchor.delete('overlay');
        }

        graphGlDrawRetained(m);
        graphGlSetA11y(`Graph (WebGL, zoomed out): ${nodeCount} nodes, ${edgeCount} edges. Selected: ${selectedNodes.size} nodes, ${selectedEdges.size} edges.`);
        return;
      }

      // Ensure incremental pools exist.
      const edgesPool: GlSlotPool = (gAny.edgesPool ||= new GlSlotPool('edges'));
      const solidPool: GlSlotPool = (gAny.solidPool ||= new GlSlotPool('nodes-solid'));
      const textPlateSeg: GlBufSeg = (gAny.textPlateSeg ||= makeGlSeg());
      const textPlatePool: GlSlotPool = (gAny.textPlatePool ||= new GlSlotPool('text-plates'));
      const textPool: GlTextPool = (gAny.textPool ||= new GlTextPool());
      const outlineConf = showLabels ? labelOutlineConf() : null;
      const plateMode = Boolean(showLabels && outlineConf && outlineConf.mode === 'plate');
      const quadFloatsPerNode = GL_QUAD_FLOATS; // four corners; six indices expand two triangles

      const emitNodeQuad = (slot: number, n: any, v: any, quadData: Float32Array, quadTexBySlot: Array<WebGLTexture | null>, quadVisibleBySlot: Uint8Array): boolean => {
        graphGl.nodeMixDirty = true;
        graphGl.nodeMixDirtyIds.add(typeof n.id === 'string' ? n.id : String(n.id));
        const shape = v.shape || 'circle';
        let entry: any = null;
        // Curved ellipses benefit from antialiased atlas coverage; every
        // polygonal node shape stays actual indexed mesh geometry.
        if (atlasObj && !atlasObj.disabled && (shape === 'circle' || shape === 'ellipse')) {
          const fillCss = v.color || '#0ea5e9';
          const strokeCss = (v.strokeStyle === 'none') ? 'transparent' : (v.strokeColor || '#e2e8f0');
          const strokeWWorld = (v.strokeStyle === 'none') ? 0 : (v.strokeSize ?? 2.2);
          entry = getShapeAtlasEntry(shape, (v.width || 50), (v.height || 50), fillCss, strokeCss, strokeWWorld, v.strokeStyle || 'solid', selectedNodes.has(n.id) && !bulk, pixelScale);
        }
        const off = slot * quadFloatsPerNode;
        if (entry) {
          const p = mapWorldToCss(m, n.x, n.y);
          const qw = entry.w * rs;
          const qh = entry.h * rs;
          const x0 = p.x - qw / 2, y0 = p.y - qh / 2;
          const x1 = x0 + qw, y1 = y0 + qh;
          const u0 = entry.u0, v0 = entry.v0, u1 = entry.u1, v1 = entry.v1;
          let k = off;
          const whiteIndex = paletteIndexFor([1,1,1,1]);
          const vertex = (x: number, y: number, u: number, v: number) => {
            quadData[k++]=x; quadData[k++]=y;
            const whiteUv = paletteUvFor(whiteIndex);
            quadData[k++]=whiteUv[0]; quadData[k++]=whiteUv[1];
            quadData[k++]=u; quadData[k++]=v;
          };
          vertex(x0, y0, u0, v0); vertex(x1, y0, u1, v0);
          vertex(x1, y1, u1, v1); vertex(x0, y1, u0, v1);
          quadTexBySlot[slot] = entry.tex;
          quadVisibleBySlot[slot] = 1;
          return true;
        }
        quadData.fill(0, off, off + quadFloatsPerNode);
        quadTexBySlot[slot] = null;
        quadVisibleBySlot[slot] = 0;
        return false;
      };

      const emitNodeSolid = (id: string, n: any, v: any, usedAtlas: boolean, ringOffMap: Map<string, number>): void => {
        graphGl.nodeMixDirty = true;
        graphGl.nodeMixDirtyIds.add(id);
        if (usedAtlas) {
          solidPool.remove(graphGl.nodeSolidSeg, id);
          ringOffMap.delete(id);
          return;
        }
        const b = graphGl.shapeBuilder;
        b.clear();
        const p = mapWorldToCss(m, n.x, n.y);
        const w = (v.width || 50) * rs;
        const h = (v.height || 50) * rs;
        const selRing = selectedNodes.has(n.id) && !bulk;
        const shape = v.shape || 'circle';
        const fill = parseCssColorToRgba(v.color || '#0ea5e9', '#0ea5e9');
        const strokeColor = v.strokeStyle === 'none' ? null : parseCssColorToRgba(v.strokeColor || '#e2e8f0', '#e2e8f0');
        const strokeW = (v.strokeSize ?? 2.2) * rs;
        // Route every fallback shape through indexed triangles too. The former
        // rect-only raw six-vertex ring bypassed the EBO in an indexed slot.
        drawNodeShape(b, m, shape, p.x, p.y, w, h, fill, strokeColor, strokeW, v.strokeStyle || 'solid', selRing);
        solidPool.set(graphGl.nodeSolidSeg, id, b.buf, b.len, p.x, p.y, b.indices);
        ringOffMap.delete(id);
      };

      const rebuildAllTextIntoPool = (incEdgeMap: Map<string, GlIncEdgeRec>, checkRange: boolean, skipBeginFull = false): void => {
        if (!showLabels || !outlineConf) {
          if (graphGl.textSeg.vertCount > 0 || graphGl.textSeg.key !== 'text-empty' || textPool.slotCount > 0) {
            textPool.clear(graphGl.textSeg);
          }
          if (textPlateSeg.vertCount > 0 || textPlatePool.entries.size > 0) {
            textPlatePool.clear(textPlateSeg);
            textPlateSeg.key = 'text-plates-empty';
          }
          return;
        }
        if (graphGl.textCache) {
          graphGl.textCache.beginRunTier(String(textZoomBucket));
          if (!skipBeginFull) graphGl.textCache.beginFullFrame();
        }
        const quads: Array<{key: string; tex: TextTex; x:number; y:number; anchor:string; baseline:string; scale:number; alpha:number}> = [];
        textPlatePool.beginBulk(textPlateSeg);
        const edges = state.edges;
        const isPlate = outlineConf.mode === 'plate';
        for (let ei = 0; ei < edges.length; ei++) {
          const e: any = edges[ei];
          const eid = typeof e.id === 'string' ? e.id : String(e.id);
          const rec = incEdgeMap.get(eid);
          if (!rec || !rec.d || !rec.v) continue;
          if (checkRange && visIds && (!visIds.has(e.from) || !visIds.has(e.to))) continue;
          const texts = edgeLabelWeightText(e, true);
          if (!texts.labelText && !texts.weightText) continue;
          const lp = mapRenderPointToCss(m, rec.d.labelX, rec.d.labelY);
          const hasBoth = Boolean(texts.labelText && texts.weightText);
          const labelOffsetY = hasBoth ? -((rec.v.labelSize || 12) * 0.75 + 2) * rs : 0;
          if (texts.labelText) {
            const entry = makeEdgeLabelEntry(texts.labelText, labelOffsetY, lp, rec.v, m, rs, inv, outlineConf);
            if (entry) {
              quads.push({ key: 'el:' + eid, tex: entry.tex, x: entry.x, y: entry.y, anchor: 'middle', baseline: 'middle', scale: entry.scale, alpha: 1 });
              if (isPlate && entry.plateW > 0) {
                const pb = graphGl.shapeBuilder; pb.clear();
                pb.pushRect(entry.x, entry.y, entry.plateW, entry.plateH, parseCssColorToRgba(outlineConf.color, '#020617'));
                textPlatePool.set(textPlateSeg, 'el:' + eid, pb.buf, pb.len, entry.x, entry.y, pb.indices);
              }
            }
          }
          if (texts.weightText) {
            const entry = makeEdgeLabelEntry(texts.weightText, 0, lp, rec.v, m, rs, inv, outlineConf);
            if (entry) {
              quads.push({ key: 'ew:' + eid, tex: entry.tex, x: entry.x, y: entry.y, anchor: 'middle', baseline: 'middle', scale: entry.scale, alpha: 1 });
              if (isPlate && entry.plateW > 0) {
                const pb = graphGl.shapeBuilder; pb.clear();
                pb.pushRect(entry.x, entry.y, entry.plateW, entry.plateH, parseCssColorToRgba(outlineConf.color, '#020617'));
                textPlatePool.set(textPlateSeg, 'ew:' + eid, pb.buf, pb.len, entry.x, entry.y, pb.indices);
              }
            }
          }
        }
        textPlatePool.endBulk();
        textPlatePool.flush(textPlateSeg, gl);
        for (let ni = 0; ni < nodeCount; ni++) {
          const n: any = _nodesForKey[ni];
          if (!n.label) continue;
          if (checkRange && visIds && !visIds.has(n.id)) continue;
          const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
          const p = mapWorldToCss(m, n.x, n.y);
          const entry = makeNodeLabelEntry(n, v, p, m, rs, inv, outlineConf);
          if (entry) {
            const nid = typeof n.id === 'string' ? n.id : String(n.id);
            quads.push({ key: 'n:' + nid, tex: entry.tex, x: entry.x, y: entry.y, anchor: entry.anchor, baseline: entry.baseline, scale: entry.scale, alpha: 1 });
          }
        }
        if (graphGl.textCache) { try { graphGl.textCache.flush(); } catch {} }
        textPool.loadGrouped(graphGl.textSeg, gl, quads);
        gAny.lastTextScale = m.scale;
        gAny.lastTextDpr = m.dpr;
        gAny.lastTextCacheGen = graphGl.textCache?.generation ?? 0;
      };

      const ensureQuadCapacity = (needSlots: number): boolean => {
        const needFloats = needSlots * quadFloatsPerNode;
        const curData = graphGl.nodeQuadSeg.data;
        let curVis = graphGl.lastQuadVisibleBySlot;
        let grew = false;
        if (!curData || curData.length < needFloats || !curVis || curVis.length < needSlots) {
          let cap = Math.max(64, curData ? ((curData.length / quadFloatsPerNode) | 0) : 0);
          while (cap < needSlots) cap *= 2;
          const nextData = new Float32Array(cap * quadFloatsPerNode);
          if (curData && graphGl.lastQuadSlotCount > 0) {
            nextData.set(curData.subarray(0, Math.min(curData.length, graphGl.lastQuadSlotCount * quadFloatsPerNode)));
          }
          graphGl.nodeQuadSeg.data = nextData;
          const nextVis = new Uint8Array(cap);
          if (curVis && graphGl.lastQuadSlotCount > 0) {
            nextVis.set(curVis.subarray(0, Math.min(curVis.length, graphGl.lastQuadSlotCount)));
          }
          graphGl.lastQuadVisibleBySlot = nextVis;
          grew = true;
        }
        return grew;
      };

      const rebuildMixedNodeGeometry = (): void => {
        if (!graphGl.nodeMixDirty) return;
        const oldMeta = graphGl.nodeMixNodeMeta;
        const ids = _nodesForKey.map((n: any) => typeof n.id === 'string' ? n.id : String(n.id));
        if (oldMeta.length !== ids.length) graphGl.nodeMixDirty = true;
        let firstMismatch = 0;
        while (firstMismatch < oldMeta.length && firstMismatch < ids.length && oldMeta[firstMismatch].id === ids[firstMismatch]) firstMismatch++;
        const orderSame = firstMismatch === oldMeta.length && firstMismatch === ids.length;
        if (!graphGl.nodeMixDirty && orderSame) return;

        const quadData = graphGl.nodeQuadSeg.data;
        const quadTex = graphGl.lastQuadTexBySlot;
        const quadVisible = graphGl.lastQuadVisibleBySlot;
        const slotById = graphGl.nodeQuadSeg.nodeSlot;
        const meshData = graphGl.nodeSolidSeg.data;
        const meshIndices = solidPool.indexData;
        const meshEntries = solidPool.entries;
        const whitePage = shapeAtlas && !shapeAtlas.disabled ? shapeAtlas.pages[0] : null;
        const whiteUv: [number, number] = whitePage ? [1.5 / shapeAtlas!.pageSize, 1.5 / shapeAtlas!.pageSize] : [0, 0];
        const whiteTex = whitePage?.tex || null;
        const quadIndices = [0, 1, 2, 0, 2, 3];
        const describe = (id: string) => {
          const slot = slotById.get(id);
          const tex = slot == null ? null : (quadVisible?.[slot] ? quadTex[slot] : null);
          if (tex && quadData) return { id, slot: slot!, tex, meshEntry: null as any, vertexCount: 4, indexCount: 6 };
          const entry: any = meshEntries.get(id);
          const indexCount = entry?.indexOff != null ? (entry.indexLen || 0) : 0;
          const vertexCount = entry?.len ? Math.floor(entry.len / GL_VERTEX_FLOATS) : 0;
          if (indexCount > 0 && vertexCount > 0 && meshData && meshIndices) {
            return { id, slot: slot ?? -1, tex: whiteTex, meshEntry: entry, vertexCount, indexCount };
          }
          return { id, slot: slot ?? -1, tex: whiteTex, meshEntry: null as any, vertexCount: 0, indexCount: 0 };
        };
        const indexById = new Map<string, number>();
        for (let i = 0; i < ids.length; i++) indexById.set(ids[i], i);
        const dirtyIds = graphGl.nodeMixDirtyIds;
        let incremental = orderSame && dirtyIds.size > 0;
        let startNode = orderSame ? ids.length : firstMismatch;
        const updates: Array<{ id: string; slot: number; tex: WebGLTexture | null; meshEntry: any; vertexCount: number; indexCount: number; startVert: number; startIndex: number }> = [];
        if (incremental) {
          for (const id of dirtyIds) {
            const idx = indexById.get(id);
            const prev = oldMeta[idx ?? -1];
            if (idx == null || !prev) { incremental = false; startNode = Math.min(startNode, idx ?? 0); continue; }
            const item = describe(id);
            if (item.vertexCount !== prev.vertexCount || item.indexCount !== prev.indexCount) {
              incremental = false; startNode = Math.min(startNode, idx);
            }
            updates.push({ ...item, startVert: prev.startVert, startIndex: prev.startIndex });
          }
        }
        if (!incremental) {
          if (orderSame && startNode === ids.length) startNode = 0;
          if (!orderSame) {
            startNode = firstMismatch;
            for (const id of dirtyIds) {
              const idx = indexById.get(id);
              if (idx != null) startNode = Math.min(startNode, idx);
            }
          }
          updates.length = 0;
          for (let i = startNode; i < ids.length; i++) updates.push({ ...describe(ids[i]), startVert: 0, startIndex: 0 });
        }

        let nextMeta: Array<{id:string; startVert:number; vertexCount:number; startIndex:number; indexCount:number; tex:WebGLTexture|null}>;
        let uploadStartVert: number, uploadStartIndex: number;
        let totalVertices: number, totalIndices: number;
        if (incremental) {
          nextMeta = oldMeta.slice();
          totalVertices = graphGl.nodeMixSeg.vertCount;
          totalIndices = graphGl.nodeMixSeg.indexCount;
          uploadStartVert = updates.length ? Math.min(...updates.map(item => item.startVert)) : totalVertices;
          uploadStartIndex = updates.length ? Math.min(...updates.map(item => item.startIndex)) : totalIndices;
          for (const item of updates) {
            const idx = indexById.get(item.id)!;
            nextMeta[idx] = { id: item.id, startVert: item.startVert, vertexCount: item.vertexCount, startIndex: item.startIndex, indexCount: item.indexCount, tex: item.tex };
          }
        } else {
          nextMeta = oldMeta.slice(0, startNode);
          const last = nextMeta[nextMeta.length - 1];
          uploadStartVert = last ? last.startVert + last.vertexCount : 0;
          uploadStartIndex = last ? last.startIndex + last.indexCount : 0;
          totalVertices = uploadStartVert;
          totalIndices = uploadStartIndex;
          for (const item of updates) {
            item.startVert = totalVertices;
            item.startIndex = totalIndices;
            nextMeta.push({ id: item.id, startVert: totalVertices, vertexCount: item.vertexCount, startIndex: totalIndices, indexCount: item.indexCount, tex: item.tex });
            totalVertices += item.vertexCount;
            totalIndices += item.indexCount;
          }
        }
        const seg = graphGl.nodeMixSeg;
        const needFloats = totalVertices * GL_VERTEX_FLOATS;
        let data = seg.data;
        if (!data || data.length < needFloats) {
          let cap = Math.max(1024, data?.length || 0);
          while (cap < needFloats) cap *= 2;
          data = new Float32Array(cap);
          if (seg.data && uploadStartVert > 0) data.set(seg.data.subarray(0, Math.min(seg.data.length, uploadStartVert * GL_VERTEX_FLOATS)));
          seg.data = data;
          seg.gpuBytes = 0;
        }
        let indexData = seg.indexData;
        if (!indexData || indexData.length < totalIndices) {
          let cap = Math.max(1024, indexData?.length || 0);
          while (cap < totalIndices) cap *= 2;
          const next = new Uint32Array(cap);
          if (indexData && uploadStartIndex > 0) next.set(indexData.subarray(0, Math.min(indexData.length, uploadStartIndex)));
          indexData = next;
          seg.indexData = indexData;
        }
        for (const item of updates) {
          let off = item.startVert * GL_VERTEX_FLOATS;
          if (item.meshEntry) {
            const e = item.meshEntry;
            const sourceStart = e.off;
            const sourceEnd = sourceStart + e.len;
            data.set(meshData!.subarray(sourceStart, sourceEnd), off);
            if (item.tex) {
              for (let vertex = 0; vertex < item.vertexCount; vertex++) {
                const uv = off + vertex * GL_VERTEX_FLOATS + 4;
                data[uv] = whiteUv[0]; data[uv + 1] = whiteUv[1];
              }
            }
            const sourceBase = Math.floor(e.off / GL_VERTEX_FLOATS);
            for (let i = 0; i < item.indexCount; i++) {
              indexData[item.startIndex + i] = item.startVert + meshIndices![e.indexOff + i] - sourceBase;
            }
          } else if (item.vertexCount > 0 && quadData) {
            const quadOff = item.slot * GL_QUAD_FLOATS;
            for (let vertex = 0; vertex < 4; vertex++) {
              const src = quadOff + vertex * GL_VERTEX_FLOATS;
              data.set(quadData.subarray(src, src + GL_VERTEX_FLOATS), off);
              off += GL_VERTEX_FLOATS;
            }
            for (let i = 0; i < quadIndices.length; i++) indexData[item.startIndex + i] = item.startVert + quadIndices[i];
          }
        }
        const batches: Array<{ tex: WebGLTexture | null; startIndex: number; indexCount: number }> = [];
        for (const item of nextMeta) {
          if (!item.indexCount) continue;
          const last = batches[batches.length - 1];
          if (last && last.tex === item.tex && last.startIndex + last.indexCount === item.startIndex) last.indexCount += item.indexCount;
          else batches.push({ tex: item.tex, startIndex: item.startIndex, indexCount: item.indexCount });
        }
        seg.vertCount = totalVertices;
        seg.indexCount = totalIndices;
        seg.indexDirty = totalIndices > 0;
        const dirtyIndexRanges: number[] = [];
        if (incremental) {
          for (const item of updates) {
            if (item.indexCount > 0) dirtyIndexRanges.push(item.startIndex, item.startIndex + item.indexCount);
          }
        } else if (totalIndices > uploadStartIndex) {
          dirtyIndexRanges.push(uploadStartIndex, totalIndices);
        }
        seg.indexDirtyRanges = dirtyIndexRanges;
        seg.indexMaxDirty = true;
        seg.indexMaxKnown = false;
        seg.key = `node-mix:${nodeCount}:${totalVertices}:${totalIndices}`;
        graphGl.nodeMixNodeMeta = nextMeta;
        graphGl.nodeMixBatches = batches;
        const anchorStart = uploadStartVert * GL_VERTEX_FLOATS;
        if (needFloats > anchorStart) expandGlSegBounds('node-mixed', data.subarray(anchorStart, needFloats), needFloats - anchorStart);
        if (totalVertices > 0) {
          const vbo = glEnsureVbo(seg, gl);
          gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
          if (seg.gpuBytes < needFloats * Float32Array.BYTES_PER_ELEMENT) {
            gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
            seg.gpuBytes = data.byteLength;
          } else if (incremental) {
            for (const item of updates) {
              const start = item.startVert * GL_VERTEX_FLOATS;
              const end = start + item.vertexCount * GL_VERTEX_FLOATS;
              gl.bufferSubData(gl.ARRAY_BUFFER, start * Float32Array.BYTES_PER_ELEMENT, data.subarray(start, end));
            }
          } else if (needFloats > anchorStart) {
            gl.bufferSubData(gl.ARRAY_BUFFER, anchorStart * Float32Array.BYTES_PER_ELEMENT, data.subarray(anchorStart, needFloats));
          }
        }
        graphGl.nodeMixDirty = false;
        dirtyIds.clear();
      };

      const finishRetainedFrame = (): void => {
        gAny.lastRasterDpr = m.dpr;
        rebuildMixedNodeGeometry();
        if (shapeAtlas) { try { shapeAtlas.flush(); } catch {} }
        graphGl.lastNodeCount = nodeCount;
        graphGlDrawRetained(m);
        graphGlSetA11y(`Graph (WebGL): ${nodeCount} nodes, ${edgeCount} edges. Selected: ${selectedNodes.size} nodes, ${selectedEdges.size} edges.`);
      };

      // --- Fast path A: edge-selection-only (non-bulk) ---
      // Halos live in edgeSelSeg directly beneath edgesSeg, so toggling edge
      // selection never touches edge bodies, nodes, or labels.
      if (selOnlyEdge && prevIncValid && !bulk && gAny.incEdgeMap instanceof Map) {
        const edgeMap: Map<string, any> | null = (selectedEdges.size > 0 && typeof indexFor === 'function' && typeof edgeIndex !== 'undefined') ? indexFor(edgeIndex, state.edges) : null;
        rebuildEdgeSelSeg(selectedEdges, false, gAny.incEdgeMap, edgeMap, m, rs, gl);
        finishRetainedFrame();
        return;
      }

      // --- Fast path B: unified incremental update ---
      // Covers node selection, addNode (cleanAppend), drag/gizmo (posOnlyChange),
      // addEdge, addConnectedNode, color/style/label edits, flips, delete, and undo/redo.
      const textScaleOk = !showLabels || (Math.abs(m.scale - (gAny.lastTextScale || 0)) < 1e-6 && m.dpr === gAny.lastTextDpr && (graphGl.textCache?.generation ?? 0) === prevTextCacheGen);
      const canTryInc = prevIncValid && prevPointMode === false && !rangeActive && !prevIncRangeActive
        && !bulkChanged && !textNeedsReraster && sameNodeSettings && sameEdgeSettings
        && psBucket === prevNodePsBucket && atlasGen === prevAtlasGen
        && (graphGl.nodeQuadSeg as any)._atlas === atlasObj
        && textScaleOk
        && gAny.incNodeMap instanceof Map && gAny.incEdgeMap instanceof Map && gAny.incEdgesByNode instanceof Map
        && gAny.solidRectRingOff instanceof Map
        && !!graphGl.nodeQuadSeg.data && !!graphGl.lastQuadVisibleBySlot && Array.isArray(graphGl.lastQuadTexBySlot)
        && !edgesPool.needsCompact() && !solidPool.needsCompact() && !textPlatePool.needsCompact() && !textPool.needsCompact()
        && ((gAny.deadQuadSlots || 0) <= Math.max(64, graphGl.lastQuadSlotCount >> 1));

      if (canTryInc) {
        const incNodeMap: Map<string, GlIncNodeRec> = gAny.incNodeMap;
        const incEdgeMap: Map<string, GlIncEdgeRec> = gAny.incEdgeMap;
        const incNodeArr: GlIncNodeRec[] = Array.isArray(gAny.incNodeArr) ? gAny.incNodeArr : (gAny.incNodeArr = []);
        const incEdgeArr: GlIncEdgeRec[] = Array.isArray(gAny.incEdgeArr) ? gAny.incEdgeArr : (gAny.incEdgeArr = []);
        const incEdgesByNode: Map<string, Set<string>> = gAny.incEdgesByNode;
        const ringOffMap: Map<string, number> = gAny.solidRectRingOff;
        const quadTexBySlot = graphGl.lastQuadTexBySlot;

        const patchNodeSelectionOnly = (nid: string, rec: GlIncNodeRec, dirtyQuadSlots: number[], quadData: Float32Array, quadVis: Uint8Array): void => {
          const n = getNode(nid);
          if (!n) return;
          const selRing = !bulk && selectedNodes.has(nid);
          stampIncNodeRec(rec, n, selRing);
          const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
          const usedAtlas = emitNodeQuad(rec.slot, n, v, quadData, quadTexBySlot, quadVis);
          dirtyQuadSlots.push(rec.slot);
          emitNodeSolid(nid, n, v, usedAtlas, ringOffMap);
        };

        const flushQuadUpdates = (_grew: boolean, _dirtySlots: number[]): void => {
          graphGl.nodeQuadSeg.slots = graphGl.lastQuadSlotCount;
          graphGl.nodeQuadSeg.itemCount = nodeCount;
          graphGl.nodeQuadSeg.vertCount = graphGl.lastQuadSlotCount * 4;
          // Sprite corners remain in CPU memory as input to the interleaved
          // ellipse-sprite + mesh VBO; there is no separate quad GPU upload.
        };

        // B1: node-selection-only, or combined non-bulk node+edge replacing click
        // (O(|nodeDelta| + |selectedEdges|)).
        if ((selOnlyNode || selOnlyCombined) && (bulk || selAffectedNodes !== null)) {
          if (!bulk && selAffectedNodes && selAffectedNodes.size > 0) {
            const dirtyQuadSlots: number[] = [];
            const qd = graphGl.nodeQuadSeg.data!;
            const qv = graphGl.lastQuadVisibleBySlot!;
            for (const nid of selAffectedNodes) {
              const rec = incNodeMap.get(nid);
              if (rec) patchNodeSelectionOnly(nid, rec, dirtyQuadSlots, qd, qv);
            }
            flushQuadUpdates(false, dirtyQuadSlots);
            solidPool.flush(graphGl.nodeSolidSeg, gl);
          }
          if (selOnlyCombined) {
            const edgeMap: Map<string, any> | null = (selectedEdges.size > 0 && typeof indexFor === 'function' && typeof edgeIndex !== 'undefined') ? indexFor(edgeIndex, state.edges) : null;
            rebuildEdgeSelSeg(selectedEdges, false, incEdgeMap, edgeMap, m, rs, gl);
          }
          finishRetainedFrame();
          return;
        }

        // B2: clean tail-only node append (addNode / addNodeFromMatrix, O(added + |selDelta|))
        if (wasCleanAppend && prevN > 0 && !(selEdgeChanged && bulk)) {
          let appendOk = true;
          for (let i = prevN; i < nodeCount; i++) {
            const id = typeof _nodesForKey[i].id === 'string' ? _nodesForKey[i].id : String(_nodesForKey[i].id);
            if (incNodeMap.has(id) || incEdgesByNode.has(id)) { appendOk = false; break; }
          }
          if (appendOk) {
            const added = nodeCount - prevN;
            const grew = ensureQuadCapacity(graphGl.lastQuadSlotCount + added);
            const qd = graphGl.nodeQuadSeg.data!;
            const qv = graphGl.lastQuadVisibleBySlot!;
            const dirtyQuadSlots: number[] = [];
            if (!bulk && selAffectedNodes && selAffectedNodes.size > 0) {
              for (const nid of selAffectedNodes) {
                const rec = incNodeMap.get(nid);
                if (rec) patchNodeSelectionOnly(nid, rec, dirtyQuadSlots, qd, qv);
              }
            }
            for (let i = prevN; i < nodeCount; i++) {
              const n = _nodesForKey[i];
              const id = typeof n.id === 'string' ? n.id : String(n.id);
              const slot = graphGl.lastQuadSlotCount++;
              quadTexBySlot.push(null);
              qv[slot] = 0;
              graphGl.nodeQuadSeg.nodeSlot.set(id, slot);
              const selRing = !bulk && selectedNodes.size > 0 && selectedNodes.has(id);
              const rec = makeIncNodeRec(id, slot, n, selRing, (gAny.incNodeSeq = (gAny.incNodeSeq || 0) + 1));
              incNodeMap.set(id, rec);
              incNodeArr.push(rec);
              const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
              const usedAtlas = emitNodeQuad(slot, n, v, qd, quadTexBySlot, qv);
              dirtyQuadSlots.push(slot);
              emitNodeSolid(id, n, v, usedAtlas, ringOffMap);
              if (showLabels && outlineConf && n.label) {
                const p = mapWorldToCss(m, n.x, n.y);
                const entry = makeNodeLabelEntry(n, v, p, m, rs, inv, outlineConf);
                if (entry) textPool.set(graphGl.textSeg, 'n:' + id, entry.tex, entry.x, entry.y, entry.anchor, entry.baseline, entry.scale, 1);
              }
            }
            if (selEdgeChanged) {
              const edgeMap: Map<string, any> | null = (!bulk && selectedEdges.size > 0 && typeof indexFor === 'function' && typeof edgeIndex !== 'undefined') ? indexFor(edgeIndex, state.edges) : null;
              rebuildEdgeSelSeg(selectedEdges, bulk, incEdgeMap, edgeMap, m, rs, gl);
            }
            if (draftChanged || draftKey) {
              const ob = new GlMeshBuilder(1024, true);
              buildGraphGlOverlay(ob, m, rs, inv);
              glUploadSeg(graphGl.overlaySeg, gl, ob, 'overlay');
            }
            if (showLabels) {
              if ((graphGl.textCache?.generation ?? 0) !== prevTextCacheGen) {
                rebuildAllTextIntoPool(incEdgeMap, false);
              } else {
                if (graphGl.textCache) { try { graphGl.textCache.flush(); } catch {} }
                textPool.flush(graphGl.textSeg, gl);
              }
            }
            flushQuadUpdates(grew, dirtyQuadSlots);
            solidPool.flush(graphGl.nodeSolidSeg, gl);
            finishRetainedFrame();
            return;
          }
        }

        // B3: position/size-only mutation (drag / gizmo / nudge) — never scans untouched edges.
        if (posOnlyChange && nodeCount === incNodeMap.size) {
          const stamp = (gAny.incStamp = ((gAny.incStamp || 0) + 1) | 0);
          let incOk = true;
          let prevMaxSeq = -1;
          const dirtyNodes: Array<{ id: string; n: any; rec: GlIncNodeRec }> = [];
          const dirtyGeomNodeIds = new Set<string>();
          const nArrLen = incNodeArr.length;
          for (let i = 0; i < nodeCount; i++) {
            const n = _nodesForKey[i];
            const id = typeof n.id === 'string' ? n.id : String(n.id);
            const cand = i < nArrLen ? incNodeArr[i] : null;
            const rec = (cand && cand.id === id) ? cand : incNodeMap.get(id);
            if (!rec || rec.seen === stamp || rec.seq <= prevMaxSeq) { incOk = false; break; }
            rec.seen = stamp;
            prevMaxSeq = rec.seq;
            if (incNodeGeomChanged(rec, n)) {
              dirtyNodes.push({ id, n, rec });
              dirtyGeomNodeIds.add(id);
            }
          }
          if (incOk && dirtyNodes.length <= Math.max(16, (nodeCount * 0.6) | 0)) {
            const qd = graphGl.nodeQuadSeg.data!;
            const qv = graphGl.lastQuadVisibleBySlot!;
            const dirtyQuadSlots: number[] = [];
            for (let i = 0; i < dirtyNodes.length; i++) {
              const { id, n, rec } = dirtyNodes[i];
              stampIncNodeRec(rec, n, !bulk && selectedNodes.size > 0 && selectedNodes.has(id));
              const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
              const usedAtlas = emitNodeQuad(rec.slot, n, v, qd, quadTexBySlot, qv);
              dirtyQuadSlots.push(rec.slot);
              emitNodeSolid(id, n, v, usedAtlas, ringOffMap);
              if (showLabels && outlineConf) {
                if (n.label) {
                  const p = mapWorldToCss(m, n.x, n.y);
                  const entry = makeNodeLabelEntry(n, v, p, m, rs, inv, outlineConf);
                  if (entry) textPool.set(graphGl.textSeg, 'n:' + id, entry.tex, entry.x, entry.y, entry.anchor, entry.baseline, entry.scale, 1);
                  else textPool.remove('n:' + id);
                } else {
                  textPool.remove('n:' + id);
                }
              }
            }
            if (!bulk && selAffectedNodes && selAffectedNodes.size > 0) {
              for (const nid of selAffectedNodes) {
                if (dirtyGeomNodeIds.has(nid)) continue;
                const rec = incNodeMap.get(nid);
                if (rec) patchNodeSelectionOnly(nid, rec, dirtyQuadSlots, qd, qv);
              }
            }
            const dirtyEdgeIds = new Set<string>();
            for (const nid of dirtyGeomNodeIds) {
              const inc = incEdgesByNode.get(nid);
              if (inc) for (const eid of inc) dirtyEdgeIds.add(eid);
            }
            if (selEdgeChanged && bulk && selAffectedEdges) {
              for (const eid of selAffectedEdges) dirtyEdgeIds.add(eid);
            }
            const edgeMap: Map<string, any> | null = (dirtyEdgeIds.size > 0 || selEdgeChanged) && typeof indexFor === 'function' && typeof edgeIndex !== 'undefined'
              ? indexFor(edgeIndex, state.edges) : null;
            if (dirtyEdgeIds.size > 0 && typeof buildEdgeOffsetCache === 'function') buildEdgeOffsetCache();
            let needSelEdgeRebuild = selEdgeChanged && !bulk;
            for (const eid of dirtyEdgeIds) {
              const rec = incEdgeMap.get(eid);
              const e = edgeMap ? edgeMap.get(eid) : edgeById(eid);
              if (!rec || !e) continue;
              const a = getNode(e.from), b = getNode(e.to);
              let d = (a && b) ? edgePath(a, b, e, localVC, true) : null;
              if (d && d.kind === 'none') d = null;
              rec.d = d;
              if (!rec.v) rec.v = edgeRenderStyleC ? edgeRenderStyleC(e, localVC) : edgeRenderStyle(e);
              const selBulk = bulk && selectedEdges.size > 0 && selectedEdges.has(eid);
              if (selEdgeChanged && bulk) rec.selBulk = selBulk;
              emitEdgeBodyToPool(eid, e, d, rec.v, selBulk, m, edgesPool);
              if (!bulk && selectedEdges.has(eid)) needSelEdgeRebuild = true;
              if (showLabels && outlineConf) {
                syncEdgeLabelsInPool(eid, e, d, rec.v, m, rs, inv, outlineConf, textPool, textPlatePool, textPlateSeg);
              }
            }
            if (needSelEdgeRebuild) rebuildEdgeSelSeg(selectedEdges, bulk, incEdgeMap, edgeMap, m, rs, gl);
            if (draftChanged || draftKey) {
              const ob = new GlMeshBuilder(1024, true);
              buildGraphGlOverlay(ob, m, rs, inv);
              glUploadSeg(graphGl.overlaySeg, gl, ob, 'overlay');
            }
            if (showLabels) {
              if ((graphGl.textCache?.generation ?? 0) !== prevTextCacheGen) {
                rebuildAllTextIntoPool(incEdgeMap, false);
              } else {
                if (graphGl.textCache) { try { graphGl.textCache.flush(); } catch {} }
                textPool.flush(graphGl.textSeg, gl);
                textPlatePool.flush(textPlateSeg, gl);
              }
            }
            flushQuadUpdates(false, dirtyQuadSlots);
            solidPool.flush(graphGl.nodeSolidSeg, gl);
            edgesPool.flush(graphGl.edgesSeg, gl);
            finishRetainedFrame();
            return;
          }
        }

        // B4: general incremental diff (addEdge, addConnectedNode, color/style/label edit,
        // flip, delete, undo/redo, paste). Read-only validation runs before any mutation.
        if (!posOnlyChange) {
          const stamp = (gAny.incStamp = ((gAny.incStamp || 0) + 1) | 0);
          let incOk = true;
          const addedNodes: Array<{ id: string; n: any }> = [];
          const deletedNodeIds: string[] = [];
          // bitmask per dirty node: 1=geom, 2=vis, 4=lbl
          const dirtyNodes: Array<{ id: string; n: any; rec: GlIncNodeRec; flags: number }> = [];
          const dirtyGeomNodeIds = new Set<string>();
          const skipNodeScan = (dataSame || (fpComputed && nodesDataSame)) && !(selNodeChanged && !bulk);
          if (!skipNodeScan) {
            if ((dataSame || (fpComputed && nodesDataSame)) && selAffectedNodes) {
              for (const nid of selAffectedNodes) {
                const rec = incNodeMap.get(nid);
                const n = getNode(nid);
                if (rec && n) dirtyNodes.push({ id: nid, n, rec, flags: 2 });
              }
            } else {
              const checkSelNode = !bulk && selectedNodes.size > 0;
              const nArrLen = incNodeArr.length;
              let prevMaxSeq = -1;
              let sawNew = false;
              let surviving = 0;
              for (let i = 0; i < nodeCount; i++) {
                const n = _nodesForKey[i];
                const id = typeof n.id === 'string' ? n.id : String(n.id);
                const cand = i < nArrLen ? incNodeArr[i] : null;
                const rec = (cand && cand.id === id) ? cand : incNodeMap.get(id);
                if (rec) {
                  if (sawNew || rec.seen === stamp || rec.seq <= prevMaxSeq) { incOk = false; break; }
                  rec.seen = stamp;
                  prevMaxSeq = rec.seq;
                  surviving++;
                  const flags = diffIncNodeRec(rec, n, checkSelNode && selectedNodes.has(id));
                  if (flags) {
                    if (flags & 1) dirtyGeomNodeIds.add(id);
                    dirtyNodes.push({ id, n, rec, flags });
                  }
                } else {
                  sawNew = true;
                  addedNodes.push({ id, n });
                  dirtyGeomNodeIds.add(id);
                }
              }
              if (incOk && surviving !== incNodeMap.size) {
                for (const rec of incNodeMap.values()) {
                  if (rec.seen !== stamp) {
                    deletedNodeIds.push(rec.id);
                    dirtyGeomNodeIds.add(rec.id);
                  }
                }
              }
              if (incOk && (addedNodes.length + deletedNodeIds.length + dirtyNodes.length) > Math.max(32, (nodeCount * 0.6) | 0)) {
                incOk = false;
              }
            }
          }

          const addedEdges: Array<{ id: string; e: any }> = [];
          const deletedEdgeIds: string[] = [];
          // bitmask per dirty edge: 1=geom, 2=style, 4=lbl
          const dirtyEdges: Array<{ id: string; e: any; rec: GlIncEdgeRec; flags: number }> = [];
          const rawEdgesUnchanged = (dataSame || (fpComputed && edgesRawSame)) && !(selEdgeChanged && bulk);
          let edgeMapForInc: Map<string, any> | null = null;
          if (incOk) {
            const edges = state.edges;
            if (rawEdgesUnchanged) {
              if (dirtyGeomNodeIds.size > 0) {
                const seenE = new Set<string>();
                edgeMapForInc = (typeof indexFor === 'function' && typeof edgeIndex !== 'undefined') ? indexFor(edgeIndex, edges) : null;
                if (typeof buildEdgeOffsetCache === 'function') buildEdgeOffsetCache();
                for (const nid of dirtyGeomNodeIds) {
                  const inc = incEdgesByNode.get(nid);
                  if (!inc) continue;
                  for (const eid of inc) {
                    if (seenE.has(eid)) continue;
                    seenE.add(eid);
                    const rec = incEdgeMap.get(eid);
                    const e = edgeMapForInc ? edgeMapForInc.get(eid) : edgeById(eid);
                    if (rec && e) dirtyEdges.push({ id: eid, e, rec, flags: 1 });
                  }
                }
              }
            } else {
              if (typeof buildEdgeOffsetCache === 'function') buildEdgeOffsetCache();
              const hasParallel = typeof edgeOffsetHasParallel !== 'undefined' ? edgeOffsetHasParallel : true;
              const checkSelBulk = bulk && selectedEdges.size > 0;
              const hasDirtyGeomNodes = dirtyGeomNodeIds.size > 0;
              const eArrLen = incEdgeArr.length;
              let prevMaxSeq = -1;
              let sawNew = false;
              let surviving = 0;
              for (let i = 0; i < edgeCount; i++) {
                const e = edges[i];
                const id = typeof e.id === 'string' ? e.id : String(e.id);
                const cand = i < eArrLen ? incEdgeArr[i] : null;
                const rec = (cand && cand.id === id) ? cand : incEdgeMap.get(id);
                if (rec) {
                  if (sawNew || rec.seen === stamp || rec.seq <= prevMaxSeq) { incOk = false; break; }
                  rec.seen = stamp;
                  prevMaxSeq = rec.seq;
                  surviving++;
                  const lane = hasParallel && typeof edgeSiblingOffset === 'function' ? edgeSiblingOffset(e) : 0;
                  let flags = diffIncEdgeRec(rec, e, lane, checkSelBulk && selectedEdges.has(id));
                  if (hasDirtyGeomNodes && (dirtyGeomNodeIds.has(rec.from) || dirtyGeomNodeIds.has(rec.to))) flags |= 1;
                  if (flags) dirtyEdges.push({ id, e, rec, flags });
                } else {
                  sawNew = true;
                  addedEdges.push({ id, e });
                }
              }
              if (incOk && surviving !== incEdgeMap.size) {
                for (const rec of incEdgeMap.values()) {
                  if (rec.seen !== stamp) deletedEdgeIds.push(rec.id);
                }
              }
              if (incOk && (addedEdges.length + deletedEdgeIds.length + dirtyEdges.length) > Math.max(32, (edgeCount * 0.6) | 0)) {
                incOk = false;
              }
            }
          }

          // Reject duplicate IDs among newly added nodes/edges.
          if (incOk && addedNodes.length > 1) {
            const s = new Set<string>();
            for (let i = 0; i < addedNodes.length; i++) {
              if (s.has(addedNodes[i].id)) { incOk = false; break; }
              s.add(addedNodes[i].id);
            }
          }
          if (incOk && addedEdges.length > 1) {
            const s = new Set<string>();
            for (let i = 0; i < addedEdges.length; i++) {
              if (s.has(addedEdges[i].id)) { incOk = false; break; }
              s.add(addedEdges[i].id);
            }
          }

          if (incOk) {
            const grew = addedNodes.length > 0 ? ensureQuadCapacity(graphGl.lastQuadSlotCount + addedNodes.length) : false;
            const qd = graphGl.nodeQuadSeg.data!;
            const qv = graphGl.lastQuadVisibleBySlot!;
            const dirtyQuadSlots: number[] = [];

            // Commit deleted nodes
            if (deletedNodeIds.length > 0) {
              for (let i = 0; i < deletedNodeIds.length; i++) {
                const id = deletedNodeIds[i];
                graphGl.nodeMixDirty = true;
                const rec = incNodeMap.get(id);
                if (!rec) continue;
                qv[rec.slot] = 0;
                quadTexBySlot[rec.slot] = null;
                graphGl.nodeQuadSeg.nodeSlot.delete(id);
                gAny.deadQuadSlots = (gAny.deadQuadSlots || 0) + 1;
                solidPool.remove(graphGl.nodeSolidSeg, id);
                ringOffMap.delete(id);
                textPool.remove('n:' + id);
                incNodeMap.delete(id);
              }
              let k = 0;
              for (let i = 0; i < incNodeArr.length; i++) {
                const r = incNodeArr[i];
                if (incNodeMap.get(r.id) === r) incNodeArr[k++] = r;
              }
              incNodeArr.length = k;
            }
            // Commit dirty nodes
            const checkSelNodeCommit = !bulk && selectedNodes.size > 0;
            for (let i = 0; i < dirtyNodes.length; i++) {
              const { id, n, rec, flags } = dirtyNodes[i];
              stampIncNodeRec(rec, n, checkSelNodeCommit && selectedNodes.has(id));
              const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
              let usedAtlas = Boolean(qv[rec.slot]);
              if (flags & 3) {
                usedAtlas = emitNodeQuad(rec.slot, n, v, qd, quadTexBySlot, qv);
                dirtyQuadSlots.push(rec.slot);
                emitNodeSolid(id, n, v, usedAtlas, ringOffMap);
              } else if (plateMode && (flags & 4)) {
                emitNodeSolid(id, n, v, usedAtlas, ringOffMap);
              }
              if (showLabels && outlineConf && (flags & 5)) {
                if (n.label) {
                  const p = mapWorldToCss(m, n.x, n.y);
                  const entry = makeNodeLabelEntry(n, v, p, m, rs, inv, outlineConf);
                  if (entry) textPool.set(graphGl.textSeg, 'n:' + id, entry.tex, entry.x, entry.y, entry.anchor, entry.baseline, entry.scale, 1);
                  else textPool.remove('n:' + id);
                } else {
                  textPool.remove('n:' + id);
                }
              }
            }
            // Commit added nodes
            for (let i = 0; i < addedNodes.length; i++) {
              const { id, n } = addedNodes[i];
              const slot = graphGl.lastQuadSlotCount++;
              quadTexBySlot.push(null);
              qv[slot] = 0;
              graphGl.nodeQuadSeg.nodeSlot.set(id, slot);
              const rec = makeIncNodeRec(id, slot, n, checkSelNodeCommit && selectedNodes.has(id), (gAny.incNodeSeq = (gAny.incNodeSeq || 0) + 1));
              incNodeMap.set(id, rec);
              incNodeArr.push(rec);
              const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
              const usedAtlas = emitNodeQuad(slot, n, v, qd, quadTexBySlot, qv);
              dirtyQuadSlots.push(slot);
              emitNodeSolid(id, n, v, usedAtlas, ringOffMap);
              if (showLabels && outlineConf && n.label) {
                const p = mapWorldToCss(m, n.x, n.y);
                const entry = makeNodeLabelEntry(n, v, p, m, rs, inv, outlineConf);
                if (entry) textPool.set(graphGl.textSeg, 'n:' + id, entry.tex, entry.x, entry.y, entry.anchor, entry.baseline, entry.scale, 1);
              }
            }

            let needSelEdgeRebuild = selEdgeChanged;
            // Commit deleted edges
            if (deletedEdgeIds.length > 0) {
              for (let i = 0; i < deletedEdgeIds.length; i++) {
                const id = deletedEdgeIds[i];
                const rec = incEdgeMap.get(id);
                if (!rec) continue;
                incDetachEdge(incEdgesByNode, rec.from, rec.to, id);
                edgesPool.remove(graphGl.edgesSeg, id);
                textPool.remove('el:' + id); textPool.remove('ew:' + id);
                textPlatePool.remove(textPlateSeg, 'el:' + id); textPlatePool.remove(textPlateSeg, 'ew:' + id);
                incEdgeMap.delete(id);
                if (!bulk && (selectedEdges.has(id) || (prevSelEdges && prevSelEdges.has(id)))) needSelEdgeRebuild = true;
              }
              let k = 0;
              for (let i = 0; i < incEdgeArr.length; i++) {
                const r = incEdgeArr[i];
                if (incEdgeMap.get(r.id) === r) incEdgeArr[k++] = r;
              }
              incEdgeArr.length = k;
            }
            const hasParallel = typeof edgeOffsetHasParallel !== 'undefined' ? edgeOffsetHasParallel : true;
            const checkSelBulkCommit = bulk && selectedEdges.size > 0;
            // Commit dirty edges
            for (let i = 0; i < dirtyEdges.length; i++) {
              const { id, e, rec, flags } = dirtyEdges[i];
              const lane = hasParallel && typeof edgeSiblingOffset === 'function' ? edgeSiblingOffset(e) : 0;
              const selBulk = checkSelBulkCommit && selectedEdges.has(id);
              stampIncEdgeRec(rec, e, lane, selBulk);
              const nf = typeof e.from === 'string' ? e.from : String(e.from ?? '');
              const nt = typeof e.to === 'string' ? e.to : String(e.to ?? '');
              if (nf !== rec.from || nt !== rec.to) {
                incDetachEdge(incEdgesByNode, rec.from, rec.to, id);
                rec.from = nf; rec.to = nt;
                incAttachEdge(incEdgesByNode, nf, nt, id);
              }
              if (flags & 1) {
                const a = getNode(e.from), b = getNode(e.to);
                let d = (a && b) ? edgePath(a, b, e, localVC, true) : null;
                if (d && d.kind === 'none') d = null;
                rec.d = d;
              }
              if ((flags & 6) || !rec.v) {
                rec.v = edgeRenderStyleC ? edgeRenderStyleC(e, localVC) : edgeRenderStyle(e);
              }
              if (flags & 3) {
                emitEdgeBodyToPool(id, e, rec.d, rec.v, selBulk, m, edgesPool);
                if (!bulk && selectedEdges.has(id)) needSelEdgeRebuild = true;
              }
              if (showLabels && outlineConf && (flags & 5)) {
                syncEdgeLabelsInPool(id, e, rec.d, rec.v, m, rs, inv, outlineConf, textPool, textPlatePool, textPlateSeg);
              }
            }
            // Commit added edges
            for (let i = 0; i < addedEdges.length; i++) {
              const { id, e } = addedEdges[i];
              const lane = hasParallel && typeof edgeSiblingOffset === 'function' ? edgeSiblingOffset(e) : 0;
              const selBulk = checkSelBulkCommit && selectedEdges.has(id);
              const nf = typeof e.from === 'string' ? e.from : String(e.from ?? '');
              const nt = typeof e.to === 'string' ? e.to : String(e.to ?? '');
              const a = getNode(e.from), b = getNode(e.to);
              let d = (a && b) ? edgePath(a, b, e, localVC, true) : null;
              if (d && d.kind === 'none') d = null;
              const v = edgeRenderStyleC ? edgeRenderStyleC(e, localVC) : edgeRenderStyle(e);
              const rec = makeIncEdgeRec(id, nf, nt, e, lane, selBulk, d, v, (gAny.incEdgeSeq = (gAny.incEdgeSeq || 0) + 1));
              incEdgeMap.set(id, rec);
              incEdgeArr.push(rec);
              incAttachEdge(incEdgesByNode, nf, nt, id);
              emitEdgeBodyToPool(id, e, d, v, selBulk, m, edgesPool);
              if (!bulk && selectedEdges.has(id)) needSelEdgeRebuild = true;
              if (showLabels && outlineConf) {
                syncEdgeLabelsInPool(id, e, d, v, m, rs, inv, outlineConf, textPool, textPlatePool, textPlateSeg);
              }
            }

            if (needSelEdgeRebuild) {
              if (!edgeMapForInc && !bulk && selectedEdges.size > 0 && typeof indexFor === 'function' && typeof edgeIndex !== 'undefined') {
                edgeMapForInc = indexFor(edgeIndex, state.edges);
              }
              rebuildEdgeSelSeg(selectedEdges, bulk, incEdgeMap, edgeMapForInc, m, rs, gl);
            }
            if (draftChanged || draftKey) {
              const ob = new GlMeshBuilder(1024, true);
              buildGraphGlOverlay(ob, m, rs, inv);
              glUploadSeg(graphGl.overlaySeg, gl, ob, 'overlay');
            }
            if (showLabels) {
              if ((graphGl.textCache?.generation ?? 0) !== prevTextCacheGen) {
                rebuildAllTextIntoPool(incEdgeMap, false);
              } else {
                if (graphGl.textCache) { try { graphGl.textCache.flush(); } catch {} }
                textPool.flush(graphGl.textSeg, gl);
                textPlatePool.flush(textPlateSeg, gl);
              }
            }
            flushQuadUpdates(grew, dirtyQuadSlots);
            solidPool.flush(graphGl.nodeSolidSeg, gl);
            edgesPool.flush(graphGl.edgesSeg, gl);
            finishRetainedFrame();
            return;
          }
        }
      }

      // --- Full normal-mode rebuild (initial frame, style/origin/LOD/range change, or compaction) ---
      if (deferredFp) {
        // Incremental diff bailed; materialize full dual hashes for subsequent frames.
        const [nh1, nh2] = graphGlHashNodesRange(_nodesForKey, 0, nodeCount, 2166136261, 5381);
        const [eh1, eh2] = graphGlHashEdges(state.edges);
        gAny.lastFpNodeH1 = nh1; gAny.lastFpNodeH2 = nh2;
        gAny.lastFpEdgeH1 = eh1; gAny.lastFpEdgeH2 = eh2;
        gAny.fpHashValid = true;
        sceneKey = `${nh1.toString(36)}-${nh2.toString(36)}-${eh1.toString(36)}-${eh2.toString(36)}:${nodeCount}:${edgeCount}|${fpNodeSettingsKey}|${fpEdgeSettingsKey}`;
        graphGl.lastSceneKey = sceneKey;
        gAny.lastSceneKeyFull = sceneKey;
      }
      const canRerasterOnly = anyNeedsReraster && dataSame && !selChanged && !draftChanged && !prevPointMode && !bulkChanged
        && prevIncValid && !rangeActive && !prevIncRangeActive && atlasGen === prevAtlasGen
        && gAny.incEdgeMap instanceof Map;
      // Settled-zoom text re-raster: rebuild only the label pool at the final
      // pixel scale. Node/edge meshes and shape-atlas sprites keep their
      // retained buckets (zoom never re-rasterized those; only a DPR change
      // does, via shapeNeedsReraster below), so this stays a text-only cost
      // paid once per zoom gesture. Plate mode keeps the older routes: with a
      // changed shape bucket the branch below rebuilds text with the shapes,
      // otherwise the full rebuild does.
      if (settledTextNeedsReraster && canRerasterOnly && !shapeNeedsReraster && !plateMode) {
        rebuildAllTextIntoPool(gAny.incEdgeMap, false);
        finishRetainedFrame();
        return;
      }
      // DPR-only reraster frames reuse retained edges while refreshing raster assets.
      if (canRerasterOnly && psBucket === prevNodePsBucket && !plateMode) {
        rebuildAllTextIntoPool(gAny.incEdgeMap, false);
        finishRetainedFrame();
        return;
      }
      // Handles zoom-in / DPR-increase shape reraster without rebuilding retained edges.
      if (canRerasterOnly && psBucket !== prevNodePsBucket
        && (graphGl.nodeQuadSeg as any)._atlas === atlasObj
        && graphGl.nodeQuadSeg.data && graphGl.lastQuadVisibleBySlot && Array.isArray(graphGl.lastQuadTexBySlot)
        && Array.isArray(gAny.incNodeArr) && gAny.incNodeArr.length === nodeCount
        && gAny.solidRectRingOff instanceof Map) {
        const qd = graphGl.nodeQuadSeg.data;
        const qv = graphGl.lastQuadVisibleBySlot;
        const qt = graphGl.lastQuadTexBySlot;
        const ringOffMap: Map<string, number> = gAny.solidRectRingOff;
        ringOffMap.clear();
        solidPool.beginBulk(graphGl.nodeSolidSeg);
        const beganShapeTextFull = Boolean(showLabels && textNeedsReraster && graphGl.textCache);
        if (beganShapeTextFull) graphGl.textCache!.beginFullFrame();
        const incArr: GlIncNodeRec[] = gAny.incNodeArr;
        for (let i = 0; i < incArr.length; i++) {
          const rec = incArr[i];
          const n = getNode(rec.id);
          if (!n) continue;
          const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
          const usedAtlas = emitNodeQuad(rec.slot, n, v, qd, qt, qv);
          emitNodeSolid(rec.id, n, v, usedAtlas, ringOffMap);
        }
        solidPool.endBulk();
        solidPool.flush(graphGl.nodeSolidSeg, gl);
        gAny.lastNodePsBucket = psBucket;
        if (showLabels) {
          if (textNeedsReraster || (graphGl.textCache?.generation ?? 0) !== prevTextCacheGen) {
            rebuildAllTextIntoPool(gAny.incEdgeMap, false, beganShapeTextFull);
          } else {
            gAny.lastTextZoomBucket = prevTextZoomBucket;
            if (graphGl.textCache) { try { graphGl.textCache.flush(); } catch {} }
          }
        }
        finishRetainedFrame();
        return;
      }

      const incNodeMap = new Map<string, GlIncNodeRec>();
      const incEdgeMap = new Map<string, GlIncEdgeRec>();
      const incNodeArr: GlIncNodeRec[] = [];
      const incEdgeArr: GlIncEdgeRec[] = [];
      const incEdgesByNode = new Map<string, Set<string>>();
      const ringOffMap = new Map<string, number>();
      gAny.incNodeMap = incNodeMap;
      gAny.incEdgeMap = incEdgeMap;
      gAny.incNodeArr = incNodeArr;
      gAny.incEdgeArr = incEdgeArr;
      gAny.incEdgesByNode = incEdgesByNode;
      gAny.solidRectRingOff = ringOffMap;
      gAny.pointNodeSlot = null;
      gAny.deadQuadSlots = 0;

      // 1. Edges
      if (typeof buildEdgeOffsetCache === 'function') buildEdgeOffsetCache();
      const hasParallel = typeof edgeOffsetHasParallel !== 'undefined' ? edgeOffsetHasParallel : true;
      const checkSelBulkFull = bulk && selectedEdges.size > 0;
      edgesPool.beginBulk(graphGl.edgesSeg);
      const edges = state.edges;
      for (let i = 0; i < edgeCount; i++) {
        const e: any = edges[i];
        if (rangeActive && visIds && (!visIds.has(e.from) || !visIds.has(e.to))) continue;
        const id = typeof e.id === 'string' ? e.id : String(e.id);
        const nf = typeof e.from === 'string' ? e.from : String(e.from ?? '');
        const nt = typeof e.to === 'string' ? e.to : String(e.to ?? '');
        const lane = hasParallel && typeof edgeSiblingOffset === 'function' ? edgeSiblingOffset(e) : 0;
        const selBulk = checkSelBulkFull && selectedEdges.has(id);
        const a = getNode(e.from), b = getNode(e.to);
        let d = (a && b) ? edgePath(a, b, e, localVC, true) : null;
        if (d && d.kind === 'none') d = null;
        const v = edgeRenderStyleC ? edgeRenderStyleC(e, localVC) : edgeRenderStyle(e);
        const rec = makeIncEdgeRec(id, nf, nt, e, lane, selBulk, d, v, i + 1);
        incEdgeMap.set(id, rec);
        incEdgeArr.push(rec);
        incAttachEdge(incEdgesByNode, nf, nt, id);
        emitEdgeBodyToPool(id, e, d, v, selBulk, m, edgesPool);
      }
      gAny.incEdgeSeq = edgeCount;
      edgesPool.endBulk();
      edgesPool.flush(graphGl.edgesSeg, gl);
      const edgeMapFull: Map<string, any> | null = (!bulk && selectedEdges.size > 0 && typeof indexFor === 'function' && typeof edgeIndex !== 'undefined')
        ? indexFor(edgeIndex, edges) : null;
      rebuildEdgeSelSeg(selectedEdges, bulk, incEdgeMap, edgeMapFull, m, rs, gl);

      // 2. CPU-side ellipse quads + polygon meshes (and optional node label plates)
      const needQuadFloats = nodeCount * quadFloatsPerNode;
      if (!graphGl.nodeQuadSeg.data || graphGl.nodeQuadSeg.data.length < needQuadFloats) {
        let cap = Math.max(64, graphGl.nodeQuadSeg.data ? ((graphGl.nodeQuadSeg.data.length / quadFloatsPerNode) | 0) : 0);
        while (cap < nodeCount) cap *= 2;
        graphGl.nodeQuadSeg.data = new Float32Array(cap * quadFloatsPerNode);
      }
      const quadData = graphGl.nodeQuadSeg.data;
      const quadCap = (quadData.length / quadFloatsPerNode) | 0;
      const quadTexBySlot: Array<WebGLTexture | null> = new Array(nodeCount).fill(null);
      const quadVisibleBySlot = new Uint8Array(Math.max(quadCap, nodeCount));
      const nodeSlot = new Map<string, number>();
      solidPool.beginBulk(graphGl.nodeSolidSeg);
      const beganTextFull = Boolean(showLabels && graphGl.textCache);
      if (beganTextFull) graphGl.textCache!.beginFullFrame();
      const checkSelNodeFull = !bulk && selectedNodes.size > 0;
      for (let i = 0; i < nodeCount; i++) {
        const n: any = _nodesForKey[i];
        if (rangeActive && visIds && !visIds.has(n.id)) continue;
        const id = typeof n.id === 'string' ? n.id : String(n.id);
        nodeSlot.set(id, i);
        const rec = makeIncNodeRec(id, i, n, checkSelNodeFull && selectedNodes.has(id), i + 1);
        incNodeMap.set(id, rec);
        incNodeArr.push(rec);
        const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
        const usedAtlas = emitNodeQuad(i, n, v, quadData, quadTexBySlot, quadVisibleBySlot);
        emitNodeSolid(id, n, v, usedAtlas, ringOffMap);
      }
      gAny.incNodeSeq = nodeCount;
      solidPool.endBulk();
      solidPool.flush(graphGl.nodeSolidSeg, gl);

      graphGl.nodeQuadSeg.nodeSlot = nodeSlot;
      graphGl.nodeQuadSeg.slots = nodeCount;
      graphGl.nodeQuadSeg.itemCount = nodeCount;
      graphGl.nodeQuadSeg.vertCount = nodeCount * 4;
      graphGl.nodeQuadSeg.key = `nq:${nodeCount}`;
      (graphGl.nodeQuadSeg as any)._atlas = atlasObj;
      graphGl.lastQuadTexBySlot = quadTexBySlot;
      graphGl.lastQuadVisibleBySlot = quadVisibleBySlot;
      graphGl.lastQuadSlotCount = nodeCount;
      gAny.lastNodePsBucket = psBucket;
      // 3. Overlay (drag line / selection draft)
      const ob = new GlMeshBuilder(1024, true);
      buildGraphGlOverlay(ob, m, rs, inv);
      glUploadSeg(graphGl.overlaySeg, gl, ob, 'overlay');

      // 4. Text plates + text glyphs
      rebuildAllTextIntoPool(incEdgeMap, rangeActive, beganTextFull);

      gAny.incAtlasGen = atlasGen;
      gAny.incRangeActive = rangeActive;
      // Disable incremental tracking if duplicate IDs were present in the full build.
      gAny.incValid = !rangeActive && incNodeMap.size === nodeCount && incEdgeMap.size === edgeCount;

      finishRetainedFrame();
    } catch (err) {
      console.warn('WebGL graph render failed', err);
      handleGraphGlRuntimeError(err);
    }
  }

  function scheduleGraphGlRender() {
    if (typeof isWebglBackendActive !== 'function' || !isWebglBackendActive()) return;
    if (typeof renderQueued !== 'undefined' && renderQueued) return;
    if (graphGlRaf) return;
    graphGlRaf = requestAnimationFrame(() => {
      graphGlRaf = 0;
      try { graphGlRender(); } catch (err) { console.warn('graphGlRender failed', err); handleGraphGlRuntimeError(err); }
    });
  }

  function graphGlDrawGizmo(_shapes: GlMeshBuilder, _textQuads: any[], _m: GraphCameraMapping) {
    // Gizmo is kept as SVG overlay (interactive, small) even in WebGL mode.
    // This preserves exact interaction behavior and avoids double-rendering.
  }

  function handleGraphGlRuntimeError(_err: unknown) {
    // Fall back to SVG on runtime errors.
    if (requestedRenderBackend() === 'webgl') {
      setRenderBackendStatus(I18N.t('render_backend_error'), 'warn');
      toast(I18N.t('render_backend_error'));
      applyRenderBackend('svg', { reason: 'runtime-error', silent: true });
      // The graph SVG layers may have been cleared before the GL render failed;
      // repaint all three views so the UI is not left blank.
      if (typeof renderMatrixAndList === 'function') { try { renderMatrixAndList(); } catch {} }
      if (typeof queueRender === 'function') queueRender(true);
    } else {
      disposeGraphGl();
    }
  }

  let effectiveRenderBackend: RenderBackendName = 'svg';

  function isWebglBackendActive(): boolean {
    return effectiveRenderBackend === 'webgl';
  }
  function getEffectiveRenderBackend(): RenderBackendName {
    return effectiveRenderBackend;
  }

  function updateRenderBackendUi() {
    const sel = document.getElementById('renderBackendSelect') as HTMLSelectElement | null;
    if (sel) sel.value = requestedRenderBackend();
    if (effectiveRenderBackend === 'webgl') {
      setRenderBackendStatus(I18N.t('render_backend_active_webgl'), 'ok');
    } else if (requestedRenderBackend() === 'webgl') {
      // status already set by failure path
    } else {
      setRenderBackendStatus(I18N.t('render_backend_active_svg'), 'muted');
    }
  }

  function applyRenderBackend(requested: RenderBackendName, opts: { reason?: string; silent?: boolean } = {}) {
    const want = requested === 'webgl' ? 'webgl' : 'svg';
    if (want === 'webgl') {
      if (!webglSupported()) {
        effectiveRenderBackend = 'svg';
        const msg = I18N.t('render_backend_unavailable');
        setRenderBackendStatus(msg, 'warn');
        if (!opts.silent) toast(msg);
        syncRenderBackendDom();
        return;
      }
      const ok = initGraphGl();
      if (!ok) {
        effectiveRenderBackend = 'svg';
        const msg = I18N.t('render_backend_error');
        setRenderBackendStatus(msg, 'warn');
        if (!opts.silent) toast(msg);
        syncRenderBackendDom();
        return;
      }
      effectiveRenderBackend = 'webgl';
      if (!opts.silent) toast(I18N.t('render_backend_active_webgl'));
      setRenderBackendStatus(I18N.t('render_backend_active_webgl'), 'ok');
      syncRenderBackendDom();
      // draw graph
      try { graphGlRender(); } catch (e) { console.warn(e); handleGraphGlRuntimeError(e); }
      return;
    }
    // SVG
    effectiveRenderBackend = 'svg';
    syncRenderBackendDom();
    const a11y = getGraphA11yLayer();
    if (a11y) a11y.textContent = '';
    if (!opts.silent) {
      // only show toast for explicit user switch, not silent fallbacks
    }
    if (!opts.silent && opts.reason === 'user') toast(I18N.t('render_backend_active_svg'));
    setRenderBackendStatus(I18N.t('render_backend_active_svg'), 'muted');
  }

  function syncRenderBackendDom() {
    const wrap = document.getElementById('canvasWrap');
    if (wrap) {
      wrap.classList.toggle('webgl-active', effectiveRenderBackend === 'webgl');
      wrap.classList.toggle('svg-active', effectiveRenderBackend !== 'webgl');
    }
    const canvas = getGraphGlCanvas();
    if (canvas) {
      if (effectiveRenderBackend !== 'webgl') {
        // hide and clear
        const gl = graphGl.gl;
        if (gl) {
          try { syncGraphGlCanvasSize(); gl.viewport(0,0,canvas.width,canvas.height); gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT); } catch {}
          (graphGl as any).screenDirty = true;
        }
      }
    }
    const a11y = getGraphA11yLayer();
    if (a11y && effectiveRenderBackend !== 'webgl') a11y.textContent = '';
    // Matrix/edge list follow the same backend selection.
    syncMatrixEdgeListBackendDom();
    updateRenderBackendUi();
  }

  function syncMatrixEdgeListBackendDom() {
    const hostM = document.getElementById('matrixHost');
    const hostE = document.getElementById('edgeListHost');
    for (const host of [hostM, hostE]) {
      if (!host) continue;
      host.classList.toggle('canvas-renderer-active', effectiveRenderBackend === 'webgl');
    }
  }

  function onRenderBackendSettingChanged(value: string) {
    const next: RenderBackendName = value === 'webgl' ? 'webgl' : 'svg';
    state.settings.renderBackend = next;
    pushHistory('render backend');
    saveSoon();
    applyRenderBackend(next, { reason: 'user', silent: false });
    queueRender(true, true);
    renderMatrixAndList();
  }

  function initRenderBackendFromSettings() {
    const requested = requestedRenderBackend();
    applyRenderBackend(requested, { reason: 'init', silent: true });
  }

  let graphGlResizeBound = false;
  function setupGraphGlResizeWatcher() {
    if (graphGlResizeBound) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    graphGlResizeBound = true;
    let raf = 0;
    const handler = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (typeof isWebglBackendActive !== 'function' || !isWebglBackendActive()) return;
        if (typeof invalidateViewportRect === 'function') invalidateViewportRect();
        try { syncGraphGlCanvasSize(); graphGlRender(); } catch (err) { console.warn('graph GL resize render failed', err); handleGraphGlRuntimeError(err); }
        if (matrixCanvas.layout && isDataPaneVisible('v-matrix')) scheduleMatrixCanvasRedraw();
        if (edgeListCanvas.layout && isDataPaneVisible('v-edges')) scheduleEdgeListCanvasRedraw();
      });
    };
    window.addEventListener('resize', handler);
    // Observe container size changes too (split panes)
    try {
      if (typeof ResizeObserver !== 'undefined') {
        const wrap = document.getElementById('canvasWrap');
        if (wrap) new ResizeObserver(handler).observe(wrap);
      }
    } catch {}
  }

  // === Matrix canvas renderer =========================================
  type MatrixCellHit =
    | { kind: 'cell'; from: string; to: string; row: number; col: number }
    | { kind: 'label'; id: string; rowHeader: boolean; index: number }
    | { kind: 'move'; id: string; rowHeader: boolean; dir: -1 | 1; index: number }
    | { kind: 'corner' }
    | null;

  type MatrixCanvasState = {
    canvas: HTMLCanvasElement | null;
    ctx: CanvasRenderingContext2D | null;
    overlay: HTMLInputElement | null;
    proxy: HTMLDivElement | null; // focusable a11y proxy
    live: HTMLDivElement | null;
    dpr: number;
    layout: null | {
      nodes: any[]; n: number;
      cellW: number; cellH: number; headerW: number; headerH: number;
      totalW: number; totalH: number;
      // precomputed
      rowLabels: string[]; colLabels: string[]; ids: string[];
      idToIndex?: Map<string, number>;
      values: any[][]; edgeIds: any[][]; selectedNodes: boolean[]; selectedEdges: Set<string>;
      orderPos: Map<string, number>; allSortedLen: number;
    };
    active: { row: number; col: number; mode: 'cell' | 'rowLabel' | 'colLabel' } | null;
    editing: { kind: 'cell' | 'label'; row: number; col: number; id?: string; rowHeader?: boolean } | null;
  };

  const matrixCanvas: MatrixCanvasState = {
    canvas: null, ctx: null, overlay: null, proxy: null, live: null, dpr: 1,
    layout: null, active: null, editing: null,
  };

  function ensureMatrixCanvasHost() {
    const host = document.getElementById('matrixHost');
    if (!host) return null;
    if (host.dataset.canvasRenderer === '1' && matrixCanvas.canvas && matrixCanvas.canvas.isConnected) {
      if (!(host as any).__matrixScrollBound) {
        host.addEventListener('scroll', () => { if (host.dataset.canvasRenderer === '1') scheduleMatrixCanvasRedraw(); }, { passive: true });
        (host as any).__matrixScrollBound = true;
      }
      return host;
    }
    host.innerHTML = '';
    host.dataset.canvasRenderer = '1';
    const wrap = document.createElement('div');
    wrap.className = 'canvas-table-wrap';
    wrap.style.position = 'relative';
    wrap.style.minWidth = '100%';
    wrap.style.minHeight = '100%';

    const canvas = document.createElement('canvas');
    canvas.className = 'matrix-canvas';
    canvas.style.display = 'block';
    canvas.style.position = 'sticky';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'grid');
    canvas.setAttribute('aria-label', I18N.t('adjacency_matrix') || 'Adjacency matrix');

    const overlay = document.createElement('input');
    overlay.className = 'matrix-canvas-editor';
    overlay.type = 'text';
    overlay.style.position = 'absolute';
    overlay.style.display = 'none';
    overlay.style.zIndex = '5';
    overlay.style.boxSizing = 'border-box';
    overlay.style.border = '2px solid #22d3ee';
    overlay.style.background = '#0f172a';
    overlay.style.color = '#e2e8f0';
    overlay.style.padding = '2px 4px';
    overlay.style.font = '12px Inter, sans-serif';

    const live = document.createElement('div');
    live.className = 'visually-hidden';
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');

    wrap.appendChild(canvas);
    wrap.appendChild(overlay);
    wrap.appendChild(live);
    host.appendChild(wrap);

    matrixCanvas.canvas = canvas;
    matrixCanvas.ctx = canvas.getContext('2d');
    matrixCanvas.overlay = overlay;
    matrixCanvas.proxy = null;
    matrixCanvas.live = live;
    matrixCanvas.layout = null;
    matrixCanvas.dpr = graphCanvasDpr();

    bindMatrixCanvasEvents(wrap, canvas, overlay);
    if (!(host as any).__matrixScrollBound) {
      host.addEventListener('scroll', () => { if (host.dataset.canvasRenderer === '1') scheduleMatrixCanvasRedraw(); }, { passive: true });
      (host as any).__matrixScrollBound = true;
    }
    return host;
  }

  function teardownMatrixCanvasHost() {
    const host = document.getElementById('matrixHost');
    if (host && host.dataset.canvasRenderer === '1') {
      host.innerHTML = '';
      delete host.dataset.canvasRenderer;
    }
    matrixCanvas.canvas = null; matrixCanvas.ctx = null; matrixCanvas.overlay = null;
    matrixCanvas.proxy = null; matrixCanvas.live = null; matrixCanvas.layout = null; matrixCanvas.editing = null;
  }

  function matrixCellSize() { return { cellW: 64, cellH: 34, headerW: 140, headerH: 58 }; }

  function isDataPaneVisible(viewClass: 'v-matrix' | 'v-edges'): boolean {
    const main = document.querySelector('.main');
    return !main || main.classList.contains(viewClass);
  }

  function syncMatrixEdgeListCanvasSelection(changedNodes: string[] | null = null, changedEdges: string[] | null = null): void {
    const mHost = document.getElementById('matrixHost');
    if (mHost && mHost.dataset.canvasRenderer === '1' && matrixCanvas.layout) {
      const l = matrixCanvas.layout;
      let dirty = false;
      if (changedNodes === null || changedNodes.length > 64) {
        const ids: string[] = l.ids || [];
        const sel: boolean[] = l.selectedNodes || (l.selectedNodes = new Array(ids.length).fill(false));
        for (let i = 0; i < ids.length; i++) {
          const next = isNodeSelected(ids[i]);
          if (sel[i] !== next) { sel[i] = next; dirty = true; }
        }
      } else if (changedNodes.length > 0) {
        const idToIndex: Map<string, number> | undefined = l.idToIndex;
        const sel: boolean[] = l.selectedNodes || [];
        if (idToIndex) {
          for (let i = 0; i < changedNodes.length; i++) {
            const idx = idToIndex.get(changedNodes[i]);
            if (idx === undefined) continue;
            const next = isNodeSelected(changedNodes[i]);
            if (sel[idx] !== next) { sel[idx] = next; dirty = true; }
          }
        } else {
          dirty = true;
        }
      }
      if (changedEdges === null || changedEdges.length > 0) {
        l.selectedEdges = selectedEdgeIds();
        dirty = true;
      }
      if (dirty && isDataPaneVisible('v-matrix')) scheduleMatrixCanvasRedraw();
    }
    const eHost = document.getElementById('edgeListHost');
    if (eHost && eHost.dataset.canvasRenderer === '1' && edgeListCanvas.layout) {
      // Edge-list rows only highlight selectedEdges, not selectedNodes.
      if ((changedEdges === null || changedEdges.length > 0) && isDataPaneVisible('v-edges')) {
        scheduleEdgeListCanvasRedraw();
      }
    }
  }

  let matrixCanvasScrollRaf = 0;
  function scheduleMatrixCanvasRedraw() {
    if (matrixCanvasScrollRaf) return;
    matrixCanvasScrollRaf = requestAnimationFrame(() => {
      matrixCanvasScrollRaf = 0;
      if (matrixCanvas.canvas && matrixCanvas.ctx && matrixCanvas.layout) {
        drawMatrixCanvasFromLayout();
      }
    });
  }

  function renderMatrixCanvas() {
    const host = document.getElementById('matrixHost');
    if (!host) return;
    // Rebuild message cases as DOM (small)
    const visNodes = matrixNodes();
    const n = visNodes.length, total = state.nodes.length, limit = state.settings.matrixLimit;
    const note = $('#matrixNote');
    const vr = state.settings.visibleRange || {start:-1, end:-1};
    const rangeActive = vr.start >= 0 || vr.end >= 0;

    // Canvas redraw does not destroy the overlay editor.

    if (total === 0) {
      teardownMatrixCanvasHost();
      host.innerHTML = '<div class="tiny muted">' + I18N.t('no_nodes_yet') + '</div>';
      if (note) note.textContent = '';
      return;
    }
    if (n === 0) {
      teardownMatrixCanvasHost();
      host.innerHTML = '<div class="tiny muted">' + I18N.t('no_nodes_range') + '</div>';
      if (note) note.textContent = `0 / ${total}`;
      return;
    }
    if (n > limit) {
      teardownMatrixCanvasHost();
      host.innerHTML = '<div class="tiny muted">' + esc(I18N.t('matrix_hidden_limit', {total, limit, cap: MATRIX_MAX_NODES})) + '</div>';
      if (note) note.textContent = I18N.t('matrix_note_hidden', {n, total});
      return;
    }

    const wrapHost = ensureMatrixCanvasHost();
    if (!wrapHost || !matrixCanvas.canvas || !matrixCanvas.ctx) return;

    const { cellW, cellH, headerW, headerH } = matrixCellSize();
    const {values, edgeIds} = adjacencyMatrixData(visNodes);
    const edgeSel = selectedEdgeIds();
    const allSorted = sortedNodesByOrder();
    const orderPos = new Map(allSorted.map((node:any,i:number)=>[node.id,i]));
    const ids = visNodes.map((nd:any) => nd.id);
    const idToIndex = new Map<string, number>();
    for (let i = 0; i < n; i++) idToIndex.set(ids[i], i);
    const layout = {
      nodes: visNodes,
      n,
      cellW, cellH, headerW, headerH,
      totalW: headerW + n * cellW,
      totalH: headerH + n * cellH,
      rowLabels: visNodes.map((nd:any) => nd.label || nd.id),
      colLabels: visNodes.map((nd:any) => nd.label || nd.id),
      ids,
      idToIndex,
      values,
      edgeIds,
      selectedNodes: visNodes.map((nd:any) => isNodeSelected(nd.id)),
      selectedEdges: edgeSel,
      orderPos,
      allSortedLen: allSorted.length,
    };
    matrixCanvas.layout = layout;
    matrixCanvas.dpr = graphCanvasDpr();

    // Size the wrap to the full content extent so the host scrolls naturally.
    const wrap = matrixCanvas.canvas.parentElement as HTMLElement | null;
    if (wrap) {
      wrap.style.width = layout.totalW + 'px';
      wrap.style.height = layout.totalH + 'px';
    }

    drawMatrixCanvasFromLayout();

    if (note) {
      note.textContent = rangeActive
        ? I18N.t('matrix_note_range', {n, start: vr.start >= 0 ? vr.start : 0, end: vr.end >= 0 ? vr.end : I18N.t('matrix_note_end'), total})
        : n === total ? `${n}×${n}` : I18N.t('matrix_note_view', {n, total});
    }
  }

  function drawMatrixCanvasFromLayout() {
    const host = document.getElementById('matrixHost');
    const canvas = matrixCanvas.canvas;
    const ctx = matrixCanvas.ctx;
    const l = matrixCanvas.layout;
    if (!host || !canvas || !ctx || !l) return;
    if (!isDataPaneVisible('v-matrix')) return;

    const dpr = graphCanvasDpr();
    matrixCanvas.dpr = dpr;
    const { n, cellW, cellH, headerW, headerH, totalW, totalH, values, edgeIds } = l;
    const edgeSel = l.selectedEdges;

    // Viewport-sized canvas (sticky) — avoids huge canvases that are slow/blank.
    const viewW = Math.max(1, Math.min(totalW, Math.floor(host.clientWidth || Math.min(totalW, 1200))));
    const viewH = Math.max(1, Math.min(totalH, Math.floor(host.clientHeight || Math.min(totalH, 600))));
    const pxW = Math.max(1, Math.round(viewW * dpr));
    const pxH = Math.max(1, Math.round(viewH * dpr));
    if (canvas.width !== pxW || canvas.height !== pxH) { canvas.width = pxW; canvas.height = pxH; }
    canvas.style.width = viewW + 'px';
    canvas.style.height = viewH + 'px';

    const scrollLeft = host.scrollLeft || 0;
    const scrollTop = host.scrollTop || 0;

    // Visible cell range (in content coords, excluding sticky headers).
    const colStart = Math.max(0, Math.floor((scrollLeft) / cellW));
    const colEnd = Math.min(n, Math.ceil((scrollLeft + Math.max(0, viewW - headerW)) / cellW));
    const rowStart = Math.max(0, Math.floor((scrollTop) / cellH));
    const rowEnd = Math.min(n, Math.ceil((scrollTop + Math.max(0, viewH - headerH)) / cellH));

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewW, viewH);
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, viewW, viewH);

    // --- Cells (scrolling) -------------------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.rect(headerW, headerH, Math.max(0, viewW - headerW), Math.max(0, viewH - headerH));
    ctx.clip();
    ctx.translate(-scrollLeft, -scrollTop);


    // Cell grid lines
    ctx.strokeStyle = 'rgba(51,65,85,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let c = colStart; c <= colEnd; c++) {
      const x = headerW + c * cellW + 0.5;
      ctx.moveTo(x, headerH + rowStart * cellH);
      ctx.lineTo(x, headerH + rowEnd * cellH);
    }
    for (let r = rowStart; r <= rowEnd; r++) {
      const y = headerH + r * cellH + 0.5;
      ctx.moveTo(headerW + colStart * cellW, y);
      ctx.lineTo(headerW + colEnd * cellW, y);
    }
    ctx.stroke();

    // Cell contents
    ctx.font = '12px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let r = rowStart; r < rowEnd; r++) {
      const rowVals = values[r] || [];
      const rowIds = edgeIds[r] || [];
      for (let c = colStart; c < colEnd; c++) {
        const cell = rowVals[c] || [];
        const ids = rowIds[c] || [];
        const selected = ids.length > 0 && ids.some((eid:string) => edgeSel.has(eid));
        const x = headerW + c * cellW;
        const y = headerH + r * cellH;
        if (selected) {
          ctx.fillStyle = 'rgba(34,211,238,0.18)';
          ctx.fillRect(x + 1, y + 1, cellW - 2, cellH - 2);
        }
        if (cell.length > 0) {
          ctx.fillStyle = selected ? '#67e8f9' : '#e2e8f0';
          const text = String(cell.join(';'));
          ctx.fillText(text.length > 9 ? text.slice(0, 8) + '…' : text, x + cellW / 2, y + cellH / 2);
        } else {
          ctx.fillStyle = '#94a3b8';
          ctx.fillText('0', x + cellW / 2, y + cellH / 2);
        }
      }
    }

    // Active cell highlight (content coords)
    if (matrixCanvas.active && matrixCanvas.active.mode === 'cell') {
      const a = matrixCanvas.active;
      if (a.row >= rowStart && a.row < rowEnd && a.col >= colStart && a.col < colEnd) {
        const x = headerW + a.col * cellW;
        const y = headerH + a.row * cellH;
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, cellW - 2, cellH - 2);
      }
    }
    ctx.restore();

    // --- Column headers (sticky top) ---------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.rect(headerW, 0, Math.max(0, viewW - headerW), headerH);
    ctx.clip();
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(headerW, 0, Math.max(0, viewW - headerW), headerH);
    for (let c = colStart; c < colEnd; c++) {
      const x = headerW + c * cellW - scrollLeft;
      const id = l.ids[c];
      const label = String(l.colLabels[c] ?? id);
      if (l.selectedNodes[c]) {
        ctx.fillStyle = 'rgba(34,211,238,0.12)';
        ctx.fillRect(x, 0, cellW, headerH);
        ctx.fillStyle = '#111827';
      }
      ctx.strokeStyle = 'rgba(51,65,85,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, 0.5, cellW - 1, headerH - 1);
      const pos = l.orderPos.get(id) ?? c;
      const orderLabel = String((l.nodes[c] as any).order ?? 0);
      drawMatrixHeader(ctx, label, x, 0, cellW, headerH, false, pos, l.allSortedLen, orderLabel);
    }
    // Active col header highlight
    if (matrixCanvas.active && matrixCanvas.active.mode === 'colLabel') {
      const c = matrixCanvas.active.col;
      if (c >= colStart && c < colEnd) {
        const x = headerW + c * cellW - scrollLeft;
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, 1, cellW - 2, headerH - 2);
      }
    }
    ctx.restore();

    // --- Row headers (sticky left) -----------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, headerH, headerW, Math.max(0, viewH - headerH));
    ctx.clip();
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, headerH, headerW, Math.max(0, viewH - headerH));
    for (let r = rowStart; r < rowEnd; r++) {
      const y = headerH + r * cellH - scrollTop;
      const id = l.ids[r];
      const label = String(l.rowLabels[r] ?? id);
      ctx.fillStyle = l.selectedNodes[r] ? 'rgba(34,211,238,0.12)' : '#0f172a';
      ctx.fillRect(0, y, headerW, cellH);
      ctx.strokeStyle = 'rgba(51,65,85,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, y + 0.5, headerW - 1, cellH - 1);
      const pos = l.orderPos.get(id) ?? r;
      const orderLabel = String((l.nodes[r] as any).order ?? 0);
      drawMatrixHeader(ctx, label, 0, y, headerW, cellH, true, pos, l.allSortedLen, orderLabel);
    }
    // Active row header highlight
    if (matrixCanvas.active && matrixCanvas.active.mode === 'rowLabel') {
      const r = matrixCanvas.active.row;
      if (r >= rowStart && r < rowEnd) {
        const y = headerH + r * cellH - scrollTop;
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, y + 1, headerW - 2, cellH - 2);
      }
    }
    ctx.restore();

    // --- Corner (sticky top-left) ------------------------------------------
    ctx.save();
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, headerW, headerH);
    ctx.strokeStyle = 'rgba(51,65,85,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, headerW - 1, headerH - 1);
    ctx.restore();

    ctx.restore();

    // Keep header-label editor pinned to sticky axes while scrolling.
    if (matrixCanvas.editing && matrixCanvas.editing.kind === 'label' && matrixCanvas.overlay && matrixCanvas.overlay.style.display !== 'none') {
      const ed = matrixCanvas.overlay;
      const e = matrixCanvas.editing;
      if (e.rowHeader && (e.row as number) >= 0) {
        ed.style.left = scrollLeft + 'px';
        ed.style.top = (headerH + (e.row as number) * cellH) + 'px';
      } else if (!e.rowHeader && (e.col as number) >= 0) {
        ed.style.left = (headerW + (e.col as number) * cellW) + 'px';
        ed.style.top = scrollTop + 'px';
      }
    }
  }

  function drawMatrixHeader(ctx: CanvasRenderingContext2D, label: string, x: number, y: number, w: number, h: number, rowHeader: boolean, globalPos: number, globalTotal: number, orderLabel: string) {
    ctx.save();
    ctx.fillStyle = '#dbe4f0';
    ctx.font = '12px Inter, sans-serif';
    ctx.textBaseline = 'middle';

    if (rowHeader) {
      const btnY = y + Math.floor((h - 16) / 2);
      const upX = x + w - 42;
      const downX = x + w - 22;
      const maxW = Math.max(20, upX - (x + 8) - 4);
      let t = String(label);
      ctx.textAlign = 'left';
      while (t.length > 1 && ctx.measureText(t).width > maxW) t = t.slice(0, -1);
      if (t !== label && t.length > 1) t = t.slice(0,-1) + '…';
      ctx.fillText(t, x + 8, y + h/2);
      drawMiniButton(ctx, upX, btnY, 18, 16, '▲', globalPos === 0);
      drawMiniButton(ctx, downX, btnY, 18, 16, '▼', globalPos === globalTotal - 1);
    } else {
      const textY = y + 16;
      const maxW = w - 10;
      let t = String(label);
      ctx.textAlign = 'center';
      while (t.length > 1 && ctx.measureText(t).width > maxW) t = t.slice(0, -1);
      if (t !== label && t.length > 1) t = t.slice(0,-1) + '…';
      ctx.fillText(t, x + w/2, textY);
      const btnY = y + h - 18;
      const leftX = x + 3;
      const rightX = x + w - 21;
      drawMiniButton(ctx, leftX, btnY, 18, 16, '◀', globalPos === 0);
      drawMiniButton(ctx, rightX, btnY, 18, 16, '▶', globalPos === globalTotal - 1);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(orderLabel, x + w/2, btnY + 8);
    }
    ctx.restore();
  }

  function drawMiniButton(ctx: CanvasRenderingContext2D, x:number, y:number, w:number, h:number, label:string, disabled:boolean) {
    ctx.save();
    ctx.fillStyle = disabled ? '#1e293b' : '#334155';
    ctx.strokeStyle = disabled ? '#334155' : '#475569';
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.fillStyle = disabled ? '#64748b' : '#e2e8f0';
    ctx.font = '9px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + w/2, y + h/2 + 0.5);
    ctx.restore();
  }


  function matrixHitTest(localX: number, localY: number): MatrixCellHit {
    const l = matrixCanvas.layout;
    if (!l) return null;
    const { headerW, headerH, cellW, cellH, n } = l;
    const host = document.getElementById('matrixHost');
    const scrollLeft = host ? (host.scrollLeft || 0) : 0;
    const scrollTop = host ? (host.scrollTop || 0) : 0;
    const canvas = matrixCanvas.canvas;
    const viewW = canvas ? (parseFloat(canvas.style.width) || l.totalW) : l.totalW;
    const viewH = canvas ? (parseFloat(canvas.style.height) || l.totalH) : l.totalH;
    if (localX < 0 || localY < 0 || localX > viewW || localY > viewH) return null;
    if (localX < headerW && localY < headerH) return { kind: 'corner' };

    // Column header (sticky top)
    if (localY < headerH && localX >= headerW) {
      const col = Math.floor((localX - headerW + scrollLeft) / cellW);
      if (col < 0 || col >= n) return null;
      const id = l.ids[col];
      // move buttons (must match drawMatrixHeader)
      const cx = headerW + col * cellW - scrollLeft;
      const btnY = headerH - 18;
      if (localY >= btnY && localY <= btnY + 16) {
        const leftBtnX = cx + 3;
        const rightBtnX = cx + cellW - 21;
        if (localX >= leftBtnX && localX <= leftBtnX + 18) return { kind: 'move', id, rowHeader: false, dir: -1, index: col };
        if (localX >= rightBtnX && localX <= rightBtnX + 18) return { kind: 'move', id, rowHeader: false, dir: 1, index: col };
      }
      return { kind: 'label', id, rowHeader: false, index: col };
    }

    // Row header (sticky left)
    if (localX < headerW && localY >= headerH) {
      const row = Math.floor((localY - headerH + scrollTop) / cellH);
      if (row < 0 || row >= n) return null;
      const id = l.ids[row];
      const ry = headerH + row * cellH - scrollTop;
      const btnY = ry + Math.floor((cellH - 16) / 2);
      if (localY >= btnY && localY <= btnY + 16) {
        const upX = headerW - 42;
        const downX = headerW - 22;
        if (localX >= upX && localX <= upX + 18) return { kind: 'move', id, rowHeader: true, dir: -1, index: row };
        if (localX >= downX && localX <= downX + 18) return { kind: 'move', id, rowHeader: true, dir: 1, index: row };
      }
      return { kind: 'label', id, rowHeader: true, index: row };
    }

    // Cell (scrolling content)
    if (localX >= headerW && localY >= headerH) {
      const col = Math.floor((localX - headerW + scrollLeft) / cellW);
      const row = Math.floor((localY - headerH + scrollTop) / cellH);
      if (row < 0 || row >= n || col < 0 || col >= n) return null;
      return { kind: 'cell', row, col, from: l.ids[row], to: l.ids[col] };
    }
    return null;
  }

  function matrixLocalPoint(ev: PointerEvent | MouseEvent, canvas: HTMLCanvasElement) {
    const rect = canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  function hideMatrixCanvasEditor(commit = false) {
    const ed = matrixCanvas.overlay;
    if (!ed) return;
    if (ed.style.display === 'none') { matrixCanvas.editing = null; return; }
    if (commit) commitMatrixCanvasEditor();
    ed.style.display = 'none';
    ed.value = '';
    matrixCanvas.editing = null;
  }

  // The canvas renderers replace a real <table>, so screen readers get no
  // reading position from the DOM. Announce the active cell/label through the
  // renderer's own polite live region instead, so keyboard navigation is usable
  // without sight. (Nothing is announced while an overlay editor is open: the
  // focused <input> already speaks for itself.)
  function announceMatrixCell(): void {
    const live = matrixCanvas.live;
    const l = matrixCanvas.layout;
    const a = matrixCanvas.active;
    if (!live || !l || !a) return;
    const rowName = (i: number) => String(l.rowLabels[i] ?? l.ids[i] ?? '');
    const colName = (i: number) => String(l.colLabels[i] ?? l.ids[i] ?? '');
    let text = '';
    if (a.mode === 'cell' && a.row >= 0 && a.col >= 0) {
      const value = currentMatrixCellText(l.ids[a.row], l.ids[a.col]);
      text = `${rowName(a.row)} → ${colName(a.col)}${value !== '' ? ': ' + value : ''}`;
    } else if (a.mode === 'rowLabel' && a.row >= 0) {
      text = `${rowName(a.row)}`;
    } else if (a.mode === 'colLabel' && a.col >= 0) {
      text = `${colName(a.col)}`;
    }
    if (text && live.textContent !== text) live.textContent = text;
  }

  function showMatrixCellEditor(row: number, col: number) {
    const l = matrixCanvas.layout; const ed = matrixCanvas.overlay; const canvas = matrixCanvas.canvas;
    if (!l || !ed || !canvas) return;
    const from = l.ids[row], to = l.ids[col];
    const value = currentMatrixCellText(from, to);
    const x = l.headerW + col * l.cellW;
    const y = l.headerH + row * l.cellH;
    ed.style.left = x + 'px';
    ed.style.top = y + 'px';
    ed.style.width = l.cellW + 'px';
    ed.style.height = l.cellH + 'px';
    ed.value = value;
    ed.style.display = 'block';
    matrixCanvas.editing = { kind: 'cell', row, col };
    matrixCanvas.active = { row, col, mode: 'cell' };
    ed.focus({ preventScroll: true } as any);
    try { ed.select(); } catch {}
  }

  function showMatrixLabelEditor(index: number, rowHeader: boolean) {
    const l = matrixCanvas.layout; const ed = matrixCanvas.overlay; const canvas = matrixCanvas.canvas;
    if (!l || !ed || !canvas) return;
    const id = l.ids[index];
    const node = nodeById(id);
    const value = node ? (node.label || node.id) : id;
    const host = document.getElementById('matrixHost');
    const scrollLeft = host ? (host.scrollLeft || 0) : 0;
    const scrollTop = host ? (host.scrollTop || 0) : 0;
    let x = 0, y = 0, w = 0, h = 0;
    if (rowHeader) {
      // Row header is sticky-left: keep editor at viewport left.
      x = scrollLeft;
      y = l.headerH + index * l.cellH;
      w = l.headerW;
      h = l.cellH;
    } else {
      // Column header is sticky-top: keep editor at viewport top.
      x = l.headerW + index * l.cellW;
      y = scrollTop;
      w = l.cellW;
      h = l.headerH - 20;
    }
    ed.style.left = x + 'px';
    ed.style.top = y + 'px';
    ed.style.width = w + 'px';
    ed.style.height = Math.max(24, h) + 'px';
    ed.value = value;
    ed.style.display = 'block';
    matrixCanvas.editing = { kind: 'label', row: rowHeader ? index : -1, col: rowHeader ? -1 : index, id, rowHeader };
    matrixCanvas.active = rowHeader ? { row: index, col: -1, mode: 'rowLabel' } : { row: -1, col: index, mode: 'colLabel' };
    ed.focus({ preventScroll: true } as any);
    try { ed.select(); } catch {}
  }

  function commitMatrixCanvasEditor() {
    const l = matrixCanvas.layout; const ed = matrixCanvas.overlay; const e = matrixCanvas.editing;
    if (!l || !ed || !e) return;
    if (e.kind === 'cell') {
      const from = l.ids[e.row]; const to = l.ids[e.col];
      if (from && to) setMatrixCell(from, to, ed.value, true);
    } else if (e.kind === 'label' && e.id) {
      setNodeLabelFromMatrix(e.id, ed.value);
    }
  }

  function captureMatrixCanvasEdit() {
    // Commit active edit before rerender if it's a live DOM input.
    const ed = matrixCanvas.overlay;
    if (ed && ed.style.display !== 'none' && matrixCanvas.editing) {
      // Store into session-like state so we can restore
      (matrixCanvas as any)._pendingRestore = {
        editing: { ...matrixCanvas.editing },
        value: ed.value,
        selectionStart: (ed as any).selectionStart ?? ed.value.length,
        selectionEnd: (ed as any).selectionEnd ?? ed.value.length,
      };
      // Do not commit here automatically; we commit on blur/enter.
      // But rerender will hide it, so we need to keep focus state.
    } else {
      (matrixCanvas as any)._pendingRestore = null;
    }
  }

  function restoreMatrixCanvasEdit() {
    const pending = (matrixCanvas as any)._pendingRestore;
    (matrixCanvas as any)._pendingRestore = null;
    if (!pending || !matrixCanvas.layout) return;
    const e = pending.editing;
    // Only restore if target still exists
    if (e.kind === 'cell') {
      if (e.row >= 0 && e.row < matrixCanvas.layout.n && e.col >= 0 && e.col < matrixCanvas.layout.n) {
        showMatrixCellEditor(e.row, e.col);
        if (matrixCanvas.overlay) {
          matrixCanvas.overlay.value = pending.value;
          try { matrixCanvas.overlay.setSelectionRange(pending.selectionStart, pending.selectionEnd); } catch {}
        }
      }
    } else if (e.kind === 'label' && e.id) {
      const idx = matrixCanvas.layout.ids.indexOf(e.id);
      if (idx >= 0) {
        showMatrixLabelEditor(idx, Boolean(e.rowHeader));
        if (matrixCanvas.overlay) {
          matrixCanvas.overlay.value = pending.value;
          try { matrixCanvas.overlay.setSelectionRange(pending.selectionStart, pending.selectionEnd); } catch {}
        }
      }
    }
  }

  function bindMatrixCanvasEvents(_wrap: HTMLElement, canvas: HTMLCanvasElement, overlay: HTMLInputElement) {

    canvas.addEventListener('pointerdown', (ev: PointerEvent) => {
      const pt = matrixLocalPoint(ev, canvas);
      const hit = matrixHitTest(pt.x, pt.y);
      if (!hit) return;
      if (hit.kind === 'move') {
        ev.preventDefault();
        hideMatrixCanvasEditor(true);
        if (typeof moveNode === 'function') moveNode(hit.id, hit.dir);
        return;
      }
      if (hit.kind === 'corner') return;
      if (hit.kind === 'cell') {
        ev.preventDefault();
        const same = matrixCanvas.active && matrixCanvas.active.mode === 'cell' && matrixCanvas.active.row === hit.row && matrixCanvas.active.col === hit.col;
        // commit previous edit if different
        if (!same) hideMatrixCanvasEditor(true);
        selectMatrixCell(hit.from, hit.to, ev.shiftKey);
        matrixCanvas.active = { row: hit.row, col: hit.col, mode: 'cell' };
        if (same && matrixCanvas.editing && matrixCanvas.editing.kind === 'cell') {
          // already editing
        } else if (same) {
          // second click on same selected cell opens editor
          showMatrixCellEditor(hit.row, hit.col);
        } else {
          // first click selects only
          hideMatrixCanvasEditor(false);
        }
        renderMatrixCanvas();
        return;
      }
      if (hit.kind === 'label') {
        ev.preventDefault();
        const same = matrixCanvas.active && ((hit.rowHeader && matrixCanvas.active.mode === 'rowLabel' && matrixCanvas.active.row === hit.index) || (!hit.rowHeader && matrixCanvas.active.mode === 'colLabel' && matrixCanvas.active.col === hit.index));
        if (!same) hideMatrixCanvasEditor(true);
        selectMatrixNode(hit.id, ev.shiftKey);
        matrixCanvas.active = hit.rowHeader ? { row: hit.index, col: -1, mode: 'rowLabel' } : { row: -1, col: hit.index, mode: 'colLabel' };
        if (same) {
          showMatrixLabelEditor(hit.index, hit.rowHeader);
        } else {
          hideMatrixCanvasEditor(false);
        }
        renderMatrixCanvas();
        return;
      }
    });

    canvas.addEventListener('dblclick', (ev: MouseEvent) => {
      const pt = matrixLocalPoint(ev, canvas);
      const hit = matrixHitTest(pt.x, pt.y);
      if (!hit) return;
      if (hit.kind === 'cell') {
        ev.preventDefault();
        hideMatrixCanvasEditor(true);
        matrixCanvas.active = { row: hit.row, col: hit.col, mode: 'cell' };
        showMatrixCellEditor(hit.row, hit.col);
        renderMatrixCanvas();
      } else if (hit.kind === 'label') {
        ev.preventDefault();
        hideMatrixCanvasEditor(true);
        matrixCanvas.active = hit.rowHeader ? { row: hit.index, col: -1, mode: 'rowLabel' } : { row: -1, col: hit.index, mode: 'colLabel' };
        showMatrixLabelEditor(hit.index, hit.rowHeader);
        renderMatrixCanvas();
      }
    });

    canvas.addEventListener('keydown', (ev: KeyboardEvent) => {
      const l = matrixCanvas.layout;
      if (!l) return;
      if (!matrixCanvas.active) {
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown' || ev.key === 'Enter') {
          matrixCanvas.active = { row: 0, col: 0, mode: 'cell' };
          renderMatrixCanvas();
          ev.preventDefault();
        }
        return;
      }
      const a = matrixCanvas.active;
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (a.mode === 'cell' && a.row >= 0 && a.col >= 0) showMatrixCellEditor(a.row, a.col);
        else if (a.mode === 'rowLabel' && a.row >= 0) showMatrixLabelEditor(a.row, true);
        else if (a.mode === 'colLabel' && a.col >= 0) showMatrixLabelEditor(a.col, false);
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        hideMatrixCanvasEditor(false);
        canvas.focus();
        return;
      }
      let dr = 0, dc = 0;
      if (ev.key === 'ArrowUp') dr = -1;
      else if (ev.key === 'ArrowDown') dr = 1;
      else if (ev.key === 'ArrowLeft') dc = -1;
      else if (ev.key === 'ArrowRight') dc = 1;
      else return;
      ev.preventDefault();
      hideMatrixCanvasEditor(true);
      if (a.mode === 'cell') {
        const nr = clamp(a.row + dr, 0, l.n - 1);
        const nc = clamp(a.col + dc, 0, l.n - 1);
        matrixCanvas.active = { row: nr, col: nc, mode: 'cell' };
        selectMatrixCell(l.ids[nr], l.ids[nc], ev.shiftKey);
      } else if (a.mode === 'rowLabel') {
        const nr = clamp(a.row + dr, 0, l.n - 1);
        matrixCanvas.active = { row: nr, col: -1, mode: 'rowLabel' };
        selectMatrixNode(l.ids[nr], ev.shiftKey);
      } else if (a.mode === 'colLabel') {
        const nc = clamp(a.col + dc, 0, l.n - 1);
        matrixCanvas.active = { row: -1, col: nc, mode: 'colLabel' };
        selectMatrixNode(l.ids[nc], ev.shiftKey);
      }
      renderMatrixCanvas();
      announceMatrixCell();
      // keep active cell visible
      scrollMatrixActiveIntoView();
    });

    overlay.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        hideMatrixCanvasEditor(true);
        canvas.focus({ preventScroll: true } as any);
        renderMatrixCanvas();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        hideMatrixCanvasEditor(false);
        canvas.focus({ preventScroll: true } as any);
        renderMatrixCanvas();
      } else if (ev.key === 'Tab') {
        // Commit and move to next cell
        ev.preventDefault();
        const l = matrixCanvas.layout; const a = matrixCanvas.active;
        hideMatrixCanvasEditor(true);
        if (l && a && a.mode === 'cell') {
          let nc = a.col + (ev.shiftKey ? -1 : 1);
          let nr = a.row;
          if (nc >= l.n) { nc = 0; nr = Math.min(l.n - 1, nr + 1); }
          if (nc < 0) { nc = l.n - 1; nr = Math.max(0, nr - 1); }
          matrixCanvas.active = { row: nr, col: nc, mode: 'cell' };
          selectMatrixCell(l.ids[nr], l.ids[nc], false);
          renderMatrixCanvas();
          showMatrixCellEditor(nr, nc);
        } else {
          canvas.focus({ preventScroll: true } as any);
        }
      }
    });
    overlay.addEventListener('blur', () => {
      // Commit on blur only when focus moved to a real outside target.
      // (Skip when focus moved to the canvas, or fell to body during internal re-render/focus churn.)
      if (overlay.style.display !== 'none') {
        setTimeout(() => {
          if (overlay.style.display === 'none') return;
          const ae = document.activeElement as any;
          if (ae === overlay || ae === canvas) return;
          if (!ae || ae === document.body || ae === document.documentElement) return;
          hideMatrixCanvasEditor(true);
          renderMatrixCanvas();
        }, 0);
      }
    });
  }

  function scrollMatrixActiveIntoView() {
    const host = document.getElementById('matrixHost');
    const l = matrixCanvas.layout; const a = matrixCanvas.active;
    if (!host || !l || !a) return;
    let x=0,y=0,w=0,h=0;
    if (a.mode === 'cell') { x = l.headerW + a.col*l.cellW; y = l.headerH + a.row*l.cellH; w = l.cellW; h = l.cellH; }
    else if (a.mode === 'rowLabel') { x = 0; y = l.headerH + a.row*l.cellH; w = l.headerW; h = l.cellH; }
    else if (a.mode === 'colLabel') { x = l.headerW + a.col*l.cellW; y = 0; w = l.cellW; h = l.headerH; }
    const left = host.scrollLeft, top = host.scrollTop, vw = host.clientWidth, vh = host.clientHeight;
    if (x < left + l.headerW) host.scrollLeft = Math.max(0, x - l.headerW);
    if (x + w > left + vw) host.scrollLeft = x + w - vw;
    if (y < top + l.headerH) host.scrollTop = Math.max(0, y - l.headerH);
    if (y + h > top + vh) host.scrollTop = y + h - vh;
  }

  // === Edge list canvas renderer ======================================
  type EdgeListCanvasState = {
    canvas: HTMLCanvasElement | null;
    ctx: CanvasRenderingContext2D | null;
    overlay: HTMLElement | null; // input or select
    live: HTMLDivElement | null;
    layout: null | {
      rows: any[]; // edges
      rowH: number; headerH: number; totalW: number; totalH: number;
      cols: Array<{key:string; label:string; w:number; x:number}>;
      note: string;
      moreCount: number;
    };
    activeRow: number;
    activeCol: number;
    editing: { row: number; col: number } | null;
  };

  const edgeListCanvas: EdgeListCanvasState = {
    canvas: null, ctx: null, overlay: null, live: null,
    layout: null, activeRow: -1, activeCol: -1, editing: null,
  };

  function edgeListColumns(): Array<{key:string; label:string; w:number}> {
    return [
      { key: 'move',   label: '', w: 56 },
      { key: 'num',    label: '#', w: 40 },
      { key: 'id',     label: I18N.t('col_id') || 'ID', w: 84 },
      { key: 'from',   label: I18N.t('col_from') || 'From', w: 120 },
      { key: 'to',     label: I18N.t('col_to') || 'To', w: 120 },
      { key: 'weight', label: I18N.t('weight') || 'Weight', w: 84 },
      { key: 'label',  label: I18N.t('label') || 'Label', w: 120 },
      { key: 'type',   label: I18N.t('type') || 'Type', w: 100 },
      { key: 'dir',    label: I18N.t('col_dir') || 'Dir', w: 72 },
      { key: 'color',  label: I18N.t('color') || 'Color', w: 72 },
      { key: 'stroke', label: I18N.t('col_stroke') || 'Stroke', w: 110 },
    ];
  }

  function ensureEdgeListCanvasHost() {
    const host = document.getElementById('edgeListHost');
    if (!host) return null;
    if (host.dataset.canvasRenderer === '1' && edgeListCanvas.canvas && edgeListCanvas.canvas.isConnected) {
      if (!(host as any).__edgeListScrollBound) {
        host.addEventListener('scroll', () => { if (host.dataset.canvasRenderer === '1') scheduleEdgeListCanvasRedraw(); }, { passive: true });
        (host as any).__edgeListScrollBound = true;
      }
      return host;
    }
    host.innerHTML = '';
    host.dataset.canvasRenderer = '1';
    const wrap = document.createElement('div');
    wrap.className = 'canvas-table-wrap';
    wrap.style.position = 'relative';
    wrap.style.minWidth = '100%';
    wrap.style.minHeight = '100%';

    const canvas = document.createElement('canvas');
    canvas.className = 'edge-list-canvas';
    canvas.style.display = 'block';
    canvas.style.position = 'sticky';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'grid');
    canvas.setAttribute('aria-label', I18N.t('edge_list') || 'Edge list');

    const overlay = document.createElement('input');
    overlay.className = 'edge-list-canvas-editor';
    overlay.style.position = 'absolute';
    overlay.style.display = 'none';
    overlay.style.zIndex = '5';
    overlay.style.boxSizing = 'border-box';
    overlay.style.border = '2px solid #22d3ee';
    overlay.style.background = '#0f172a';
    overlay.style.color = '#e2e8f0';
    overlay.style.padding = '2px 4px';
    overlay.style.font = '12px Inter, sans-serif';

    const live = document.createElement('div');
    live.className = 'visually-hidden';
    live.setAttribute('aria-live', 'polite');

    wrap.appendChild(canvas);
    wrap.appendChild(overlay);
    wrap.appendChild(live);
    host.appendChild(wrap);
    edgeListCanvas.canvas = canvas;
    edgeListCanvas.ctx = canvas.getContext('2d');
    edgeListCanvas.overlay = overlay;
    edgeListCanvas.live = live;
    edgeListCanvas.layout = null;
    bindEdgeListCanvasEvents(canvas, overlay);
    if (!(host as any).__edgeListScrollBound) {
      host.addEventListener('scroll', () => {
        if (host.dataset.canvasRenderer === '1') scheduleEdgeListCanvasRedraw();
      }, { passive: true });
      (host as any).__edgeListScrollBound = true;
    }
    return host;
  }

  function teardownEdgeListCanvasHost() {
    const host = document.getElementById('edgeListHost');
    if (host && host.dataset.canvasRenderer === '1') {
      host.innerHTML = '';
      delete host.dataset.canvasRenderer;
    }
    edgeListCanvas.canvas = null; edgeListCanvas.ctx = null; edgeListCanvas.overlay = null; edgeListCanvas.live = null; edgeListCanvas.layout = null; edgeListCanvas.editing = null;
  }

  let edgeListCanvasScrollRaf = 0;
  function scheduleEdgeListCanvasRedraw() {
    if (edgeListCanvasScrollRaf) return;
    edgeListCanvasScrollRaf = requestAnimationFrame(() => {
      edgeListCanvasScrollRaf = 0;
      if (edgeListCanvas.canvas && edgeListCanvas.ctx && edgeListCanvas.layout) {
        drawEdgeListCanvasFromLayout();
      }
    });
  }

  function renderEdgeListCanvas() {
    const host = document.getElementById('edgeListHost');
    if (!host) return;
    const noteEl = $('#edgeListNote');
    if (!state.edges.length) {
      teardownEdgeListCanvasHost();
      host.innerHTML = '<div class="tiny muted">' + I18N.t('no_edges_yet') + '</div>';
      if (noteEl) noteEl.textContent = '';
      return;
    }
    const vr = state.settings.visibleRange || {start:-1, end:-1};
    const rangeActive = vr.start >= 0 || vr.end >= 0;
    const visIds = rangeActive ? visibleNodeIds() : null;
    const filteredEdges = rangeActive
      ? state.edges.filter((e:any) => visIds.has(e.from) && visIds.has(e.to))
      : state.edges;
    if (!filteredEdges.length) {
      teardownEdgeListCanvasHost();
      host.innerHTML = '<div class="tiny muted">' + I18N.t('no_edges_range') + '</div>';
      if (noteEl) noteEl.textContent = '';
      return;
    }

    const wrapHost = ensureEdgeListCanvasHost();
    if (!wrapHost || !edgeListCanvas.canvas || !edgeListCanvas.ctx) return;

    const renderedEdges = filteredEdges.slice(0, edgeListRenderLimit);
    const moreCount = Math.max(0, filteredEdges.length - renderedEdges.length);
    const colsDef = edgeListColumns();
    let x = 0;
    const cols = colsDef.map(c => { const col = { ...c, x }; x += c.w; return col; });
    const totalW = x;
    const headerH = 30;
    const rowH = 30;
    const moreH = moreCount > 0 ? 34 : 0;
    const totalH = headerH + renderedEdges.length * rowH + moreH;

    edgeListCanvas.layout = {
      rows: renderedEdges,
      rowH, headerH, totalW, totalH, cols,
      note: '',
      moreCount,
    };

    const wrap = edgeListCanvas.canvas.parentElement as HTMLElement | null;
    if (wrap) {
      wrap.style.width = totalW + 'px';
      wrap.style.height = totalH + 'px';
    }

    drawEdgeListCanvasFromLayout();

    if (noteEl) {
      const totalCount = state.edges.length;
      const shown = filteredEdges.length;
      const rendered = renderedEdges.length;
      const filterNote = rangeActive
        ? I18N.t('n_edges_filtered', {n: shown, m: totalCount})
        : I18N.t('n_edges', {n: totalCount});
      const pageNote = rendered < shown
        ? I18N.t('edge_list_showing', {n: rendered})
        : '';
      noteEl.textContent = filterNote + pageNote;
    }
  }

  function drawEdgeListCanvasFromLayout() {
    const host = document.getElementById('edgeListHost');
    const canvas = edgeListCanvas.canvas;
    const ctx = edgeListCanvas.ctx;
    const l = edgeListCanvas.layout;
    if (!host || !canvas || !ctx || !l) return;
    if (!isDataPaneVisible('v-edges')) return;

    const { rows, rowH, headerH, totalW, totalH, cols, moreCount } = l;
    const dpr = graphCanvasDpr();
    const viewW = Math.max(1, Math.min(totalW, Math.floor(host.clientWidth || Math.min(totalW, 1200))));
    const viewH = Math.max(1, Math.min(totalH, Math.floor(host.clientHeight || Math.min(totalH, 600))));
    const pxW = Math.max(1, Math.round(viewW * dpr));
    const pxH = Math.max(1, Math.round(viewH * dpr));
    if (canvas.width !== pxW || canvas.height !== pxH) { canvas.width = pxW; canvas.height = pxH; }
    canvas.style.width = viewW + 'px';
    canvas.style.height = viewH + 'px';

    const scrollLeft = host.scrollLeft || 0;
    const scrollTop = host.scrollTop || 0;

    const rowStart = Math.max(0, Math.floor((scrollTop) / rowH));
    const rowEnd = Math.min(rows.length, Math.ceil((scrollTop + Math.max(0, viewH - headerH)) / rowH));

    ctx.save();
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,viewW,viewH);
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0,0,viewW,viewH);

    // --- Body (scrolls both ways) ------------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, headerH, viewW, Math.max(0, viewH - headerH));
    ctx.clip();
    ctx.translate(-scrollLeft, -scrollTop);

    // Grid lines (body)
    ctx.strokeStyle = 'rgba(51,65,85,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = rowStart; i <= rowEnd; i++) {
      const y = headerH + i * rowH + 0.5;
      ctx.moveTo(0, y); ctx.lineTo(totalW, y);
    }
    for (const col of cols) {
      const x = col.x + 0.5;
      ctx.moveTo(x, headerH + rowStart * rowH); ctx.lineTo(x, headerH + rowEnd * rowH);
    }
    // right/bottom edges
    ctx.moveTo(totalW - 0.5, headerH + rowStart * rowH); ctx.lineTo(totalW - 0.5, headerH + rowEnd * rowH);
    ctx.stroke();

    const selectedEdges = selectedEdgeIds();
    for (let i = rowStart; i < rowEnd; i++) {
      const e = rows[i];
      const y = headerH + i * rowH;
      const selected = selectedEdges.has(e.id);
      if (selected) {
        ctx.fillStyle = 'rgba(34,211,238,0.12)';
        ctx.fillRect(0, y, totalW, rowH);
      }

      const fromNode = nodeById(e.from);
      const toNode = nodeById(e.to);
      const values: Record<string,string> = {
        move: '',
        num: String(i+1),
        id: String(e.id ?? ''),
        from: String((fromNode && fromNode.label) || e.from || ''),
        to: String((toNode && toNode.label) || e.to || ''),
        weight: e.weight == null ? '' : String(e.weight),
        label: String(e.label ?? ''),
        type: String(e.type ?? ''),
        dir: edgeDirection(e),
        color: String(e.color || edgeVisual(e).color || ''),
        stroke: String(e.strokeStyle ?? ''),
      };
      ctx.fillStyle = selected ? '#a5f3fc' : '#e2e8f0';
      ctx.font = '12px Inter, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      for (const col of cols) {
        if (col.key === 'move') {
          drawMiniButton(ctx, col.x + 4, y + 7, 18, 16, '▲', false);
          drawMiniButton(ctx, col.x + 26, y + 7, 18, 16, '▼', false);
          continue;
        }
        if (col.key === 'color') {
          const colorVal = values.color || '#94a3b8';
          ctx.fillStyle = colorVal;
          ctx.fillRect(col.x + 8, y + 7, 20, 16);
          ctx.strokeStyle = '#475569';
          ctx.lineWidth = 1;
          ctx.strokeRect(col.x + 8.5, y + 7.5, 19, 15);
          ctx.fillStyle = selected ? '#a5f3fc' : '#e2e8f0';
          continue;
        }
        let text = values[col.key] ?? '';
        if (col.key === 'dir') text = text === 'mutual' ? '↔' : text === 'undirected' ? '—' : '→';
        const maxW = col.w - 12;
        let ttext = text;
        while (ttext.length > 1 && ctx.measureText(ttext).width > maxW) ttext = ttext.slice(0,-1);
        if (ttext !== text && ttext.length > 1) ttext = ttext.slice(0,-1) + '…';
        ctx.fillText(ttext, col.x + 6, y + rowH/2);
      }
    }

    // active row/col
    if (edgeListCanvas.activeRow >= 0 && edgeListCanvas.activeRow < rows.length) {
      const row = edgeListCanvas.activeRow;
      if (row >= rowStart && row < rowEnd) {
        const y = headerH + row*rowH;
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, y+1, totalW-2, rowH-2);
        if (edgeListCanvas.activeCol >= 0 && edgeListCanvas.activeCol < cols.length) {
          const col = cols[edgeListCanvas.activeCol];
          ctx.strokeStyle = '#38bdf8';
          ctx.strokeRect(col.x+1, y+1, col.w-2, rowH-2);
        }
      }
    }

    // "Show more"
    if (moreCount > 0) {
      const y = headerH + rows.length * rowH;
      const moreTop = y - scrollTop;
      if (moreTop < viewH && moreTop + 34 > headerH) {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, y, totalW, 34);
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1;
        ctx.strokeRect(totalW/2 - 70 + 0.5, y + 6 + 0.5, 139, 21);
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'center';
        ctx.font = '12px Inter, sans-serif';
        ctx.fillText(I18N.t('edge_list_more', {n: Math.min(configuredEdgeListPageSize(), moreCount)}), totalW/2, y + 17);
        ctx.textAlign = 'left';
      }
    }

    ctx.restore();

    // --- Header (sticky top) -----------------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, viewW, headerH);
    ctx.clip();
    ctx.translate(-scrollLeft, 0);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0,0,totalW,headerH);
    ctx.strokeStyle = 'rgba(51,65,85,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, headerH+0.5); ctx.lineTo(totalW, headerH+0.5);
    for (const col of cols) { ctx.moveTo(col.x+0.5, 0); ctx.lineTo(col.x+0.5, headerH); }
    ctx.stroke();

    ctx.fillStyle = '#dbe4f0';
    ctx.font = '12px Inter, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const col of cols) {
      ctx.fillText(col.label, col.x + 6, headerH/2);
    }
    ctx.restore();

    ctx.restore();
  }

  function edgeListHitTest(x:number, y:number) {
    const l = edgeListCanvas.layout;
    if (!l) return null;
    const host = document.getElementById('edgeListHost');
    const scrollLeft = host ? (host.scrollLeft || 0) : 0;
    const scrollTop = host ? (host.scrollTop || 0) : 0;
    const canvas = edgeListCanvas.canvas;
    const viewW = canvas ? (parseFloat(canvas.style.width) || l.totalW) : l.totalW;
    const viewH = canvas ? (parseFloat(canvas.style.height) || l.totalH) : l.totalH;
    if (x < 0 || y < 0 || x > viewW || y > viewH) return null;
    const contentX = x + scrollLeft;
    const contentY = y + scrollTop;
    if (y < l.headerH) {
      // Header is sticky top (but scrolls horizontally).
      const col = l.cols.findIndex(c => contentX >= c.x && contentX < c.x + c.w);
      if (col < 0) return { kind: 'header' as const };
      return { kind: 'header' as const, col, key: l.cols[col].key };
    }
    const row = Math.floor((contentY - l.headerH) / l.rowH);
    if (row >= l.rows.length) {
      // "Show more" area
      if (l.moreCount > 0 && contentY >= l.headerH + l.rows.length * l.rowH && contentY < l.totalH) return { kind: 'more' as const };
      return null;
    }
    if (row < 0) return null;
    const col = l.cols.findIndex(c => contentX >= c.x && contentX < c.x + c.w);
    if (col < 0) return null;
    return { kind: 'cell' as const, row, col, key: l.cols[col].key };
  }

  function edgeListLocalPoint(ev: MouseEvent | PointerEvent, canvas: HTMLCanvasElement) {
    const rect = canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  function hideEdgeListEditor(commit = false) {
    const host = document.getElementById('edgeListHost');
    if (!host) { edgeListCanvas.editing = null; return; }
    const ed = edgeListCanvas.overlay as any;
    if (!ed || ed.style.display === 'none') { edgeListCanvas.editing = null; return; }
    if (commit) commitEdgeListEditor();
    ed.style.display = 'none';
    edgeListCanvas.editing = null;
  }

  // Screen-reader position for the canvas edge list (see announceMatrixCell).
  function announceEdgeListCell(): void {
    const live = edgeListCanvas.live;
    const l = edgeListCanvas.layout;
    if (!live || !l || !l.rows.length) return;
    const row = clamp(edgeListCanvas.activeRow, 0, l.rows.length - 1);
    const col = clamp(edgeListCanvas.activeCol, 0, l.cols.length - 1);
    const edge = l.rows[row];
    const colDef = l.cols[col];
    if (!edge || !colDef) return;
    const value = String((edge as any)[colDef.key] ?? edge[colDef.key] ?? '');
    const text = `Row ${row + 1} of ${l.rows.length}, ${colDef.label || colDef.key}${value !== '' ? ': ' + value : ''}`;
    if (live.textContent !== text) live.textContent = text;
  }

  function showEdgeListEditor(row:number, col:number) {
    const l = edgeListCanvas.layout;
    const host = document.getElementById('edgeListHost');
    if (!l || !host) return;
    const edge = l.rows[row];
    if (!edge) return;
    const colDef = l.cols[col];
    if (!colDef) return;
    const key = colDef.key;
    if (key === 'move' || key === 'num') return;

    // Remove existing overlay element
    if (edgeListCanvas.overlay && edgeListCanvas.overlay.parentNode) {
      edgeListCanvas.overlay.parentNode.removeChild(edgeListCanvas.overlay);
    }

    let editor: HTMLElement;
    const common = (el: HTMLElement) => {
      el.style.position = 'absolute';
      el.style.left = colDef.x + 'px';
      el.style.top = (l.headerH + row * l.rowH) + 'px';
      el.style.width = colDef.w + 'px';
      el.style.height = l.rowH + 'px';
      el.style.zIndex = '5';
      el.style.boxSizing = 'border-box';
      el.style.border = '2px solid #22d3ee';
      el.style.background = '#0f172a';
      el.style.color = '#e2e8f0';
      el.style.font = '12px Inter, sans-serif';
      el.style.padding = '2px 4px';
    };

    const fromNode = nodeById(edge.from);
    const toNode = nodeById(edge.to);
    if (key === 'dir') {
      const sel = document.createElement('select');
      common(sel);
      sel.innerHTML = '<option value="directed">→</option><option value="mutual">↔</option><option value="undirected">—</option>';
      sel.value = edgeDirection(edge);
      editor = sel;
    } else if (key === 'stroke') {
      const sel = document.createElement('select');
      common(sel);
      const cur = edge.strokeStyle || '';
      sel.innerHTML = '<option value=""></option>' + STROKE_STYLES.map(s => `<option value="${s}" ${s===cur?'selected':''}>${I18N.t('stroke_'+s)}</option>`).join('');
      sel.value = cur;
      editor = sel;
    } else if (key === 'color') {
      const inp = document.createElement('input');
      inp.type = 'color';
      common(inp);
      inp.value = (typeof edge.color === 'string' && /^#[0-9a-f]{6}$/i.test(edge.color)) ? edge.color : edgeVisual(edge).color;
      inp.style.padding = '0';
      editor = inp;
    } else {
      const inp = document.createElement('input');
      inp.type = 'text';
      common(inp);
      const valMap: Record<string,string> = {
        id: String(edge.id ?? ''),
        from: String((fromNode && fromNode.label) || edge.from || ''),
        to: String((toNode && toNode.label) || edge.to || ''),
        weight: edge.weight == null ? '' : String(edge.weight),
        label: String(edge.label ?? ''),
        type: String(edge.type ?? ''),
      };
      inp.value = valMap[key] ?? '';
      editor = inp;
    }

    const wrap = host.querySelector('.canvas-table-wrap') as HTMLElement | null;
    (wrap || host).appendChild(editor);
    edgeListCanvas.overlay = editor;
    edgeListCanvas.editing = { row, col };
    edgeListCanvas.activeRow = row;
    edgeListCanvas.activeCol = col;

    editor.focus?.({ preventScroll: true } as any);
    if ((editor as HTMLInputElement).select) try { (editor as HTMLInputElement).select(); } catch {}

    const commitAndClose = (commit:boolean) => {
      if (!edgeListCanvas.editing) return;
      if (commit) commitEdgeListEditor();
      if (edgeListCanvas.overlay && edgeListCanvas.overlay.parentNode) edgeListCanvas.overlay.parentNode.removeChild(edgeListCanvas.overlay);
      // recreate default input overlay placeholder
      const placeholder = document.createElement('input');
      placeholder.className = 'edge-list-canvas-editor';
      placeholder.style.position = 'absolute';
      placeholder.style.display = 'none';
      placeholder.style.zIndex = '5';
      (wrap || host).appendChild(placeholder);
      edgeListCanvas.overlay = placeholder;
      edgeListCanvas.editing = null;
      bindEdgeListOverlayEvents(placeholder);
      renderEdgeListCanvas();
    };

    editor.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Enter') { ev.preventDefault(); commitAndClose(true); edgeListCanvas.canvas?.focus({preventScroll:true} as any); }
      else if (ev.key === 'Escape') { ev.preventDefault(); commitAndClose(false); edgeListCanvas.canvas?.focus({preventScroll:true} as any); }
      else if (ev.key === 'Tab') {
        ev.preventDefault();
        commitAndClose(true);
        const dir = (ev as any).shiftKey ? -1 : 1;
        const nextCol = col + dir;
        const rowCount = edgeListCanvas.layout?.rows.length ?? 0;
        if (nextCol >= 0 && nextCol < (edgeListCanvas.layout?.cols.length ?? 0)) {
          edgeListCanvas.activeCol = nextCol; edgeListCanvas.activeRow = row;
          showEdgeListEditor(row, nextCol);
        } else if (nextCol >= (edgeListCanvas.layout?.cols.length ?? 0) && row + 1 < rowCount) {
          edgeListCanvas.activeRow = row + 1; edgeListCanvas.activeCol = 2;
          showEdgeListEditor(row + 1, 2);
        } else if (nextCol < 0 && row - 1 >= 0) {
          edgeListCanvas.activeRow = row - 1; edgeListCanvas.activeCol = (edgeListCanvas.layout?.cols.length ?? 1) - 1;
          showEdgeListEditor(row - 1, edgeListCanvas.activeCol);
        } else {
          edgeListCanvas.canvas?.focus({preventScroll:true} as any);
        }
      }
    });
    editor.addEventListener('change', () => {
      // for select/color commit immediately
      if ((editor as any).tagName === 'SELECT' || (editor as HTMLInputElement).type === 'color') {
        commitAndClose(true);
        edgeListCanvas.canvas?.focus({preventScroll:true} as any);
      }
    });
    editor.addEventListener('blur', () => {
      setTimeout(() => {
        if (!edgeListCanvas.editing || edgeListCanvas.overlay !== editor) return;
        const ae = document.activeElement as any;
        if (ae === editor || ae === edgeListCanvas.canvas) return;
        if (!ae || ae === document.body || ae === document.documentElement) return;
        commitAndClose(true);
      }, 0);
    });
  }

  function commitEdgeListEditor() {
    const l = edgeListCanvas.layout;
    const ed = edgeListCanvas.overlay as any;
    const e = edgeListCanvas.editing;
    if (!l || !ed || !e) return;
    const edge = l.rows[e.row];
    const colDef = l.cols[e.col];
    if (!edge || !colDef) return;
    const key = colDef.key;
    const value = ed.value;
    if (key === 'id') {
      const newId = safeId(value, 'e');
      if (newId !== edge.id && !state.edges.some((x:any) => x.id === newId)) {
        edge.id = newId; invalidateGraphIndex(); pushHistory('edit edge id'); queueRender(false); saveSoon();
      }
    } else if (key === 'from' || key === 'to') {
      const label = String(value || '').trim();
      const target = state.nodes.find((n:any) => n.label === label || n.id === label);
      if (target) {
        if (key === 'from') edge.from = target.id; else edge.to = target.id;
        invalidateGraphIndex(); pushHistory('edit edge endpoint'); queueRender(false); saveSoon();
      }
    } else if (key === 'weight') {
      const v = String(value || '').slice(0,50);
      if (v === '') delete edge.weight; else edge.weight = v;
      pushHistory('edit edge weight'); queueRender(false); saveSoon();
    } else if (key === 'label') {
      edge.label = String(value || '').slice(0,80);
      pushHistory('edit edge label'); queueRender(false); saveSoon();
    } else if (key === 'type') {
      edge.type = String(value || '').slice(0,40);
      if (typeof applyTypeStyleToEdge === 'function') applyTypeStyleToEdge(edge);
      invalidateGraphIndex(); if (typeof syncEditTypeLists === 'function') syncEditTypeLists();
      pushHistory('edit edge type'); queueRender(false, true); saveSoon();
    } else if (key === 'dir') {
      const dir = normalizeDirection(value);
      edge.direction = dir; edge.directed = dir !== 'undirected';
      pushHistory('edit edge directed'); queueRender(true); saveSoon();
    } else if (key === 'color') {
      edge.color = String(value || '');
      pushHistory('edit edge color'); queueRender(false); saveSoon();
    } else if (key === 'stroke') {
      edge.strokeStyle = value || undefined;
      pushHistory('edit edge stroke style'); queueRender(false); saveSoon();
    }
  }

  function bindEdgeListOverlayEvents(_overlay: HTMLInputElement) {
    // placeholder; real overlay gets events when created
  }

  function bindEdgeListCanvasEvents(canvas: HTMLCanvasElement, _overlay: HTMLInputElement) {
    canvas.addEventListener('pointerdown', (ev: PointerEvent) => {
      const pt = edgeListLocalPoint(ev, canvas);
      const hit = edgeListHitTest(pt.x, pt.y);
      if (!hit) return;
      if (hit.kind === 'more') {
        ev.preventDefault();
        if (typeof showMoreEdgeRows === 'function') showMoreEdgeRows();
        return;
      }
      if (hit.kind === 'cell') {
        const l = edgeListCanvas.layout;
        if (!l) return;
        const edge = l.rows[hit.row];
        if (!edge) return;
        const key = l.cols[hit.col].key;
        if (key === 'move') {
          ev.preventDefault();
          hideEdgeListEditor(true);
          const hostEl = document.getElementById('edgeListHost');
          const contentX = pt.x + (hostEl ? (hostEl.scrollLeft || 0) : 0);
          const up = contentX < l.cols[hit.col].x + 24;
          if (typeof moveEdge === 'function') moveEdge(edge.id, up ? -1 : 1);
          return;
        }
        ev.preventDefault();
        const same = edgeListCanvas.activeRow === hit.row && edgeListCanvas.activeCol === hit.col;
        hideEdgeListEditor(true);
        edgeListCanvas.activeRow = hit.row;
        edgeListCanvas.activeCol = hit.col;
        if (typeof selectItem === 'function') selectItem('edge', edge.id);
        if (same) {
          showEdgeListEditor(hit.row, hit.col);
        } else {
          renderEdgeListCanvas();
        }
      }
    });

    canvas.addEventListener('dblclick', (ev: MouseEvent) => {
      const pt = edgeListLocalPoint(ev, canvas);
      const hit = edgeListHitTest(pt.x, pt.y);
      if (!hit || hit.kind !== 'cell') return;
      if (hit.key === 'move' || hit.key === 'num') return;
      ev.preventDefault();
      edgeListCanvas.activeRow = hit.row;
      edgeListCanvas.activeCol = hit.col;
      showEdgeListEditor(hit.row, hit.col);
    });

    canvas.addEventListener('keydown', (ev: KeyboardEvent) => {
      const l = edgeListCanvas.layout;
      if (!l || !l.rows.length) return;
      if (edgeListCanvas.activeRow < 0) edgeListCanvas.activeRow = 0;
      if (edgeListCanvas.activeCol < 0) edgeListCanvas.activeCol = 2;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); hideEdgeListEditor(true); edgeListCanvas.activeRow = Math.min(l.rows.length-1, edgeListCanvas.activeRow+1); const e=l.rows[edgeListCanvas.activeRow]; if(e&&typeof selectItem==='function') selectItem('edge', e.id); renderEdgeListCanvas(); announceEdgeListCell(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); hideEdgeListEditor(true); edgeListCanvas.activeRow = Math.max(0, edgeListCanvas.activeRow-1); const e=l.rows[edgeListCanvas.activeRow]; if(e&&typeof selectItem==='function') selectItem('edge', e.id); renderEdgeListCanvas(); announceEdgeListCell(); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); hideEdgeListEditor(true); edgeListCanvas.activeCol = Math.min(l.cols.length-1, edgeListCanvas.activeCol+1); renderEdgeListCanvas(); announceEdgeListCell(); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); hideEdgeListEditor(true); edgeListCanvas.activeCol = Math.max(0, edgeListCanvas.activeCol-1); renderEdgeListCanvas(); announceEdgeListCell(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); showEdgeListEditor(edgeListCanvas.activeRow, edgeListCanvas.activeCol); }
      else if (ev.key === 'Escape') { ev.preventDefault(); hideEdgeListEditor(false); renderEdgeListCanvas(); }
    });
  }

  function syncRenderBackendToSetting() {
    const requested = requestedRenderBackend();
    if (requested === 'webgl' && effectiveRenderBackend !== 'webgl') {
      applyRenderBackend('webgl', { reason: 'settings', silent: true });
      if (typeof renderMatrixAndList === 'function') { try { renderMatrixAndList(); } catch {} }
      if (typeof queueRender === 'function') queueRender(false);
    } else if (requested === 'svg' && effectiveRenderBackend !== 'svg') {
      applyRenderBackend('svg', { reason: 'settings', silent: true });
      if (typeof renderMatrixAndList === 'function') { try { renderMatrixAndList(); } catch {} }
      if (typeof queueRender === 'function') queueRender(false);
    } else {
      syncRenderBackendDom();
    }
  }
