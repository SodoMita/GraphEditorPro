import opentype from 'opentype.js';
import { readFile } from 'node:fs/promises';

// Precompute bundled faces to avoid parsing them on startup. Store endpoint pairs, with
// quadratic controls following their endpoints, in 1/2048 em units.
export async function fontOutlines() {
  const root = 'node_modules/@fontsource/inter';
  const license = await readFile(`${root}/LICENSE`, 'utf8');
  const faces = {};
  let css = '';
  const pixelMetrics = {};
  const scripts = ['latin','latin-ext','cyrillic','cyrillic-ext','greek','greek-ext'];
  for (const [family, weight, subsets] of [
    ['Inter',400,scripts], ['Inter',800,scripts],
    ['Press Start 2P',400,['latin','cyrillic']],
    ['Silkscreen',700,['latin']], ['Pixelify Sans',700,['latin','cyrillic']],
  ]) {
    const pixel = family !== 'Inter';
    const slug = family.toLowerCase().replaceAll(' ', '-');
    const dir = `node_modules/@fontsource/${slug}`;
    if (pixel) css += `svg text[font-family="${family}" i]{font-family:"${family}"}`;
    if (pixel) css += `\n/* ${await readFile(`${dir}/LICENSE`, 'utf8')} */`;
    const key = pixel ? family.toLowerCase() : weight;
    const glyphs = faces[key] = {};
    for (const subset of subsets) {
      const file = `${dir}/files/${slug}-${subset}-${weight}-normal.woff`;
      const font = opentype.loadSync(file);
      if (pixel) pixelMetrics[key] = { middle: font.tables.os2.sxHeight / (2*font.unitsPerEm), hanging: 0.8*font.ascender/font.unitsPerEm };
      const ranges = [];
      for (const key of Object.keys(font.tables.cmap.glyphIndexMap)) {
        if (glyphs[key] || +key < 32) continue;
        const last = ranges.at(-1);
        if (last && last[1]+1 === +key) last[1]++;
        else ranges.push([+key,+key]);
      }
      const unicode = ranges.map(([a,b]) => `U+${a.toString(16)}-${b.toString(16)}`).join(',');
      const bytes = (await readFile(file)).toString('base64');
      css += `\n@font-face{font-family:"${pixel ? family : 'GraphInter'}";font-weight:${pixel ? '400 800' : weight};unicode-range:${unicode};src:url(data:font/woff;base64,${bytes}) format('woff')}`;
      const unit = v => Math.round(v * 2048 / font.unitsPerEm);
      for (const code of Object.keys(font.tables.cmap.glyphIndexMap)) {
        if (glyphs[code] || +code < 32) continue;
        const glyph = font.charToGlyph(String.fromCodePoint(+code));
        const data = [unit(glyph.advanceWidth)];
        for (const c of glyph.path.commands) {
          if (c.type === 'Z') continue;
          if (!['M','L','Q'].includes(c.type)) throw Error('Expected quadratic font');
          data.push(c.type === 'M' ? 0 : c.type === 'L' ? 1 : 2, unit(c.x), -unit(c.y));
          if (c.type === 'Q') data.push(unit(c.x1), -unit(c.y1));
        }
        glyphs[code] = data;
      }
    }
  }
  const layers = await readFile('src/fonts/layers.json', 'utf8');
  const { emoji } = JSON.parse(layers);
  const range = Object.keys(emoji.glyphs).map(c => `U+${Number(c).toString(16)}`).join(',');
  for (const name of ['Foldit', 'Noto']) {
    const bytes = (await readFile(`src/fonts/${name}.woff2`)).toString('base64');
    const notice = await readFile(`src/fonts/${name}-LICENSE`, 'utf8');
    css += `\n/* ${notice} */\n@font-face{font-family:Graph${name};src:url(data:font/woff2;base64,${bytes}) format('woff2');font-weight:400 800;${name==='Noto'?`unicode-range:${range}`:''}}`;
  }
  css += `svg text[font-family="Inter"] {font-family:GraphInter,GraphNoto,Inter,sans-serif}
    svg text[font-family="Foldit" i] {font-family:GraphFoldit,Foldit,sans-serif}
    svg text[font-family="Noto Color Emoji" i] {font-family:GraphNoto,"Noto Color Emoji",sans-serif}`;
  const script = `const pixelMetrics = ${JSON.stringify(pixelMetrics)};\nconst colorFaces = ${layers};\n/* Inter Regular and ExtraBold outlines\n${license} */\nconst fontGlyphs = ${JSON.stringify(faces)};`;
  return { script, css };
}
