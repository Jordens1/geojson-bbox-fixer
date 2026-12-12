import { bboxGeometry, compactGrid, drawGrid, mapViewport } from '../bbox-map/map.js';

// A 3D bbox contains two [lon, lat, elevation] positions. Retain the
// original array in the report and project just these edges for the map.
export function footprint(box) {
  if (!Array.isArray(box) || ![4, 6].includes(box.length) || !box.every(Number.isFinite)) return null;
  const [west, south] = box;
  const [east, north] = box.slice(box.length / 2);
  if (Math.abs(west) > 180 || Math.abs(east) > 180 || south < -90 || north > 90 || south > north) return null;
  return [west, south, east, north];
}

export function previewBounds(row) {
  const computed = footprint(row.computed);
  if (!computed) return null;
  const declared = row.reason === 'malformed' || row.reason === 'rounded-antimeridian' ? null : footprint(row.declared);
  const different = Boolean(declared) && declared.some((n, i) => n !== computed[i]);
  return { computed, declared, different, geometry: bboxGeometry(computed) };
}

// Place the second longitude interval on the nearest copy of the world.
// Comparing endpoints alone loses wide intervals or chooses the wrong side of 180°.
export function combinedBounds(first, second) {
  const right = box => box[2] + (box[2] < box[0] ? 360 : 0);
  const south = Math.min(first[1], second[1]);
  const north = Math.max(first[3], second[3]);
  let west = -180, east = 180;
  for (const offset of [-360, 0, 360]) {
    const left = Math.min(first[0], second[0] + offset);
    const end = Math.max(right(first), right(second) + offset);
    if (end - left < east - west) {
      west = left;
      east = end;
    }
  }
  return [west < -180 ? west + 360 : west, south, east > 180 ? east - 360 : east, north];
}

function markShape(layer, bounds, viewWidth) {
  layer.setAttribute('visibility', bounds ? 'visible' : 'hidden');
  if (!bounds) return;
  const [west, , , north] = bounds;
  const { span, height } = mapViewport(bounds, false);
  const rect = layer.querySelector('rect');
  rect.setAttribute('x', west);
  rect.setAttribute('y', -north);
  rect.setAttribute('width', span || viewWidth / 10000);
  rect.setAttribute('height', height || viewWidth / 10000);
  const marker = layer.querySelector('circle');
  marker.setAttribute('cx', west + span / 2);
  marker.setAttribute('cy', -north + height / 2);
  marker.setAttribute('r', Math.max(span, height) < viewWidth / 50 ? viewWidth / 85 : 0);
}

function download(geometry) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(geometry, null, 2)], { type: 'application/geo+json' }));
  link.download = 'calculated-bounds.geojson';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function showMap(row) {
  const get = id => document.getElementById(id);
  const { computed, declared, different, geometry } = previewBounds(row);
  const dialog = get('bounds-dialog');
  const land = get('preview-land');
  if (!land.hasAttribute('href')) land.setAttribute('href', land.dataset.src);
  const modes = dialog.querySelectorAll('[data-view]');
  const notes = [];
  if (row.computed.length === 6) notes.push('Only longitude and latitude are shown. The source keeps its elevation.');
  if (!geometry) notes.push('This box is a point or a line and has no polygon to download.');
  if (row.declared !== undefined && !declared) notes.push('The declared box cannot be plotted reliably.');
  if (declared && !different) notes.push('The two boxes have identical horizontal bounds.');
  get('bounds-path').textContent = row.path;
  get('bounds-notes').textContent = notes.join(' ');
  get('bounds-calculated').textContent = JSON.stringify(computed);
  get('bounds-declared').textContent = declared ? JSON.stringify(declared) : '';
  get('bounds-key').hidden = !different;
  get('bounds-download').hidden = !geometry;
  get('bounds-download').onclick = geometry ? () => download(geometry) : null;
  const map = get('bounds-map');
  const areas = { calculated: computed, declared, world: computed };
  if (different) areas.both = combinedBounds(computed, declared);
  let mode = different ? 'both' : 'calculated';
  const draw = () => {
    const view = mapViewport(areas[mode], mode === 'world');
    map.setAttribute('viewBox', [view.x, view.y, view.width, view.width / 2].join(' '));
    drawGrid(get('preview-grid'), view);
    markShape(get('preview-calculated'), computed, view.width);
    markShape(get('preview-declared'), different ? declared : null, view.width);
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.view === mode));
  };
  for (const button of modes) {
    button.hidden = ['both', 'declared'].includes(button.dataset.view) && !different;
    button.onclick = () => {
      mode = button.dataset.view;
      draw();
    };
  }
  draw();
  compactGrid.addEventListener?.('change', draw);
  get('bounds-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    compactGrid.removeEventListener?.('change', draw);
    if (dialog.open) return;
    for (const button of modes) button.onclick = null;
    get('bounds-download').onclick = null;
    for (const id of ['bounds-calculated', 'bounds-declared', 'bounds-path', 'bounds-notes', 'preview-grid']) get(id).replaceChildren();
    for (const shape of dialog.querySelectorAll('#preview-shapes rect, #preview-shapes circle')) {
      for (const attr of ['x', 'y', 'width', 'height', 'cx', 'cy', 'r']) shape.removeAttribute(attr);
    }
    map.removeAttribute('viewBox');
  }, { once: true });
  dialog.showModal();
}
