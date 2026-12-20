import { readFile, writeFile } from 'node:fs/promises';
import { build, transform } from 'esbuild';

const TEMPLATE_MARKER = '  <!-- INLINE_STYLES -->';
const SCRIPT_MARKER = '  <!-- INLINE_SCRIPT -->';

const [template, styles, compiledScript, compiledCore] = await Promise.all([
  readFile('src/template.html', 'utf8'),
  readFile('src/styles.css', 'utf8'),
  readFile('.build/app.js', 'utf8'),
  readFile('dist/core/graph-patch.js', 'utf8'),
]);
const parserBuild = await build({
  stdin: { contents: "export { parse } from 'opentype.js'; export { default as earcut } from 'earcut'; export { default as inflate } from 'tiny-inflate';", resolveDir: process.cwd(), sourcefile: 'font-parser-entry.js' },
  bundle: true, minify: true, write: false, format: 'iife', globalName: 'GepOpenTypeModule',
});
const parserBundle = parserBuild.outputFiles[0].text;

function replaceExactlyOnce(source, marker, replacement) {
  const first = source.indexOf(marker);
  const last = source.lastIndexOf(marker);
  if (first < 0 || first !== last) {
    throw new Error(`Expected exactly one build marker: ${marker.trim()}`);
  }
  // Slice instead of String.replace: replacement text contains JavaScript `$`/`$$`
  // identifiers, which String.replace would interpret as substitution tokens.
  return source.slice(0, first) + replacement + source.slice(first + marker.length);
}

const coreMarker = 'export const GraphPatchCore =';
if (compiledCore.split(coreMarker).length !== 2) throw new Error('Expected one core module export');
const browserCore = compiledCore.replace(coreMarker, 'const GraphPatchCore =');
// Strip non-semantic whitespace/comments and apply syntax simplifications, but
// preserve identifiers because the concatenated modules share one scope.
const [browserProgram, minifiedStyles] = await Promise.all([
  transform(`${browserCore.trimEnd()}\n${compiledScript.trimEnd()}`, {
    loader: 'js', minifySyntax: true, minifyWhitespace: true, minifyIdentifiers: false, legalComments: 'none',
  }),
  transform(styles, { loader: 'css', minify: true }),
]);

// Everything is deliberately inlined. The generated file can be opened from
// disk, emailed, or hosted as-is without a server or asset requests.
const script = `  <script>\n(() => {\n  'use strict';\n${parserBundle}\n${browserProgram.code.trimEnd()}\n})();\n  </script>`;
const css = `  <style>\n${minifiedStyles.code.trimEnd()}\n  </style>`;

let output = replaceExactlyOnce(template, TEMPLATE_MARKER, css);
output = replaceExactlyOnce(output, SCRIPT_MARKER, script);

await writeFile('index.html', output, 'utf8');
console.log(`Built index.html (${Buffer.byteLength(output).toLocaleString('en-US')} bytes)`);
