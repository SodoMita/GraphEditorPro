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
    return clamp(Number.isFinite(dpr) ? dpr : 1, 1, 2);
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
  type GlProg = { prog: WebGLProgram; aPos: number; aColor: number; aUv: number; uClip: WebGLUniformLocation | null; uUseTex: WebGLUniformLocation | null; uTex: WebGLUniformLocation | null; uPointSize: WebGLUniformLocation | null; };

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

  function makeGraphGlProgram(gl: WebGLRenderingContext): GlProg {
    const vs = `
      attribute vec2 aPos;
      attribute vec4 aColor;
      attribute vec2 aUv;
      uniform vec4 uClip; // sx, sy, tx, ty
      uniform float uPointSize;
      varying vec4 vColor;
      varying vec2 vUv;
      void main(){
        vec2 c = vec2(aPos.x * uClip.x + uClip.z, aPos.y * uClip.y + uClip.w);
        gl_Position = vec4(c, 0.0, 1.0);
        gl_PointSize = uPointSize > 0.0 ? uPointSize : 1.0;
        vColor = aColor;
        vUv = aUv;
      }`;
    const fs = `
      precision mediump float;
      varying vec4 vColor;
      varying vec2 vUv;
      uniform float uUseTex;
      uniform sampler2D uTex;
      void main(){
        if(uUseTex > 0.5){
          vec4 t = texture2D(uTex, vUv);
          // Canvas textures are uploaded as premultiplied alpha; output premultiplied.
          // vColor.rgb = tint color, vColor.a = tint alpha (straight).
          gl_FragColor = vec4(t.rgb * vColor.rgb, t.a * vColor.a);
        } else {
          // Solid colors are passed as straight-alpha RGBA; convert to premultiplied.
          gl_FragColor = vec4(vColor.rgb * vColor.a, vColor.a);
        }
      }`;
    const prog = glCreateProgram(gl, vs, fs);
    return {
      prog,
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aColor: gl.getAttribLocation(prog, 'aColor'),
      aUv: gl.getAttribLocation(prog, 'aUv'),
      uClip: gl.getUniformLocation(prog, 'uClip'),
      uUseTex: gl.getUniformLocation(prog, 'uUseTex'),
      uTex: gl.getUniformLocation(prog, 'uTex'),
      uPointSize: gl.getUniformLocation(prog, 'uPointSize'),
    };
  }

  function parseCssColorToRgba(input: string, fallback = '#94a3b8'): [number,number,number,number] {
    let s = String(input || '').trim();
    if (!s) s = fallback;
    // var(...) not resolved here; resolve from computed style when possible
    if (s.startsWith('var(')) {
      const m = s.match(/var\((--[^,)]+)(?:,\s*([^)]+))?\)/);
      if (m) {
        try {
          const v = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
          if (v) s = v;
          else if (m[2]) s = m[2].trim();
        } catch { if (m[2]) s = m[2].trim(); }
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
          return [r,g,b,1];
        }
        if (hex.length === 8) {
          const r = parseInt(hex.slice(0,2),16)/255, g = parseInt(hex.slice(2,4),16)/255, b = parseInt(hex.slice(4,6),16)/255, a = parseInt(hex.slice(6,8),16)/255;
          return [r,g,b,a];
        }
      }
      const m = v.match(/rgba?\(([^)]+)\)/);
      if (m) {
        const parts = m[1].split(',').map(x => parseFloat(x.trim()));
        if (parts.length >= 3) return [parts[0]/255, parts[1]/255, parts[2]/255, (parts[3] ?? 1)];
      }
    }
    // hex fallback
    const hex = s.startsWith('#') ? s.slice(1) : '';
    if (hex.length === 6) return [parseInt(hex.slice(0,2),16)/255, parseInt(hex.slice(2,4),16)/255, parseInt(hex.slice(4,6),16)/255, 1];
    return [0.58,0.64,0.72,1];
  }
  (parseCssColorToRgba as any)._ctx = null as CanvasRenderingContext2D | null;

  function colorWithAlpha(c: [number,number,number,number], a: number): [number,number,number,number] {
    return [c[0], c[1], c[2], c[3] * a];
  }

  class GlMeshBuilder {
    buf: Float32Array;
    len = 0; // float count
    constructor(initialFloats = 1024) { this.buf = new Float32Array(initialFloats); }
    clear() { this.len = 0; }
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
      this.ensure(8);
      const b = this.buf;
      b[i]=x; b[i+1]=y; b[i+2]=c[0]; b[i+3]=c[1]; b[i+4]=c[2]; b[i+5]=c[3]; b[i+6]=u; b[i+7]=v;
      this.len = i + 8;
    }
    pushRaw(vals: ArrayLike<number>) {
      const n = vals.length;
      this.ensure(n);
      this.buf.set(vals as any, this.len);
      this.len += n;
    }
    toFloat32Array(): Float32Array {
      return this.buf.slice(0, this.len);
    }
    view(): Float32Array {
      return this.buf.subarray(0, this.len);
    }
    get vertexCount() { return (this.len / 8) | 0; }
    pushTri(x1:number,y1:number,x2:number,y2:number,x3:number,y3:number,c:[number,number,number,number]) {
      this.pushVert(x1,y1,c); this.pushVert(x2,y2,c); this.pushVert(x3,y3,c);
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
      for (let i=0;i<segments;i++){
        const a1 = (i/segments)*Math.PI*2;
        const a2 = ((i+1)/segments)*Math.PI*2;
        this.pushTri(cx,cy, cx+Math.cos(a1)*r, cy+Math.sin(a1)*r, cx+Math.cos(a2)*r, cy+Math.sin(a2)*r, c);
      }
    }
    pushEllipse(cx:number,cy:number,rx:number,ry:number,c:[number,number,number,number],segments=28) {
      for (let i=0;i<segments;i++){
        const a1 = (i/segments)*Math.PI*2;
        const a2 = ((i+1)/segments)*Math.PI*2;
        this.pushTri(cx,cy, cx+Math.cos(a1)*rx, cy+Math.sin(a1)*ry, cx+Math.cos(a2)*rx, cy+Math.sin(a2)*ry, c);
      }
    }
    pushEllipseStroke(cx:number,cy:number,rx:number,ry:number,thickness:number,c:[number,number,number,number],segments=40) {
      const pts: Array<{x:number;y:number}> = [];
      for (let i=0;i<=segments;i++){
        const a = (i/segments)*Math.PI*2;
        pts.push({x: cx+Math.cos(a)*rx, y: cy+Math.sin(a)*ry});
      }
      for (let i=0;i<segments;i++) this.pushLine(pts[i].x,pts[i].y,pts[i+1].x,pts[i+1].y,thickness,c);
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
    pushPolygonStroke(points: Array<{x:number;y:number}>, thickness:number, c:[number,number,number,number]) {
      this.pushPolyline(points, thickness, c, true);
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

  function tessellateQuad(p0:{x:number;y:number}, p1:{x:number;y:number}, p2:{x:number;y:number}, steps?:number): Array<{x:number;y:number}> {
    if (!(steps > 0)) {
      const approx = Math.hypot(p1.x-p0.x, p1.y-p0.y) + Math.hypot(p2.x-p1.x, p2.y-p1.y);
      steps = Math.max(4, Math.min(12, Math.ceil(approx / 24)));
    }
    const out: Array<{x:number;y:number}> = [];
    for (let i=0;i<=steps;i++){
      const t=i/steps, mt=1-t;
      out.push({x: mt*mt*p0.x + 2*mt*t*p1.x + t*t*p2.x, y: mt*mt*p0.y + 2*mt*t*p1.y + t*t*p2.y});
    }
    return out;
  }
  function tessellateCubic(p0:{x:number;y:number}, p1:{x:number;y:number}, p2:{x:number;y:number}, p3:{x:number;y:number}, steps?:number): Array<{x:number;y:number}> {
    if (!(steps > 0)) {
      const approx = Math.hypot(p1.x-p0.x, p1.y-p0.y) + Math.hypot(p2.x-p1.x, p2.y-p1.y) + Math.hypot(p3.x-p2.x, p3.y-p2.y);
      steps = Math.max(6, Math.min(16, Math.ceil(approx / 24)));
    }
    const out: Array<{x:number;y:number}> = [];
    for (let i=0;i<=steps;i++){
      const t=i/steps, mt=1-t;
      out.push({x: mt*mt*mt*p0.x + 3*mt*mt*t*p1.x + 3*mt*t*t*p2.x + t*t*t*p3.x, y: mt*mt*mt*p0.y + 3*mt*mt*t*p1.y + 3*mt*t*t*p2.y + t*t*t*p3.y});
    }
    return out;
  }

  type RuntimeFontRecord = { family: string; weight: number; font: any | null; bytes: ArrayBuffer | null; nearest: boolean; fontFace?: FontFace | null; };
  const sessionFonts: RuntimeFontRecord[] = [];
  const detectedSystemFontFamilies: string[] = [];
  const runtimeParsedFonts = new Map<string, any | null>();
  const runtimeFontResolution = new Map<string, RuntimeFontRecord | null>();

  function canonicalFontFamily(value: string): string {
    return String(value || '').split(',')[0].trim().replace(/^["']|["']$/g, '').toLocaleLowerCase();
  }
  function cssFontFamilyList(value: string): string {
    return String(value || 'Inter, sans-serif').split(',').map(part => {
      const name = part.trim().replace(/^["']|["']$/g, '');
      return name ? JSON.stringify(name) : 'sans-serif';
    }).join(', ');
  }
  function fontHasOnlyStraightGlyphs(font: any, text: string): boolean {
    if (!/^[\x20-\x7e]*$/.test(text)) return false;
    const glyphs = font.stringToGlyphs(text);
    if (!glyphs.length) return false;
    for (const glyph of glyphs) {
      if (!glyph || glyph.index === 0) return false;
      const commands = glyph.path?.commands || [];
      for (const command of commands) if (command.type !== 'M' && command.type !== 'L' && command.type !== 'Z') return false;
    }
    return true;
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
  function renderStraightFontText(ctx: CanvasRenderingContext2D, font: any, text: string, fontPx: number, x: number, baseline: number, outlineColor: string, outlineWidth: number): number {
    let hasPath = false;
    ctx.beginPath();
    const endX = font.forEachGlyph(text, x, baseline, fontPx, { kerning: true }, (glyph: any, glyphX: number, glyphY: number, size: number) => {
      const path = glyph.getPath(glyphX, glyphY, size, undefined, font);
      for (const command of path.commands) {
        if (command.type === 'M') ctx.moveTo(command.x, command.y);
        else if (command.type === 'L') { ctx.lineTo(command.x, command.y); hasPath = true; }
        else if (command.type === 'Z') ctx.closePath();
        else throw new Error('Curved outline is not eligible for the polygon text path');
      }
    });
    if (hasPath) {
      if (outlineWidth > 0) {
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.strokeStyle = outlineColor || '#020617';
        ctx.lineWidth = outlineWidth;
        ctx.stroke();
      }
      ctx.fill();
    }
    return endX - x;
  }

  type TextTex = { tex: WebGLTexture; w: number; h: number; textW: number; pad: number; fontPx: number; key: string; lastUse: number; };
  class GlTextCache {
    gl: WebGLRenderingContext;
    canvas: HTMLCanvasElement | null;
    ctx: CanvasRenderingContext2D | null;
    map: Map<string, TextTex> = new Map();
    tick = 0;
    disabled = false;
    constructor(gl: WebGLRenderingContext) {
      this.gl = gl;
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
    clear() {
      for (const v of this.map.values()) { try { this.gl.deleteTexture(v.tex); } catch {} }
      this.map.clear();
    }
    dispose() {
      this.clear();
      if (typeof document.fonts !== 'undefined') document.fonts.removeEventListener('loadingdone', this.onFontsLoaded);
    }
    get(key: string): TextTex | null { return this.map.get(key) || null; }
    make(key: string, text: string, fontPx: number, fontFamily: string, color: string, outlineMode: string, outlineColor: string, outlineWidthPx: number, weight = 400): TextTex | null {
      if (this.disabled || !this.ctx || !this.canvas) return null;
      const cacheKey = `${key}|weight:${weight}`;
      this.tick++;
      const existing = this.map.get(cacheKey);
      if (existing) { existing.lastUse = this.tick; return existing; }
      const ctx = this.ctx;
      const record = ensureRuntimeFont(fontFamily, weight, text);
      const parsed = record ? parseRuntimeFont(record) : null;
      const vectorFastPath = Boolean(parsed && fontHasOnlyStraightGlyphs(parsed, text));
      const family = cssFontFamilyList(fontFamily || 'Inter, sans-serif');
      const font = `${weight} ${fontPx}px ${family}`;
      ctx.font = font;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const metrics = ctx.measureText(text);
      const vectorWidth = vectorFastPath ? parsed.getAdvanceWidth(text, fontPx, { kerning: true }) : 0;
      const textW = Math.ceil(Math.max(1, vectorFastPath ? vectorWidth : ((metrics && typeof metrics.width === 'number') ? metrics.width : text.length * fontPx * 0.6)));
      const overhang = vectorFastPath ? Math.ceil(fontPx * 0.35) : Math.max(metrics.actualBoundingBoxLeft || 0, (metrics.actualBoundingBoxRight || 0) - textW);
      const pad = Math.ceil(Math.max(2, overhang + outlineWidthPx * 1.5 + fontPx * 0.2));
      const w = Math.max(2, textW + pad * 2);
      const h = Math.max(2, Math.ceil(fontPx * 1.6 + pad * 2));
      this.canvas.width = w;
      this.canvas.height = h;
      const c2 = this.ctx;
      c2.clearRect(0,0,w,h);
      c2.font = font;
      c2.textBaseline = 'middle';
      c2.textAlign = 'left';
      const x = pad;
      const y = h/2;
      if (outlineMode === 'plate') {
        // plate drawn as geometry behind text
      } else if (outlineMode === 'outline' && outlineWidthPx > 0) {
        c2.lineJoin = 'round';
        c2.miterLimit = 2;
        c2.strokeStyle = outlineColor || '#020617';
        c2.lineWidth = outlineWidthPx;
        if (!vectorFastPath) c2.strokeText(text, x, y);
      }
      c2.fillStyle = color || '#f8fafc';
      if (vectorFastPath) {
        const baseline = y + ((parsed.ascender + parsed.descender) / 2) * fontPx / parsed.unitsPerEm;
        try { renderStraightFontText(c2, parsed, text, fontPx, x, baseline, outlineColor, outlineMode === 'outline' ? outlineWidthPx : 0); }
        catch { c2.fillText(text, x, y); }
      } else c2.fillText(text, x, y);
      const tex = this.gl.createTexture();
      if (!tex) return null;
      const gl = this.gl;
      const nearest = Boolean(record?.nearest);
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
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.canvas);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const entry: TextTex = { tex, w, h, textW, pad, fontPx, key: cacheKey, lastUse: this.tick };
      this.map.set(cacheKey, entry);
      if (this.map.size > 800) {
        const entries = [...this.map.values()].sort((a,b) => a.lastUse - b.lastUse);
        for (let i=0; i<200 && i<entries.length; i++) { try { gl.deleteTexture(entries[i].tex); } catch {} this.map.delete(entries[i].key); }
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
    pageSize = 1024;
    maxPages = 8;
    pages: ShapeAtlasPage[] = [];
    map: Map<string, ShapeAtlasEntry> = new Map();
    tick = 0;
    disabled = false;
    private tmpCanvas: HTMLCanvasElement | null = null;
    constructor(gl: WebGLRenderingContext) {
      this.gl = gl;
      this.addPage();
    }
    clear() {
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
      const tex = this.gl.createTexture();
      if (!tex) { this.disabled = true; return null; }
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      // Premultiplied upload to match the premultiplied shader/blend path
      // (see GlTextCache.make).
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.pageSize, this.pageSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const page: ShapeAtlasPage = { canvas, ctx, tex, x: 0, y: 0, rowH: 0, dirty: false, dirtyX0: 1e9, dirtyY0: 1e9, dirtyX1: -1e9, dirtyY1: -1e9 };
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
        if (p.x + W > this.pageSize) { p.x = 0; p.y += p.rowH; p.rowH = 0; }
        if (p.y + H > this.pageSize) continue;
        const x = p.x + pad, y = p.y + pad;
        p.x += W; p.rowH = Math.max(p.rowH, H);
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
        if (dw > 0 && dh > 0 && (dw < this.pageSize || dh < this.pageSize)) {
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

  function getShapeAtlasEntry(shape: string, w: number, h: number, fillCss: string, strokeCss: string, strokeW: number, strokeStyle: string, selected: boolean, pixelScale: number): ShapeAtlasEntry | null {
    const atlas = getShapeAtlas();
    if (!atlas || atlas.disabled) return null;
    // Quantize to reduce atlas explosion (nodes often share sizes/styles).
    const qw = Math.max(4, Math.round(w * 2) / 2);
    const qh = Math.max(4, Math.round(h * 2) / 2);
    const qsw = Math.round(strokeW * 10) / 10;
    // Rasterize at screen resolution (quantized) so shapes stay crisp when zoomed.
    const ps = Math.max(0.5, Math.min(4, Math.round(pixelScale * 4) / 4));
    const key = `s:${shape}|${qw}x${qh}|f:${fillCss}|st:${strokeCss}|sw:${qsw}|ss:${strokeStyle||'solid'}|sel:${selected?1:0}|ps:${ps}`;
    const existing = atlas.map.get(key);
    if (existing) { existing.lastUse = ++atlas.tick; return existing; }

    // Pad in world units, then scale to bitmap pixels.
    const padW = Math.max(2, qsw * 1.5 + (selected ? 6 : 0) + 2);
    const worldW = qw + padW * 2;
    const worldH = qh + padW * 2;
    let bw = Math.max(4, Math.ceil(worldW * ps));
    let bh = Math.max(4, Math.ceil(worldH * ps));
    // Cap bitmap size to keep atlas stable.
    const MAX_TEX = 512;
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
    // use uvs from atlas
    builder.pushRaw([
      x0,y0, c[0],c[1],c[2],c[3], entry.u0, entry.v0,
      x1,y0, c[0],c[1],c[2],c[3], entry.u1, entry.v0,
      x1,y1, c[0],c[1],c[2],c[3], entry.u1, entry.v1,
      x0,y0, c[0],c[1],c[2],c[3], entry.u0, entry.v0,
      x1,y1, c[0],c[1],c[2],c[3], entry.u1, entry.v1,
      x0,y1, c[0],c[1],c[2],c[3], entry.u0, entry.v1,
    ]);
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

  type GlBufSeg = { vbo: WebGLBuffer|null; data: Float32Array|null; gpuBytes:number; vertCount:number; key:string; };
  type GlNodeQuadSeg = { vbo: WebGLBuffer|null; data: Float32Array|null; gpuBytes:number; vertCount:number; key:string; nodeSlot: Map<string,number>; slots:number; itemCount:number; };
  type GraphGlRenderer = {
    canvas: HTMLCanvasElement | null;
    gl: WebGLRenderingContext | null;
    prog: GlProg | null;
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
    gridSeg: GlBufSeg;
    edgesSeg: GlBufSeg;
    nodeSolidSeg: GlBufSeg;
    overlaySeg: GlBufSeg;
    nodeQuadSeg: GlNodeQuadSeg;
    textSeg: GlBufSeg;
  };

  function makeGlSeg(): GlBufSeg { return { vbo:null, data:null, gpuBytes:0, vertCount:0, key:'' }; }
  function makeGlNodeQuadSeg(): GlNodeQuadSeg { return { vbo:null, data:null, gpuBytes:0, vertCount:0, key:'', nodeSlot:new Map(), slots:0, itemCount:0 }; }

  const graphGl: GraphGlRenderer & { lastSceneKey:string; lastCameraKey:string; lastZoomKey:string; lastQuadTexBySlot: Array<WebGLTexture|null>; lastQuadVisibleBySlot: Uint8Array|null; lastNodeCount:number; lastTextBatches: Array<{tex:WebGLTexture; startVert:number; vertCount:number}>; } = {
    canvas: null, gl: null, prog: null, vbo: null, textCache: null,
    textBuilder: new GlMeshBuilder(), shapeBuilder: new GlMeshBuilder(),
    ready: false, contextLost: false, lastDpr: 1, lastW: 0, lastH: 0,
    onLost: null, onRestored: null,
    gridSeg: makeGlSeg(),
    edgesSeg: makeGlSeg(),
    nodeSolidSeg: makeGlSeg(),
    overlaySeg: makeGlSeg(),
    nodeQuadSeg: makeGlNodeQuadSeg(),
    textSeg: makeGlSeg(),
    lastSceneKey: '',
    lastCameraKey: '',
    lastZoomKey: '',
    lastQuadTexBySlot: [],
    lastQuadVisibleBySlot: null,
    lastNodeCount: 0,
    lastTextBatches: [],
  };

  function resetGlSeg(seg: GlBufSeg) { seg.data = null; seg.gpuBytes = 0; seg.vertCount = 0; seg.key = ''; seg.vbo = null; }
  function resetGlNodeQuadSeg(seg: GlNodeQuadSeg) { seg.data = null; seg.gpuBytes = 0; seg.vertCount = 0; seg.key = ''; seg.vbo = null; seg.nodeSlot = new Map(); seg.slots = 0; seg.itemCount = 0; }
  function disposeGraphGl() {
    if (graphGl.gl) {
      const gl = graphGl.gl;
      try { if (graphGl.textCache) graphGl.textCache.dispose(); } catch {}
      try { if (shapeAtlas) shapeAtlas.clear(); } catch {}
      try { if (graphGl.vbo) gl.deleteBuffer(graphGl.vbo); } catch {}
      const extra: any = (graphGl as any).textPlateSeg;
      for (const seg of [graphGl.gridSeg, graphGl.edgesSeg, graphGl.nodeSolidSeg, graphGl.overlaySeg, graphGl.nodeQuadSeg, graphGl.textSeg, extra].filter(Boolean)) {
        try { if ((seg as any).vbo) gl.deleteBuffer((seg as any).vbo); } catch {}
      }
      try { if ((graphGl as any).sceneTex) gl.deleteTexture((graphGl as any).sceneTex); } catch {}
      try { if ((graphGl as any).sceneFbo) gl.deleteFramebuffer((graphGl as any).sceneFbo); } catch {}
      try { if (graphGl.prog) gl.deleteProgram(graphGl.prog.prog); } catch {}
    }
    shapeAtlas = null;
    (graphGl as any).sceneTex = null;
    (graphGl as any).sceneFbo = null;
    (graphGl as any).sceneFboW = 0;
    (graphGl as any).sceneFboH = 0;
    (graphGl as any).sceneValid = false;
    (graphGl as any).sceneCamKey = '';
    graphGl.gl = null; graphGl.prog = null; graphGl.vbo = null; graphGl.textCache = null;
    resetGlSeg(graphGl.gridSeg); resetGlSeg(graphGl.edgesSeg); resetGlSeg(graphGl.nodeSolidSeg); resetGlSeg(graphGl.overlaySeg); resetGlSeg(graphGl.textSeg);
    resetGlNodeQuadSeg(graphGl.nodeQuadSeg);
    if ((graphGl as any).textPlateSeg) resetGlSeg((graphGl as any).textPlateSeg);
    graphGl.lastSceneKey = '';
    graphGl.lastCameraKey = '';
    graphGl.lastZoomKey = '';
    graphGl.lastQuadTexBySlot = [];
    graphGl.lastQuadVisibleBySlot = null;
    graphGl.lastNodeCount = 0;
    graphGl.lastTextBatches = [];
    graphGl.ready = false; graphGl.contextLost = false;
    (graphGl as any).screenDirty = true;
  }

  function initGraphGl(): boolean {
    const canvas = getGraphGlCanvas();
    if (!canvas) return false;
    if (graphGl.ready && graphGl.canvas === canvas && graphGl.gl && !graphGl.contextLost) return true;
    disposeGraphGl();
    graphGl.canvas = canvas;
    const gl = (canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true })
      || canvas.getContext('experimental-webgl', { alpha: true, antialias: true, premultipliedAlpha: true })) as WebGLRenderingContext | null;
    if (!gl) return false;
    try {
      graphGl.prog = makeGraphGlProgram(gl);
      graphGl.vbo = gl.createBuffer();
      graphGl.textCache = new GlTextCache(gl);
    } catch (err) {
      console.warn('WebGL graph renderer init failed', err);
      disposeGraphGl();
      return false;
    }
    graphGl.gl = gl;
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
    const w = Math.max(1, Math.floor(width * dpr));
    const h = Math.max(1, Math.floor(height * dpr));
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
    if (d.kind === 'line') {
      pts = [mapRenderPointToCss(m, d.sx, d.sy), mapRenderPointToCss(m, d.ex, d.ey)];
    } else if (d.kind === 'quad') {
      pts = tessellateQuad(mapRenderPointToCss(m, d.sx, d.sy), mapRenderPointToCss(m, d.cx, d.cy), mapRenderPointToCss(m, d.ex, d.ey));
    } else if (d.kind === 'cubic') {
      pts = tessellateCubic(mapRenderPointToCss(m, d.sx, d.sy), mapRenderPointToCss(m, d.c1x, d.c1y), mapRenderPointToCss(m, d.c2x, d.c2y), mapRenderPointToCss(m, d.ex, d.ey));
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
    const pushFillStroke = (drawFill: () => void, drawStroke: () => void) => {
      if (selected) {
        // selection ring behind shape
        const ringColor = parseCssColorToRgba('rgba(34,211,238,0.95)', '#22d3ee');
        const rs = SEL_RING_SCALE;
        // draw ring scaled
        const drawRing = () => {
          if (shape === 'circle' || shape === 'ellipse') {
            builder.pushEllipse(cx,cy,hw*rs,hh*rs, ringColor, 32);
          } else if (shape === 'square' || shape === 'rect') {
            builder.pushRect(cx,cy,w*rs,h*rs, ringColor);
          } else {
            // polygon ring
            const pts = nodeShapePoints(shape, cx, cy, w*rs, h*rs);
            builder.pushPolygon(pts, ringColor);
          }
        };
        drawRing();
      }
      drawFill();
      if (stroke && strokeW > 0 && strokeStyle !== 'none') drawStroke();
    };

    if (shape === 'square' || shape === 'rect') {
      pushFillStroke(
        () => builder.pushRect(cx,cy,w,h,fill),
        () => { if (stroke) builder.pushRectStroke(cx,cy,w,h,strokeW,stroke); }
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
        () => builder.pushEllipse(cx,cy,hw,hh,fill,32),
        () => { if (stroke) { if (strokeStyle && strokeStyle !== 'solid') { // approximate dashed ellipse by polyline
            const pts: Array<{x:number;y:number}> = [];
            for (let i=0;i<=48;i++){ const a=i/48*Math.PI*2; pts.push({x:cx+Math.cos(a)*hw,y:cy+Math.sin(a)*hh}); }
            builder.pushDashedPolyline(pts, strokeW, stroke, (edgeDashPatternFor(strokeStyle, strokeW) || [4,2]).map(v=>Math.max(0.5,v*strokeW)));
          } else builder.pushEllipseStroke(cx,cy,hw,hh,strokeW,stroke,48); } }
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
    for (let i = 0; i < n; i += 8) {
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
  function glDrawPrepared(gl: WebGLRenderingContext, prog: GlProg, vbo: WebGLBuffer, vertCount: number, m: GraphCameraMapping, useTex: boolean, tex?: WebGLTexture | null, firstVert = 0, mode: number = -1, pointSize = 1) {
    if (!vertCount) return;
    gl.useProgram(prog.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = 8 * 4;
    gl.enableVertexAttribArray(prog.aPos);
    gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(prog.aColor);
    gl.vertexAttribPointer(prog.aColor, 4, gl.FLOAT, false, stride, 2 * 4);
    gl.enableVertexAttribArray(prog.aUv);
    gl.vertexAttribPointer(prog.aUv, 2, gl.FLOAT, false, stride, 6 * 4);
    const u = clipUniformForVertexRange(m);
    gl.uniform4f(prog.uClip, u.sx, u.sy, u.tx, u.ty);
    gl.uniform1f(prog.uUseTex, useTex ? 1 : 0);
    gl.uniform1f(prog.uPointSize, pointSize);
    if (useTex && tex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.uTex, 0);
    }
    gl.drawArrays(mode >= 0 ? mode : gl.TRIANGLES, firstVert, vertCount);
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
    // Premultiplied tint (a,a,a,a): the texture is premultiplied and the
    // shader/blend output is premultiplied, so scaling by opacity must scale
    // rgb and alpha alike. A straight (1,1,1,a) tint leaves rgb at full
    // brightness when alpha < 1.
    const c: [number,number,number,number] = [alpha,alpha,alpha,alpha];
    builder.pushVert(x, y, c, 0, 0);
    builder.pushVert(x+w, y, c, 1, 0);
    builder.pushVert(x+w, y+h, c, 1, 1);
    builder.pushVert(x, y, c, 0, 0);
    builder.pushVert(x+w, y+h, c, 1, 1);
    builder.pushVert(x, y+h, c, 0, 1);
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
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied alpha canvas
    const c = bg || [0,0,0,0];
    gl.clearColor(c[0], c[1], c[2], c[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function glRenderTexturedQuads(m: GraphCameraMapping, quads: Array<{tex: TextTex; x:number; y:number; anchor:string; baseline:string; scale:number; alpha:number}>) {
    if (!graphGl.gl || !graphGl.prog || !quads.length) {
      // keep retained segment empty
      if (graphGl.textSeg.data && graphGl.textSeg.data.length > 0) {
        const b = new GlMeshBuilder();
        glUploadSeg(graphGl.textSeg, graphGl.gl!, b, 'text-empty');
      }
      graphGl.lastTextBatches = [];
      return;
    }
    // Batch by texture but upload as one retained buffer (content-diffed / range-updated).
    const byTex = new Map<WebGLTexture, Array<any>>();
    const order: WebGLTexture[] = [];
    for (const q of quads) {
      let arr = byTex.get(q.tex.tex);
      if (!arr) { arr = []; byTex.set(q.tex.tex, arr); order.push(q.tex.tex); }
      arr.push(q);
    }
    const b = new GlMeshBuilder();
    const batches: Array<{tex: WebGLTexture; startVert: number; vertCount: number}> = [];
    for (const tex of order) {
      const arr = byTex.get(tex)!;
      const startVert = b.len / 8;
      for (const q of arr) graphGlDrawText(b, q.tex, q.x, q.y, q.anchor, q.baseline, q.scale, q.alpha);
      const vertCount = (b.len / 8) - startVert;
      if (vertCount > 0) batches.push({ tex, startVert, vertCount });
    }
    glUploadSeg(graphGl.textSeg, graphGl.gl, b, 'text');
    graphGl.lastTextBatches = batches;
    if (!graphGl.textSeg.vbo || graphGl.textSeg.vertCount <= 0) return;
    for (const batch of batches) {
      glDrawPrepared(graphGl.gl, graphGl.prog!, graphGl.textSeg.vbo, batch.vertCount, m, true, batch.tex, batch.startVert);
    }
  }

  function glUploadSeg(seg: GlBufSeg, gl: WebGLRenderingContext, builder: GlMeshBuilder, key: string): boolean {
    noteGlSegBounds(key, builder);
    const data = builder.toFloat32Array();
    if (!seg.vbo) seg.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, seg.vbo);
    if (seg.data && seg.gpuBytes >= data.byteLength && seg.data.length === data.length) {
      // Retained buffer: find changed range and upload only that range.
      let first = -1;
      let last = -1;
      const prev = seg.data;
      for (let i = 0; i < data.length; i++) {
        if (data[i] !== prev[i]) { if (first === -1) first = i; last = i; }
      }
      if (first === -1) {
        // Content identical - skip GPU upload, keep retained buffer.
        seg.key = key;
        seg.vertCount = data.length / 8;
        return false;
      }
      // Update only the changed float range.
      gl.bufferSubData(gl.ARRAY_BUFFER, first * 4, data.subarray(first, last + 1));
    } else if (seg.data && seg.gpuBytes >= data.byteLength) {
      // Buffer is big enough but vertex count changed: upload used range and draw only vertCount.
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    } else {
      // Grow/reallocate retained GPU buffer.
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      seg.gpuBytes = data.byteLength;
    }
    seg.data = data;
    seg.vertCount = data.length / 8;
    seg.key = key;
    return true;
  }

  function glEnsureVbo(seg: {vbo: WebGLBuffer|null}, gl: WebGLRenderingContext): WebGLBuffer {
    if (!seg.vbo) seg.vbo = gl.createBuffer();
    return seg.vbo!;
  }

  function graphGlSceneFingerprint() {
    // Cheap numeric fingerprint of render-relevant state. Used to skip rebuilds on pan-only frames.
    let h = 2166136261 >>> 0;
    const mix = (v: number) => { h ^= (v | 0); h = Math.imul(h, 16777619) >>> 0; };
    const mixStr = (s: any) => {
      const str = s == null ? '' : String(s);
      mix(str.length);
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }
    };
    const s = state.settings || ({} as any);
    mix(state.nodes.length);
    mix(state.edges.length);
    mix((s.visibleRange?.start ?? -9999) | 0);
    mix((s.visibleRange?.end ?? -9999) | 0);
    mix(shouldShowLabels() ? 1 : 0);
    mixStr(s.canvasBgColor || '');
    mixStr(s.labelOutlineMode || '');
    mixStr(s.labelOutlineColor || '');
    mix(Number(s.labelOutlineWidth) || 0);
    mixStr(s.gridMode || '');
    mix((Number(s.gridSizeX) || 0) * 10);
    mix((Number(s.gridSizeY) || 0) * 10);
    mixStr(s.gridColor || '');
    // The grid mesh is rebuilt from the geometry the SVG pass measured. On the
    // first paint that geometry is still empty (the grid layer measures after
    // the camera is applied), so include grid presence so the empty->ready
    // transition forces a rebuild. Do NOT include pan-varying extents/line
    // counts: grid changes every camera move and is rebuilt by the camera-only
    // path anyway; including it would defeat the camera-only/FBO pan fast path
    // and recreate point/edge buffers on every pan/zoom.
    const grid = (typeof getWebglGridGeom === 'function') ? getWebglGridGeom() : null;
    mix(grid ? 1 : -7);
    mix((Number(s.edgeArrowScale) || 0) * 1000);
    mix((renderScale || 1) * 1000);
    // The floating render origin rebases every vertex into rawRenderX/Y space.
    // It moves whenever the camera crosses an origin cell (Fit, pan, jump), and
    // the node/edge world coordinates do NOT change when it does — so without
    // this the "scene unchanged" fast path treated the rebase as a pure camera
    // move and redrew stale vertices. At 1e6+ world coordinates those stale
    // locals are huge and the whole scene vanished until an edit forced a
    // rebuild (the large-coordinate render loss).
    mix((Number(renderOriginX) || 0) | 0);
    mix((Number(renderOriginY) || 0) | 0);
    // graphDefaults affects node/edge visual resolution (weight viz, defaults, etc.)
    try { mixStr(JSON.stringify(s.graphDefaults || {})); } catch { mixStr(String(s.graphDefaults || '')); }
    // Selection is handled separately (fast selection-only path) to avoid full rebuilds.
    // nodes
    const nodes = state.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const n: any = nodes[i];
      mixStr(n.id);
      mix((Number(n.x) * 10) | 0);
      mix((Number(n.y) * 10) | 0);
      mix((Number(n.width ?? n.w ?? 50) * 10) | 0);
      mix((Number(n.height ?? n.h ?? 50) * 10) | 0);
      mixStr(n.shape); mixStr(n.color); mixStr(n.strokeColor); mixStr(n.strokeStyle);
      mix((Number(n.strokeSize) || 0) * 10);
      mixStr(n.label); mixStr(n.labelPosition); mixStr(n.labelColor); mixStr(n.labelFont);
      mix((Number(n.labelSize) || 0) * 10);
    }
    // edges
    const edges = state.edges;
    const fpVC: any = (typeof newVisualCache === 'function') ? newVisualCache() : null;
    for (let i = 0; i < edges.length; i++) {
      const e: any = edges[i];
      // Everything edgeRenderStyle()/edgePath() read for the drawn geometry.
      // Missing fields here meant a style edit matched the previous fingerprint,
      // so the retained buffers were reused and the change never reached the
      // canvas until some unrelated edit forced a rebuild.
      const v: any = edgeRenderStyleC ? edgeRenderStyleC(e, fpVC) : edgeRenderStyle(e);
      mixStr(e.id); mixStr(e.from); mixStr(e.to);
      mixStr(e.direction); mixStr(e.directed ? 1 : 0);
      mixStr(v.color); mixStr(v.strokeStyle); mix((Number(v.strokeSize) || 0) * 10);
      mixStr(v.label); mixStr(v.labelColor); mix((Number(v.labelSize) || 0) * 10); mixStr(v.labelFont);
      mixStr(e.label); mix((Number(e.weight) || 0) * 1000);
      mix((Number(v.arrowSize) || 0) * 10);
      mixStr(e.type);
    }
    // Zoom/pan: camera-only fast path handles uniform+grid; do NOT rebuild scene geometry on zoom.
    // Draft overlays (edge draft / selection draft) are NOT part of this key:
    // they only affect the overlay segment, which has a draft-only fast path in
    // graphGlRender. Mixing them in here forced a full O(N+E) scene rebuild on
    // every pointermove of a rubber-band/lasso/edge-draft drag.
    // camera/viewport keys are handled separately (pan fast path)
        return (h >>> 0).toString(36) + ':' + nodes.length + ':' + edges.length;
  }


  function graphGlEnsureSceneFbo(gl: WebGLRenderingContext, w: number, h: number): boolean {
    const g: any = graphGl as any;
    try {
      if (typeof gl.createFramebuffer !== 'function' || typeof gl.bindFramebuffer !== 'function') return false;
      const maxTex = Math.min(8192, (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096);
      const tw = Math.max(2, Math.min(maxTex, Math.floor(w)));
      const th = Math.max(2, Math.min(maxTex, Math.floor(h)));
      if (g.sceneFbo && g.sceneTex && g.sceneFboW === tw && g.sceneFboH === th) return true;
      try { if (g.sceneTex) gl.deleteTexture(g.sceneTex); } catch {}
      try { if (g.sceneFbo) gl.deleteFramebuffer(g.sceneFbo); } catch {}
      const tex = gl.createTexture();
      const fbo = gl.createFramebuffer();
      if (!tex || !fbo) { g.sceneFbo = null; g.sceneTex = null; g.sceneFboW = 0; g.sceneFboH = 0; return false; }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (!ok) {
        try { gl.deleteTexture(tex); } catch {}
        try { gl.deleteFramebuffer(fbo); } catch {}
        g.sceneFbo = null; g.sceneTex = null; g.sceneFboW = 0; g.sceneFboH = 0;
        return false;
      }
      g.sceneFbo = fbo;
      g.sceneTex = tex;
      g.sceneFboW = tw;
      g.sceneFboH = th;
      g.sceneCamKey = '';
      return true;
    } catch {
      g.sceneFbo = null; g.sceneTex = null; g.sceneFboW = 0; g.sceneFboH = 0; g.sceneValid = false;
      return false;
    }
  }

  function graphGlSceneFboMargin(): number {
    // 1.5x => 25% viewport margin on each side for pan reuse.
    return 1.5;
  }

  function graphGlMakeFboMapping(m: GraphCameraMapping, fboW: number, fboH: number): GraphCameraMapping {
    const fboLogicalW = fboW / m.dpr;
    const fboLogicalH = fboH / m.dpr;
    const dx = (fboLogicalW - m.vpW) / 2;
    const dy = (fboLogicalH - m.vpH) / 2;
    return {
      ...m,
      vpW: fboLogicalW,
      vpH: fboLogicalH,
      tx: m.tx + dx,
      ty: m.ty + dy,
      clipScaleX: 2 / fboLogicalW,
      clipScaleY: -2 / fboLogicalH,
      clipTx: -1,
      clipTy: 1,
    };
  }

  function graphGlRenderSceneToFbo(m: GraphCameraMapping): boolean {
    const gl = graphGl.gl; const prog = graphGl.prog;
    if (!gl || !prog) return false;
    const g: any = graphGl as any;
    try {
    const margin = graphGlSceneFboMargin();
    const fboW = Math.ceil(m.vpW * m.dpr * margin);
    const fboH = Math.ceil(m.vpH * m.dpr * margin);
    if (!graphGlEnsureSceneFbo(gl, fboW, fboH)) return false;
    const fboM = graphGlMakeFboMapping(m, g.sceneFboW, g.sceneFboH);

    gl.bindFramebuffer(gl.FRAMEBUFFER, g.sceneFbo);
    gl.viewport(0, 0, g.sceneFboW, g.sceneFboH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // Clear transparent; the screen blit will composite over the canvas background.
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Avoid feedback loop: graphGlBlitSceneFbo() leaves sceneTex bound on TEXTURE0 for
    // sampling. If we then render into the FBO that owns sceneTex while it is still
    // bound, solid (non-textured) draws trigger undefined feedback-loop behavior and
    // can silently disappear (edges vanish while nodes/textured quads remain).
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);

    // Draw retained scene into FBO (grid excluded - drawn live on top/below as needed).
    gl.useProgram(prog.prog);
    const pointMode = !!(graphGl as any).lastPointMode;
    // edges
    if (graphGl.edgesSeg.vbo && graphGl.edgesSeg.vertCount > 0) {
      glDrawPrepared(gl, prog, graphGl.edgesSeg.vbo, graphGl.edgesSeg.vertCount, fboM, false, null, 0, pointMode ? gl.LINES : gl.TRIANGLES, 1);
    }
    if (pointMode) {
      if (graphGl.nodeSolidSeg.vbo && graphGl.nodeSolidSeg.vertCount > 0) {
        const psize = Math.max(1, Math.min(64, Math.round(fboM.scale * 50 * (graphGl.lastDpr || 1))));
        glDrawPrepared(gl, prog, graphGl.nodeSolidSeg.vbo, graphGl.nodeSolidSeg.vertCount, fboM, false, null, 0, gl.POINTS, psize);
      }
    } else {
      if (graphGl.nodeQuadSeg.vbo && graphGl.nodeQuadSeg.vertCount > 0 && graphGl.lastQuadVisibleBySlot) {
        const nodeCount = graphGl.lastNodeCount;
        const quadTexBySlot = graphGl.lastQuadTexBySlot;
        const quadVisibleBySlot = graphGl.lastQuadVisibleBySlot;
        let i = 0;
        while (i < nodeCount) {
          const tex = quadTexBySlot[i];
          if (!tex || !quadVisibleBySlot[i]) { i++; continue; }
          let j = i + 1;
          while (j < nodeCount && quadTexBySlot[j] === tex && quadVisibleBySlot[j]) j++;
          const startVert = i * 6;
          const vertCount = (j - i) * 6;
          glDrawPrepared(gl, prog, graphGl.nodeQuadSeg.vbo!, vertCount, fboM, true, tex, startVert);
          i = j;
        }
      }
      if (graphGl.nodeSolidSeg.vbo && graphGl.nodeSolidSeg.vertCount > 0) glDrawPrepared(gl, prog, graphGl.nodeSolidSeg.vbo, graphGl.nodeSolidSeg.vertCount, fboM, false, null);
      const textPlateSeg: GlBufSeg | null = (graphGl as any).textPlateSeg || null;
      if (textPlateSeg && textPlateSeg.vbo && textPlateSeg.vertCount > 0) glDrawPrepared(gl, prog, textPlateSeg.vbo, textPlateSeg.vertCount, fboM, false, null);
      if (graphGl.textSeg.vbo && graphGl.textSeg.vertCount > 0 && graphGl.lastTextBatches && graphGl.lastTextBatches.length) {
        for (const batch of graphGl.lastTextBatches) {
          glDrawPrepared(gl, prog, graphGl.textSeg.vbo, batch.vertCount, fboM, true, batch.tex, batch.startVert);
        }
      }
    }
    if (!pointMode && graphGl.overlaySeg.vbo && graphGl.overlaySeg.vertCount > 0) glDrawPrepared(gl, prog, graphGl.overlaySeg.vbo, graphGl.overlaySeg.vertCount, fboM, false, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // Restore screen viewport (FBO render changed it).
    syncGraphGlCanvasSize();
    gl.viewport(0, 0, graphGl.canvas!.width, graphGl.canvas!.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    g.sceneCamKey = graphGl.lastCameraKey;
    g.sceneCamTx = m.tx;
    g.sceneCamTy = m.ty;
    g.sceneCamScale = m.scale;
    g.sceneCamVpW = m.vpW;
    g.sceneCamVpH = m.vpH;
    g.sceneCamDpr = m.dpr;
    g.sceneFboLogicalW = g.sceneFboW / m.dpr;
    g.sceneFboLogicalH = g.sceneFboH / m.dpr;
    g.sceneValid = true;
    return true;
    } catch {
      try { gl.bindFramebuffer((gl as any).FRAMEBUFFER || 0x8D40, null); } catch {}
      try { if (graphGl.canvas) { syncGraphGlCanvasSize(); gl.viewport(0, 0, graphGl.canvas.width, graphGl.canvas.height); } } catch {}
      g.sceneValid = false;
      return false;
    }
  }

  function graphGlCanBlitSceneFbo(m: GraphCameraMapping): boolean {
    const g: any = graphGl as any;
    if (!graphGl.gl || !graphGl.prog || !g.sceneFbo || !g.sceneTex || !g.sceneValid) return false;
    if (g.sceneCamScale !== m.scale || g.sceneCamVpW !== m.vpW || g.sceneCamVpH !== m.vpH || g.sceneCamDpr !== m.dpr) return false;
    const dxMargin = (g.sceneFboLogicalW - m.vpW) / 2;
    const dyMargin = (g.sceneFboLogicalH - m.vpH) / 2;
    const txRef = g.sceneCamTx as number;
    const tyRef = g.sceneCamTy as number;
    const u0 = ((0 - m.tx + txRef) + dxMargin) / g.sceneFboLogicalW;
    const u1 = ((m.vpW - m.tx + txRef) + dxMargin) / g.sceneFboLogicalW;
    const vTop = 1 - ((0 - m.ty + tyRef) + dyMargin) / g.sceneFboLogicalH;
    const vBot = 1 - ((m.vpH - m.ty + tyRef) + dyMargin) / g.sceneFboLogicalH;
    const minU = Math.min(u0, u1), maxU = Math.max(u0, u1);
    const minV = Math.min(vTop, vBot), maxV = Math.max(vTop, vBot);
    const eps = 0.001;
    return !(minU < -eps || maxU > 1 + eps || minV < -eps || maxV > 1 + eps);
  }

  function graphGlBlitSceneFbo(m: GraphCameraMapping): boolean {
    const gl = graphGl.gl; const prog = graphGl.prog;
    const g: any = graphGl as any;
    if (!graphGlCanBlitSceneFbo(m)) return false;

    const dxMargin = (g.sceneFboLogicalW - m.vpW) / 2;
    const dyMargin = (g.sceneFboLogicalH - m.vpH) / 2;
    const txRef = g.sceneCamTx as number;
    const tyRef = g.sceneCamTy as number;
    const u0 = ((0 - m.tx + txRef) + dxMargin) / g.sceneFboLogicalW;
    const u1 = ((m.vpW - m.tx + txRef) + dxMargin) / g.sceneFboLogicalW;
    const vTop = 1 - ((0 - m.ty + tyRef) + dyMargin) / g.sceneFboLogicalH;
    const vBot = 1 - ((m.vpH - m.ty + tyRef) + dyMargin) / g.sceneFboLogicalH;

    // Draw fullscreen quad into the already-prepared screen framebuffer.
    const rs = glRs();
    const x0 = (0 - m.tx) * rs / m.scale;
    const y0 = (0 - m.ty) * rs / m.scale;
    const x1 = (m.vpW - m.tx) * rs / m.scale;
    const y1 = (m.vpH - m.ty) * rs / m.scale;

    const data = new Float32Array([
      x0,y0, 1,1,1,1, u0,vTop,
      x1,y0, 1,1,1,1, u1,vTop,
      x1,y1, 1,1,1,1, u1,vBot,
      x0,y0, 1,1,1,1, u0,vTop,
      x1,y1, 1,1,1,1, u1,vBot,
      x0,y1, 1,1,1,1, u0,vBot,
    ]);

    gl.useProgram(prog.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, graphGl.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    const stride = 8 * 4;
    gl.enableVertexAttribArray(prog.aPos);
    gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(prog.aColor);
    gl.vertexAttribPointer(prog.aColor, 4, gl.FLOAT, false, stride, 2 * 4);
    gl.enableVertexAttribArray(prog.aUv);
    gl.vertexAttribPointer(prog.aUv, 2, gl.FLOAT, false, stride, 6 * 4);
    const u = graphGlClipUniform(m);
    gl.uniform4f(prog.uClip, u.sx, u.sy, u.tx, u.ty);
    gl.uniform1f(prog.uUseTex, 1);
    gl.uniform1f(prog.uPointSize, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.sceneTex);
    gl.uniform1i(prog.uTex, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }

  function graphGlPresentScene(m: GraphCameraMapping): void {
    const gl = graphGl.gl; const prog = graphGl.prog;
    if (!gl || !prog) return;
    if (graphGlRenderSceneToFbo(m)) {
      // Screen was cleared by caller; draw grid live, then blit cached scene.
      if (graphGl.gridSeg.vbo && graphGl.gridSeg.vertCount > 0) glDrawPrepared(gl, prog, graphGl.gridSeg.vbo, graphGl.gridSeg.vertCount, m, false, null);
      graphGlBlitSceneFbo(m);
      return;
    }
    graphGlDrawRetained(m);
  }

  function graphGlDrawRetained(m: GraphCameraMapping) {
    const gl = graphGl.gl; const prog = graphGl.prog;
    if (!gl || !prog) return;
    gl.useProgram(prog.prog);
    const pointMode = !!(graphGl as any).lastPointMode;
    // grid
    if (graphGl.gridSeg.vbo && graphGl.gridSeg.vertCount > 0) { currentSegKey = 'grid'; glDrawPrepared(gl, prog, graphGl.gridSeg.vbo, graphGl.gridSeg.vertCount, m, false, null); }
    // edges
    if (graphGl.edgesSeg.vbo && graphGl.edgesSeg.vertCount > 0) {
      currentSegKey = pointMode ? 'edges-lines' : 'edges';
      glDrawPrepared(gl, prog, graphGl.edgesSeg.vbo, graphGl.edgesSeg.vertCount, m, false, null, 0, pointMode ? gl.LINES : gl.TRIANGLES, 1);
    }
    if (pointMode) {
      // nodes as GL_POINTS (no textured quads / no thick node meshes)
      if (graphGl.nodeSolidSeg.vbo && graphGl.nodeSolidSeg.vertCount > 0) {
        const psize = Math.max(1, Math.min(64, Math.round(m.scale * 50 * (graphGl.lastDpr || 1)))); // ~node diameter in device px
        currentSegKey = 'nodes-points';
        glDrawPrepared(gl, prog, graphGl.nodeSolidSeg.vbo, graphGl.nodeSolidSeg.vertCount, m, false, null, 0, gl.POINTS, psize);
      }
    } else {
      // node atlas quads
      if (graphGl.nodeQuadSeg.vbo && graphGl.nodeQuadSeg.vertCount > 0 && graphGl.lastQuadVisibleBySlot) {
        const nodeCount = graphGl.lastNodeCount;
        const quadTexBySlot = graphGl.lastQuadTexBySlot;
        const quadVisibleBySlot = graphGl.lastQuadVisibleBySlot;
        let i = 0;
        while (i < nodeCount) {
          const tex = quadTexBySlot[i];
          if (!tex || !quadVisibleBySlot[i]) { i++; continue; }
          let j = i + 1;
          while (j < nodeCount && quadTexBySlot[j] === tex && quadVisibleBySlot[j]) j++;
          const startVert = i * 6;
          const vertCount = (j - i) * 6;
          currentSegKey = 'node-quads';
          glDrawPrepared(gl, prog, graphGl.nodeQuadSeg.vbo!, vertCount, m, true, tex, startVert);
          i = j;
        }
      }
      // fallback node solid shapes + plates
      if (graphGl.nodeSolidSeg.vbo && graphGl.nodeSolidSeg.vertCount > 0) { currentSegKey = pointMode ? 'nodes-points' : 'nodes-solid'; glDrawPrepared(gl, prog, graphGl.nodeSolidSeg.vbo, graphGl.nodeSolidSeg.vertCount, m, false, null); }
      // text plates
      const textPlateSeg: GlBufSeg | null = (graphGl as any).textPlateSeg || null;
      if (textPlateSeg && textPlateSeg.vbo && textPlateSeg.vertCount > 0) { currentSegKey = 'text-plates'; glDrawPrepared(gl, prog, textPlateSeg.vbo, textPlateSeg.vertCount, m, false, null); }
      // text glyphs
      if (graphGl.textSeg.vbo && graphGl.textSeg.vertCount > 0 && graphGl.lastTextBatches && graphGl.lastTextBatches.length) {
        for (const batch of graphGl.lastTextBatches) {
          currentSegKey = 'text';
          glDrawPrepared(gl, prog, graphGl.textSeg.vbo, batch.vertCount, m, true, batch.tex, batch.startVert);
        }
      }
    }
    // overlay (selection/drag) - triangles (skipped in point LOD mode)
    if (!pointMode && graphGl.overlaySeg.vbo && graphGl.overlaySeg.vertCount > 0) { currentSegKey = (graphGl.overlaySeg.key || 'overlay'); glDrawPrepared(gl, prog, graphGl.overlaySeg.vbo, graphGl.overlaySeg.vertCount, m, false, null); }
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

  function graphGlRender(camera: any = currentCamera()) {
    if (requestedRenderBackend() !== 'webgl') return;
    if (!ensureGraphGlReady()) return;
    const gl = graphGl.gl!, prog = graphGl.prog!;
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
      const prevBulk = !!(graphGl as any).lastBulk;
      const bulkChanged = ((graphGl as any).lastSelNodeKey !== undefined) && (bulk !== prevBulk);

      // Fast path: on camera-only (pan/zoom, scene unchanged) skip geometry rebuilds
      // and redraw retained buffers with the new uniform.
      const cameraKey = `${m.tx.toFixed(3)}|${m.ty.toFixed(3)}|${m.scale.toFixed(6)}|${m.vpW}|${m.vpH}|${m.dpr}`;
      const zoomKey = `${m.scale.toFixed(6)}|${m.vpW}|${m.vpH}|${m.dpr}`;
      // Zoomed-out LOD: same threshold family as nodeHitGeometry (shape radius < 3px).
      const nodePointMode = (m.scale * 25) < 3;
      (graphGl as any).lastPointMode = nodePointMode;
      // Re-rasterize text only when zooming IN past a bucket (zooming out keeps sharp downscale).
      const textZoomBucket = Math.round(Math.log2(Math.max(0.01, m.scale * ((graphGl.lastDpr || 1)))) * 4);
      const textNeedsReraster = !nodePointMode && textZoomBucket > (((graphGl as any).lastTextZoomBucket ?? -999) as number);
      // Cheap scene-key guard: skip the O(N+E) fingerprint scan on camera-only
      // frames (zoom/pan) when no graph/style/origin/draft change happened.
      // Includes a numeric node-geometry hash so position/size drags (which do not
      // bump graphRev) still invalidate the cached full fingerprint.
      const vrS = (state.settings as any)?.visibleRange;
      let geomHash = 0;
      const _nodesForKey: any[] = state.nodes;
      for (let _ni = 0; _ni < _nodesForKey.length; _ni++) {
        const _nd: any = _nodesForKey[_ni];
        geomHash = (Math.imul(geomHash, 31) + (((_nd.x || 0) * 10) | 0)) | 0;
        geomHash = (Math.imul(geomHash, 31) + (((_nd.y || 0) * 10) | 0)) | 0;
        // Node size lives in width/height (or w/h) — an earlier `size` read was
        // always 0 and silently missed size-only geometry drags.
        geomHash = (Math.imul(geomHash, 31) + (((Number(_nd.width ?? _nd.w) || 0) * 10) | 0)) | 0;
        geomHash = (Math.imul(geomHash, 31) + (((Number(_nd.height ?? _nd.h) || 0) * 10) | 0)) | 0;
        const _shape = _nd.shape || '';
        geomHash = (Math.imul(geomHash, 31) + _shape.length) | 0;
      }
      const cheapSceneKey = `${graphRev}|${(typeof styleRev!=='undefined'?styleRev:0)}|${renderScale}|${renderOriginX}|${renderOriginY}|${shouldShowLabels()?1:0}|${nodePointMode?'P':'N'}|${vrS?.start??-9999}|${vrS?.end??-9999}|${state.nodes.length}|${state.edges.length}|${geomHash}`;
      const gAny: any = graphGl as any;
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
      if (cheapSceneKey === gAny.lastCheapSceneKey && gAny.lastSceneKeyFull) {
        sceneKey = gAny.lastSceneKeyFull;
      } else {
        const cheapBaseKey = cheapSceneKey.slice(0, cheapSceneKey.lastIndexOf('|'));
        const posOnlyChange = !!gAny.lastSceneKeyFull && gAny.lastCheapBaseKey === cheapBaseKey && gAny.lastGeomHash !== geomHash;
        if (posOnlyChange) {
          // Position/size-only mutation (node drag, gizmo gesture, nudge — these
          // bypass queueRender and touch nothing else): skip the O(N+E)
          // fingerprint scan; the rebuild below reads live state regardless of
          // the key, and the next static frame fingerprints normally.
          sceneKey = 'G:' + cheapSceneKey;
        } else {
          sceneKey = graphGlSceneFingerprint() + '|' + (nodePointMode ? 'P' : 'N');
        }
        gAny.lastCheapSceneKey = cheapSceneKey;
        gAny.lastCheapBaseKey = cheapBaseKey;
        gAny.lastGeomHash = geomHash;
        gAny.lastSceneKeyFull = sceneKey;
      }
      const selNodeChanged = selNodeKey !== (graphGl as any).lastSelNodeKey;
      const selEdgeChanged = selEdgeKey !== (graphGl as any).lastSelEdgeKey;
      const selChanged = selNodeChanged || selEdgeChanged;
      const draftChanged = draftKey !== gAny.lastDraftKey;
      const dataSame = sceneKey === graphGl.lastSceneKey;
      const cameraSame = cameraKey === graphGl.lastCameraKey;

      const repaintOnly = dataSame && !draftChanged && !selChanged && !textNeedsReraster && cameraSame;
      if (repaintOnly && !gAny.screenDirty) {
        // Nothing changed and the canvas already shows this exact frame: issue
        // no GL commands. The drawing buffer is not preserved, so any draw
        // here (even a clear) would present a fresh frame for nothing.
        return;
      }
      // The canvas is transparent (alpha:true, premultiplied). Filling it with
      // an opaque canvasBgColor here would paint over the CSS grid and replace
      // the themed background with a flat colour; the DOM grid layer already
      // owns the background, exactly like the SVG backend. Clear to transparent.
      graphGlClear();
      gAny.screenDirty = false;
      if (repaintOnly) {
        graphGlDrawRetained(m);
        return;
      }
      if (dataSame && draftChanged && !selChanged && !textNeedsReraster) {
        // Draft-only change: rebuild just the overlay segment and redraw the
        // retained scene. Camera may also have moved (drag out a rubber band
        // while panning): retained buffers are camera-independent, so the
        // direct redraw lands at the current camera.
        graphGl.lastCameraKey = cameraKey;
        graphGl.lastZoomKey = zoomKey;
        gAny.lastDraftKey = draftKey;
        gAny.sceneValid = false;
        const ob = new GlMeshBuilder();
        buildGraphGlOverlay(ob, m, rs, inv);
        glUploadSeg(graphGl.overlaySeg, gl, ob, 'overlay');
        graphGlDrawRetained(m);
        return;
      }
      if (dataSame && !draftChanged && !selChanged && !textNeedsReraster && !cameraSame) {
        // Camera moved (pan/zoom) but scene data unchanged.
        // Fast path: for pure pan, blit the cached scene FBO (no 486k-vert redraw).
        const purePan = gAny.sceneCamScale === m.scale && gAny.sceneCamVpW === m.vpW && gAny.sceneCamVpH === m.vpH && gAny.sceneCamDpr === m.dpr;
        graphGl.lastCameraKey = cameraKey;
        graphGl.lastZoomKey = zoomKey;
        // Grid geometry is updated by updateGridBackground() (apron-bounded). Rebuild
        // the GL vertex buffer only when the grid key actually changes (zoom/decimation,
        // render origin, or apron crossing) — not on every pan frame. No resolution/DPR
        // change on pan.
        const grid = (typeof getWebglGridGeom === 'function') ? getWebglGridGeom() : null;
        const gridBuildKey = grid ? `${(grid as any).__key || ''}|${inv.toFixed(6)}` : 'none';
        if (gridBuildKey !== (graphGl as any).lastGridBuildKey) {
          const b = new GlMeshBuilder();
          if (grid) {
            const minor = parseCssColorToRgba(grid.minorColor || 'rgba(148,163,184,0.105)', '#94a3b8');
            const major = parseCssColorToRgba(grid.majorColor || 'rgba(148,163,184,0.16)', '#94a3b8');
            const y0 = grid.y0, y1 = grid.y1, x0 = grid.x0, x1 = grid.x1;
            const lineW = Math.max(0.5, 1) * inv;
            const lineWMajor = Math.max(0.5, 1.25) * inv;
            for (const x of (grid.vMinor || [])) { b.pushLine(x, y0, x, y1, lineW, minor); }
            for (const y of (grid.hMinor || [])) { b.pushLine(x0, y, x1, y, lineW, minor); }
            for (const x of (grid.vMajor || [])) { b.pushLine(x, y0, x, y1, lineWMajor, major); }
            for (const y of (grid.hMajor || [])) { b.pushLine(x0, y, x1, y, lineWMajor, major); }
          }
          glUploadSeg(graphGl.gridSeg, gl, b, gridBuildKey);
          (graphGl as any).lastGridBuildKey = gridBuildKey;
        }
        if (purePan && graphGlCanBlitSceneFbo(m)) {
          // Pure pan: no resolution/buffer changes; draw cached grid + blit cached scene FBO.
          if (graphGl.gridSeg.vbo && graphGl.gridSeg.vertCount > 0) glDrawPrepared(gl, prog, graphGl.gridSeg.vbo, graphGl.gridSeg.vertCount, m, false, null);
          graphGlBlitSceneFbo(m);
          return;
        }
        if (purePan) {
          // Pure pan but outside cached margin: refresh FBO (one full render) then blit.
          // Vertex buffers unchanged.
          if (graphGlRenderSceneToFbo(m)) {
            if (graphGl.gridSeg.vbo && graphGl.gridSeg.vertCount > 0) glDrawPrepared(gl, prog, graphGl.gridSeg.vbo, graphGl.gridSeg.vertCount, m, false, null);
            graphGlBlitSceneFbo(m);
            return;
          }
        }
        // Zoom/resize or FBO unavailable: direct draw (avoid oversized-FBO cost on zoom).
        // Store current camera as ref so the next pure-pan frame can detect "pure pan" and warm the FBO.
        gAny.sceneCamScale = m.scale;
        gAny.sceneCamVpW = m.vpW;
        gAny.sceneCamVpH = m.vpH;
        gAny.sceneCamDpr = m.dpr;
        gAny.sceneCamTx = m.tx;
        gAny.sceneCamTy = m.ty;
        gAny.sceneValid = false;
        graphGlDrawRetained(m);
        return;
      }

      // Scene/selection/text changed: cached FBO no longer matches.
      // Keep camera ref updated so the next pure-pan frame can warm the FBO.
      (graphGl as any).sceneValid = false;
      (graphGl as any).sceneCamScale = m.scale;
      (graphGl as any).sceneCamVpW = m.vpW;
      (graphGl as any).sceneCamVpH = m.vpH;
      (graphGl as any).sceneCamDpr = m.dpr;
      (graphGl as any).sceneCamTx = m.tx;
      (graphGl as any).sceneCamTy = m.ty;

      const selOnlyNode = dataSame && cameraSame && !textNeedsReraster && !nodePointMode && !draftChanged && selNodeChanged && !selEdgeChanged && !bulkChanged;
      const selOnlyEdge = dataSame && cameraSame && !textNeedsReraster && !nodePointMode && !draftChanged && selEdgeChanged && !selNodeChanged && !bulkChanged;
      const selOnly = selOnlyNode || selOnlyEdge;

      graphGl.lastSceneKey = sceneKey;
      graphGl.lastCameraKey = cameraKey;
      graphGl.lastZoomKey = zoomKey;
      (graphGl as any).lastTextZoomBucket = textZoomBucket;
      (graphGl as any).lastSelNodeKey = selNodeKey;
      (graphGl as any).lastSelEdgeKey = selEdgeKey;
      (graphGl as any).lastSelNodeIds = new Set(selectedNodes);
      (graphGl as any).lastSelEdgeIds = new Set(selectedEdges);
      (graphGl as any).lastBulk = bulk;
      gAny.lastDraftKey = draftKey;

      const localVC = newVisualCache();

      // --- Build edge data (needed for labels and edge rendering) ---
      // Edge geometry is camera-zoom-independent (widths/arrows scale with
      // renderScale, not the camera), so a zoom-in frame that only re-rasters
      // text reuses the previous tessellation instead of re-walking O(E).
      const edgeGeomReusable = dataSame && !selChanged && !draftChanged && !nodePointMode
        && !(graphGl as any).lastPointMode && Array.isArray(gAny.lastEdgeData) && gAny.lastEdgeDataKey === sceneKey;
      let edgeData: Array<{e:any; d:any; v:any; selected:boolean}> = [];
      if (edgeGeomReusable) {
        edgeData = gAny.lastEdgeData;
      } else if (!nodePointMode && !selOnlyNode) {
        for (const e of state.edges) {
          const a = nodeById(e.from), b = nodeById(e.to);
          if (!a || !b) continue;
          if (rangeActive && visIds && (!visIds.has(e.from) || !visIds.has(e.to))) continue;
          const d = edgePath(a,b,e, localVC, true);
          if (!d || d.kind === 'none') continue;
          const v = edgeRenderStyleC ? edgeRenderStyleC(e, localVC) : edgeRenderStyle(e);
          edgeData.push({ e, d, v, selected: selectedEdges.has(e.id) });
        }
        gAny.lastEdgeData = edgeData;
        gAny.lastEdgeDataKey = sceneKey;
      }

      // --- GRID (retained GPU buffer; CPU mesh rebuilt small, GPU upload content-diffed/range-only) ---
      if (!selOnly) {
        const grid = (typeof getWebglGridGeom === 'function') ? getWebglGridGeom() : null;
        const gridBuildKey = grid ? `${(grid as any).__key || ''}|${inv.toFixed(6)}` : 'none';
        if (gridBuildKey !== (graphGl as any).lastGridBuildKey) {
          const b = new GlMeshBuilder();
          if (grid) {
            const minor = parseCssColorToRgba(grid.minorColor || 'rgba(148,163,184,0.105)', '#94a3b8');
            const major = parseCssColorToRgba(grid.majorColor || 'rgba(148,163,184,0.16)', '#94a3b8');
            const y0 = grid.y0, y1 = grid.y1, x0 = grid.x0, x1 = grid.x1;
            const lineW = Math.max(0.5, 1) * inv;
            const lineWMajor = Math.max(0.5, 1.25) * inv;
            for (const x of (grid.vMinor || [])) { b.pushLine(x, y0, x, y1, lineW, minor); }
            for (const y of (grid.hMinor || [])) { b.pushLine(x0, y, x1, y, lineW, minor); }
            for (const x of (grid.vMajor || [])) { b.pushLine(x, y0, x, y1, lineWMajor, major); }
            for (const y of (grid.hMajor || [])) { b.pushLine(x0, y, x1, y, lineWMajor, major); }
          }
          glUploadSeg(graphGl.gridSeg, gl, b, gridBuildKey);
          (graphGl as any).lastGridBuildKey = gridBuildKey;
        }
      }

      if (nodePointMode) {
        // Zoomed out LOD: draw edges as GL_LINES and nodes as GL_POINTS only.
        // Skips textured node quads + text + triangle overlay passes.
        {
          const b = new GlMeshBuilder();
          const edges = state.edges;
          for (let i = 0; i < edges.length; i++) {
            const e: any = edges[i];
            const a = nodeById(e.from), bb = nodeById(e.to);
            if (!a || !bb) continue;
            if (rangeActive && visIds && (!visIds.has(e.from) || !visIds.has(e.to))) continue;
            const v = edgeRenderStyleC ? edgeRenderStyleC(e, localVC) : edgeRenderStyle(e);
            if (v.strokeStyle === 'none') continue;
            const color = parseCssColorToRgba(v.color || '#94a3b8', '#94a3b8');
            const pa = mapWorldToCss(m, a.x, a.y);
            const pb = mapWorldToCss(m, bb.x, bb.y);
            b.pushVert(pa.x, pa.y, color);
            b.pushVert(pb.x, pb.y, color);
          }
          glUploadSeg(graphGl.edgesSeg, gl, b, 'edges-lines');
        }
        {
          const b = new GlMeshBuilder();
          const nodes = state.nodes;
          for (let i = 0; i < nodes.length; i++) {
            const n: any = nodes[i];
            if (rangeActive && visIds && !visIds.has(n.id)) continue;
            const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
            const selected = selectedNodes.has(n.id);
            const color = parseCssColorToRgba(selected ? '#22d3ee' : (v.color || '#0ea5e9'), '#0ea5e9');
            const p = mapWorldToCss(m, n.x, n.y);
            b.pushVert(p.x, p.y, color);
          }
          glUploadSeg(graphGl.nodeSolidSeg, gl, b, 'nodes-points');
        }
        // Clear textured/text/overlay segments so retained draw doesn't show stale normal-mode data.
        if (graphGl.nodeQuadSeg.vertCount > 0 || graphGl.nodeQuadSeg.data || graphGl.nodeQuadSeg.key) {
          graphGl.nodeQuadSeg.data = null;
          graphGl.nodeQuadSeg.vertCount = 0;
          graphGl.nodeQuadSeg.key = '';
          graphGl.nodeQuadSeg.slots = 0;
          graphGl.nodeQuadSeg.nodeSlot = new Map();
          (graphGl.nodeQuadSeg as any)._hashes = null;
          graphGl.nodeQuadSeg.gpuBytes = 0;
          graphGl.lastQuadVisibleBySlot = null;
          graphGl.lastQuadTexBySlot = [];
          graphGl.lastNodeCount = 0;
        }
        if (graphGl.textSeg.vertCount > 0 || graphGl.textSeg.data || graphGl.textSeg.key) {
          const empty = new GlMeshBuilder();
          glUploadSeg(graphGl.textSeg, gl, empty, 'text-empty');
          graphGl.lastTextBatches = [];
        }
        const tps: GlBufSeg | null = (graphGl as any).textPlateSeg || null;
        if (tps && (tps.vertCount > 0 || tps.data || tps.key)) {
          const empty = new GlMeshBuilder();
          glUploadSeg(tps, gl, empty, 'text-plates-empty');
        }
        if (graphGl.overlaySeg.vertCount > 0 || graphGl.overlaySeg.data || graphGl.overlaySeg.key) {
          const empty = new GlMeshBuilder();
          glUploadSeg(graphGl.overlaySeg, gl, empty, 'overlay-empty');
        }

        graphGl.lastSceneKey = sceneKey;
        graphGl.lastCameraKey = cameraKey;
        graphGl.lastZoomKey = zoomKey;
        (graphGl as any).lastSelNodeKey = selNodeKey;
        (graphGl as any).lastSelEdgeKey = selEdgeKey;
        (graphGl as any).lastSelNodeIds = new Set(selectedNodes);
        (graphGl as any).lastSelEdgeIds = new Set(selectedEdges);
        (graphGl as any).lastBulk = bulk;
        graphGlPresentScene(m);
        try {
          const a11y = getGraphA11yLayer();
          if (a11y) a11y.textContent = `Graph (WebGL, zoomed out): ${state.nodes.length} nodes, ${state.edges.length} edges. Selected: ${selectedNodes.size} nodes, ${selectedEdges.size} edges.`;
        } catch {}
        return;
      }

      // --- EDGES (retained buffer, camera-independent in render-space) ---
      // Build every frame for correctness (edge endpoints follow nodes), but upload
      // only the changed range into the retained GPU buffer.
      // Skip when only node selection changed (edge geometry/style unaffected),
      // or when a zoom-raster frame reuses the camera-independent tessellation.
      if (!selOnlyNode && !edgeGeomReusable) {
        const b = new GlMeshBuilder();
        const selEdgeColor = parseCssColorToRgba(SEL_EDGE_COLOR, '#22d3ee');
        for (const ed of edgeData) {
          if (!ed.selected) continue;
          if (bulk) continue;
          const selW = Math.max(SEL_EDGE_MIN, (ed.v.strokeSize || 2) + SEL_EDGE_HALO) * rs;
          pushEdgePath(b, m, ed.d, selW, selEdgeColor, null);
          if (hasEdgeTip(ed.e, ed.d) && ed.d.tipX != null) {
            drawSelectionArrowHead(b, m, ed.d.tipX, ed.d.tipY, ed.d.arrowAngle, ed.v.arrowSize || DEFAULT_ARROW_SIZE, selEdgeColor);
          }
          if (hasEdgeStartTip(ed.e, ed.d) && ed.d.startTipX != null) {
            drawSelectionArrowHead(b, m, ed.d.startTipX, ed.d.startTipY, ed.d.startArrowAngle, ed.v.arrowSize || DEFAULT_ARROW_SIZE, selEdgeColor);
          }
        }
        for (const ed of edgeData) {
          const v = ed.v;
          const strokeSize = (v.strokeSize ?? 2.4);
          const color = parseCssColorToRgba(ed.selected && bulk ? SEL_EDGE_COLOR : v.color, '#94a3b8');
          if (v.strokeStyle !== 'none') {
            const dash = edgeDashPatternFor(v.strokeStyle, strokeSize);
            pushEdgePath(b, m, ed.d, cssLineWidth(m, strokeSize), color, dash);
          }
          if (hasEdgeTip(ed.e, ed.d) && ed.d.tipX != null) {
            drawArrowHead(b, m, ed.d.tipX, ed.d.tipY, ed.d.arrowAngle, v.arrowSize || DEFAULT_ARROW_SIZE, color);
          }
          if (hasEdgeStartTip(ed.e, ed.d) && ed.d.startTipX != null) {
            drawArrowHead(b, m, ed.d.startTipX, ed.d.startTipY, ed.d.startArrowAngle, v.arrowSize || DEFAULT_ARROW_SIZE, color);
          }
        }
        glUploadSeg(graphGl.edgesSeg, gl, b, 'edges');
      }

      // --- NODE ATLAS QUADS (retained buffer, per-node changed ranges) ---
      // Each node gets a fixed 6-vertex slot (48 floats). When a node changes, only
      // its slot is rewritten via bufferSubData. Full rebuild only on structure/order change.
      const nodeCount = state.nodes.length;
      const canReusePrevQuads = (selOnlyEdge || selOnlyNode) && !!graphGl.lastQuadTexBySlot && !!graphGl.lastQuadVisibleBySlot && graphGl.lastNodeCount === nodeCount;
      const quadTexBySlot: Array<WebGLTexture | null> = canReusePrevQuads
        ? (graphGl.lastQuadTexBySlot as Array<WebGLTexture | null>)
        : new Array(nodeCount).fill(null);
      const quadVisibleBySlot: Uint8Array = canReusePrevQuads
        ? (graphGl.lastQuadVisibleBySlot as Uint8Array)
        : new Uint8Array(nodeCount);
      const prevSelNodes: Set<string> | null = (graphGl as any).lastSelNodeIds || null;
      const selAffectedNodes: Set<string> | null = (selOnlyNode && prevSelNodes)
        ? (() => {
            const out = new Set<string>();
            for (const id of selectedNodes) { if (!prevSelNodes.has(id)) out.add(id); }
            for (const id of prevSelNodes) { if (!selectedNodes.has(id)) out.add(id); }
            return out;
          })()
        : null;
      graphGl.lastQuadTexBySlot = quadTexBySlot;
      graphGl.lastQuadVisibleBySlot = quadVisibleBySlot;
      graphGl.lastNodeCount = nodeCount;
      // Hash of the ordered id list — replacing an O(total-ids) string join that
      // ran on every rebuild frame. Two independent 32-bit hashes keep the
      // collision risk negligible.
      const nodeIdsHash = (() => {
        let h1 = 2166136261 >>> 0, h2 = 5381 >>> 0;
        for (let i = 0; i < state.nodes.length; i++) {
          const id = String((state.nodes[i] as any).id);
          for (let j = 0; j < id.length; j++) {
            const c = id.charCodeAt(j);
            h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
            h2 = (Math.imul(h2, 33) ^ c) >>> 0;
          }
          h1 = Math.imul(h1 ^ 44, 16777619) >>> 0; // separator between ids
          h2 = (Math.imul(h2, 33) ^ 44) >>> 0;
        }
        return h1.toString(36) + '-' + h2.toString(36);
      })();
      const nodeStructureKey = (canReusePrevQuads && selOnlyNode)
        ? (graphGl.nodeQuadSeg.key || `nq:${nodeCount}:${nodeIdsHash}`)
        : `nq:${nodeCount}:${nodeIdsHash}`;
      const quadFloatsPerNode = 6 * 8; // 6 verts * 8 floats
      let nodeQuadRebuilt = false;
      if (!(selOnlyEdge && canReusePrevQuads)) {
      if (graphGl.nodeQuadSeg.key !== nodeStructureKey || !graphGl.nodeQuadSeg.vbo || !graphGl.nodeQuadSeg.data || graphGl.nodeQuadSeg.slots !== nodeCount) {
        // Structure changed: rebuild full atlas quad buffer.
        const data = new Float32Array(nodeCount * quadFloatsPerNode);
        const nodeSlot = new Map<string, number>();
        for (let i = 0; i < nodeCount; i++) nodeSlot.set(String(state.nodes[i].id), i);
        graphGl.nodeQuadSeg.data = data;
        graphGl.nodeQuadSeg.nodeSlot = nodeSlot;
        graphGl.nodeQuadSeg.slots = nodeCount;
        graphGl.nodeQuadSeg.itemCount = nodeCount;
        graphGl.nodeQuadSeg.key = nodeStructureKey;
        graphGl.nodeQuadSeg.vertCount = nodeCount * 6;
        // mark all dirty by clearing per-node hashes stored on the segment
        (graphGl.nodeQuadSeg as any)._hashes = new Array(nodeCount).fill('');
        if (!graphGl.nodeQuadSeg.vbo) graphGl.nodeQuadSeg.vbo = gl.createBuffer();
        graphGl.nodeQuadSeg.gpuBytes = 0; // force full upload
        nodeQuadRebuilt = true;
      }
      const atlasObj = getShapeAtlas();
      if ((graphGl.nodeQuadSeg as any)._atlas !== atlasObj) {
        (graphGl.nodeQuadSeg as any)._atlas = atlasObj;
        (graphGl.nodeQuadSeg as any)._hashes = new Array(nodeCount).fill('');
      }
      const nodeHashes: string[] = (graphGl.nodeQuadSeg as any)._hashes || ((graphGl.nodeQuadSeg as any)._hashes = new Array(nodeCount).fill(''));
      if (nodeHashes.length !== nodeCount) { (graphGl.nodeQuadSeg as any)._hashes = new Array(nodeCount).fill(''); }
      const hashes: string[] = (graphGl.nodeQuadSeg as any)._hashes;
      const quadData = graphGl.nodeQuadSeg.data!;
      let anyQuadChanged = false;
      let firstChangedSlot = nodeCount;
      let lastChangedSlot = -1;

      const processNodeQuad = (i: number, n: any): void => {
        const visible = !(rangeActive && visIds && !visIds.has(n.id));
        const selected = selectedNodes.has(n.id);
        const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
        const shape = v.shape || 'circle';
        // Plain rect/square (no rounding) is cheaper/crisper as solid geometry than atlas texture.
        const isPlainRect = (shape === 'rect' || shape === 'square');
        const fillCss = v.color || '#0ea5e9';
        const strokeCss = (v.strokeStyle === 'none') ? 'transparent' : (v.strokeColor || '#e2e8f0');
        const strokeWWorld = (v.strokeStyle === 'none') ? 0 : (v.strokeSize ?? 2.2);
        const selRing = selected && !bulk;
        const pixelScale = m.scale * (graphGl.lastDpr || 1);
        const psBucket = Math.max(0.5, Math.min(4, Math.round(pixelScale * 4) / 4));
        // The slot stores the quad in RENDER space (world − floating origin), so
        // the hash must carry the same numbers: keying it on raw world x/y made
        // an origin rebase (Fit / pan across a 1e6-origin cell) look like "node
        // unchanged" and kept the stale — at 1e6+ coordinates, off-screen —
        // vertices, so only nodes the rebase happened to leave in place painted.
        const hash = visible ? `1|${rawRenderX(n.x)}|${rawRenderY(n.y)}|${v.width||50}|${v.height||50}|${shape}|${fillCss}|${strokeCss}|${strokeWWorld}|${v.strokeStyle||'solid'}|${selRing?1:0}|${psBucket}` : '0';
        if (!nodeQuadRebuilt && hashes[i] === hash) {
          // unchanged range: keep existing bytes; refresh texture handle (atlas pages can be evicted).
          if (visible && !isPlainRect) {
            const atlas = getShapeAtlas();
            if (atlas && !atlas.disabled) {
              const entry = getShapeAtlasEntry(shape, (v.width || 50), (v.height || 50), fillCss, strokeCss, strokeWWorld, v.strokeStyle || 'solid', selRing, pixelScale);
              if (entry) { quadTexBySlot[i] = entry.tex; quadVisibleBySlot[i] = 1; }
              else { quadTexBySlot[i] = null; quadVisibleBySlot[i] = 0; }
            } else { quadTexBySlot[i] = null; quadVisibleBySlot[i] = 0; }
          } else { quadTexBySlot[i] = null; quadVisibleBySlot[i] = 0; }
        } else {
          hashes[i] = hash;
          anyQuadChanged = true;
          if (i < firstChangedSlot) firstChangedSlot = i;
          if (i > lastChangedSlot) lastChangedSlot = i;
          const off = i * quadFloatsPerNode;
          if (!visible) {
            // degenerate quad (zero-size)
            quadData.fill(0, off, off + quadFloatsPerNode);
            quadTexBySlot[i] = null;
            quadVisibleBySlot[i] = 0;
          } else {
            const atlas = getShapeAtlas();
            let entry: any = null;
            if (!isPlainRect && atlas && !atlas.disabled) {
              entry = getShapeAtlasEntry(shape, (v.width || 50), (v.height || 50), fillCss, strokeCss, strokeWWorld, v.strokeStyle || 'solid', selRing, pixelScale);
            }
            if (entry) {
              const p = mapWorldToCss(m, n.x, n.y); // render-space
              const qw = entry.w * rs;
              const qh = entry.h * rs;
              const x0 = p.x - qw/2, y0 = p.y - qh/2, x1 = p.x + qw/2, y1 = p.y + qh/2;
              // 6 verts * 8 floats: x,y,r,g,b,a,u,v
              const d = quadData;
              let k = off;
              d[k++]=x0; d[k++]=y0; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=entry.u0; d[k++]=entry.v0;
              d[k++]=x1; d[k++]=y0; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=entry.u1; d[k++]=entry.v0;
              d[k++]=x1; d[k++]=y1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=entry.u1; d[k++]=entry.v1;
              d[k++]=x0; d[k++]=y0; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=entry.u0; d[k++]=entry.v0;
              d[k++]=x1; d[k++]=y1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=entry.u1; d[k++]=entry.v1;
              d[k++]=x0; d[k++]=y1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=1; d[k++]=entry.u0; d[k++]=entry.v1;
              quadTexBySlot[i] = entry.tex;
              quadVisibleBySlot[i] = 1;
            } else {
              // no atlas entry (fallback will be drawn in solid segment)
              quadData.fill(0, off, off + quadFloatsPerNode);
              quadTexBySlot[i] = null;
              quadVisibleBySlot[i] = 0;
            }
          }
        }

      };

      if (canReusePrevQuads && selOnlyNode && selAffectedNodes) {
        // O(k) selection-only update: only nodes whose selection membership changed.
        for (const nid of selAffectedNodes) {
          const i = graphGl.nodeQuadSeg.nodeSlot.get(nid);
          if (i === undefined || i < 0 || i >= nodeCount) continue;
          const n = state.nodes[i];
          if (!n) continue;
          processNodeQuad(i, n);
        }
      } else {
        for (let i = 0; i < nodeCount; i++) {
          processNodeQuad(i, state.nodes[i]);
        }
      }
      // Upload changed ranges to retained GPU buffer.
      if (nodeQuadRebuilt || graphGl.nodeQuadSeg.gpuBytes < quadData.byteLength) {
        const vbo = glEnsureVbo(graphGl.nodeQuadSeg, gl);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, quadData, gl.DYNAMIC_DRAW);
        graphGl.nodeQuadSeg.gpuBytes = quadData.byteLength;
      } else if (anyQuadChanged && firstChangedSlot <= lastChangedSlot) {
        // Edit only the changed contiguous range.
        const vbo = glEnsureVbo(graphGl.nodeQuadSeg, gl);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        const startFloat = firstChangedSlot * quadFloatsPerNode;
        const endFloat = (lastChangedSlot + 1) * quadFloatsPerNode;
        gl.bufferSubData(gl.ARRAY_BUFFER, startFloat * 4, quadData.subarray(startFloat, endFloat));
      }
      graphGl.nodeQuadSeg.vertCount = nodeCount * 6;
      } else {
        // Edge-selection-only: keep node quad buffers/textures as-is.
      }

      // --- NODE SOLID SHAPES (retained buffer) ---
      // Includes fallback meshes (non-atlas) and label plates. Built for correctness,
      // but uploaded to the retained GPU buffer only for changed ranges.
      if (!selOnlyEdge) {
        const b = new GlMeshBuilder();
        for (let ni = 0; ni < state.nodes.length; ni++) {
          const n = state.nodes[ni];
          if (rangeActive && visIds && !visIds.has(n.id)) continue;
          const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
          const p = mapWorldToCss(m, n.x, n.y); // render-space
          const w = (v.width || 50) * rs;
          const h = (v.height || 50) * rs;
          const selected = selectedNodes.has(n.id);
          const shape = v.shape || 'circle';
          // Only draw solid fallback if atlas not used.
          let usedAtlas = false;
          const quadVis = graphGl.lastQuadVisibleBySlot;
          const isPlainRect = (shape === 'rect' || shape === 'square');
          if (quadVis && ni < quadVis.length && quadVis[ni]) {
            usedAtlas = true;
          } else if (!isPlainRect) {
            const atlas = getShapeAtlas();
            if (atlas && !atlas.disabled) {
              const fillCss = v.color || '#0ea5e9';
              const strokeCss = (v.strokeStyle === 'none') ? 'transparent' : (v.strokeColor || '#e2e8f0');
              const strokeWWorld = (v.strokeStyle === 'none') ? 0 : (v.strokeSize ?? 2.2);
              const selRing = selected && !bulk;
              const pixelScale = m.scale * (graphGl.lastDpr || 1);
              const entry = getShapeAtlasEntry(shape, (v.width || 50), (v.height || 50), fillCss, strokeCss, strokeWWorld, v.strokeStyle || 'solid', selRing, pixelScale);
              if (entry) usedAtlas = true;
            }
          }
          if (!usedAtlas) {
            const fill = parseCssColorToRgba(v.color || '#0ea5e9', '#0ea5e9');
            const strokeColor = v.strokeStyle === 'none' ? null : parseCssColorToRgba(v.strokeColor || '#e2e8f0', '#e2e8f0');
            const strokeW = (v.strokeSize ?? 2.2) * rs;
            drawNodeShape(b, m, shape, p.x, p.y, w, h, fill, strokeColor, strokeW, v.strokeStyle || 'solid', selected && !bulk);
          }
          // Label plates (solid)
          if (showLabels && n.label) {
            // Rasterise at the on-screen size (capped) so labels stay crisp when
            // zoomed in; the quad is placed in render units from the same value.
            const fontSizeScreen = Math.max(6, (v.labelSize || 13) * m.scale);
            const fontSizeRS = fontSizeScreen * inv;
            const fontFamily = v.labelFont || 'Inter, sans-serif';
            const labelColor = v.labelColor || '#f8fafc';
            const outlineConf = labelOutlineConf();
            const outlineWScreen = labelOutlineThickness(outlineConf, v.labelSize || 13) * m.scale;
            const outlineWRS = outlineWScreen * inv;
            let anchor = 'middle', baseline = 'middle';
            let lx = 0, ly = 0;
            const offset = (Math.max(v.width || 50, v.height || 50) / 2 + (v.labelSize || 13) * 0.7) * rs;
            if (v.labelPosition === 'top') { ly = -offset; baseline = 'auto'; }
            else if (v.labelPosition === 'bottom') { ly = offset; baseline = 'hanging'; }
            else if (v.labelPosition === 'left') { lx = -offset; anchor = 'end'; }
            else if (v.labelPosition === 'right') { lx = offset; anchor = 'start'; }
            const tx = p.x + lx;
            const ty = p.y + ly;
            if (outlineConf.mode === 'plate') {
              const key = `t:${n.label}|${fontSizeScreen}|${fontFamily}|${labelColor}|none|${outlineConf.color}|0`;
              const tex = graphGl.textCache?.make(key, n.label, fontSizeScreen, fontFamily, labelColor, 'none', outlineConf.color, 0, 800);
              if (tex) {
                const platePad = Math.max(2 * rs, outlineWRS * 0.8);
                const plateW = tex.textW * (fontSizeRS / tex.fontPx) + platePad * 2;
                const plateH = fontSizeRS * 1.12 + platePad;
                let px = tx - plateW/2, py = ty - plateH/2;
                if (anchor === 'start') px = tx - platePad;
                else if (anchor === 'end') px = tx - plateW + platePad;
                if (baseline === 'auto') py = ty - plateH + fontSizeRS * 0.2;
                else if (baseline === 'hanging') py = ty - fontSizeRS * 0.2;
                b.pushRect(px + plateW/2, py + plateH/2, plateW, plateH, parseCssColorToRgba(outlineConf.color, '#020617'));
              }
            }
          }
        }
        glUploadSeg(graphGl.nodeSolidSeg, gl, b, 'nodes-solid');
      } else {
        // Edge-selection-only: solid/plates unchanged.
      }

      // --- OVERLAY (drag line / selection draft) - small, rebuilt only when active/changed ---
      if (!selOnly) {
        const b = new GlMeshBuilder();
        buildGraphGlOverlay(b, m, rs, inv);
        glUploadSeg(graphGl.overlaySeg, gl, b, 'overlay');
      }

      // --- TEXT QUADS (retained CPU build, batched by texture) ---
      // Built each render (text quads are cheap and depend on camera/zoom/labels),
      // but VBOs are retained objects and use bufferSubData when possible.
      const textQuads: Array<{tex: TextTex; x:number; y:number; anchor:string; baseline:string; scale:number; alpha:number}> = [];
      const textPlateBuilder = new GlMeshBuilder();
      if (showLabels && !selOnly) {
        // edge labels
        for (const ed of edgeData) {
          const texts = edgeLabelWeightText(ed.e, showLabels);
          if (!texts.labelText && !texts.weightText) continue;
          const a = nodeById(ed.e.from), b = nodeById(ed.e.to);
          if (!a || !b) continue;
          // Culling disabled for WebGL: render all labels (performance is handled by retained buffers / camera-only fast path).
          const lp = mapRenderPointToCss(m, ed.d.labelX, ed.d.labelY);
          const v = ed.v;
          const fontSizeCss = Math.max(6, (v.labelSize || 12) * m.scale);
          const fontSizeRS = fontSizeCss * inv;
          const fontFamily = v.labelFont || 'Inter, sans-serif';
          const labelColor = v.labelColor || '#dbeafe';
          const outlineConf = labelOutlineConf();
          const outlineWScreen = labelOutlineThickness(outlineConf, v.labelSize || 12) * m.scale;
          const hasBoth = Boolean(texts.labelText && texts.weightText);
          const labelOffsetY = hasBoth ? -((v.labelSize || 12) * 0.75 + 2) * rs : 0;
          const pushText = (txt: string, yOff: number) => {
            const dpr = (m as any).dpr || graphGl.lastDpr || 1;
            const fontPxRaster = Math.max(6, Math.round(fontSizeCss * dpr));
            const outlineWRaster = outlineWScreen * dpr;
            if (outlineConf.mode === 'plate') {
              const key = `t:${txt}|${fontPxRaster}|${fontFamily}|${labelColor}|none|${outlineConf.color}|0`;
              const tex = graphGl.textCache?.make(key, txt, fontPxRaster, fontFamily, labelColor, 'none', outlineConf.color, 0);
              if (tex) {
                const platePad = Math.max(2 * inv, outlineWScreen * inv * 0.8);
                const plateW = tex.textW * (fontSizeRS / tex.fontPx) + platePad * 2;
                const plateH = fontSizeRS * 1.12 + platePad;
                textPlateBuilder.pushRect(lp.x, lp.y + yOff, plateW, plateH, parseCssColorToRgba(outlineConf.color, '#020617'));
                textQuads.push({ tex, x: lp.x, y: lp.y + yOff, anchor: 'middle', baseline: 'middle', scale: fontSizeRS / tex.fontPx, alpha: 1 });
              }
            } else {
              const mode = (outlineConf.mode === 'outline' && outlineWRaster > 0) ? 'outline' : 'none';
              const key = `t:${txt}|${fontPxRaster}|${fontFamily}|${labelColor}|${mode}|${outlineConf.color}|${outlineWRaster}`;
              const tex = graphGl.textCache?.make(key, txt, fontPxRaster, fontFamily, labelColor, mode, outlineConf.color, outlineWRaster);
              if (tex) textQuads.push({ tex, x: lp.x, y: lp.y + yOff, anchor: 'middle', baseline: 'middle', scale: fontSizeRS / tex.fontPx, alpha: 1 });
            }
          };
          if (texts.labelText) pushText(texts.labelText, labelOffsetY);
          if (texts.weightText) pushText(texts.weightText, 0);
        }
        // node labels
        for (const n of state.nodes) {
          if (!n.label) continue;
          if (rangeActive && visIds && !visIds.has(n.id)) continue;
          const v = nodeVisualC ? nodeVisualC(n, localVC) : nodeVisual(n);
          const p = mapWorldToCss(m, n.x, n.y);
          const fontSizeScreen = Math.max(6, (v.labelSize || 13) * m.scale);
          const fontSizeRS = fontSizeScreen * inv;
          const dpr = (m as any).dpr || graphGl.lastDpr || 1;
          const fontPxRaster = Math.max(6, Math.round(fontSizeScreen * dpr));
          const fontFamily = v.labelFont || 'Inter, sans-serif';
          const labelColor = v.labelColor || '#f8fafc';
          const outlineConf = labelOutlineConf();
          const outlineWScreen = labelOutlineThickness(outlineConf, v.labelSize || 13) * m.scale;
          const outlineWRaster = outlineWScreen * dpr;
          let anchor = 'middle', baseline = 'middle';
          let lx = 0, ly = 0;
          const offset = (Math.max(v.width || 50, v.height || 50) / 2 + (v.labelSize || 13) * 0.7) * rs;
          if (v.labelPosition === 'top') { ly = -offset; baseline = 'auto'; }
          else if (v.labelPosition === 'bottom') { ly = offset; baseline = 'hanging'; }
          else if (v.labelPosition === 'left') { lx = -offset; anchor = 'end'; }
          else if (v.labelPosition === 'right') { lx = offset; anchor = 'start'; }
          const tx = p.x + lx;
          const ty = p.y + ly;
          if (outlineConf.mode === 'plate') {
            const key = `t:${n.label}|${fontPxRaster}|${fontFamily}|${labelColor}|none|${outlineConf.color}|0`;
            const tex = graphGl.textCache?.make(key, n.label, fontPxRaster, fontFamily, labelColor, 'none', outlineConf.color, 0, 800);
            if (tex) textQuads.push({ tex, x: tx, y: ty, anchor, baseline, scale: fontSizeRS / tex.fontPx, alpha: 1 });
          } else {
            const mode = (outlineConf.mode === 'outline' && outlineWRaster > 0) ? 'outline' : 'none';
            const key = `t:${n.label}|${fontPxRaster}|${fontFamily}|${labelColor}|${mode}|${outlineConf.color}|${outlineWRaster}`;
            const tex = graphGl.textCache?.make(key, n.label, fontPxRaster, fontFamily, labelColor, mode, outlineConf.color, outlineWRaster, 800);
            if (tex) textQuads.push({ tex, x: tx, y: ty, anchor, baseline, scale: fontSizeRS / tex.fontPx, alpha: 1 });
          }
        }
      }

      // --- Flush retained segments ---
      if (shapeAtlas) { try { shapeAtlas.flush(); } catch {} }
      gl.useProgram(prog.prog);
      // grid
      if (graphGl.gridSeg.vbo && graphGl.gridSeg.vertCount > 0) { currentSegKey = 'grid'; glDrawPrepared(gl, prog, graphGl.gridSeg.vbo, graphGl.gridSeg.vertCount, m, false, null); }
      // edges
      if (graphGl.edgesSeg.vbo && graphGl.edgesSeg.vertCount > 0) { currentSegKey = 'edges'; glDrawPrepared(gl, prog, graphGl.edgesSeg.vbo, graphGl.edgesSeg.vertCount, m, false, null); }
      // node atlas quads (batched by texture, but using retained VBO with per-node ranges)
      if (graphGl.nodeQuadSeg.vbo && graphGl.nodeQuadSeg.vertCount > 0) {
        // Build contiguous runs by texture.
        let i = 0;
        while (i < nodeCount) {
          const tex = quadTexBySlot[i];
          if (!tex || !quadVisibleBySlot[i]) { i++; continue; }
          let j = i + 1;
          while (j < nodeCount && quadTexBySlot[j] === tex && quadVisibleBySlot[j]) j++;
          // Draw range [i, j)
          const startVert = i * 6;
          const vertCount = (j - i) * 6;
          currentSegKey = 'node-quads';
          glDrawPrepared(gl, prog, graphGl.nodeQuadSeg.vbo!, vertCount, m, true, tex, startVert);
          i = j;
        }
      }
      // fallback node solid shapes + plates
      if (graphGl.nodeSolidSeg.vbo && graphGl.nodeSolidSeg.vertCount > 0) { currentSegKey = 'nodes-solid'; glDrawPrepared(gl, prog, graphGl.nodeSolidSeg.vbo, graphGl.nodeSolidSeg.vertCount, m, false, null); }
      // overlay
      if (graphGl.overlaySeg.vbo && graphGl.overlaySeg.vertCount > 0) { currentSegKey = (graphGl.overlaySeg.key || 'overlay'); glDrawPrepared(gl, prog, graphGl.overlaySeg.vbo, graphGl.overlaySeg.vertCount, m, false, null); }
      // text plates (solid) then text glyphs
      const textPlateSeg: GlBufSeg = ((graphGl as any).textPlateSeg ||= makeGlSeg());
      if (!selOnly) {
        glUploadSeg(textPlateSeg, gl, textPlateBuilder, 'text-plates');
        if (textPlateSeg.vbo && textPlateSeg.vertCount > 0) { currentSegKey = 'text-plates'; glDrawPrepared(gl, prog, textPlateSeg.vbo, textPlateSeg.vertCount, m, false, null); }
        glRenderTexturedQuads(m, textQuads);
      } else {
        // Selection-only: labels unchanged, redraw retained text batches/plates.
        if (textPlateSeg.vbo && textPlateSeg.vertCount > 0) { currentSegKey = 'text-plates'; glDrawPrepared(gl, prog, textPlateSeg.vbo, textPlateSeg.vertCount, m, false, null); }
        const batches = graphGl.lastTextBatches || [];
        if (graphGl.textSeg.vbo && graphGl.textSeg.vertCount > 0 && batches.length > 0) {
          for (const batch of batches) {
            currentSegKey = 'text-glyphs';
            glDrawPrepared(gl, prog, graphGl.textSeg.vbo, batch.vertCount, m, true, batch.tex, batch.startVert);
          }
        }
      }

      // Lightweight accessibility summary (no per-node SVG/DOM in WebGL mode).
      try {
        const a11y = getGraphA11yLayer();
        if (a11y) a11y.textContent = `Graph (WebGL): ${state.nodes.length} nodes, ${state.edges.length} edges. Selected: ${selectedNodes.size} nodes, ${selectedEdges.size} edges.`;
      } catch {}
    } catch (err) {
      console.warn('WebGL graph render failed', err);
      handleGraphGlRuntimeError(err);
    }
  }

  let graphGlRaf = 0;
  function scheduleGraphGlRender() {
    if (typeof isWebglBackendActive !== 'function' || !isWebglBackendActive()) return;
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
        try { syncGraphGlCanvasSize(); graphGlRender(); } catch (err) { console.warn('graph GL resize render failed', err); handleGraphGlRuntimeError(err); }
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
    const layout = {
      nodes: visNodes,
      n,
      cellW, cellH, headerW, headerH,
      totalW: headerW + n * cellW,
      totalH: headerH + n * cellH,
      rowLabels: visNodes.map((nd:any) => nd.label || nd.id),
      colLabels: visNodes.map((nd:any) => nd.label || nd.id),
      ids: visNodes.map((nd:any) => nd.id),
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

    const dpr = graphCanvasDpr();
    matrixCanvas.dpr = dpr;
    const { n, cellW, cellH, headerW, headerH, totalW, totalH, values, edgeIds } = l;
    const edgeSel = l.selectedEdges;

    // Viewport-sized canvas (sticky) — avoids huge canvases that are slow/blank.
    const viewW = Math.max(1, Math.min(totalW, Math.floor(host.clientWidth || totalW)));
    const viewH = Math.max(1, Math.min(totalH, Math.floor(host.clientHeight || totalH)));
    const pxW = Math.max(1, Math.floor(viewW * dpr));
    const pxH = Math.max(1, Math.floor(viewH * dpr));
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

    const { rows, rowH, headerH, totalW, totalH, cols, moreCount } = l;
    const dpr = graphCanvasDpr();
    const viewW = Math.max(1, Math.min(totalW, Math.floor(host.clientWidth || totalW)));
    const viewH = Math.max(1, Math.min(totalH, Math.floor(host.clientHeight || totalH)));
    const pxW = Math.max(1, Math.floor(viewW * dpr));
    const pxH = Math.max(1, Math.floor(viewH * dpr));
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
