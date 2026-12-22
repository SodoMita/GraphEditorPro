// Minimal spinning "Hello, WebGL" baseline for the same Chromium/SwiftShader runtime
// used by benchmark-renderer.mjs. This is a diagnostic, not an app performance test.
// Run: BROWSER_DIR=/tmp/browser-runtime node scripts/benchmark-webgl-triangle.mjs
import { join } from 'node:path';
import { chromium } from 'playwright';

const browserDir = process.env.BROWSER_DIR;
const launchOptions = browserDir ? {
  executablePath: join(browserDir, 'chromium'),
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  env: { ...process.env, LD_LIBRARY_PATH: [browserDir, join(browserDir, 'lib')].join(':'), FONTCONFIG_FILE: join(browserDir, 'fonts.conf') },
} : { channel: 'chrome', args: ['--enable-unsafe-swiftshader'] };
const frameCount = Math.max(60, Number.parseInt(process.env.FRAME_COUNT || '240', 10) || 240);
const browser = await chromium.launch(launchOptions);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><meta charset="utf-8"><title>Hello WebGL triangle baseline</title>
<style>html,body{margin:0;width:100%;height:100%;background:#101827;color:#e2e8f0;font:16px system-ui,sans-serif}canvas{display:block;width:100%;height:100%}#label{position:fixed;left:24px;bottom:20px;font-weight:600;letter-spacing:.08em;text-shadow:0 2px 12px #000}</style>
<canvas id="gl" width="1280" height="720"></canvas><div id="label">HELLO, WEBGL</div>`);
  const result = await page.evaluate(async count => {
    const canvas = document.getElementById('gl');
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL context unavailable');
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, `
      attribute vec2 aPosition;
      attribute vec3 aColor;
      uniform float uAngle;
      varying vec3 vColor;
      void main() {
        float c = cos(uAngle), s = sin(uAngle);
        vec2 p = vec2(c*aPosition.x-s*aPosition.y, s*aPosition.x+c*aPosition.y);
        gl_Position = vec4(p, 0.0, 1.0);
        vColor = aColor;
      }
    `));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `
      precision mediump float;
      varying vec3 vColor;
      void main() { gl_FragColor = vec4(vColor, 1.0); }
    `));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const vertices = new Float32Array([
      0.00, 0.66, 0.98, 0.55, 0.24,
      -0.58, -0.42, 0.20, 0.78, 0.96,
      0.58, -0.42, 0.45, 0.90, 0.48,
    ]);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const stride = 5 * Float32Array.BYTES_PER_ELEMENT;
    const pos = gl.getAttribLocation(program, 'aPosition');
    const color = gl.getAttribLocation(program, 'aColor');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(color);
    gl.vertexAttribPointer(color, 3, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT);
    const angleLocation = gl.getUniformLocation(program, 'uAngle');
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.063, 0.094, 0.153, 1);
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const timer = gl.getExtension('EXT_disjoint_timer_query');
    const queries = [];
    const frameGaps = [];
    const jsDrawMs = [];
    let previous = 0;
    for (let i = 0; i < count; i++) {
      await new Promise(resolve => requestAnimationFrame(timestamp => {
        if (previous) frameGaps.push(timestamp - previous);
        previous = timestamp;
        const start = performance.now();
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform1f(angleLocation, timestamp * 0.001);
        let query = null;
        if (timer) {
          query = timer.createQueryEXT();
          timer.beginQueryEXT(timer.TIME_ELAPSED_EXT, query);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (query) {
          timer.endQueryEXT(timer.TIME_ELAPSED_EXT);
          queries.push(query);
        }
        jsDrawMs.push(performance.now() - start);
        resolve();
      }));
    }
    const deadline = performance.now() + 5000;
    while (timer && queries.some(q => !timer.getQueryObjectEXT(q, timer.QUERY_RESULT_AVAILABLE_EXT)) && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const gpuMs = timer ? queries.filter(q => timer.getQueryObjectEXT(q, timer.QUERY_RESULT_AVAILABLE_EXT))
      .map(q => timer.getQueryObjectEXT(q, timer.QUERY_RESULT_EXT) / 1e6) : [];
    const percentile = (values, p) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))].toFixed(3) : null;
    };
    const disjoint = timer ? Boolean(gl.getParameter(timer.GPU_DISJOINT_EXT)) : null;
    const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const error = gl.getError();
    if (timer) for (const q of queries) timer.deleteQueryEXT(q);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    return {
      renderer,
      workload: `one rotating colored triangle, ${count} frames, one drawArrays(TRIANGLES, 3) per frame`,
      canvas: [canvas.width, canvas.height],
      frameGapMs: { median: percentile(frameGaps, 0.5), p95: percentile(frameGaps, 0.95), p99: percentile(frameGaps, 0.99) },
      jsFrameSubmitMs: { median: percentile(jsDrawMs, 0.5), p95: percentile(jsDrawMs, 0.95), p99: percentile(jsDrawMs, 0.99) },
      gpuTimerMs: { samples: gpuMs.length, median: percentile(gpuMs, 0.5), p95: percentile(gpuMs, 0.95), disjoint },
      glError: error,
    };
  }, frameCount);
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
