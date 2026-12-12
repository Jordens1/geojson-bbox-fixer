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

function drawGrid(grid, { x, y, width }) {
  const step = [1, 2, 5, 10, 15, 30, 45].find((n) => width / n <= 8);
  const size = width / (matchMedia('(max-width: 520px)').matches ? 30 : 46);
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
  const labels = ['west', 'south', 'east', 'north'];
  let bbox, geometry;
  let world = false;

  function draw() {
    const map = get('map');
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

  function update() {
    get('feedback').textContent = '';
    try {
      bbox = parseBbox(input.value);
      get('error').textContent = '';
    } catch (error) {
      bbox = null;
      get('error').textContent = error.message;
    }
    input.setAttribute('aria-invalid', String(!bbox));
    labels.forEach((label, i) => { get(label).textContent = bbox ? bbox[i] + '°' : '—'; });
    geometry = bbox && bboxGeometry(bbox);
    get('copy-bbox').disabled = !bbox;
    get('copy-geojson').disabled = get('download').disabled = !geometry;
    get('result').textContent = geometry ? 'GeoJSON ' + geometry.type
      : bbox ? 'No area to export. Copy the bbox instead.' : 'Waiting for a valid bbox';
    get('geojson').textContent = geometry ? JSON.stringify(geometry) : '';
    draw();
  }

  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      get('feedback').textContent = label + ' copied.';
    } catch {
      get('feedback').textContent = 'Select and copy this value manually. ' + text;
    }
  }

  input.addEventListener('input', update);
  for (const button of document.querySelectorAll('[data-box]')) {
    button.addEventListener('click', () => {
      input.value = button.dataset.box;
      update();
    });
  }
  get('fit').addEventListener('click', () => { world = false; draw(); });
  get('world').addEventListener('click', () => { world = true; draw(); });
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
    if (example !== null) input.value = example;
    update();
  }
  window.addEventListener('hashchange', loadExample);
  loadExample();
}

if (typeof document !== 'undefined') init();
