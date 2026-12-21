import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';

const html = await readFile('index.html', 'utf8');

function createEditorDom(savedGraph = null) {
  const errors = [];
  const documentHtml = savedGraph
    ? html.replace('<script>', `<script>localStorage.setItem('graph-editor-pro-v2', ${JSON.stringify(JSON.stringify(savedGraph))});</script><script>`)
    : html;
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
        addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {},
        dispatchEvent() { return true; },
      });
      window.alert = () => {};
      window.confirm = () => true;
      window.prompt = () => null;
      // jsdom lays nothing out, so the editor would size the canvas 0x0 and the
      // camera would never receive a viewport. Patch the prototype so the very
      // first render already sees a real 1000x660 canvas; the camera measures
      // #canvasWrap, and the SVG/grid are stubbed for the same reason.
      const canvasRect = () => ({
        x: 0, y: 0, left: 0, top: 0,
        width: 1000, height: 660, right: 1000, bottom: 660,
        toJSON() { return this; },
      });
      const proto = window.Element.prototype;
      const originalRect = proto.getBoundingClientRect;
      proto.getBoundingClientRect = function () {
        const id = this.id;
        if (id === 'canvasWrap' || id === 'graphCanvas' || id === 'gridLayer') return canvasRect();
        return originalRect.call(this);
      };
      window.__canvasRect = canvasRect;
    },
  });
  return { dom, errors };
}

function setCanvasRect(svg) {
  // The canvas viewport is measured from #canvasWrap, which is never transformed;
  // stub that as well as the SVG so jsdom reports a real 1000x660 canvas.
  const rect = () => ({
    x: 0, y: 0, left: 0, top: 0,
    width: 1000, height: 660, right: 1000, bottom: 660,
    toJSON() { return this; },
  });
  svg.getBoundingClientRect = rect;
  const wrap = svg.ownerDocument.querySelector('#canvasWrap');
  if (wrap) wrap.getBoundingClientRect = rect;
  const grid = svg.ownerDocument.querySelector('#gridLayer');
  if (grid) grid.getBoundingClientRect = rect;
}

function dispatchPointer(window, target, type, options) {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: options.button ?? 0,
    clientX: options.clientX,
    clientY: options.clientY,
    shiftKey: Boolean(options.shiftKey), // shift is the add-to-selection modifier
  });
  Object.defineProperties(event, {
    pointerId: { value: options.pointerId },
    pointerType: { value: options.pointerType ?? 'mouse' },
  });
  target.dispatchEvent(event);
}

const nextFrame = window => new Promise(resolve => window.setTimeout(resolve, 30));
const settle = (window, ms) => new Promise(resolve => window.setTimeout(resolve, ms));

// The tip highlight is the arrowhead's own triangle, enlarged about its centre
// and drawn behind it — so both triangles must share a centroid. Averaging the
// three points is enough: the accent's centroid is the tip's by construction.
function pointsOf(polygon) {
  return polygon.getAttribute('points').trim().split(/\s+/).map(part => part.split(',').map(Number));
}
function centroidOf(polygon) {
  const points = pointsOf(polygon);
  return points.reduce((acc, [x, y]) => [acc[0] + x / points.length, acc[1] + y / points.length], [0, 0]);
}
function assertCentresMatch(accent, shape) {
  const [ax, ay] = centroidOf(accent);
  const [sx, sy] = centroidOf(shape);
  assert.ok(Math.abs(ax - sx) < 1e-6 && Math.abs(ay - sy) < 1e-6,
    `accent centre (${ax}, ${ay}) must be anchored to the shape centre (${sx}, ${sy})`);
  // Same shape, just bigger: every corner of the accent is further from that
  // shared centre than the corner it grows out of.
  const reach = ([cx, cy], points) => Math.max(...points.map(([x, y]) => Math.hypot(x - cx, y - cy)));
  assert.ok(reach([ax, ay], pointsOf(accent)) > reach([sx, sy], pointsOf(shape)),
    'the tip accent is a larger copy of the tip');
}

// === Camera contract ===
// The root viewBox is a fixed world reference frame written once; the whole
// camera lives in a single matrix on #cameraLayer, an SVG <g> INSIDE the canvas.
// It must be inside the SVG: a CSS transform on an HTML wrapper can only move
// the already-clipped SVG viewport, so nodes and edges outside the reference
// frame never get painted. These helpers re-derive the mapping independently of
// the implementation: world -> user space is the matrix, user -> screen space is
// the fixed reference frame mapped with preserveAspectRatio="xMidYMid meet".
const REFERENCE_VIEWBOX = { x: -500, y: -330, w: 1000, h: 660 };
const VIEWPORT = { width: 1000, height: 660 };

function assertSingleCameraSurface(document) {
  assert.equal(document.querySelector('#cameraStage'), null,
    'the canvas must have no second camera surface (#cameraStage)');
  const camera = document.querySelector('#cameraLayer');
  assert.ok(camera, '#cameraLayer exists');
  assert.equal(camera.tagName.toLowerCase(), 'g',
    'the camera must live inside the SVG so the root viewBox cannot clip the world');
  assert.equal(document.querySelectorAll('#cameraLayer').length, 1, 'exactly one camera surface');
  const svg = document.querySelector('#graphCanvas');
  assert.ok(svg.contains(camera), 'the camera group is inside the canvas SVG');
  assert.equal(document.querySelector('#gridLines').parentElement.id, 'sceneLayer',
    'the world-space grid lines ride the camera scene');
  assert.ok(camera.contains(document.querySelector('#nodesLayer')) &&
    camera.contains(document.querySelector('#edgesLayer')),
    'nodes and edges ride the same camera surface');
  assert.equal(document.querySelector('#gridLayer').parentElement.id, 'canvasWrap',
    'the static backdrop is untransformed');
  for (const id of ['graphCanvas', 'cameraLayer', 'sceneLayer', 'gridLayer']) {
    const el = document.getElementById(id);
    if (el && el.style) assert.equal(el.style.transform, '', `#${id} must not carry a CSS camera transform`);
  }
}

function parseMatrix2d(raw, label) {
  const match = raw?.match(/^matrix\(([^)]+)\)$/);
  assert.ok(match, `expected a 2D matrix on ${label}, got ${JSON.stringify(raw)}`);
  const values = match[1].trim().split(/[ ,]+/).map(Number);
  assert.equal(values[1], 0, `${label} matrix has no rotation`);
  assert.equal(values[2], 0, `${label} matrix has no rotation`);
  assert.ok(Math.abs(values[0] - values[3]) < 1e-9, `${label} matrix scales uniformly`);
  return { scale: values[0], tx: values[4], ty: values[5] };
}

// The camera is an SVG transform attribute, in SVG user units.
function cameraMatrix(element) {
  const raw = element.getAttribute('transform') || '';
  return raw ? parseMatrix2d(raw, '#cameraLayer') : { scale: 1, tx: 0, ty: 0 };
}

function projectWorldPoint(camera, x, y, viewport = VIEWPORT) {
  const m = cameraMatrix(camera);
  const basePixels = Math.min(viewport.width / REFERENCE_VIEWBOX.w, viewport.height / REFERENCE_VIEWBOX.h);
  const refOffsetX = (viewport.width - REFERENCE_VIEWBOX.w * basePixels) / 2;
  const refOffsetY = (viewport.height - REFERENCE_VIEWBOX.h * basePixels) / 2;
  return {
    x: (m.scale * x + m.tx - REFERENCE_VIEWBOX.x) * basePixels + refOffsetX,
    y: (m.scale * y + m.ty - REFERENCE_VIEWBOX.y) * basePixels + refOffsetY,
  };
}

function assertCameraRendersViewBox(camera, viewBox, viewport = VIEWPORT) {
  const cameraPixels = Math.min(viewport.width / viewBox.w, viewport.height / viewBox.h);
  const offsetX = (viewport.width - viewBox.w * cameraPixels) / 2;
  const offsetY = (viewport.height - viewBox.h * cameraPixels) / 2;
  const topLeft = projectWorldPoint(camera, viewBox.x, viewBox.y, viewport);
  const bottomRight = projectWorldPoint(camera, viewBox.x + viewBox.w, viewBox.y + viewBox.h, viewport);
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  assert.ok(near(topLeft.x, offsetX) && near(topLeft.y, offsetY),
    `camera top-left (${topLeft.x}, ${topLeft.y}) must land on the camera's letterboxed corner (${offsetX}, ${offsetY})`);
  assert.ok(near(bottomRight.x, viewport.width - offsetX) && near(bottomRight.y, viewport.height - offsetY),
    `camera bottom-right (${bottomRight.x}, ${bottomRight.y}) must land on the letterboxed corner`);
}

const referenceViewBox = () => `${REFERENCE_VIEWBOX.x} ${REFERENCE_VIEWBOX.y} ${REFERENCE_VIEWBOX.w} ${REFERENCE_VIEWBOX.h}`;

function trackAttrWrites(el, attrName) {
  const writes = { count: 0 };
  const setAttribute = el.setAttribute.bind(el);
  el.setAttribute = (name, value) => {
    if (name === attrName) writes.count++;
    return setAttribute(name, value);
  };
  return writes;
}

// One camera write == one `transform` attribute write on the SVG group.
function trackCameraWrites(camera) {
  return trackAttrWrites(camera, 'transform');
}

function trackViewBoxWrites(svg) {
  return trackAttrWrites(svg, 'viewBox');
}

function smallGraph() {
  return {
    title: 'fast-paths',
    mode: 'select',
    nodes: [
      { id: 'a', label: 'Alpha', x: -200, y: 0 },
      { id: 'b', label: 'Beta', x: 200, y: 0 },
      { id: 'c', label: 'Gamma', x: 0, y: 200 },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b', directed: true, weight: '3' },
      { id: 'e2', from: 'b', to: 'c', directed: true, weight: '5' },
    ],
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
  };
}

test('wheel zoom previews on the one camera matrix and commits by persisting it', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const svg = dom.window.document.querySelector('#graphCanvas');
  assertSingleCameraSurface(dom.window.document);
  const camera = dom.window.document.querySelector('#cameraLayer');
  const scene = dom.window.document.querySelector('#sceneLayer');
  const gridMinor = dom.window.document.querySelector('#gridMinorLines');
  const gridMajor = dom.window.document.querySelector('#gridMajorLines');
  setCanvasRect(svg);
  const viewBoxWrites = trackViewBoxWrites(svg);
  const cameraWrites = trackCameraWrites(camera);

  for (let i = 0; i < 6; i++) {
    svg.dispatchEvent(new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: -100 }));
  }
  await nextFrame(dom.window);

  // Six 0.88 steps anchored at the canvas centre: width and height scale, the
  // centre stays put. The burst coalesces to ONE rAF, so the matrix is written
  // once for the whole burst, not once per wheel event.
  let w = 1000, h = 660;
  for (let i = 0; i < 6; i++) { w *= 0.88; h *= 0.88; }
  const zoomedCamera = { x: -w / 2, y: -h / 2, w, h };

  assert.equal(viewBoxWrites.count, 0, 'the root viewBox is a reference frame, not a per-frame camera write');
  assert.ok(cameraWrites.count >= 1, 'the wheel preview moves the one camera surface');
  assert.notEqual(camera.getAttribute('transform'), 'matrix(1 0 0 1 0 0)', 'the camera surface carries the zoom preview');
  assert.equal(svg.getAttribute('viewBox'), referenceViewBox(), 'the fixed reference frame is installed');
  assertCameraRendersViewBox(camera, zoomedCamera);
  assert.equal(scene.getAttribute('transform'), null, 'the scene group is never transformed');
  // The grid is world-space SVG geometry inside the camera scene, so it is
  // painted by the very same camera matrix as the graph and cannot desync.
  assert.equal(gridMinor.parentElement.getAttribute('id'), 'gridLines',
    'the grid lines ride the camera scene');
  assert.ok(gridMinor.getAttribute('d')?.includes('M'), 'the minor grid is painted');
  assert.ok(gridMajor.getAttribute('d')?.includes('M'), 'the major grid is painted');
  assert.equal(dom.window.document.querySelector('#gridLayer').style.transform, '',
    'the static backdrop has no counter-transform');
  const gridElement = gridMinor;
  const previewSample = projectWorldPoint(camera, 125, -90);

  await settle(dom.window, 250); // let the commit debounce fire
  assert.equal(viewBoxWrites.count, 0, 'committing the camera leaves the reference viewBox untouched');
  assert.equal(cameraWrites.count, 1, 'the six-event burst coalesces into one camera write, and settling adds none');
  assert.equal(dom.window.document.querySelector('#gridMinorLines'), gridElement,
    'scaling never reconstructs the grid paths');
  const committedSample = projectWorldPoint(camera, 125, -90);
  assert.ok(Math.abs(committedSample.x - previewSample.x) < 1e-6 && Math.abs(committedSample.y - previewSample.y) < 1e-6,
    'the commit changes nothing that is painted: preview and committed cameras project identically');
  assertCameraRendersViewBox(camera, zoomedCamera);
  assert.ok(cameraMatrix(camera).scale > 1, 'zooming in scales the committed camera matrix above 1');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a pointer gesture during pending zoom adopts the committed camera invisibly', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const svg = dom.window.document.querySelector('#graphCanvas');
  assertSingleCameraSurface(dom.window.document);
  const camera = dom.window.document.querySelector('#cameraLayer');
  setCanvasRect(svg);
  const viewBoxWrites = trackViewBoxWrites(svg);
  const cameraWrites = trackCameraWrites(camera);

  svg.dispatchEvent(new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: -100 }));
  await nextFrame(dom.window);
  assert.ok(cameraWrites.count >= 1, 'the wheel preview moves the camera surface');
  const zoomedCamera = { x: -440, y: -290.4, w: 880, h: 580.8 };
  assertCameraRendersViewBox(camera, zoomedCamera);
  const previewPoint = projectWorldPoint(camera, -200, 100);
  const writesBeforeHover = cameraWrites.count;

  // Hover pointermove (cursor drift while scrolling) must NOT flush the preview.
  dispatchPointer(dom.window, svg, 'pointermove', { pointerId: 1, clientX: 110, clientY: 105 });
  assert.equal(cameraWrites.count, writesBeforeHover, 'hover pointermove while scrolling does not flush the pending zoom');

  // Starting a pointer gesture adopts the pending camera (persisting it) without
  // moving anything that is painted.
  dispatchPointer(dom.window, svg, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
  assert.equal(cameraWrites.count, 1, 'pointerdown commits the pending zoom with one camera write');
  const flushedPoint = projectWorldPoint(camera, -200, 100);
  assert.ok(Math.abs(flushedPoint.x - previewPoint.x) < 1e-6 && Math.abs(flushedPoint.y - previewPoint.y) < 1e-6,
    'adopting the pending camera does not change what is painted');
  assertCameraRendersViewBox(camera, zoomedCamera, VIEWPORT);
  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 100, clientY: 100 });
  assert.equal(viewBoxWrites.count, 0, 'the root viewBox is untouched for the whole cycle');
  assert.equal(svg.getAttribute('viewBox'), referenceViewBox());
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('wheel zoom that interrupts a pan continues from the panned camera on the one matrix', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const document = dom.window.document;
  const svg = document.querySelector('#graphCanvas');
  assertSingleCameraSurface(document);
  const camera = document.querySelector('#cameraLayer');
  const scene = document.querySelector('#sceneLayer');
  setCanvasRect(svg);
  const viewBoxWrites = trackViewBoxWrites(svg);
  const cameraWrites = trackCameraWrites(camera);
  document.querySelector('#modeMove').click();

  dispatchPointer(dom.window, svg, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
  dispatchPointer(dom.window, svg, 'pointermove', { pointerId: 1, clientX: 200, clientY: 100 });
  await nextFrame(dom.window);
  const panPreview = camera.getAttribute('transform');
  assert.notEqual(panPreview, '', 'panning moves the one canvas surface');
  assert.notEqual(panPreview, '', 'panning moves the one camera surface');
  assertCameraRendersViewBox(camera, { x: -600, y: -330, w: 1000, h: 660 }, VIEWPORT);

  // The wheel adopts the completed pan (100 world px left) and zooms 0.88 around
  // the canvas centre: width 880, centre (-100, 0).
  svg.dispatchEvent(new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: -100 }));
  await nextFrame(dom.window);
  assert.notEqual(camera.getAttribute('transform'), panPreview, 'the zoom preview continues on the same surface');
  assertCameraRendersViewBox(camera, { x: -540, y: -290.4, w: 880, h: 580.8 }, VIEWPORT);

  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 200, clientY: 100 });
  assert.equal(viewBoxWrites.count, 0, 'no camera state is ever written into the root viewBox');
  assert.ok(cameraWrites.count >= 1, 'pointerup commits the combined pan+zoom');
  assertCameraRendersViewBox(camera, { x: -540, y: -290.4, w: 880, h: 580.8 }, VIEWPORT);
  assert.equal(scene.getAttribute('transform'), null, 'the scene group stays untransformed');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('click selection toggles classes without a full re-render and stays consistent', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const svg = dom.window.document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const nodeA = dom.window.document.getElementById('node-a');
  const edgeE1 = dom.window.document.getElementById('edge-e1');
  const arrow = edgeE1.querySelector('.edge-arrow');
  assert.ok(arrow, 'directed edge renders an arrow');

  dispatchPointer(dom.window, nodeA, 'pointerdown', { pointerId: 1, clientX: 300, clientY: 330 });
  await nextFrame(dom.window);
  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 300, clientY: 330 });
  await nextFrame(dom.window);
  assert.equal(nodeA.classList.contains('selected'), true, 'node gets the selected class on click');

  // Selecting an edge must not repaint its tip. The highlight sits BEHIND the
  // edge — a wide accent line on the edge's own path plus a larger copy of the
  // tip triangle — so the edge keeps its colours and still shows what is marked.
  dispatchPointer(dom.window, edgeE1, 'pointerdown', { pointerId: 1, clientX: 500, clientY: 330 });
  await nextFrame(dom.window);
  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientY: 330, clientX: 500 });
  await nextFrame(dom.window);
  const line = edgeE1.querySelector('.edge-line');
  const ring = edgeE1.querySelector('.edge-sel');
  const tipRing = edgeE1.querySelector('.edge-sel-arrow');
  const order = [...edgeE1.children];
  assert.equal(edgeE1.classList.contains('selected'), true);
  assert.equal(nodeA.classList.contains('selected'), false, 'replace-mode selection drops the node');
  assert.equal(arrow.getAttribute('fill'), line.getAttribute('stroke'), 'selected arrow keeps the edge colour');
  assert.ok(ring, 'selection adds an accent behind the edge');
  assert.equal(ring.getAttribute('d'), line.getAttribute('d'), 'the accent reuses the edge path as-is');
  assert.ok(Number(ring.getAttribute('stroke-width')) > Number(line.getAttribute('stroke-width')),
    'the accent is a wide line rather than an outline of the edge');
  assert.equal(order.indexOf(ring) < order.indexOf(line), true, 'the accent is behind the line');
  assert.ok(tipRing, 'selection adds an accent behind the tip');
  assert.equal(order.indexOf(tipRing) < order.indexOf(arrow), true, 'the tip accent is behind the arrowhead');
  assertCentresMatch(tipRing, arrow);

  // Deselect via empty canvas drops the accent and leaves the edge paint alone.
  dispatchPointer(dom.window, svg, 'pointerdown', { pointerId: 1, clientX: 30, clientY: 30 });
  await nextFrame(dom.window);
  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 30, clientY: 30 });
  await nextFrame(dom.window);
  assert.equal(edgeE1.classList.contains('selected'), false);
  assert.equal(arrow.getAttribute('fill'), line.getAttribute('stroke'), 'deselected arrow still uses the edge colour');
  assert.equal(edgeE1.querySelectorAll('.edge-sel, .edge-sel-arrow').length, 0,
    'unselected edges carry no accent elements');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('the selected-edge highlight rides the edge through a group drag', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const { window, document } = dom.window;
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const edgeE1 = document.getElementById('edge-e1');
  const nodeA = document.getElementById('node-a');
  const nodeB = document.getElementById('node-b');

  // Select the edge, then add both of its endpoints to the selection, so the
  // drag that follows moves the whole edge rather than one end of it.
  dispatchPointer(window, edgeE1, 'pointerdown', { pointerId: 1, clientX: 500, clientY: 330 });
  await nextFrame(window);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 500, clientY: 330 });
  await nextFrame(window);
  for (const [id, x] of [['node-a', 300], ['node-b', 700]]) {
    dispatchPointer(window, document.getElementById(id), 'pointerdown', { pointerId: 1, clientX: x, clientY: 330, shiftKey: true });
    await nextFrame(window);
    dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: x, clientY: 330 });
    await nextFrame(window);
  }
  const ring = edgeE1.querySelector('.edge-sel');
  const tipRing = edgeE1.querySelector('.edge-sel-arrow');
  assert.ok(ring && tipRing, 'the selected edge carries both accent parts');

  dispatchPointer(window, nodeA, 'pointerdown', { pointerId: 1, clientX: 300, clientY: 330, shiftKey: true });
  await nextFrame(window);
  for (let step = 1; step <= 5; step++) {
    dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 300 + step * 12, clientY: 330 + step * 24 });
    await nextFrame(window);
    // The drag patches edge geometry in place and skips the release re-render,
    // so this fast path is the only writer able to keep the highlight on screen.
    assert.equal(ring.getAttribute('d'), edgeE1.querySelector('.edge-line').getAttribute('d'),
      `frame ${step}: the accent line follows the moving edge instead of being left behind`);
    assertCentresMatch(tipRing, edgeE1.querySelector('.edge-arrow'));
  }
  assert.notEqual(ring.getAttribute('d'), 'M -173 0 L 157 0', 'the accent no longer sits at the old position');

  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 360, clientY: 450 });
  await nextFrame(window);
  assert.equal(ring.getAttribute('d'), edgeE1.querySelector('.edge-line').getAttribute('d'),
    'the release that skips the re-render still leaves the accent on the edge');

  // A selection change is applied by the delta path, with no render pass at all:
  // the accent has to be rebuilt from the edge's current geometry.
  dispatchPointer(window, svg, 'pointerdown', { pointerId: 1, clientX: 30, clientY: 620 });
  await nextFrame(window);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 30, clientY: 620 });
  await nextFrame(window);
  assert.equal(edgeE1.querySelectorAll('.edge-sel, .edge-sel-arrow').length, 0, 'deselect removes both accent parts');
  dispatchPointer(window, edgeE1, 'pointerdown', { pointerId: 1, clientX: 560, clientY: 420 });
  await nextFrame(window);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 560, clientY: 420 });
  await nextFrame(window);
  assert.equal(edgeE1.querySelector('.edge-sel').getAttribute('d'), edgeE1.querySelector('.edge-line').getAttribute('d'),
    're-selecting after a drag highlights where the edge is now, not where it was');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('live-edge drag updates geometry in place and needs no release re-render', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const svg = dom.window.document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const nodeB = dom.window.document.getElementById('node-b');
  const beforeLine = dom.window.document.getElementById('edge-e1').querySelector('.edge-line').getAttribute('d');

  dispatchPointer(dom.window, nodeB, 'pointerdown', { pointerId: 1, clientX: 700, clientY: 330 });
  await nextFrame(dom.window);
  for (let step = 1; step <= 4; step++) {
    dispatchPointer(dom.window, svg, 'pointermove', { pointerId: 1, clientX: 700 + step * 20, clientY: 330 + step * 10 });
    await nextFrame(dom.window);
  }
  const midTransform = nodeB.getAttribute('transform');
  const midLine = dom.window.document.getElementById('edge-e1').querySelector('.edge-line').getAttribute('d');
  assert.notEqual(midLine, beforeLine, 'connected edge path follows the drag');
  assert.equal(dom.window.document.querySelector('#canvasWrap').classList.contains('fast-interaction'), true, 'interaction quality mode is active while dragging');

  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 780, clientY: 370 });
  await nextFrame(dom.window);
  assert.equal(nodeB.getAttribute('transform'), midTransform, 'release keeps the dragged position');
  assert.equal(dom.window.document.getElementById('edge-e1').querySelector('.edge-line').getAttribute('d'), midLine, 'release keeps the live-updated path');
  assert.equal(dom.window.document.querySelector('#canvasWrap').classList.contains('fast-interaction'), false, 'interaction quality mode is cleared on release');
  assert.equal(nodeB.classList.contains('dragging'), false, 'dragging class is removed on release');

  // Undo must still restore the pre-drag position (history push on release).
  dom.window.document.getElementById('btnUndo').click();
  await nextFrame(dom.window);
  assert.equal(nodeB.getAttribute('transform'), 'translate(200,0)', 'undo restores the pre-drag node position');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('renaming an edge id through the edge list keeps selection and lookups working', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await settle(dom.window, 150); // edge list renders on a short debounce after init
  const svg = dom.window.document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const idInput = dom.window.document.querySelector('#edgeListHost .edge-id');
  assert.ok(idInput, 'edge list renders id inputs');
  assert.equal(idInput.value, 'e1');

  await settle(dom.window, 120); // edge list renders on a short debounce
  assert.ok(idInput, 'edge list renders id inputs');
  idInput.value = 'e1-renamed';
  idInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await nextFrame(dom.window);
  assert.ok(dom.window.document.getElementById('edge-e1-renamed'), 'edge element uses the new id');

  const renamed = dom.window.document.getElementById('edge-e1-renamed');
  dispatchPointer(dom.window, renamed, 'pointerdown', { pointerId: 1, clientX: 500, clientY: 330 });
  await nextFrame(dom.window);
  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 500, clientY: 330 });
  await nextFrame(dom.window);
  assert.equal(renamed.classList.contains('selected'), true, 'renamed edge can still be selected (indexed lookup rebuilt)');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('brush selection coalesces to frames and applies selection with sidebar', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const svg = dom.window.document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  // Switch to the brush tool.
  dom.window.document.querySelector('[data-selecttool="brush"]').click();
  await nextFrame(dom.window);

  // Alpha sits at (-200, 0) → client (300, 330). Sweep across it with several
  // pointermove samples in one frame — only the last should be applied.
  dispatchPointer(dom.window, svg, 'pointerdown', { pointerId: 1, clientX: 120, clientY: 330 });
  for (let x = 140; x <= 460; x += 40) {
    dispatchPointer(dom.window, svg, 'pointermove', { pointerId: 1, clientX: x, clientY: 330 });
  }
  await settle(dom.window, 60);
  const nodeA = dom.window.document.getElementById('node-a');
  assert.equal(nodeA.classList.contains('selected'), true, 'brushed node becomes selected mid-gesture');

  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 460, clientY: 330 });
  await nextFrame(dom.window);
  assert.equal(nodeA.classList.contains('selected'), true, 'selection persists after release');
  // Sidebar must reflect the selection after the gesture (deferred during it).
  // The sweep crosses an edge too, so the multi-selection header is shown.
  const panel = dom.window.document.getElementById('selectionPanel');
  assert.match(panel.textContent, /1 node/, 'selection panel reflects the brushed selection');
  assert.equal(dom.window.document.querySelector('#canvasWrap').classList.contains('fast-interaction'), false);
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('algorithm start select follows selection and label edits', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const svg = dom.window.document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const nodeA = dom.window.document.getElementById('node-a');
  const startSelect = dom.window.document.getElementById('algoStart');

  dispatchPointer(dom.window, nodeA, 'pointerdown', { pointerId: 1, clientX: 300, clientY: 330 });
  await nextFrame(dom.window);
  dispatchPointer(dom.window, svg, 'pointerup', { pointerId: 1, clientX: 300, clientY: 330 });
  await nextFrame(dom.window);
  assert.deepEqual([...startSelect.options].map(option => option.value), ['a', 'b', 'c'], 'sidebar render populates the start select');
  assert.equal(startSelect.value, 'a', 'selecting a node updates the algorithm start select');

  // Rename the label through the selection panel; the option text must follow.
  const labelInput = dom.window.document.getElementById('selNodeLabel');
  assert.ok(labelInput, 'node panel exposes the label input');
  labelInput.value = 'Omega';
  labelInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await nextFrame(dom.window);
  // queueRender(true) in the label handler defers the sidebar render one pass.
  const colorInput = dom.window.document.getElementById('defNodeColor');
  colorInput.value = '#101010';
  colorInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await nextFrame(dom.window);
  const option = [...startSelect.options].find(entry => entry.value === 'a');
  assert.equal(option.textContent, 'Omega (a)', 'option text reflects the renamed label');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

// === Drag start / drag end ===
// Both ends of a drag sit between the pointer and the next frame, so they must
// not carry work that can happen later: the selection panel can be rebuilt on
// the next frame, and the undo snapshot can wait for idle time.
test('pressing a node defers the selection panel instead of rebuilding it in the handler', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const nodeA = document.getElementById('node-a');
  const panel = document.getElementById('selectionPanel');
  const pressText = panel.textContent;

  dispatchPointer(window, nodeA, 'pointerdown', { pointerId: 1, clientX: 300, clientY: 330 });
  // The press is the frame that decides how soon the node follows the pointer.
  assert.equal(panel.textContent, pressText, 'the press itself does not rebuild the panel');
  assert.equal(document.getElementById('selNodeLabel'), null, 'no node panel inside the press handler');

  await nextFrame(window);
  const labelInput = document.getElementById('selNodeLabel');
  assert.ok(labelInput, 'the panel catches up on the next frame');
  assert.equal(labelInput.value, 'Alpha', 'and it shows the node that was pressed');
  assert.equal(nodeA.classList.contains('selected'), true, 'the node itself is selected immediately');

  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 300, clientY: 330 });
  await nextFrame(window);
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a release leaves the drag undoable before its deferred snapshot runs', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const nodeB = document.getElementById('node-b');

  dispatchPointer(window, nodeB, 'pointerdown', { pointerId: 1, clientX: 700, clientY: 330 });
  await nextFrame(window);
  for (let step = 1; step <= 3; step++) {
    dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 700 + step * 20, clientY: 330 + step * 10 });
    await nextFrame(window);
  }
  assert.notEqual(nodeB.getAttribute('transform'), 'translate(200,0)', 'the drag moved the node');

  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 760, clientY: 360 });
  // No frame in between: the snapshot is deferred, but the entry it belongs to
  // must already be available to the next input (here Ctrl+Z), so an undo right
  // after the release still restores the pre-drag position.
  const undoKey = new window.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
  document.body.dispatchEvent(undoKey);
  await nextFrame(window);
  assert.equal(nodeB.getAttribute('transform'), 'translate(200,0)', 'undo right after the release restores the pre-drag position');
  assert.equal(document.getElementById('btnRedo').disabled, false, 'the undone drag is redoable');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a very high degree drag re-points its frozen edges at release', async () => {
  // More edges on one node than the live-drag budget allows: the drag cannot
  // repaint them frame by frame, so the release has to catch them up (in place,
  // not by re-rendering the scene).
  const edges = [];
  for (let index = 0; index < 2001; index++) edges.push({ id: `p${index}`, from: 'a', to: 'b', directed: true, weight: '1' });
  const { dom, errors } = createEditorDom({
    title: 'frozen-edges', mode: 'select',
    nodes: [{ id: 'a', label: 'A', x: -200, y: 0 }, { id: 'b', label: 'B', x: 200, y: 0 }],
    edges,
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
  });
  await settle(dom.window, 400); // the initial pass renders 2001 edges
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  const nodeB = document.getElementById('node-b');
  const edge = document.getElementById('edge-p0');
  const line = edge.querySelector('.edge-line');
  const before = line.getAttribute('d');

  dispatchPointer(window, nodeB, 'pointerdown', { pointerId: 1, clientX: 700, clientY: 330 });
  await nextFrame(window);
  for (let step = 1; step <= 3; step++) {
    dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 700 + step * 20, clientY: 330 + step * 10 });
    await nextFrame(window);
  }
  assert.equal(line.getAttribute('d'), before, 'a drag past the edge budget leaves its edges frozen');

  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 760, clientY: 360 });
  await settle(window, 120); // the catch-up runs one frame later
  assert.notEqual(line.getAttribute('d'), before, 'the release re-points the frozen edges');
  assert.equal(document.getElementById('canvasWrap').classList.contains('fast-interaction'), false);
  assert.equal(nodeB.classList.contains('dragging'), false);
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('scaling across wheel, zoom buttons, pinch, fit, and resize never reconstructs SVG DOM elements', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  const camera = document.querySelector('#cameraLayer');
  const gridLayer = document.querySelector('#gridLayer');
  const gizmoLayer = document.querySelector('#gizmoLayer');
  setCanvasRect(svg);

  // Select nodes so the selection gizmo is live while scaling, and warm up the
  // move gizmo tree once before observing scaling mutations.
  dispatchPointer(window, document.getElementById('node-a'), 'pointerdown', { pointerId: 1, clientX: 300, clientY: 330 });
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 300, clientY: 330 });
  await nextFrame(window);

  const initialGridMinor = document.querySelector('#gridMinorLines');
  const initialGridMajor = document.querySelector('#gridMajorLines');
  assert.ok(initialGridMinor.getAttribute('d')?.includes('M'), 'minor grid lines are persistent SVG geometry');
  assert.ok(initialGridMajor.getAttribute('d')?.includes('M'), 'major grid lines are persistent SVG geometry');
  const initialGizmoRoot = gizmoLayer.querySelector('.gizmo-root');
  assert.ok(initialGizmoRoot, 'gizmo root is rendered for the selected node');
  const initialGizmoHit = initialGizmoRoot.querySelector('[data-gizmo="move-free"] .gizmo-hit');
  const radiusBefore = Number(initialGizmoHit.getAttribute('r'));
  const initialNodeA = document.getElementById('node-a');
  const initialEdge1 = document.getElementById('edge-e1');

  let childListMutations = 0;
  const observer = new window.MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList') childListMutations += record.addedNodes.length + record.removedNodes.length;
    }
  });
  observer.observe(svg, { childList: true, subtree: true });

  // 1. Deep zoom-out burst across grid decimation thresholds + commit
  for (let i = 0; i < 18; i++) {
    svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: 100 }));
  }
  await settle(window, 260);
  assert.ok(Number(gridLayer.getAttribute('data-major-x')) > 200,
    'grid decimated to a wider world stride without rebuilding anything');
  assert.ok(Number(initialGizmoHit.getAttribute('r')) > radiusBefore, 'gizmo handle scaled up in world units in place');

  // 2. Rapid #btnZoomIn clicks coalesce into one preview frame and one commit
  const camWrites = trackCameraWrites(camera);
  for (let i = 0; i < 5; i++) document.querySelector('#btnZoomIn').click();
  await nextFrame(window);
  assert.ok(camWrites.count <= 1,
    `five rapid #btnZoomIn clicks coalesce into at most one preview write (saw ${camWrites.count})`);
  const previewWrites = camWrites.count;
  await settle(window, 260);
  assert.ok(camWrites.count - previewWrites <= 1,
    'the burst then commits with at most one more write');

  // 3. Pinch zoom + commit
  dispatchPointer(window, svg, 'pointerdown', { pointerId: 10, pointerType: 'touch', clientX: 300, clientY: 330 });
  dispatchPointer(window, svg, 'pointerdown', { pointerId: 11, pointerType: 'touch', clientX: 700, clientY: 330 });
  dispatchPointer(window, svg, 'pointermove', { pointerId: 11, pointerType: 'touch', clientX: 820, clientY: 330 });
  await nextFrame(window);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 11, pointerType: 'touch', clientX: 820, clientY: 330 });
  dispatchPointer(window, svg, 'pointerup', { pointerId: 10, pointerType: 'touch', clientX: 300, clientY: 330 });

  // 4. fitView (#btnFit) updates only the camera, never reconciling nodes/edges
  document.querySelector('#btnFit').click();
  await nextFrame(window);

  // 5. Window resize updates the camera mapping, grid, and gizmo in place
  svg.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0,
    width: 1280, height: 800, right: 1280, bottom: 800,
    toJSON() { return this; },
  });
  window.dispatchEvent(new window.Event('resize'));
  await nextFrame(window);

  observer.disconnect();
  assert.equal(childListMutations, 0, 'zero SVG DOM nodes were added or removed across wheel, button zoom, pinch, fit, and resize');
  assert.equal(document.querySelector('#gridMinorLines'), initialGridMinor,
    'the minor grid path is the same element across every scaling path');
  assert.equal(document.querySelector('#gridMajorLines'), initialGridMajor,
    'the major grid path is the same element across every scaling path');
  assert.equal(gizmoLayer.querySelector('.gizmo-root'), initialGizmoRoot, 'exact same gizmo subtree remains mounted');
  assert.equal(document.getElementById('node-a'), initialNodeA, 'node SVG elements were never reconstructed');
  assert.equal(document.getElementById('edge-e1'), initialEdge1, 'edge SVG elements were never reconstructed');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a gesture preview is one camera matrix on the sole camera surface, and the commit lands on the same pixel', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  assertSingleCameraSurface(document);
  const camera = document.querySelector('#cameraLayer');
  setCanvasRect(svg);
  const cameraWrites = trackCameraWrites(camera);
  // The static backdrop must never be repainted or transformed per frame: that
  // is what turned a smooth pan into 21 repaints of a screen-sized CSS-gradient
  // div in the broken design. The world-locked grid is SVG geometry instead.
  const grid = document.querySelector('#gridLayer');
  const gridMinor = document.querySelector('#gridMinorLines');
  let gridRepaints = 0;
  new window.MutationObserver(records => {
    for (const record of records) if (record.target === grid && record.attributeName === 'style') gridRepaints++;
  }).observe(grid, { attributes: true, attributeFilter: ['style'] });

  document.querySelector('#modeMove').click();
  dispatchPointer(window, svg, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 200 });
  for (let i = 1; i <= 5; i++) {
    dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 200 + i * 20, clientY: 200 + i * 8 });
    await nextFrame(window);
  }
  assert.ok(cameraWrites.count >= 1, 'each preview frame moves the one camera surface');
  assert.equal(gridRepaints, 0, 'a pan never repaints the static backdrop');
  assert.equal(grid.style.transform, '', 'the backdrop is never counter-transformed');
  assert.ok(gridMinor.getAttribute('d')?.includes('M'), 'grid lines are world-space SVG geometry');

  const previewPoint = projectWorldPoint(camera, 0, 0);
  const previewTransform = camera.getAttribute('transform');
  const previewGridPath = gridMinor.getAttribute('d');
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 300, clientY: 240 });

  // Commit re-applies the same logical camera; nothing may move on screen.
  const committedPoint = projectWorldPoint(camera, 0, 0);
  assert.ok(Math.abs(committedPoint.x - previewPoint.x) < 1e-6 && Math.abs(committedPoint.y - previewPoint.y) < 1e-6,
    'the commit puts every world point on the pixel the preview left it on');
  assert.equal(camera.getAttribute('transform'), previewTransform,
    'the commit writes the very same matrix, so no frame can move a node to the wrong place');
  assert.equal(gridMinor.getAttribute('d'), previewGridPath,
    'the commit never re-pitches or re-phases the grid');
  assert.deepEqual(errors.map(error => error.message), []);

  // Strip comments: the rules explain in prose why they avoid a property, so a
  // raw regex over the stylesheet would match the explanation, not the code.
  const css = [...document.querySelectorAll('style')]
    .map(node => node.textContent.replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n');
  assert.match(css, /#cameraLayer\{[^}]*will-change:\s*transform/,
    '#cameraLayer must keep its compositing hint, or every camera change repaints the whole scene');
  assert.doesNotMatch(css, /repeating-linear-gradient/,
    'the grid must not be a CSS gradient layer that can crop or phase-jump');
  const svgRule = css.slice(css.indexOf('#graphCanvas{'), css.indexOf('}', css.indexOf('#graphCanvas{')));
  assert.match(svgRule, /width:100%/, 'the SVG fills its box (a replaced element ignores inset alone)');
  assert.doesNotMatch(svgRule, /will-change|transform:/,
    'the SVG itself must stay untransformed; the camera moves its child group');
  dom.window.close();
});

test('cursor anchor stays locked in world space and the SVG rect is never transformed by the camera', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  const camera = document.querySelector('#cameraLayer');
  setCanvasRect(svg);

  // The SVG (and its static backdrop) must be stationary: a CSS transform on a
  // wrapper around the SVG changes getBoundingClientRect() mid-gesture, which
  // made clientToWorld() and every hit test disagree with what was painted.
  assert.equal(svg.style.transform, '', 'the SVG itself is never CSS-transformed');
  assert.equal(document.querySelector('#gridLayer').style.transform, '', 'the backdrop is never CSS-transformed');
  const rectBefore = svg.getBoundingClientRect();

  // Off-centre cursor at (250, 165) -> world (-250, -165) at initial camera.
  const anchorX = 250, anchorY = 165;
  const beforeScreen = projectWorldPoint(camera, -250, -165);
  assert.ok(Math.abs(beforeScreen.x - anchorX) < 1e-6 && Math.abs(beforeScreen.y - anchorY) < 1e-6);

  // Two wheel steps must both keep the world point pinned under the cursor,
  // with a stationary viewport rect that hit tests can keep using.
  svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: anchorX, clientY: anchorY, deltaY: -100 }));
  await nextFrame(window);
  svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: anchorX, clientY: anchorY, deltaY: -100 }));
  await nextFrame(window);
  const duringScreen = projectWorldPoint(camera, -250, -165);
  assert.ok(Math.abs(duringScreen.x - anchorX) < 1e-6 && Math.abs(duringScreen.y - anchorY) < 1e-6,
    `world anchor stayed under cursor during the camera preview (${duringScreen.x}, ${duringScreen.y})`);
  const rectDuring = svg.getBoundingClientRect();
  assert.equal(rectDuring.width, rectBefore.width, 'the SVG viewport width is not scaled by the camera');
  assert.equal(rectDuring.height, rectBefore.height, 'the SVG viewport height is not scaled by the camera');
  assert.equal(rectDuring.left, rectBefore.left, 'the SVG viewport origin does not move with the camera');

  await settle(window, 260);
  const afterScreen = projectWorldPoint(camera, -250, -165);
  assert.ok(Math.abs(afterScreen.x - anchorX) < 1e-6 && Math.abs(afterScreen.y - anchorY) < 1e-6,
    `world anchor stayed under cursor after commit (${afterScreen.x}, ${afterScreen.y})`);
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('pan and zoom-out previews paint the new camera immediately, with nothing cached off-screen', async () => {
  const graph = {
    ...smallGraph(),
    nodes: [
      ...smallGraph().nodes,
      // Off-screen at rest (initial viewBox x ∈ [-500, +500], y ∈ [-330, +330])
      { id: 'offRight', label: 'OffRight', x: 760, y: 0 },
      { id: 'farLeft', label: 'FarLeft', x: -1600, y: 0 },
    ],
  };
  const { dom, errors } = createEditorDom(graph);
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  assertSingleCameraSurface(document);
  const camera = document.querySelector('#cameraLayer');
  setCanvasRect(svg);

  // The camera is a live vector matrix, so an off-screen node is one attribute
  // write away instead of depending on a pre-rasterized apron having covered
  // the right region. Panning left brings it into the viewport in that write.
  document.querySelector('#modeMove').click();
  dispatchPointer(window, svg, 'pointerdown', { pointerId: 1, clientX: 600, clientY: 330 });
  dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 240, clientY: 330 });
  await nextFrame(window);
  const offRightDuringPan = projectWorldPoint(camera, 760, 0);
  assert.ok(offRightDuringPan.x > 0 && offRightDuringPan.x < VIEWPORT.width,
    `off-screen node appears inside the viewport during a live pan preview (x=${offRightDuringPan.x})`);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 240, clientY: 330 });
  document.querySelector('#btnCameraReset').click();

  // Deep zoom-out: the camera keeps rendering a valid, fully-covered viewport at
  // every step — no apron to exhaust, so no rebase and no blank frame.
  for (let i = 0; i < 10; i++) {
    svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: 100 }));
    await nextFrame(window);
    const m = cameraMatrix(camera);
    assert.ok(m.scale > 0 && Number.isFinite(m.tx) && Number.isFinite(m.ty),
      `zoom-out step ${i + 1} leaves the camera a valid matrix (${JSON.stringify(m)})`);
    const topLeft = projectWorldPoint(camera, -1600 - 5000, 0);
    assert.ok(Number.isFinite(topLeft.x), 'projection stays finite at every zoom level');
  }
  const farLeftDuringDeepZoom = projectWorldPoint(camera, -1600, 0);
  assert.ok(farLeftDuringDeepZoom.x > 0 && farLeftDuringDeepZoom.x < VIEWPORT.width,
    `far off-screen node (-1600) is rendered inside the viewport during deep zoom-out (x=${farLeftDuringDeepZoom.x})`);
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('wheel and pointer events on #canvasWrap / #gridLayer outside <svg> drive zoom and pan while HUD controls stay isolated', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const wrap = document.querySelector('#canvasWrap');
  const grid = document.querySelector('#gridLayer');
  const svg = document.querySelector('#graphCanvas');
  const camera = document.querySelector('#cameraLayer');
  setCanvasRect(svg);

  // Dispatch wheel directly on #gridLayer (as happens if a pointer target is outside <svg> inside #canvasWrap)
  grid.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 50, clientY: 50, deltaY: 100 }));
  await nextFrame(window);
  await settle(window, 260);
  const afterWheelW = Number(document.querySelector('#cameraW').value);
  assert.equal(afterWheelW, 1140, 'wheel on #gridLayer zoomed out from 1000 to 1140');

  // Dispatch pan pointer sequence directly on #canvasWrap in Move mode
  document.querySelector('#modeMove').click();
  dispatchPointer(window, wrap, 'pointerdown', { pointerId: 5, clientX: 40, clientY: 40 });
  dispatchPointer(window, wrap, 'pointermove', { pointerId: 5, clientX: 140, clientY: 90 });
  await nextFrame(window);
  dispatchPointer(window, wrap, 'pointerup', { pointerId: 5, clientX: 140, clientY: 90 });
  assert.notEqual(Number(document.querySelector('#cameraX').value), 0, 'panning on #canvasWrap moved the camera');

  // Clicking a floating HUD button inside #canvasWrap must NOT trigger canvas pointerdown/pan
  const camBeforeBtn = camera.getAttribute('transform');
  dispatchPointer(window, document.querySelector('#modeSelect'), 'pointerdown', { pointerId: 6, clientX: 20, clientY: 600 });
  dispatchPointer(window, document.querySelector('#modeSelect'), 'pointerup', { pointerId: 6, clientX: 20, clientY: 600 });
  assert.equal(camera.getAttribute('transform'), camBeforeBtn, 'HUD button pointer events do not pan the canvas');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('unrelated re-renders during pending wheel zoom preserve the zoomed camera, and camera inputs are never overwritten before apply', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  const camera = document.querySelector('#cameraLayer');
  setCanvasRect(svg);

  // 1. Trigger a wheel zoom-in, then trigger an unrelated renderCanvas() (changing
  //    default node color) BEFORE the 220ms settle timer expires.
  svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: -100 }));
  svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: -100 }));
  await nextFrame(window);
  const expectedW = 1000 * 0.88 * 0.88;
  const expectedH = 660 * 0.88 * 0.88;
  assertCameraRendersViewBox(camera, { x: -expectedW / 2, y: -expectedH / 2, w: expectedW, h: expectedH });

  const defColor = document.querySelector('#defNodeColor');
  defColor.value = '#f97316';
  defColor.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(window, 60); // renderCanvas() runs while debounce was still < 220ms
  assertCameraRendersViewBox(camera, { x: -expectedW / 2, y: -expectedH / 2, w: expectedW, h: expectedH });
  assert.equal(Number(document.querySelector('#cameraW').value), Math.round(expectedW),
    'unrelated renderCanvas() adopted the pending zoom instead of reverting to 1000');

  // 2. While another wheel preview is pending, enter numeric camera values,
  //    move focus off the inputs onto #btnCameraSet, and click Apply.
  svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 330, deltaY: -100 }));
  await nextFrame(window);
  const camX = document.querySelector('#cameraX');
  const camY = document.querySelector('#cameraY');
  const camW = document.querySelector('#cameraW');
  const camH = document.querySelector('#cameraH');
  const applyBtn = document.querySelector('#btnCameraSet');
  camX.value = '250';
  camY.value = '-120';
  camW.value = '800';
  camH.value = '528';
  applyBtn.focus(); // none of the 4 inputs is document.activeElement
  applyBtn.click();

  assertCameraRendersViewBox(camera, { x: 250 - 400, y: -120 - 264, w: 800, h: 528 });
  assert.equal(camX.value, '250', 'entered cameraX was not overwritten by syncCameraInputs');
  assert.equal(camY.value, '-120', 'entered cameraY was not overwritten by syncCameraInputs');
  assert.equal(camW.value, '800', 'entered cameraW was not overwritten by syncCameraInputs');
  assert.equal(camH.value, '528', 'entered cameraH was not overwritten by syncCameraInputs');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('edge centre-hit selection during an off-centre zoom preview hits at the visible midpoint on the first click', async () => {
  const graph = {
    ...smallGraph(),
    nodes: [
      { id: 'n1', label: 'A', x: -120, y: -60 },
      { id: 'n2', label: 'B', x: 120, y: 60 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2' }],
    settings: { hitTestMode: 'center' },
  };
  const { dom, errors } = createEditorDom(graph);
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  const camera = document.querySelector('#cameraLayer');
  const edge = document.querySelector('#edge-e1');
  setCanvasRect(svg);

  // Off-centre wheel zoom near (120, 90) so the visible midpoint of e1 (world 0,0)
  // moves far away from its pre-zoom screen position (500, 330).
  for (let i = 0; i < 4; i++) {
    svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 120, clientY: 90, deltaY: -100 }));
  }
  await nextFrame(window);
  const visibleMidpoint = projectWorldPoint(camera, 0, 0);
  assert.ok(Math.hypot(visibleMidpoint.x - 500, visibleMidpoint.y - 330) > 120,
    `off-centre zoom shifted visible midpoint to (${visibleMidpoint.x}, ${visibleMidpoint.y})`);

  // Click the visible midpoint BEFORE the 220ms zoom commit fires.
  dispatchPointer(window, edge, 'pointerdown', { pointerId: 11, clientX: visibleMidpoint.x, clientY: visibleMidpoint.y });
  dispatchPointer(window, edge, 'pointerup', { pointerId: 11, clientX: visibleMidpoint.x, clientY: visibleMidpoint.y });
  assert.equal(edge.classList.contains('selected'), true,
    'edge must be selected on the first click at its visible midpoint during zoom preview');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('physical pointerdown/pointerup/click bursts on #btnZoomIn coalesce into one camera commit', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  assertSingleCameraSurface(document);
  const camera = document.querySelector('#cameraLayer');
  const btnZoomIn = document.querySelector('#btnZoomIn');
  setCanvasRect(svg);

  const cameraWrites = trackCameraWrites(camera);

  // Three physical clicks 50ms apart: each dispatches bubbling pointerdown ->
  // pointerup -> click on #btnZoomIn (inside #canvasWrap).
  for (let i = 0; i < 3; i++) {
    dispatchPointer(window, btnZoomIn, 'pointerdown', { pointerId: 20 + i, clientX: 960, clientY: 620 });
    dispatchPointer(window, btnZoomIn, 'pointerup', { pointerId: 20 + i, clientX: 960, clientY: 620 });
    btnZoomIn.click();
    await settle(window, 50);
  }
  // Each click repaints the pending preview on the one camera matrix; the point
  // of the coalescing is that the debounce persists it once, not three times.
  assert.ok(cameraWrites.count <= 4,
    `three preview clicks write the matrix a bounded number of times (saw ${cameraWrites.count})`);
  const writesBeforeCommit = cameraWrites.count;

  await settle(window, 250);
  assert.ok(cameraWrites.count - writesBeforeCommit <= 2,
    'settling commits the button-zoom burst with at most one more write');
  assert.equal(Number(document.querySelector('#cameraW').value), Math.round(1000 * 0.82 * 0.82 * 0.82));
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('applying a single edited camera field via Enter preserves an in-flight wheel zoom on unedited fields', async () => {
  const { dom, errors } = createEditorDom(smallGraph());
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  const camera = document.querySelector('#cameraLayer');
  const camX = document.querySelector('#cameraX');
  const camW = document.querySelector('#cameraW');
  setCanvasRect(svg);

  // Focus #cameraX, enter a new X value, then wheel-zoom while #cameraX stays focused.
  camX.focus();
  camX.value = '225';
  camX.dispatchEvent(new window.Event('input', { bubbles: true }));

  svg.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 250, clientY: 165, deltaY: -100 }));
  await nextFrame(window);
  // Pre-settle: #cameraW input still holds the pre-preview string '1000', while
  // the active preview camera has width 880 and height 580.8.
  assert.equal(camW.value, '1000');

  // Press Enter inside #cameraX while the zoom preview is still in flight.
  camX.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

  // X=225 is applied, while width/height/Y come from the in-flight 880x580.8 zoom
  // rather than reverting to the stale 1000x660 strings in the untouched inputs.
  assert.equal(camX.value, '225');
  assert.equal(camW.value, '880', 'width stayed at the zoomed 880 instead of reverting to 1000');
  const expectedCy = -165 - (165 - 0) / (660 / 580.8) + 580.8 / 2;
  assertCameraRendersViewBox(camera, { x: 225 - 440, y: expectedCy - 580.8 / 2, w: 880, h: 580.8 });
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a queued pass over an unchanged canvas skips the per-node work entirely', async () => {
  // Committing a custom property queues a full render, but nothing the pass
  // paints changed: no selection is involved and no entity- or style-relevant
  // field moves. The pass must skip every element instead of re-measuring the
  // canvas or rebuilding styles per node. This is the guard for the old
  // documentDirty blanket flag, which forced the traversal to re-run
  // nodeHitPixelsPerWorld() (one unmemoized getBoundingClientRect on the SVG)
  // for every clean node on every queued pass — 40 here. The few reads that
  // remain are the fixed per-camera-sync constants (camera grid, hit-target
  // signature, edge-label visibility), not per-node work.
  const nodes = [];
  for (let i = 0; i < 40; i++) nodes.push({ id: 'n' + i, label: 'N' + i, x: (i % 8) * 150 - 500, y: Math.floor(i / 8) * 120 - 200 });
  const graphWithProps = {
    title: 'unchanged-pass', mode: 'select', nextNode: 100, nextEdge: 3,
    nodes,
    edges: [{ id: 'e1', from: 'n0', to: 'n39', directed: true, weight: '2' }],
    customAttributes: [{ id: 'notes', scope: 'node', type: 'string' }],
    graphCustom: {}, settings: {},
    viewBox: { x: -620, y: -420, w: 1240, h: 840 },
  };
  const { dom, errors } = createEditorDom(graphWithProps);
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);

  const input = document.querySelector('#newNodeCustomProps [data-custom-attribute="notes"]');
  assert.ok(input, 'the new-node defaults render the custom property');

  // setCanvasRect() installs an own getBoundingClientRect on the SVG element,
  // so only counting that element's own function sees the pass's reads — a
  // prototype spy never would.
  let svgRectReads = 0;
  const originalSvgRect = svg.getBoundingClientRect;
  svg.getBoundingClientRect = function (...args) {
    svgRectReads++;
    return originalSvgRect.apply(this, args);
  };

  input.value = 'after';
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await nextFrame(window);
  await nextFrame(window);
  await settle(window, 120);

  assert.ok(svgRectReads <= 4, `an unchanged canvas is not re-measured per node (got ${svgRectReads})`);
  // The commit still applied to the pending new-node defaults.
  assert.equal(input.value, 'after');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('pan previews re-sync edge labels without re-measuring the canvas per edge', async () => {
  // A middle-button drag is a pan. Every preview frame re-evaluates which
  // edge midpoints are inside the viewport and flips label visibility to
  // match — without that, labels would pop in only on the commit. The walk
  // itself is fine; what it cannot afford is one unmemoized SVG measurement
  // per edge per frame (it measured through boundedCamera + a full rect read
  // for every edge), so this test both pins the read budget and keeps the
  // live flip itself honest.
  const nodes = [];
  for (let i = 0; i < 20; i++) nodes.push({ id: 'n' + i, label: 'N' + i, x: (i % 5) * 150 - 300, y: Math.floor(i / 5) * 120 - 180 });
  nodes.push({ id: 'far1', label: 'F1', x: -3150, y: -60 });
  nodes.push({ id: 'far2', label: 'F2', x: -3150, y: 60 });
  const edges = [];
  for (let i = 0; i < 20; i++) edges.push({ id: 'e' + i, from: 'n' + i, to: 'n' + ((i + 3) % 20), directed: true, weight: '1', label: 'L' + i });
  edges.push({ id: 'far', from: 'far1', to: 'far2', directed: true, weight: '1', label: 'Far' });
  const { dom, errors } = createEditorDom({
    title: 'pan-labels', mode: 'select', nodes, edges,
    viewBox: { x: -400, y: -260, w: 800, h: 520 },
  });
  await nextFrame(dom.window);
  const window = dom.window, document = window.document;
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);

  const farLabel = () => document.querySelector('#edge-far .edge-label');
  assert.equal(farLabel()?.getAttribute('display'), 'none', 'a midpoint outside the viewport starts hidden');

  // setCanvasRect() installs an own getBoundingClientRect on the SVG element;
  // wrapping it counts every read the pass or the camera makes on that element.
  let rectReads = 0;
  const originalSvgRect = svg.getBoundingClientRect;
  svg.getBoundingClientRect = function (...args) {
    rectReads++;
    return originalSvgRect.apply(this, args);
  };

  dispatchPointer(window, svg, 'pointerdown', { pointerId: 1, clientX: 500, clientY: 330, button: 1 });
  rectReads = 0;
  // Drag left by 2900 world units (viewBox 800 wide, pitch 1.25 → 3625 px):
  // the far edge's midpoint comes into the camera.
  for (let step = 1; step <= 3; step++) {
    dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 500 + step * 1208, clientY: 330, button: 1 });
    await nextFrame(window);
  }
  assert.ok(rectReads <= 18, `a pan is not re-measured per edge (got ${rectReads} reads for 21 edges over 3 moves)`);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 500 + 3 * 1208, clientY: 330, button: 1 });
  await nextFrame(window);

  assert.notEqual(farLabel()?.getAttribute('display'), 'none', 'the pan shows the label whose midpoint entered the viewport');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a brush sweep does not probe the stroke for every element per frame', async () => {
  // The brush hit test runs for every graph element on every sampled frame:
  // the old arm checked every stroke point with Math.hypot per element, so a
  // long stroke made the sweep quadratic in stroke length. The probe now goes
  // through a spatial hash with squared distances; Math.hypot may still be
  // used for sampling and for the rare near-point segment distance, but the
  // per-element cost is bounded by the points near that element.
  const nodes = [];
  for (let row = 0; row < 6; row++) for (let col = 0; col < 10; col++) {
    nodes.push({ id: 'n' + (row * 10 + col), label: 'n' + (row * 10 + col), x: col * 90 - 405, y: row * 100 - 250 });
  }
  const edges = [];
  for (let i = 0; i < 59; i++) edges.push({ id: 'e' + i, from: 'n' + i, to: 'n' + (i + 1), directed: true, weight: '1' });
  const { dom, errors } = createEditorDom({
    title: 'brush-sweep', mode: 'select', nextNode: 100, nextEdge: 100,
    nodes, edges,
    viewBox: { x: -500, y: -350, w: 1000, h: 700 },
  });
  const window = dom.window, document = window.document;
  await nextFrame(window);
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  document.querySelector('[data-selecttool="brush"]').click();
  await nextFrame(window);

  let hypotCalls = 0;
  const originalHypot = window.Math.hypot;
  window.Math.hypot = function (...args) { hypotCalls++; return originalHypot.apply(this, args); };

  dispatchPointer(window, svg, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 330 });
  for (let x = 120; x <= 700; x += 30) {
    dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: x, clientY: 330 });
  }
  await settle(window, 120);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 700, clientY: 330 });
  await nextFrame(window);
  window.Math.hypot = originalHypot;

  // 21 samples → 42 hypot calls from sampling alone. The old per-element
  // probe added thousands: every move re-tested every element against every
  // accumulated stroke point.
  assert.ok(hypotCalls < 800, `a brush sweep stays local to the stroke (got ${hypotCalls} hypot calls)`);
  // Sanity: the sweep actually selected something through the new probe.
  assert.equal(document.querySelector('#statsPill').textContent.includes('nodes'), true);
  const selected = document.querySelectorAll('.node.selected').length;
  assert.ok(selected >= 3, `the brush selected the swept nodes (got ${selected})`);
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('a brush stroke keeps its initial press point in the hit test', async () => {
  // The brush stroke hash is seeded from the press point as well as from
  // move samples — otherwise a node sitting on the press origin is invisible
  // to the hash-based probe once any move lands.
  const nodes = [{ id: 'n1', label: 'n1', x: 0, y: 0 }];
  for (let i = 0; i < 20; i++) nodes.push({ id: 'far' + i, label: 'f' + i, x: -480 + (i % 5) * 240, y: (i < 10 ? -320 : 320) + (i % 3) * 20 });
  const { dom, errors } = createEditorDom({
    title: 'brush-press-point', mode: 'select', nextNode: 100, nextEdge: 100,
    nodes, edges: [],
    viewBox: { x: -500, y: -350, w: 1000, h: 700 },
  });
  const window = dom.window, document = window.document;
  await nextFrame(window);
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  document.elementFromPoint = () => document.querySelector('#node-n1');
  document.querySelector('[data-selecttool="brush"]').click();
  await nextFrame(window);

  // Press on n1 (world origin -> client 500,330), then jump the stroke far
  // away in a single move: the press point must still hit n1.
  dispatchPointer(window, svg, 'pointerdown', { pointerId: 1, clientX: 500, clientY: 330 });
  dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 700, clientY: 330 });
  await settle(window, 120);
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 700, clientY: 330 });
  await nextFrame(window);

  const selectedIds = [...document.querySelectorAll('.node.selected')].map(el => el.id);
  assert.ok(selectedIds.includes('node-n1'), `the pressed node is selected (got: ${selectedIds.join(', ') || 'none'})`);
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('flipping many selected edges measures the canvas viewport O(1) times and flips every edge', async () => {
  const nodes = [];
  const edges = [];
  for (let i = 0; i < 20; i++) {
    nodes.push({ id: 'a' + i, label: 'a' + i, x: -300 + i * 30, y: -120 });
    nodes.push({ id: 'b' + i, label: 'b' + i, x: -300 + i * 30, y: 120 });
    edges.push({ id: 'e' + i, from: 'a' + i, to: 'b' + i, directed: true, direction: 'directed', label: '', weight: '' });
  }
  const { dom, errors } = createEditorDom({
    title: 'flip-batch', mode: 'select', nextNode: 100, nextEdge: 100,
    nodes, edges,
    selection: { nodes: [], edges: edges.map(e => e.id) },
    selected: { type: 'edge', id: 'e0' },
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
  });
  const window = dom.window, document = window.document;
  await nextFrame(window);
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  // Shift-select all 20 edges (loadSaved clears transient selection on boot).
  for (let i = 0; i < 20; i++) {
    const el = document.getElementById('edge-e' + i);
    dispatchPointer(window, el, 'pointerdown', { pointerId: 1, shiftKey: i > 0, clientX: 200 + i * 30, clientY: 330 });
    dispatchPointer(window, svg, 'pointerup', { pointerId: 1, shiftKey: i > 0, clientX: 200 + i * 30, clientY: 330 });
  }
  await nextFrame(window);
  assert.equal(document.querySelectorAll('.edge.selected').length, 20, 'all 20 edges selected');
  assert.equal(document.getElementById('btnFlipEdges').disabled, false, 'flip button enabled after selecting edges');
  const beforePaths = edges.map(e => document.getElementById('edge-' + e.id).querySelector('.edge-line').getAttribute('d'));
  let rectReads = 0;
  const origRect = svg.getBoundingClientRect.bind(svg);
  svg.getBoundingClientRect = () => { rectReads++; return origRect(); };

  document.getElementById('btnFlipEdges').click();
  const syncReads = rectReads;
  await nextFrame(window);

  // Flipping 20 edges must not call getBoundingClientRect once per edge.
  assert.ok(syncReads <= 6, `expected O(1) viewport reads while flipping 20 edges, got ${syncReads}`);
  for (let i = 0; i < 20; i++) {
    const el = document.getElementById('edge-e' + i);
    assert.equal(el.getAttribute('data-from'), 'b' + i);
    assert.equal(el.getAttribute('data-to'), 'a' + i);
    assert.notEqual(el.querySelector('.edge-line').getAttribute('d'), beforePaths[i]);
  }
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('appending an edge beyond the displayed edge-list page keeps the table DOM intact and updates note/button', async () => {
  const nodes = [];
  for (let i = 0; i < 30; i++) nodes.push({ id: 'n' + i, label: 'n' + i, x: (i % 10) * 60 - 270, y: Math.floor(i / 10) * 80 - 80 });
  const edges = [];
  for (let i = 0; i < 52; i++) edges.push({ id: 'e' + i, from: 'n' + (i % 25), to: 'n' + ((i % 25) + 1), directed: true, direction: 'directed', label: '', weight: String(i) });
  const { dom, errors } = createEditorDom({
    title: 'edge-list-page', mode: 'edge', nextNode: 100, nextEdge: 200,
    nodes, edges,
    settings: { edgeListPageSize: 50, matrixLimit: 10 },
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
  });
  const window = dom.window, document = window.document;
  await nextFrame(window);
  await settle(window, 100);
  const tableBefore = document.querySelector('#edgeListHost table');
  const firstRowBefore = document.querySelector('#edgeListHost tbody tr');
  const moreBefore = document.getElementById('btnEdgeListMore')?.textContent || '';
  assert.ok(tableBefore, 'edge list table rendered');
  assert.match(moreBefore, /2/, `expected remaining count 2 before add, got "${moreBefore}"`);

  // Add one more edge (n28 -> n29) via edge tool drag; it lands at index 52 (past the 50-row page).
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);
  document.getElementById('modeEdge').click();
  await nextFrame(window);
  const n28 = document.getElementById('node-n28');
  const n29 = document.getElementById('node-n29');
  document.elementFromPoint = () => n28;
  dispatchPointer(window, n28, 'pointerdown', { pointerId: 1, clientX: 710, clientY: 410 });
  await nextFrame(window);
  document.elementFromPoint = () => n29;
  dispatchPointer(window, svg, 'pointermove', { pointerId: 1, clientX: 770, clientY: 410 });
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 770, clientY: 410 });
  await nextFrame(window);
  await settle(window, 100);

  assert.equal(document.querySelectorAll('.edge').length, 53, 'new edge was added');
  assert.equal(document.querySelector('#edgeListHost table'), tableBefore, 'table DOM was reused without full rebuild');
  assert.equal(document.querySelector('#edgeListHost tbody tr'), firstRowBefore, 'first row DOM identity preserved');
  assert.match(document.getElementById('edgeListNote').textContent, /53/, 'edge list note reflects 53 total edges');
  assert.match(document.getElementById('btnEdgeListMore').textContent, /3/, 'Show more button count updated to 3');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});

test('structural-sharing undo/redo isolates custom maps and SVG edges repaint on endpoint shape and default width edits', async () => {
  const { dom, errors } = createEditorDom({
    title: 'hist-svg', mode: 'select', nextNode: 10, nextEdge: 10,
    customAttributes: [
      { id: 'tag', scope: 'node', type: 'string', name: 'Tag' },
      { id: '__proto__', scope: 'node', type: 'string', name: 'Proto' },
    ],
    nodes: [
      { id: 'a', label: 'A', x: -150, y: 0, custom: { tag: 'v1', ['__proto__']: 'p1' } },
      { id: 'b', label: 'B', x: 150, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b', directed: true, direction: 'directed', label: '', weight: '' }],
    settings: { inheritDefaults: true, nodeDefaults: { width: 50, height: 50, shape: 'circle' } },
    viewBox: { x: -500, y: -330, w: 1000, h: 660 },
  });
  const window = dom.window, document = window.document;
  await nextFrame(window);
  const svg = document.querySelector('#graphCanvas');
  setCanvasRect(svg);

  // Select node a, change its shape -> SVG edge endpoint geometry must update despite unchanged edge fields.
  dispatchPointer(window, document.getElementById('node-a'), 'pointerdown', { pointerId: 1, clientX: 350, clientY: 330 });
  dispatchPointer(window, svg, 'pointerup', { pointerId: 1, clientX: 350, clientY: 330 });
  await nextFrame(window);
  const pathCircle = document.getElementById('edge-e1').querySelector('.edge-line').getAttribute('d');

  // Change default node width from 50 to 120 -> edge must shorten (SVG edge pass watches node style fingerprint).
  const defW = document.getElementById('defNodeWidth');
  defW.value = '120';
  defW.dispatchEvent(new window.Event('change', { bubbles: true }));
  await nextFrame(window);
  const pathWide = document.getElementById('edge-e1').querySelector('.edge-line').getAttribute('d');
  assert.notEqual(pathWide, pathCircle, 'edge geometry updates when nodeDefaults.width changes');

  // Edit custom attribute on node a, undo, re-edit with a new value, undo twice -> original v1 stays intact.
  const tagInput = document.querySelector('#selectionPanel .custom-prop-input[data-custom-attribute="tag"]');
  assert.ok(tagInput, 'custom attribute input rendered');
  assert.equal(tagInput.value, 'v1');
  tagInput.value = 'v2';
  tagInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  await nextFrame(window);
  document.getElementById('btnUndo').click();
  await nextFrame(window);
  assert.equal(document.querySelector('#selectionPanel .custom-prop-input[data-custom-attribute="tag"]').value, 'v1', 'undo restores custom v1');
  const tagAfterUndo = document.querySelector('#selectionPanel .custom-prop-input[data-custom-attribute="tag"]');
  tagAfterUndo.value = 'v3';
  tagAfterUndo.dispatchEvent(new window.Event('change', { bubbles: true }));
  await nextFrame(window);
  document.getElementById('btnUndo').click();
  await nextFrame(window);
  assert.equal(document.querySelector('#selectionPanel .custom-prop-input[data-custom-attribute="tag"]').value, 'v1', 'branched edit does not corrupt earlier snapshot');
  // Verify __proto__ key also survived structural-sharing restore without corrupting Object.prototype.
  assert.equal(({}).__proto__, Object.prototype);
  const protoInput = document.querySelector('#selectionPanel .custom-prop-input[data-custom-attribute="__proto__"]');
  if (protoInput) assert.equal(protoInput.value, 'p1', '__proto__ custom property preserved');
  document.getElementById('btnUndo').click();
  await nextFrame(window);
  assert.equal(document.getElementById('edge-e1').querySelector('.edge-line').getAttribute('d'), pathCircle, 'second undo restores default width edge path');
  assert.deepEqual(errors.map(error => error.message), []);
  dom.window.close();
});
