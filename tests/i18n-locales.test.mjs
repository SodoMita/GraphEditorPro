import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';

// The eight locales added on top of the original en/ru pair. The dictionaries
// themselves are validated while they are generated (see build-locales.mjs);
// these tests exercise the shipped index.html: registration, switching,
// persistence, plural composition and markup integrity at runtime.
const NEW_LANGS = ['de', 'fr', 'es', 'pt', 'it', 'zh', 'ja', 'ko'];
const ALL_LANGS = ['en', 'ru', ...NEW_LANGS];

const html = await readFile('index.html', 'utf8');

function createEditorDom({ savedGraph = null, lang = null } = {}) {
  const errors = [];
  const preload = [
    savedGraph ? `localStorage.setItem('graph-editor-pro-v2', ${JSON.stringify(JSON.stringify(savedGraph))});` : '',
    lang ? `localStorage.setItem('graph-editor-lang', ${JSON.stringify(lang)});` : '',
  ].join('');
  const documentHtml = preload ? html.replace('<script>', `<script>${preload}</script><script>`) : html;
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
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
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
    },
  });
  return { dom, errors };
}

const settle = window => new Promise(resolve => window.setTimeout(resolve, 60));

async function setLanguage(window, code) {
  const select = window.document.querySelector('#langSelect');
  assert.ok(select, '#langSelect exists');
  select.value = code;
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  await settle(window);
}

// Per-language spot checks for a handful of high-traffic keys: the undo button
// (data-i18n-title), the Components button (data-i18n) and the untouched
// invariants (document title, brand name).
const UI_SPOT_CHECKS = {
  de: { undo: 'Rückgängig', components: 'Komponenten' },
  fr: { undo: 'Annuler', components: 'Composantes' },
  es: { undo: 'Deshacer', components: 'Componentes' },
  pt: { undo: 'Desfazer', components: 'Componentes' },
  it: { undo: 'Annulla', components: 'Componenti' },
  zh: { undo: '撤销', components: '连通分量' },
  ja: { undo: '元に戻す', components: '連結成分' },
  ko: { undo: '실행 취소', components: '연결 요소' },
};

// n_nodes_m_edges ("{n:node} · {m:edge}") is the runtime proof that plural(),
// the noun tables and nounSep all compose correctly. Expected strings are
// derived from the rules the generator embeds per locale:
//   en/de/es/it: n === 1 -> singular; fr/pt: n === 0 || n === 1 -> singular;
//   zh/ja/ko: always the single form, nounSep ''.
const graph3 = {
  title: 'sample',
  nodes: [
    { id: 'n1', label: 'A', x: 0, y: 0, order: 0 },
    { id: 'n2', label: 'B', x: 160, y: 0, order: 1 },
    { id: 'n3', label: 'C', x: 320, y: 0, order: 2 },
  ],
  edges: [
    { id: 'e1', from: 'n1', to: 'n2', weight: '3', directed: true },
    { id: 'e2', from: 'n2', to: 'n3', weight: '4', directed: false },
    { id: 'e3', from: 'n1', to: 'n3', weight: '1', directed: true },
  ],
  settings: {},
};

const graph1 = {
  title: 'sample',
  nodes: [{ id: 'n1', label: 'A', x: 0, y: 0, order: 0 }],
  edges: [],
  settings: {},
};

const STATS_PLURAL = {
  en: '3 nodes · 3 edges',
  ru: '3 узла · 3 ребра',
  de: '3 Knoten · 3 Kanten',
  fr: '3 nœuds · 3 arêtes',
  es: '3 nodos · 3 aristas',
  pt: '3 nós · 3 arestas',
  it: '3 nodi · 3 archi',
  zh: '3个节点 · 3条边',
  ja: '3ノード · 3エッジ',
  ko: '3노드 · 3간선',
};

const STATS_SINGULAR = {
  en: '1 node · 0 edges',
  de: '1 Knoten · 0 Kanten',
  fr: '1 nœud · 0 arête',
  es: '1 nodo · 0 aristas',
  pt: '1 nó · 0 aresta',
  it: '1 nodo · 0 archi',
  zh: '1个节点 · 0条边',
  ja: '1ノード · 0エッジ',
  ko: '1노드 · 0간선',
};

test('the language selector switches the UI into each of the eight new languages', async () => {
  const { dom, errors } = createEditorDom();
  const { window } = dom;
  const document = window.document;
  await settle(window);

  assert.equal(document.documentElement.lang, 'en');
  for (const code of NEW_LANGS) {
    await setLanguage(window, code);
    const expected = UI_SPOT_CHECKS[code];
    assert.equal(document.documentElement.lang, code, `${code} sets <html lang>`);
    assert.equal(document.querySelector('#langSelect').value, code, `${code} select stays in sync`);
    assert.equal(document.querySelector('#btnUndo').getAttribute('title'), expected.undo, `${code} undo title`);
    assert.equal(document.querySelector('#btnComponents').textContent, expected.components, `${code} Components button`);
    assert.equal(document.querySelector('#docTitleInput').value, 'untitled', `${code} keeps the untitled guard`);
    assert.equal(document.querySelector('.brand-name').textContent, 'Graph Editor Pro', `${code} keeps the brand`);
  }
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('stats pill pluralises nodes and edges correctly in every language', async () => {
  const { dom, errors } = createEditorDom({ savedGraph: graph3 });
  const { window } = dom;
  const document = window.document;
  await settle(window);

  for (const [code, expected] of Object.entries(STATS_PLURAL)) {
    await setLanguage(window, code);
    assert.equal(document.querySelector('#statsPill').textContent, expected, `${code} plural stats`);
  }
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('singular and zero-count forms follow each locale plural rule', async () => {
  const { dom, errors } = createEditorDom({ savedGraph: graph1 });
  const { window } = dom;
  const document = window.document;
  await settle(window);

  for (const [code, expected] of Object.entries(STATS_SINGULAR)) {
    await setLanguage(window, code);
    assert.equal(document.querySelector('#statsPill').textContent, expected, `${code} singular stats`);
  }
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('the legacy #btnLang button cycles through all ten languages', async () => {
  const { dom, errors } = createEditorDom();
  const { window } = dom;
  const document = window.document;
  await settle(window);

  const button = document.querySelector('#btnLang');
  const code = document.querySelector('#langCode');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(code.textContent, 'RU', 'the button previews the next language');

  for (let step = 1; step <= ALL_LANGS.length; step += 1) {
    button.click();
    await settle(window);
    const current = ALL_LANGS[step % ALL_LANGS.length];
    const next = ALL_LANGS[(step + 1) % ALL_LANGS.length];
    assert.equal(document.documentElement.lang, current, `click ${step} lands on ${current}`);
    assert.equal(document.querySelector('#langSelect').value, current, 'selector follows the button');
    assert.equal(code.textContent, next.toUpperCase(), `button previews ${next}`);
    assert.ok(button.getAttribute('aria-label').endsWith(code.textContent), 'aria-label keeps the visible code');
  }
  assert.equal(document.documentElement.lang, 'en', 'ten clicks return to English');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a saved language is restored on the next load', async () => {
  const { dom, errors } = createEditorDom({ lang: 'ja' });
  const { window } = dom;
  const document = window.document;
  await settle(window);

  assert.equal(document.documentElement.lang, 'ja', 'html lang restored');
  assert.equal(document.querySelector('#langSelect').value, 'ja', 'selector restored');
  assert.equal(document.querySelector('#langCode').textContent, 'KO', 'button previews the next language');
  assert.equal(document.querySelector('#docTitleInput').value, 'untitled');
  assert.equal(window.localStorage.getItem('graph-editor-lang'), 'ja');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('no Russian text leaks into the eight new languages', async () => {
  const { dom, errors } = createEditorDom();
  const { window } = dom;
  const document = window.document;
  await settle(window);

  const hasCyrillic = text => /[\u0400-\u04FF]/.test(text || '');
  const isFontSample = text => (text || '').includes('Ж');
  const isNativeLanguageName = element => element.closest('#langSelect') !== null;

  for (const lang of NEW_LANGS) {
    await setLanguage(window, lang);
    const leaked = [];
    for (const element of document.querySelectorAll('body *')) {
      if (element.children.length) continue;
      if (isNativeLanguageName(element)) continue;
      const text = (element.textContent || '').trim();
      if (hasCyrillic(text) && !isFontSample(text)) leaked.push(`text: ${text.slice(0, 60)}`);
      const title = element.getAttribute('title');
      if (hasCyrillic(title) && !isFontSample(title)) leaked.push(`title: ${title.slice(0, 60)}`);
      const aria = element.getAttribute('aria-label');
      if (hasCyrillic(aria) && !isFontSample(aria)) leaked.push(`aria: ${aria.slice(0, 60)}`);
    }
    assert.deepEqual(leaked, [], `${lang} has no Russian leftovers`);
  }
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('help paragraphs keep their HTML markup in every new language', async () => {
  const { dom, errors } = createEditorDom();
  const { window } = dom;
  const document = window.document;
  await settle(window);

  for (const lang of NEW_LANGS) {
    await setLanguage(window, lang);
    const node = document.querySelector('[data-i18n-html="help_node"]');
    assert.ok(node, `${lang} help_node element exists`);
    assert.ok(node.innerHTML.startsWith('<b>'), `${lang} help_node keeps its <b> lead`);
    assert.ok(node.innerHTML.includes('</b>'), `${lang} help_node closes <b>`);
    const canvas = document.querySelector('[data-i18n-html="help_move_canvas"]');
    assert.ok(canvas.innerHTML.includes('class="kbd"'), `${lang} help_move_canvas keeps kbd chips`);
    // Audit fix: the mouse/keyboard chips must be localised, not English.
    for (const token of ['>Space<', '>RMB<', '>MMB<']) {
      assert.ok(!canvas.innerHTML.includes(token), `${lang} chip ${token} is localised`);
    }
    const helpPanel = document.querySelector('#panel-help');
    assert.ok(helpPanel, 'help panel exists');
    assert.ok(!helpPanel.innerHTML.includes('<script'), `${lang} help panel has no <script>`);
  }
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('every generated locale file covers exactly the base key set', async () => {
  const base = await readFile('src/app/i18n-base.ts', 'utf8');
  const baseKeys = new Set([...base.matchAll(/^  '([^']+)':/gm)].map(match => match[1]));
  assert.equal(baseKeys.size, 716, 'base dictionary has 716 unique keys');

  for (const lang of NEW_LANGS) {
    const source = await readFile(`src/app/i18n-${lang}.ts`, 'utf8');
    assert.ok(source.includes(`I18N.registerLocale('${lang}', {`), `${lang} registers itself`);
    assert.ok(source.includes('nouns: {'), `${lang} embeds its noun table`);

    const keys = [...source.matchAll(/^    '([^']+)':/gm)].map(match => match[1]);
    assert.equal(keys.length, 716, `${lang} has 716 entries`);
    assert.equal(new Set(keys).size, 716, `${lang} entries are unique`);
    assert.deepEqual(new Set(keys), baseKeys, `${lang} keys match the base set`);

    for (const line of source.split('\n')) {
      if (/[\u0400-\u04FF]/.test(line)) {
        assert.match(line, /system_font_sample/, `${lang} Cyrillic only inside system_font_sample`);
      }
    }
  }
});
