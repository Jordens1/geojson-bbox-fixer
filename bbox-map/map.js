export function parseBbox(text) {
  const input = text.trim();
  if (!input) throw new Error('Enter four coordinates or choose an example.');
  if (input.length > 5 * 1024 * 1024) throw new Error('Paste just the bbox from this large file.');
  let value;
  try {
    value = JSON.parse(/^[{\[]/.test(input) ? input : `[${input}]`);
  } catch {
    throw new Error('Check the JSON syntax or use four numbers separated by commas.');
  }
  const box = Array.isArray(value) ? value : value.bbox;
  if (!Array.isArray(box)) throw new Error('No top-level bbox array found. Use the checker to calculate one from geometry.');
  if (box.length === 6) throw new Error('For a 3D bbox, remove the third and sixth values (elevations) to map the 2D extent.');
  if (box.length !== 4 || !box.every(Number.isFinite)) throw new Error('Use four numbers in west, south, east, north order.');
  const [west, south, east, north] = box;
  if (Math.abs(west) > 180 || Math.abs(east) > 180) throw new Error('West and east must be between −180° and 180°.');
  if (Math.abs(south) > 90 || Math.abs(north) > 90) throw new Error('South and north must be between −90° and 90°. Check the coordinate order.');
  if (south > north) throw new Error('South must be less than or equal to north.');
  return box;
}

export function bboxGeometry(bbox) {
  const [west, south, east, north] = bbox;
  if (south === north) return null;
  const intervals = west > east ? [[west, 180], [-180, east]] : [[west, east]];
  const polygons = intervals.filter(([left, right]) => right > left).map(([left, right]) => [[
    [left, south], [right, south], [right, north], [left, north], [left, south],
  ]]);
  if (!polygons.length) return null;
  return polygons.length === 1
    ? { type: 'Polygon', bbox, coordinates: polygons[0] }
    : { type: 'MultiPolygon', bbox, coordinates: polygons };
}

export function mapViewport([west, south, east, north], world) {
  const span = west > east ? (180 - west) + (east + 180) : east - west;
  const height = north - south;
  // The map repeats horizontally so a wrapped box stays continuous when fitted.
  // Keep at least four degrees of context at this coastline resolution.
  const width = world ? 360 : Math.min(360, Math.max(4, span * 1.4, height * 2.8));
  const x = world ? -180 : west + (span - width) / 2;
  const y = Math.max(-90, Math.min(90 - width / 2, -(south + north) / 2 - width / 4));
  return { x, y, width, span, height };
}

// Keep the visible longitudes unwrapped until the two corners are ordered.
// A fitted view of Fiji can, for example, extend from 175° to 185°.
export function drawnBbox([x1, y1], [x2, y2]) {
  const round = (n) => Number(n.toFixed(6)) || 0;
  const left = round(Math.min(x1, x2));
  const right = round(Math.max(x1, x2));
  const south = round(Math.min(y1, y2));
  const north = round(Math.max(y1, y2));
  if (round(right - left) === 360) return [-180, south, 180, north];
  const wrap = (x) => round(x > 180 ? x - 360 : x < -180 ? x + 360 : x);
  if (left === right) return [wrap(left), south, wrap(left), north];
  return [left === 180 ? -180 : wrap(left), south, right === -180 ? 180 : wrap(right), north];
}

export const compactGrid = typeof matchMedia === 'function' && matchMedia('(max-width: 520px)');

export function drawGrid(grid, { x, y, width }) {
  const step = [1, 2, 5, 10, 15, 30, 45].find((n) => width / n <= 8);
  const size = width / (compactGrid.matches ? 30 : 46);
  grid.replaceChildren();
  function add(tag, attributes) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    grid.append(node);
    return node;
  }
  for (let i = Math.ceil(x / step) * step; i < x + width; i += step) {
    const lon = ((i + 540) % 360) - 180;
    add('line', { x1: i, y1: -90, x2: i, y2: 90, class: lon === -180 ? 'dateline' : '' });
    if (i > x + size * 3 && i < x + width - size * 2) {
      add('text', { x: i, y: y + size * 1.3, 'font-size': size, 'text-anchor': 'middle' }).textContent =
        (lon === -180 ? 180 : lon) + '°';
    }
  }
  for (let i = Math.ceil(y / step) * step; i < y + width / 2; i += step) {
    add('line', { x1: x, y1: i, x2: x + width, y2: i });
    if (i > y + size * 2 && i < y + width / 2 - size / 2) {
      add('text', { x: x + size / 2, y: i + size / 3, 'font-size': size }).textContent = -i + '°';
    }
  }
}

function init() {
  const get = (id) => document.getElementById(id);
  const input = get('bbox');
  const fields = ['west', 'south', 'east', 'north'].map(get);
  const map = get('map');
  const hint = get('draw-hint');
  const idleHint = hint.textContent;
  let bbox, geometry;
  let world = false;
  let previous = null;
  let drawing = false;
  let anchor = null;
  let contact = null;

  function draw() {
    get('fit').setAttribute('aria-pressed', String(!world));
    get('world').setAttribute('aria-pressed', String(world));
    // SVG elements do not support the HTML hidden attribute.
    get('selection').setAttribute('visibility', bbox ? 'visible' : 'hidden');
    const view = mapViewport(bbox || [-180, -90, 180, 90], world);
    const { x, y, width, span, height } = view;
    map.setAttribute('viewBox', `${x} ${y} ${width} ${width / 2}`);
    drawGrid(get('grid'), view);
    if (!bbox) {
      map.setAttribute('aria-label', 'World map. No bounding box selected.');
      return;
    }
    const [west, south, east, north] = bbox;
    map.setAttribute('aria-label', `Bounding box from ${west}°, ${south}° to ${east}°, ${north}°${west > east ? ' across the antimeridian' : ''}.`);
    const box = get('box');
    // Keep a line visible for a box with a single zero-length side.
    box.setAttribute('x', west);
    box.setAttribute('y', -north);
    box.setAttribute('width', span || width / 10000);
    box.setAttribute('height', height || width / 10000);
    const marker = get('marker');
    marker.setAttribute('cx', west + span / 2);
    marker.setAttribute('cy', -(north + south) / 2);
    marker.setAttribute('r', Math.max(span, height) < width / 50 ? width / 85 : 0);
  }

  function update(fromFields = false) {
    stopDrawing();
    get('feedback').textContent = '';
    try {
      if (fromFields && fields.some((field) => !field.value)) throw new Error('Enter a number for each of the four edges.');
      bbox = parseBbox(input.value);
      get('error').textContent = '';
    } catch (error) {
      bbox = null;
      get('error').textContent = error.message;
    }
    input.setAttribute('aria-invalid', String(!bbox));
    fields.forEach((field, i) => {
      if (!fromFields) field.value = bbox ? bbox[i] : '';
      field.setAttribute('aria-invalid', String(fromFields && !field.validity.valid));
    });
    get('undo').hidden = previous === null;
    get('swap').disabled = !bbox || bbox[0] === bbox[2] || Math.abs(bbox[0] - bbox[2]) === 360;
    geometry = bbox && bboxGeometry(bbox);
    if (geometry?.type === 'MultiPolygon') hint.textContent = 'This box crosses 180°. Fit box shows the two sides together.';
    get('copy-bbox').disabled = !bbox;
    get('copy-geojson').disabled = get('download').disabled = !geometry;
    get('result').textContent = geometry ? 'GeoJSON ' + geometry.type
      : bbox ? 'No area to export. Copy the bbox instead.' : 'Waiting for a valid bbox';
    get('geojson').textContent = geometry ? JSON.stringify(geometry) : '';
    draw();
  }

  function setBbox(value) {
    previous = input.value;
    input.value = Array.isArray(value) ? JSON.stringify(value) : value;
    update();
  }

  function stopDrawing() {
    drawing = false;
    if (contact && map.hasPointerCapture(contact.id)) map.releasePointerCapture(contact.id);
    contact = anchor = null;
    map.classList.remove('drawing');
    get('draw').textContent = 'Draw box';
    get('draw').setAttribute('aria-pressed', 'false');
    get('corner').setAttribute('r', 0);
    get('draft').setAttribute('width', 0);
    get('undo').hidden = previous === null;
    hint.textContent = idleHint;
  }

  function position(event) {
    // Use the SVG transform to account for scrolling, page zoom and both map views.
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(map.getScreenCTM().inverse());
    const { x, y, width, height } = map.viewBox.baseVal;
    return [Math.max(x, Math.min(x + width, p.x)), -Math.max(y, Math.min(y + height, p.y))];
  }

  function preview([x, y]) {
    const rect = get('draft');
    rect.setAttribute('x', Math.min(anchor[0], x));
    rect.setAttribute('y', -Math.max(anchor[1], y));
    rect.setAttribute('width', Math.abs(anchor[0] - x));
    rect.setAttribute('height', Math.abs(anchor[1] - y));
  }

  function startDrawing() {
    drawing = true;
    map.classList.add('drawing');
    get('draw').textContent = 'Cancel';
    get('draw').setAttribute('aria-pressed', 'true');
    get('undo').hidden = true;
    hint.textContent = 'Drag a box or tap the first corner. Press Escape to cancel.';
  }
  get('draw').addEventListener('click', () => drawing ? stopDrawing() : startDrawing());
  document.addEventListener('keydown', (event) => {
    if (drawing && event.key === 'Escape') stopDrawing();
  });
  map.addEventListener('pointerdown', (event) => {
    if (!drawing || event.button !== 0) return;
    if (!event.isPrimary || contact) return stopDrawing();
    map.setPointerCapture(event.pointerId);
    contact = { id: event.pointerId, x: event.clientX, y: event.clientY, second: !!anchor };
    anchor ??= position(event);
    const corner = get('corner');
    corner.setAttribute('cx', anchor[0]);
    corner.setAttribute('cy', -anchor[1]);
    corner.setAttribute('r', map.viewBox.baseVal.width / 85);
    preview(position(event));
  });
  map.addEventListener('pointermove', (event) => {
    if (anchor && (contact?.id === event.pointerId || !contact && event.pointerType === 'mouse')) {
      preview(position(event));
    }
  });
  map.addEventListener('pointerup', (event) => {
    if (contact?.id !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - contact.x, event.clientY - contact.y);
    const tapped = !contact.second && distance < (event.pointerType === 'touch' ? 10 : 4);
    contact = null;
    if (tapped) {
      preview(anchor);
      hint.textContent = 'First corner set. Tap the opposite corner or choose Cancel.';
      return;
    }
    setBbox(drawnBbox(anchor, position(event)));
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    map.addEventListener(name, (event) => {
      if (event.pointerId === contact?.id) stopDrawing();
    });
  }

  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      get('feedback').textContent = label + ' copied.';
    } catch {
      get('feedback').textContent = 'Select and copy this value manually. ' + text;
    }
  }

  input.addEventListener('input', () => {
    previous = null;
    update();
  });
  for (const field of fields) {
    let before;
    field.addEventListener('focus', () => { before = input.value; });
    field.addEventListener('input', () => {
      previous = before;
      input.value = '[' + fields.map((edge) => edge.value === '' ? '' : edge.valueAsNumber).join(', ') + ']';
      update(true);
    });
  }
  get('swap').addEventListener('click', () => setBbox([bbox[2], bbox[1], bbox[0], bbox[3]]));
  get('undo').addEventListener('click', () => {
    input.value = previous;
    previous = null;
    update();
    get('draw').focus({ preventScroll: true });
  });
  for (const button of document.querySelectorAll('[data-box]')) {
    button.addEventListener('click', () => setBbox(button.dataset.box));
  }
  for (const view of ['fit', 'world']) {
    get(view).addEventListener('click', () => {
      if (drawing) {
        // Discard any corner selected in the previous projection, keeping draw mode on.
        stopDrawing();
        startDrawing();
      }
      world = view === 'world';
      draw();
    });
  }
  get('copy-bbox').addEventListener('click', () => copy(JSON.stringify(bbox), 'Bbox'));
  get('copy-geojson').addEventListener('click', () => copy(JSON.stringify(geometry), 'GeoJSON'));
  get('download').addEventListener('click', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(geometry, null, 2)], { type: 'application/geo+json' }));
    link.download = 'bbox.geojson';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  function loadExample() {
    const example = new URLSearchParams(location.hash.slice(1)).get('bbox');
    previous = null;
    if (example !== null) input.value = example;
    update();
  }
  window.addEventListener('hashchange', loadExample);
  compactGrid.addEventListener?.('change', draw);
  loadExample();
}

if (typeof document !== 'undefined' && document.getElementById('bbox')) init();
