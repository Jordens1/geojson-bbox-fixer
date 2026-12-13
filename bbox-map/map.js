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

const MIN_VIEW_WIDTH = 0.02;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round = (n) => Number(n.toFixed(6)) || 0;
const wrap = (n) => round(n >= -180 && n <= 180 ? n : ((n % 360 + 540) % 360) - 180);

// Keep the visible longitudes unwrapped until the two corners are ordered.
// A fitted view of Fiji can, for example, extend from 175° to 185°.
export function drawnBbox([x1, y1], [x2, y2]) {
  const left = round(Math.min(x1, x2));
  const right = round(Math.max(x1, x2));
  const south = round(Math.min(y1, y2));
  const north = round(Math.max(y1, y2));
  if (round(right - left) === 360) return [-180, south, 180, north];
  if (left === right) return [wrap(left), south, wrap(left), north];
  return [left === 180 ? -180 : wrap(left), south, right === -180 ? 180 : wrap(right), north];
}

// Offsets are in map degrees. The SVG y axis increases southward.
export function navigateView(view, dx, dy, scale = 1) {
  const width = clamp(view.width * scale, MIN_VIEW_WIDTH, 360);
  const x = wrap(view.x + view.width / 2 + dx) - width / 2;
  const y = clamp(view.y + (view.width - width) / 4 + dy, -90, 90 - width / 2);
  return { x, y, width };
}

export function editBox(bbox, handle, dx, dy) {
  const [west, south, east, north] = bbox;
  const right = east < west ? east + 360 : east;
  if (handle === 'move') {
    const shift = clamp(dy, -90 - south, 90 - north);
    return drawnBbox([west + dx, south + shift], [right + dx, north + shift]);
  }
  // A handle changes only its own two edges, including when the opposite
  // corner is on another copy of the world. Never round the fixed corner.
  const left = handle.endsWith('w');
  const top = handle.startsWith('n');
  const x = left ? clamp(west + dx, right - 360, right) : clamp(right + dx, west, west + 360);
  const y = top ? clamp(north + dy, south, 90) : clamp(south + dy, -90, north);
  const result = bbox.slice();
  const span = left ? right - x : x - west;
  if (dx && round(span) >= 360) {
    result[0] = -180;
    result[2] = 180;
  } else if (dx && (left ? round(x) >= right : round(x) <= west)) {
    result[left ? 0 : 2] = left ? east : west;
  } else if (dx) {
    result[left ? 0 : 2] = wrap(x);
  }
  if (dy) result[top ? 3 : 1] = top ? Math.max(south, round(y)) : Math.min(north, round(y));
  return result;
}

export const compactGrid = typeof matchMedia === 'function' && matchMedia('(max-width: 520px)');

export function drawGrid(grid, { x, y, width }) {
  const step = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 45]
    .find(n => width / n <= (width < 1 ? 4 : width <= 4 ? 5 : 8));
  const size = width / (compactGrid.matches ? 30 : 46);
  grid.replaceChildren();
  function add(tag, attributes) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    grid.append(node);
    return node;
  }
  for (let tick = Math.ceil(x / step); tick * step < x + width; tick++) {
    const i = round(tick * step);
    const lon = round(((i + 540) % 360) - 180);
    add('line', { x1: i, y1: -90, x2: i, y2: 90, class: lon === -180 ? 'dateline' : '' });
    if (i > x + size * (width < 1 ? 5 : 3) && i < x + width - size * (width < 1 ? 3 : 2)) {
      add('text', { x: i, y: y + size * 1.3, 'font-size': size, 'text-anchor': 'middle' }).textContent =
        (lon === -180 ? 180 : lon) + '°';
    }
  }
  for (let tick = Math.ceil(y / step); tick * step < y + width / 2; tick++) {
    const i = round(tick * step);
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
  let bbox;
  let world = false;
  let camera = null;
  let previous = null;
  let drawing = false;
  let anchor = null;
  let contact = null;

  function currentView() {
    return camera || mapViewport(bbox || [-180, -90, 180, 90], world);
  }

  function readout(x, lat) {
    const digits = currentView().width < 1 ? 6 : 4;
    get('map-position').textContent = `Lon ${wrap(x).toFixed(digits)}° · Lat ${lat.toFixed(digits)}°`;
  }

  function draw() {
    get('fit').setAttribute('aria-pressed', String(!camera && !world));
    get('world').setAttribute('aria-pressed', String(!camera && world));
    const view = currentView();
    const { x, y, width } = view;
    get('zoom-in').disabled = width <= MIN_VIEW_WIDTH;
    get('zoom-out').disabled = width >= 360;
    // Never imply street-level precision when editing on a coarse land outline.
    get('map-land').setAttribute('visibility', width < 1 ? 'hidden' : 'visible');
    get('grid-only').hidden = width >= 1;
    map.setAttribute('viewBox', `${x} ${y} ${width} ${width / 2}`);
    drawGrid(get('grid'), view);
    readout(x + width / 2, -y - width / 4);
    showBox(bbox);
  }

  function showBox(value) {
    const handles = get('handles');
    handles.replaceChildren();
    get('selection').setAttribute('visibility', value ? 'visible' : 'hidden');
    if (!value) {
      map.setAttribute('aria-label', 'World map. No bounding box selected.');
      return;
    }
    const [west, south, east, north] = value;
    const { x, y, width } = currentView();
    const { span, height } = mapViewport(value, true);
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

    const unit = width / Math.max(1, map.clientWidth);
    function handle(name, lon, lat) {
      // Only render a handle on the visible copy of its longitude.
      const visible = lon + 360 * Math.ceil((x - lon) / 360);
      if (visible > x + width || -lat < y || -lat > y + width / 2) return;
      const group = document.createElementNS(map.namespaceURI, 'g');
      group.dataset.handle = name;
      group.setAttribute('transform', `translate(${visible} ${-lat}) scale(${unit})`);
      const hit = document.createElementNS(map.namespaceURI, 'circle');
      hit.setAttribute('r', '14');
      hit.setAttribute('fill', 'transparent');
      group.append(hit);
      const knob = document.createElementNS(map.namespaceURI, 'circle');
      knob.setAttribute('r', name === 'move' ? '8' : '5');
      knob.setAttribute('class', 'knob');
      group.append(knob);
      if (name === 'move') {
        const cross = document.createElementNS(map.namespaceURI, 'path');
        cross.setAttribute('d', 'M-4 0H4M0 -4V4');
        cross.setAttribute('stroke', 'white');
        cross.setAttribute('stroke-width', '1.5');
        group.append(cross);
      }
      handles.append(group);
    }
    if (span < 360 && Math.min(span, height) > 26 * unit) {
      handle('nw', west, north);
      handle('ne', east, north);
      handle('sw', west, south);
      handle('se', east, south);
    }
    if (Math.hypot(span, height) > 60 * unit || Math.min(span, height) <= 26 * unit) {
      handle('move', west + span / 2, (south + north) / 2);
    }
  }

  function update(fromFields = false) {
    stopDrawing();
    panMode(false);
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
    const geometry = bbox && bboxGeometry(bbox);
    if (geometry?.type === 'MultiPolygon') hint.textContent = 'This box crosses 180°. Fit box shows the two sides together.';
    get('copy-bbox').disabled = !bbox;
    draw();
    input.dispatchEvent(new CustomEvent('bboxchange', { bubbles: true, detail: bbox && bbox.slice() }));
  }

  function setBbox(value, keepView = false) {
    if (!keepView) camera = null;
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

  function panMode(on) {
    map.classList.toggle('panning', on);
    get('pan').setAttribute('aria-pressed', String(on));
    hint.textContent = on ? 'Drag to pan. Select Pan map again to return to editing.' : idleHint;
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
    panMode(false);
    drawing = true;
    map.classList.add('drawing');
    get('draw').textContent = 'Cancel';
    get('draw').setAttribute('aria-pressed', 'true');
    get('undo').hidden = true;
    hint.textContent = 'Drag a box or tap the first corner. Press Escape to cancel.';
  }
  get('draw').addEventListener('click', () => drawing ? stopDrawing() : startDrawing());
  function cancelGesture() {
    if (contact?.kind === 'pan') camera = contact.before;
    stopDrawing();
    panMode(false);
    draw();
  }

  function navigate(dx, dy, scale = 1) {
    if (contact) return;
    const view = currentView();
    camera = navigateView(view, dx * view.width, dy * view.width, scale);
    if (drawing) {
      stopDrawing();
      startDrawing();
    }
    draw();
  }

  function resetView() {
    if (contact) cancelGesture();
    camera = null;
    if (drawing) {
      stopDrawing();
      startDrawing();
    }
    draw();
  }

  get('pan').addEventListener('click', () => {
    const enabled = !map.classList.contains('panning');
    stopDrawing();
    panMode(enabled);
  });
  get('zoom-in').addEventListener('click', () => navigate(0, 0, .5));
  get('zoom-out').addEventListener('click', () => navigate(0, 0, 2));
  get('reset-view').addEventListener('click', resetView);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (drawing || contact || map.classList.contains('panning'))) cancelGesture();
  });
  map.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const keys = {
      ArrowLeft: [-.1, 0], ArrowRight: [.1, 0], ArrowUp: [0, -.1], ArrowDown: [0, .1],
      '+': [0, 0, .5], '=': [0, 0, .5], '-': [0, 0, 2],
    };
    if (event.key === 'Home') resetView();
    else if (Object.hasOwn(keys, event.key)) navigate(...keys[event.key]);
    else return;
    event.preventDefault();
  });

  // Some touch browsers ignore touch-action on individual SVG shapes.
  // Reserve touches that start on an editing handle, leaving the map scrollable.
  get('handles').addEventListener('touchstart', (event) => {
    if (event.cancelable && event.touches.length === 1) event.preventDefault();
  }, { passive: false });
  map.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (!event.isPrimary || contact) return cancelGesture();
    const handle = event.target.closest('[data-handle]')?.dataset.handle;
    const kind = drawing ? 'draw' : handle || 'pan';
    if (kind === 'pan' && event.pointerType === 'touch' && !map.classList.contains('panning')) return;
    map.setPointerCapture(event.pointerId);
    contact = {
      id: event.pointerId, x: event.clientX, y: event.clientY, second: !!anchor,
      kind, view: currentView(), before: camera, resolution: currentView().width / map.getBoundingClientRect().width,
    };
    if (!drawing) return;
    anchor ??= position(event);
    const corner = get('corner');
    corner.setAttribute('cx', anchor[0]);
    corner.setAttribute('cy', -anchor[1]);
    corner.setAttribute('r', map.viewBox.baseVal.width / 85);
    preview(position(event));
  });

  function drag(event) {
    const dx = (event.clientX - contact.x) * contact.resolution;
    const dy = (event.clientY - contact.y) * contact.resolution;
    if (contact.kind === 'pan') {
      camera = navigateView(contact.view, -dx, -dy);
      draw();
    } else {
      contact.box = editBox(bbox, contact.kind, dx, -dy);
      showBox(contact.box);
      hint.textContent = 'BBox [' + contact.box.join(', ') + ']';
    }
  }
  map.addEventListener('pointermove', (event) => {
    if (contact && contact.id !== event.pointerId) return;
    if (contact && contact.kind !== 'draw') drag(event);
    const point = position(event);
    readout(...point);
    if (anchor && (contact || event.pointerType === 'mouse')) preview(point);
  });
  map.addEventListener('pointerup', (event) => {
    if (contact?.id !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - contact.x, event.clientY - contact.y);
    if (contact.kind !== 'draw') {
      if (distance < 2) {
        camera = contact.before;
        contact = null;
        hint.textContent = idleHint;
        draw();
        return;
      }
      drag(event);
      const { box, view } = contact;
      contact = null;
      if (box) {
        camera = view;
        setBbox(box, true);
      }
      return;
    }
    const tapped = !contact.second && distance < (event.pointerType === 'touch' ? 10 : 4);
    contact = null;
    if (tapped) {
      preview(anchor);
      hint.textContent = 'First corner set. Tap the opposite corner or choose Cancel.';
      return;
    }
    setBbox(drawnBbox(anchor, position(event)), true);
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    map.addEventListener(name, (event) => {
      if (event.pointerId === contact?.id) cancelGesture();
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
    camera = null;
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
      world = view === 'world';
      resetView();
    });
  }
  get('copy-bbox').addEventListener('click', () => copy(JSON.stringify(bbox), 'Bbox'));

  function loadExample() {
    camera = null;
    const example = new URLSearchParams(location.hash.slice(1)).get('bbox');
    previous = null;
    if (example !== null) input.value = example;
    update();
  }
  window.addEventListener('hashchange', loadExample);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => {
    if (!contact) draw();
  }).observe(map);
  compactGrid.addEventListener?.('change', draw);
  loadExample();
}

if (typeof document !== 'undefined' && document.getElementById('bbox')) init();
