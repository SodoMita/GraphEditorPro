// A/B benchmark of per-vertex RGBA versus a per-polygon color texture.
// Both variants draw exactly the same 1,000,000 triangle polygons, with the
// same positions and flat color per polygon. Only color transport differs.
// Run after `npm ci` with Chromium available, e.g.
//   BROWSER_DIR=/tmp node scripts/benchmark-color-storage.mjs
// Optional: POLYGONS=1000000 SAMPLES=7 WARMUP=2 WIDTH=1280 HEIGHT=720
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

const browserDir = process.env.BROWSER_DIR;
if (!browserDir) throw new Error('Set BROWSER_DIR to a Chromium runtime directory (contains chromium, lib/, fonts.conf).');
const fontConfig = [join(browserDir, 'fonts.conf'), join(browserDir, 'fonts', 'fonts.conf'), '/tmp/fonts/fonts.conf'].find(existsSync);
const launchOptions = {
  executablePath: join(browserDir, 'chromium'),
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  env: { ...process.env, LD_LIBRARY_PATH: [browserDir, join(browserDir, 'lib'), '/tmp/al2023/lib'].join(':'), FONTCONFIG_FILE: fontConfig || '' },
};
const polygonCount = Math.max(1, Number.parseInt(process.env.POLYGONS || '1000000', 10) || 1_000_000);
const sampleCount = Math.max(3, Number.parseInt(process.env.SAMPLES || '7', 10) || 7);
const warmupCount = Math.max(1, Number.parseInt(process.env.WARMUP || '2', 10) || 2);
const width = Math.max(64, Number.parseInt(process.env.WIDTH || '1280', 10) || 1280);
const height = Math.max(64, Number.parseInt(process.env.HEIGHT || '720', 10) || 720);
const browser = await chromium.launch(launchOptions);
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent('<!doctype html><meta charset="utf-8"><canvas id="gl"></canvas>');
  const results = await page.evaluate(async ({ polygonCount, sampleCount, warmupCount, width, height }) => {
    const canvas = document.querySelector('#gl');
    canvas.width = width; canvas.height = height;
    const gl = canvas.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: true, premultipliedAlpha: false,
    });
    if (!gl) throw new Error('WebGL is unavailable');
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const textureWidth = Math.min(4096, maxTextureSize);
    const textureHeight = Math.ceil(polygonCount / textureWidth);
    if (textureHeight > maxTextureSize) throw new Error(`Color texture ${textureWidth}×${textureHeight} exceeds MAX_TEXTURE_SIZE=${maxTextureSize}`);

    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const makeProgram = (vertexSource, fragmentSource) => {
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      return program;
    };
    const vertexColorProgram = makeProgram(`
      attribute vec2 aPosition;
      attribute vec4 aColor;
      varying vec4 vColor;
      void main() { gl_Position = vec4(aPosition, 0.0, 1.0); vColor = aColor; }
    `, `
      precision highp float;
      varying vec4 vColor;
      void main() { gl_FragColor = vColor; }
    `);
    const textureColorProgram = makeProgram(`
      attribute vec2 aPosition;
      attribute vec2 aColorUv;
      varying vec2 vColorUv;
      void main() { gl_Position = vec4(aPosition, 0.0, 1.0); vColorUv = aColorUv; }
    `, `
      precision highp float;
      varying vec2 vColorUv;
      uniform sampler2D uColorTexture;
      void main() { gl_FragColor = texture2D(uColorTexture, vColorUv); }
    `);

    // A regular 1000×1000 cell arrangement gives every triangle identical
    // coverage/position in both variants; alternating diagonals avoid a
    // one-direction-only raster pattern. Per-triangle colors are deterministic.
    const gridSide = Math.ceil(Math.sqrt(polygonCount));
    const vertexCount = polygonCount * 3;
    const vertexColorData = new Float32Array(vertexCount * 6);
    const textureColorData = new Float32Array(vertexCount * 4);
    const colorPixels = new Uint8Array(textureWidth * textureHeight * 4);
    const invTextureWidth = 1 / textureWidth, invTextureHeight = 1 / textureHeight;
    const rgb = i => [
      40 + ((i * 73 + 17) & 0xbf),
      40 + ((i * 151 + 61) & 0xbf),
      40 + ((i * 199 + 29) & 0xbf),
    ];
    let vertex = 0;
    for (let polygon = 0; polygon < polygonCount; polygon++) {
      const gx = polygon % gridSide, gy = Math.floor(polygon / gridSide);
      const x0 = -1 + 2 * gx / gridSide, x1 = -1 + 2 * (gx + 1) / gridSide;
      const y0 = -1 + 2 * gy / gridSide, y1 = -1 + 2 * (gy + 1) / gridSide;
      const pts = (polygon & 1) === 0
        ? [[x0,y0],[x1,y0],[x1,y1]]
        : [[x0,y0],[x1,y1],[x0,y1]];
      const [r,g,b] = rgb(polygon);
      const u = (polygon % textureWidth + 0.5) * invTextureWidth;
      const v = (Math.floor(polygon / textureWidth) + 0.5) * invTextureHeight;
      const rf = r / 255, gf = g / 255, bf = b / 255;
      const texOffset = polygon * 4;
      colorPixels[texOffset] = r; colorPixels[texOffset + 1] = g; colorPixels[texOffset + 2] = b; colorPixels[texOffset + 3] = 255;
      for (const [x,y] of pts) {
        const colorOffset = vertex * 6, textureOffset = vertex * 4;
        vertexColorData[colorOffset] = x; vertexColorData[colorOffset + 1] = y;
        vertexColorData[colorOffset + 2] = rf; vertexColorData[colorOffset + 3] = gf;
        vertexColorData[colorOffset + 4] = bf; vertexColorData[colorOffset + 5] = 1;
        textureColorData[textureOffset] = x; textureColorData[textureOffset + 1] = y;
        textureColorData[textureOffset + 2] = u; textureColorData[textureOffset + 3] = v;
        vertex++;
      }
    }

    const upload = (program, data, components) => {
      gl.useProgram(program);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const uploadStart = performance.now();
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const bufferUploadMs = performance.now() - uploadStart;
      const stride = (2 + components) * Float32Array.BYTES_PER_ELEMENT;
      const positionLocation = gl.getAttribLocation(program, 'aPosition');
      const colorLocation = gl.getAttribLocation(program, components === 4 ? 'aColor' : 'aColorUv');
      gl.enableVertexAttribArray(positionLocation);
      gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(colorLocation);
      gl.vertexAttribPointer(colorLocation, components, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT);
      return { buffer, bytes: data.byteLength, bufferUploadMs };
    };

    const vertexUpload = upload(vertexColorProgram, vertexColorData, 4);
    const textureUpload = upload(textureColorProgram, textureColorData, 2);
    const colorTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, colorTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.useProgram(textureColorProgram);
    gl.uniform1i(gl.getUniformLocation(textureColorProgram, 'uColorTexture'), 0);
    const textureUploadStart = performance.now();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, textureWidth, textureHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, colorPixels);
    const colorTextureUploadMs = performance.now() - textureUploadStart;
    gl.viewport(0, 0, width, height);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.DITHER);
    gl.clearColor(0.025, 0.035, 0.055, 1);

    const timer = gl.getExtension('EXT_disjoint_timer_query');
    const modes = [
      { name: 'vertex-color', program: vertexColorProgram, buffer: vertexUpload.buffer, texture: null },
      { name: 'texture-color', program: textureColorProgram, buffer: textureUpload.buffer, texture: colorTexture },
    ];
    const configure = mode => {
      gl.useProgram(mode.program);
      gl.bindBuffer(gl.ARRAY_BUFFER, mode.buffer);
      const components = mode.name === 'vertex-color' ? 4 : 2;
      const stride = (2 + components) * Float32Array.BYTES_PER_ELEMENT;
      const positionLocation = gl.getAttribLocation(mode.program, 'aPosition');
      const colorLocation = gl.getAttribLocation(mode.program, mode.name === 'vertex-color' ? 'aColor' : 'aColorUv');
      gl.enableVertexAttribArray(positionLocation);
      gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(colorLocation);
      gl.vertexAttribPointer(colorLocation, components, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT);
      if (mode.texture) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, mode.texture); }
    };
    const run = mode => {
      configure(mode);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
    };
    const gpuQueries = { 'vertex-color': [], 'texture-color': [] };
    for (let i = 0; i < warmupCount; i++) {
      const pair = i % 2 === 0 ? modes : [...modes].reverse();
      for (const mode of pair) {
        run(mode);
      }
    }
    gl.finish();
    if (timer) {
      for (let i = 0; i < sampleCount; i++) {
        const pair = i % 2 === 0 ? modes : [...modes].reverse();
        for (const mode of pair) {
          configure(mode);
          const query = timer.createQueryEXT();
          timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
          timer.endQueryEXT(timer.TIME_ELAPSED_EXT);
          gpuQueries[mode.name].push(query);
        }
      }
      const deadline = performance.now() + 15000;
      while (Object.values(gpuQueries).flat().some(q => !timer.getQueryObjectEXT(q, timer.QUERY_RESULT_AVAILABLE_EXT)) && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    const readPixels = mode => {
      run(mode); gl.finish();
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let hash = 2166136261;
      for (let i = 0; i < pixels.length; i++) hash = Math.imul(hash ^ pixels[i], 16777619) >>> 0;
      return { hash: hash.toString(16).padStart(8, '0'), sample: [...pixels.subarray((height >> 1) * width * 4, (height >> 1) * width * 4 + 16)] };
    };
    const pixelChecks = Object.fromEntries(modes.map(mode => [mode.name, readPixels(mode)]));
    const percentile = (values, p) => {
      const sorted = [...values].sort((a,b) => a-b);
      return sorted.length ? +sorted[Math.min(sorted.length-1, Math.max(0, Math.ceil(sorted.length*p)-1))].toFixed(3) : null;
    };
    const timerDisjoint = timer ? Boolean(gl.getParameter(timer.GPU_DISJOINT_EXT)) : null;
    const summaries = {};
    for (const mode of modes) {
      const validQueries = gpuQueries[mode.name].filter(q => timer && timer.getQueryObjectEXT(q, timer.QUERY_RESULT_AVAILABLE_EXT));
      const gpuTimes = validQueries.map(q => timer.getQueryObjectEXT(q, timer.QUERY_RESULT_EXT) / 1e6);
      summaries[mode.name] = {
        gpuMs: { samples: gpuTimes.length, median: percentile(gpuTimes, 0.5), p95: percentile(gpuTimes, 0.95) },
        vertexBufferBytes: mode.name === 'vertex-color' ? vertexUpload.bytes : textureUpload.bytes,
      };
    }
    const error = gl.getError();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    for (const q of Object.values(gpuQueries).flat()) timer?.deleteQueryEXT(q);
    return {
      renderer, polygons: polygonCount, vertices: vertexCount, canvas: [width,height],
      colors: 'deterministic per-polygon opaque RGBA8; same generated positions and per-polygon color values in both passes',
      textureSize: [textureWidth, textureHeight],
      upload: {
        vertexColorBufferBytes: vertexUpload.bytes, textureColorBufferBytes: textureUpload.bytes,
        rgbaTextureBytes: colorPixels.byteLength,
        vertexColorBufferMs: +vertexUpload.bufferUploadMs.toFixed(3),
        textureColorBufferMs: +textureUpload.bufferUploadMs.toFixed(3),
        rgbaTextureUploadMs: +colorTextureUploadMs.toFixed(3),
      },
      samples: sampleCount, warmups: warmupCount,
      gpuTimerDisjoint: timerDisjoint,
      timing: summaries,
      pixelEquality: { match: pixelChecks['vertex-color'].hash === pixelChecks['texture-color'].hash, vertex: pixelChecks['vertex-color'], texture: pixelChecks['texture-color'] },
      glError: error,
    };
  }, { polygonCount, sampleCount, warmupCount, width, height });
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
