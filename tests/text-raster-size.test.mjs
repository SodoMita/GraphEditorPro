import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../src/app/21-webgl-backend.ts', import.meta.url), 'utf8');

test('small WebGL text sizes round odd raster pixels upward into two-pixel buckets', () => {
  const match = source.match(/function textRasterSize\(px: number\): number \{\s*return ([^;]+);\s*\}/);
  assert.ok(match, 'the WebGL text raster-size helper is present');
  const rasterSize = new Function('px', `return ${match[1]};`);
  for (const [input, expected] of [
    [6, 6], [7, 8], [8, 8], [9, 10], [13, 14], [14, 14], [15, 16], [16, 16], [31, 32], [32, 32],
    [33, 33], [41, 41],
  ]) assert.equal(rasterSize(input), expected, `${input}px -> ${expected}px`);
});

test('all node and edge text paths use the small-size bucket after integer DPR rounding', () => {
  const calls = source.match(/textRasterSize\(Math\.max\(6, Math\.round\(fontSize(?:Screen|Css) \* dpr\)\)\)/g) || [];
  assert.equal(calls.length, 3, 'node labels, node plates, and edge labels share the quantized raster-size helper');
});
