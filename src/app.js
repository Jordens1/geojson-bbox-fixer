import { MAX_INPUT_BYTES } from './engine.js';

const OUTPUT_PREVIEW_LIMIT = 128 * 1024;
const COPY_OUTPUT_LABEL = 'Copy JSON';
const el = (id) => document.getElementById(id);
const input = el('geojson-input');
const fileStatus = el('file-status');
const status = el('status');
const rows = el('row-list');
const copyButton = el('copy-button');
const sample = {
  type: 'FeatureCollection',
  bbox: [0, 0, 1, 1],
  features: [{
    type: 'Feature',
    properties: { name: 'Demo parcel', owner: 'Synthetic example only' },
    bbox: [0, 0, 1, 1],
    geometry: { type: 'Polygon', coordinates: [[[2, 2], [3, 2], [3, 3], [2, 3], [2, 2]]] },
  }],
};
let worker = null;
let sequence = 0;
let inputRevision = 0;
let analysisId = null;
let sourceName = 'geojson';
let output = '';
let latestOutputCopy = null;
let pagination = null;
let pageRequestId = 0;
let pendingPage = null;
let previewRowIndex = null;
let pendingActionFocus = null;

function makeNode(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MiB';
}

function setStatus(message, kind = '') {
  status.textContent = message;
  status.className = ('status ' + kind).trim();
}

function enableActions() {
  el('analyze-button').disabled = false;
  el('repair-button').disabled = false;
  el('add-root-button').disabled = false;
}

function takeActionFocus() {
  const pending = pendingActionFocus;
  pendingActionFocus = null;
  pending?.controller.abort();
  return pending;
}

function trackActionFocus(button) {
  takeActionFocus();
  if (document.activeElement !== button) return;
  const controller = new AbortController();
  const pending = { button, controller, moved: false };
  pendingActionFocus = pending;
  document.addEventListener('focusin', (event) => {
    if (event.target !== button && event.target !== document.body) pending.moved = true;
  }, { signal: controller.signal });
}

function canFollowActionFocus(pending) {
  return pending && !pending.moved && document.hasFocus() &&
    (document.activeElement === pending.button || document.activeElement === document.body);
}

function resetResult() {
  takeActionFocus();
  if (el('bounds-dialog').open) el('bounds-dialog').close();
  analysisId = null;
  output = '';
  latestOutputCopy = null;
  pagination = null;
  pendingPage = null;
  previewRowIndex = null;
  el('result-caption').textContent = 'Awaiting input';
  el('empty-state').hidden = false;
  el('result-content').hidden = true;
  el('output-panel').hidden = true;
  el('output-text').value = '';
  el('output-preview-note').hidden = true;
  el('output-import-warning').hidden = true;
  el('output-import-warning').textContent = '';
  el('output-copy-status').textContent = '';
  copyButton.textContent = COPY_OUTPUT_LABEL;
  el('repair-button').hidden = true;
  el('add-root-button').hidden = true;
  el('extent-preview').hidden = true;
  el('locate-preview-row').hidden = true;
  el('result-pagination').hidden = true;
  el('no-bbox-note').replaceChildren();
  rows.replaceChildren();
  enableActions();
}

function stopWorker() {
  worker?.terminate();
  worker = null;
}

function workerFailed() {
  const followFocus = canFollowActionFocus(takeActionFocus());
  sequence++;
  stopWorker();
  resetResult();
  setStatus('The analyzer could not run. Try again, or copy your GeoJSON and reload the page.', 'error');
  if (followFocus) el('analyze-button').focus({ preventScroll: true });
}

function startWorker() {
  const instance = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  instance.addEventListener('message', onWorkerMessage);
  instance.addEventListener('error', () => {
    if (worker === instance) workerFailed();
  });
  return instance;
}

function invalidate(message = 'Ready to inspect your GeoJSON.') {
  inputRevision++;
  sequence++;
  stopWorker();
  resetResult();
  fileStatus.textContent = '';
  setStatus(message);
  el('input-size').textContent = formatBytes(new Blob([input.value]).size);
}

function formatBox(value, calculated = false) {
  if (value === null) return calculated ? 'No coordinates to calculate' : 'Invalid bbox (expected a numeric array)';
  if (value === undefined) return 'Not declared';
  if (!Array.isArray(value)) return 'Invalid bbox (expected a numeric array)';
  const display = value.slice(0, 8).map((entry) => Number.isFinite(entry) ? String(entry) : '[non-number]');
  return '[' + display.join(', ') + (value.length > 8 ? ', …' : '') + ']';
}

function longitudeSegments(box, roundedCrossing) {
  if (!Array.isArray(box) || ![4, 6].includes(box.length) || !box.every(Number.isFinite)) return [];
  const west = box[0];
  const east = box[box.length / 2];
  if (west < -180 || west > 180 || east < -180 || east > 180) return [];
  if (roundedCrossing) return [[west, 180], [-180, east]];
  // Use one representation for a seam point or a range that ends at the seam.
  if (west === 180) return [[-180, east === 180 ? -180 : east]];
  if (east === -180 && west > east) return [[west, 180]];
  return west <= east ? [[west, east]] : [[west, 180], [-180, east]];
}

function paintTrack(track, box, color, roundedCrossing = false) {
  track.querySelectorAll('.range-segment').forEach((segment) => segment.remove());
  for (const [west, east] of longitudeSegments(box, roundedCrossing)) {
    const segment = makeNode('span', 'range-segment ' + color);
    segment.style.left = ((west + 180) / 360) * 100 + '%';
    segment.style.width = Math.max(((east - west) / 360) * 100, 0.5) + '%';
    track.append(segment);
  }
}

function showPreview(row, index) {
  previewRowIndex = index;
  const preview = el('extent-preview');
  preview.hidden = row.computed === null;
  if (preview.hidden) return;
  el('preview-path').textContent = row.path;
  el('locate-preview-row').hidden = pagination.rowCount < 2;
  paintTrack(el('declared-track'), row.declared, 'declared', row.reason === 'rounded-antimeridian');
  paintTrack(el('computed-track'), row.computed, 'computed');
}

function explanation(row) {
  if (row.reason === 'polar') return 'The ring may encircle a pole. The declared polar bbox could not be verified from the supplied coordinates.';
  if (row.reason === 'longitude-precision') return 'The original longitude endpoint order could not be verified at this precision. Automatic repair is blocked.';
  if (row.reason === 'rounded-antimeridian') return 'The declared bbox crosses the antimeridian even though its displayed longitude endpoints round to the same number.';
  if (row.status === 'uncheckable') return 'No coordinate extent is available. This bbox cannot be checked or repaired automatically.';
  if (row.status !== 'different') return '';
  if (row.reason === 'outside') return 'Data outside declared bbox: some coordinates fall outside the stated extent.';
  if (row.reason === 'broader') return 'Declared bbox covers data but is not tight. A wider bbox can still be valid GeoJSON.';
  if (row.reason === 'malformed') return 'Declared bbox has unusable shape/values. The calculated value can replace it.';
  return 'Different from calculated tight bbox. Coverage cannot be classified safely for this extent.';
}

function calculatedCopyHandler(row, button, feedback) {
  let latestCopy = 0;
  return async () => {
    const operation = ++latestCopy;
    const text = JSON.stringify(row.computed);
    button.textContent = 'Copy calculated bbox';
    feedback.textContent = '';
    try {
      await navigator.clipboard.writeText(text);
      if (latestCopy !== operation) return;
      button.textContent = 'Copied calculated bbox';
      feedback.textContent = 'Calculated bbox copied for ' + row.path + '.';
      window.setTimeout(() => {
        if (latestCopy === operation) button.textContent = 'Copy calculated bbox';
      }, 1800);
    } catch {
      if (latestCopy !== operation) return;
      feedback.textContent = 'Clipboard unavailable. Select and copy this value manually: ' + text;
    }
  };
}

function addCopyActions(item, row, index) {
  const actions = makeNode('div', 'row-actions');
  const copy = makeNode('button', 'row-copy', 'Copy calculated bbox');
  copy.type = 'button';
  copy.setAttribute('aria-label', 'Copy calculated bbox for ' + row.path);
  const feedback = makeNode('span', 'copy-feedback');
  feedback.setAttribute('role', 'status');
  copy.addEventListener('click', calculatedCopyHandler(row, copy, feedback));
  const mapButton = makeNode('button', 'row-map', 'View on map');
  mapButton.type = 'button';
  mapButton.setAttribute('aria-label', 'View calculated bbox on map for ' + row.path);
  mapButton.setAttribute('aria-haspopup', 'dialog');
  mapButton.addEventListener('click', async () => {
    const current = analysisId;
    try {
      const { showMap } = await import('./preview.js');
      if (analysisId === current && mapButton.isConnected && !el('bounds-dialog').open) showMap(row);
    } catch {
      feedback.textContent = 'Map unavailable. Copy the calculated bbox to use it in the map viewer.';
    }
  });
  actions.append(copy, mapButton);
  if (index !== undefined) {
    const inspect = makeNode('button', 'row-inspect', 'View longitude extent ↗');
    inspect.type = 'button';
    inspect.addEventListener('click', () => showPreview(row, index));
    actions.append(inspect);
  }
  item.append(actions, feedback);
}

function renderRow(row, index) {
  const item = makeNode('article', 'result-row ' + row.status);
  item.tabIndex = -1;
  item.setAttribute('aria-label', row.path);
  const top = makeNode('div', 'result-row-top');
  top.append(makeNode('code', 'result-path', row.path));
  top.append(makeNode('span', 'result-badge', row.status === 'match' ? 'MATCHES' : row.status === 'uncheckable' ? 'UNVERIFIABLE' : 'DIFFERENT'));
  item.append(top);
  const comparison = makeNode('div', 'comparison');
  const declared = makeNode('div', 'comparison-value');
  declared.append(makeNode('span', '', 'DECLARED'), makeNode('code', '', formatBox(row.declared)));
  const computed = makeNode('div', 'comparison-value');
  const axisOrder = row.computed?.length === 6 ? 'W, S, MIN Z, E, N, MAX Z' : 'W, S, E, N';
  const computedText = row.reason === 'polar' || row.reason === 'longitude-precision'
    ? 'Extent unverified'
    : formatBox(row.computed, true);
  computed.append(makeNode('span', '', row.computed ? 'CALCULATED · ' + axisOrder : 'CALCULATED'), makeNode('code', '', computedText));
  comparison.append(declared, computed);
  item.append(comparison);
  const detail = explanation(row);
  if (detail) item.append(makeNode('p', 'result-explanation', detail));
  if (row.computed) addCopyActions(item, row, index);
  return item;
}

function renderResultPage(page, pageRows) {
  const { rowCount, pageSize, pageCount } = pagination;
  pagination.page = page;
  const start = page * pageSize;
  const end = start + pageRows.length;
  rows.replaceChildren(...pageRows.map((row, offset) => renderRow(row, start + offset)));
  rows.scrollTop = 0;
  el('result-pagination').hidden = pageCount < 2;
  const pageNumber = el('result-page-number');
  pageNumber.max = String(pageCount);
  pageNumber.value = String(page + 1);
  el('result-page-total').textContent = 'of ' + pageCount.toLocaleString();
  el('result-page-status').textContent = 'Showing ' + (start + 1).toLocaleString() + '–' + end.toLocaleString() + ' of ' + rowCount.toLocaleString() + ' bbox results';
  el('previous-result-page').disabled = page === 0;
  el('next-result-page').disabled = page + 1 === pageCount;
}

function focusResultRow(index) {
  rows.children[index % pagination.pageSize]?.focus();
}

function requestResultPage(page, { button, rowIndex } = {}) {
  if (!pagination || !Number.isInteger(page) || page < 0 || page >= pagination.pageCount) return;
  if (page === pagination.page) {
    pendingPage = null;
    el('result-page-number').value = String(page + 1);
    if (rowIndex !== undefined) focusResultRow(rowIndex);
    return;
  }
  const requestId = ++pageRequestId;
  pendingPage = { requestId, page, button, rowIndex };
  worker.postMessage({ action: 'page', analysisId, requestId, page });
}

function renderRequestedPage(data) {
  if (!pendingPage || data.analysisId !== analysisId || data.requestId !== pendingPage.requestId
    || data.page !== pendingPage.page) return;
  const { button, rowIndex } = pendingPage;
  pendingPage = null;
  const hadFocus = button && document.activeElement === button;
  renderResultPage(data.page, data.rows);
  if (rowIndex !== undefined) focusResultRow(rowIndex);
  else if (hadFocus && button.disabled) rows.focus({ preventScroll: true });
}

function moveResultPage(direction, button) {
  if (!pagination) return;
  requestResultPage((pendingPage?.page ?? pagination.page) + direction, { button });
}

function renderAnalysis(data) {
  const { rowCount, pageSize } = data;
  const mixedDimensions = data.dimensions === null && data.positions > 0;
  const dimensionsLabel = data.dimensions ? data.dimensions + 'D GeoJSON' : 'No coordinates';
  el('empty-state').hidden = true;
  el('result-content').hidden = false;
  el('result-caption').textContent = mixedDimensions ? 'Mixed 2D and 3D GeoJSON' : dimensionsLabel;
  el('position-count').textContent = data.positions.toLocaleString();
  el('box-count').textContent = rowCount.toLocaleString();
  el('difference-count').textContent = data.differences.toLocaleString();
  const rootResult = el('no-bbox-note');
  rootResult.hidden = !(data.rootMissing && data.rootBox);
  if (!rootResult.hidden) {
    const order = data.rootBox.length === 6 ? 'W, S, MIN Z, E, N, MAX Z' : 'W, S, E, N';
    rootResult.replaceChildren(makeNode('span', '', 'Calculated root bbox · ' + order), makeNode('code', '', formatBox(data.rootBox)));
    addCopyActions(rootResult, { path: '$', computed: data.rootBox });
  }
  el('mixed-dimensions-note').hidden = !mixedDimensions;
  el('uncheckable-note').hidden = data.uncheckable === 0;
  pagination = { rowCount, pageSize, pageCount: Math.ceil(rowCount / pageSize), page: 0 };
  if (rowCount > 0) renderResultPage(0, data.rows);
  if (data.preview) showPreview(data.preview.row, data.preview.index);
  el('repair-button').hidden = !(data.differences > 0 && data.uncheckable === 0);
  el('repair-button').querySelector('span').textContent = 'Fix ' + data.differences + ' mismatched bbox ' + (data.differences === 1 ? 'value' : 'values');
  el('add-root-button').hidden = !(data.rootMissing && data.rootBox && data.uncheckable === 0);
  el('add-root-button').textContent = data.differences > 0 ? 'Fix mismatches and add a root bbox' : 'Add a root bbox';
  if (data.uncheckable > 0) setStatus('Some declared boxes could not be verified. Automatic repair is blocked.', 'warning');
  else if (data.differences > 0) setStatus(data.differences + ' bbox ' + (data.differences === 1 ? 'value differs' : 'values differ') + ' from the calculated extent.', 'attention');
  else if (rowCount > 0) setStatus('All declared bbox values match the calculated extent.', 'success');
  else if (data.rootBox) setStatus('No bbox is declared. A root bbox can be added.', 'attention');
  else if (mixedDimensions) setStatus('No bbox is declared on the collection members.', 'attention');
  else setStatus('No coordinates or declared bbox were found.', 'warning');
}

function onWorkerMessage({ data }) {
  if (data.action === 'page') {
    renderRequestedPage(data);
    return;
  }
  if (data.id !== sequence) return;
  const pendingFocus = takeActionFocus();
  const followFocus = canFollowActionFocus(pendingFocus);
  enableActions();
  if (data.action === 'error') {
    setStatus(data.path + ': ' + data.message, 'error');
    if (followFocus) pendingFocus.button.focus({ preventScroll: true });
  } else if (data.action === 'analyzed') {
    analysisId = data.id;
    renderAnalysis(data);
    if (followFocus) pendingFocus.button.focus({ preventScroll: true });
  } else if (data.action === 'repaired') {
    output = data.text;
    const preview = output.slice(0, OUTPUT_PREVIEW_LIMIT);
    const truncated = preview.length < output.length;
    const outputText = el('output-text');
    outputText.value = preview;
    outputText.setAttribute('aria-label', truncated ? 'Beginning of repaired GeoJSON' : 'Repaired GeoJSON preview');
    el('output-preview-note').hidden = !truncated;
    const importLimits = [];
    if (data.overImportSize) importLimits.push('5 MiB in file size');
    if (data.overImportContainerCount) importLimits.push('500,000 total JSON arrays and objects');
    const importWarning = el('output-import-warning');
    importWarning.hidden = importLimits.length === 0;
    importWarning.textContent = importLimits.length
      ? `This checker cannot reopen the file because it exceeds ${importLimits.join(' and ')}. You can download the verified GeoJSON to use in a compatible GIS tool.`
      : '';
    el('output-caption').textContent = data.changed + ' bbox ' + (data.changed === 1 ? 'change' : 'changes') + ' · verified again';
    el('result-caption').textContent = 'Original input audit';
    el('repair-button').hidden = true;
    el('add-root-button').hidden = true;
    const panel = el('output-panel');
    panel.hidden = false;
    if (followFocus) el('output-title').focus({ preventScroll: true });
    if (!pendingFocus || followFocus) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setStatus('Repaired ' + data.changed + ' bbox ' + (data.changed === 1 ? 'value' : 'values') + ' and verified the result.', 'success');
  }
}

function analyze({ currentTarget: button }) {
  const bytes = new Blob([input.value]).size;
  if (bytes > MAX_INPUT_BYTES) return setStatus('Input exceeds the 5 MiB limit. Choose a smaller GeoJSON file.', 'error');
  if (!input.value.trim()) {
    setStatus('Paste GeoJSON or choose a file first.', 'error');
    input.focus();
    return;
  }
  sequence++;
  resetResult();
  trackActionFocus(button);
  button.disabled = true;
  setStatus('Inspecting coordinate extents…');
  try {
    worker ??= startWorker();
    worker.postMessage({ id: sequence, action: 'analyze', text: input.value });
  } catch {
    workerFailed();
  }
}

function repair(addRoot, button) {
  if (analysisId === null) return;
  if (pendingPage) {
    pendingPage = null;
    el('result-page-number').value = String(pagination.page + 1);
  }
  sequence++;
  trackActionFocus(button);
  el('repair-button').disabled = true;
  el('add-root-button').disabled = true;
  setStatus('Updating bbox values and verifying the result…');
  worker.postMessage({ id: sequence, action: 'repair', analysisId, addRoot });
}

function safeDownloadName() {
  const suffix = '-bbox-fixed.geojson';
  const base = sourceName.replace(/\.(geojson|json)$/i, '').replace(/[^\p{L}\p{N}\p{M}._-]/gu, '-').replace(/^\.+/, '');
  const characters = Array.from(base).slice(0, 80);
  while (new Blob([characters.join(''), suffix]).size > 255) characters.pop();
  return (characters.join('') || 'geojson') + suffix;
}

async function loadFile(file) {
  if (!file) return;
  const revision = ++inputRevision;
  if (!/\.(geojson|json)$/i.test(file.name)) {
    fileStatus.textContent = 'Choose a .geojson or .json file.';
    return;
  }
  if (file.size > MAX_INPUT_BYTES) {
    fileStatus.textContent = 'File exceeds the 5 MiB limit.';
    return;
  }
  try {
    const bytes = await file.arrayBuffer();
    if (revision !== inputRevision) return;
    let text;
    try {
      // Preserve a leading BOM for the shared JSON input parser.
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      fileStatus.textContent = 'This file is not valid UTF-8. Save it as UTF-8 and try again.';
      return;
    }
    input.value = text;
    sourceName = file.name;
    el('source-name').textContent = file.name;
    invalidate('File loaded. Ready to inspect your GeoJSON.');
  } catch {
    if (revision !== inputRevision) return;
    fileStatus.textContent = 'This file could not be read. Choose another file.';
  }
}

input.addEventListener('input', () => { sourceName = 'geojson'; el('source-name').textContent = 'Unsaved input'; invalidate(); });
el('file-input').addEventListener('change', (event) => {
  const picker = event.currentTarget;
  const files = Array.from(picker.files || []);
  picker.value = ''; // Allow the same files to be selected again.
  selectFiles(files);
});
const dropZone = el('drop-zone');
dropZone.addEventListener('dragover', (event) => { event.preventDefault(); dropZone.classList.add('dragging'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragging'));
dropZone.addEventListener('drop', (event) => { event.preventDefault(); dropZone.classList.remove('dragging'); selectFiles(Array.from(event.dataTransfer?.files || [])); });
el('sample-button').addEventListener('click', () => { input.value = JSON.stringify(sample, null, 2) + '\n'; sourceName = 'sample'; el('source-name').textContent = 'Synthetic example'; invalidate(); });
el('clear-button').addEventListener('click', () => { input.value = ''; el('file-input').value = ''; sourceName = 'geojson'; el('source-name').textContent = 'Unsaved input'; invalidate(); input.focus(); });
el('analyze-button').addEventListener('click', analyze);
el('previous-result-page').addEventListener('click', (event) => moveResultPage(-1, event.currentTarget));
el('next-result-page').addEventListener('click', (event) => moveResultPage(1, event.currentTarget));
el('result-page-form').addEventListener('submit', (event) => {
  event.preventDefault();
  requestResultPage(el('result-page-number').valueAsNumber - 1);
});
el('locate-preview-row').addEventListener('click', () => {
  if (previewRowIndex === null) return;
  requestResultPage(Math.floor(previewRowIndex / pagination.pageSize), { rowIndex: previewRowIndex });
});
el('repair-button').addEventListener('click', (event) => repair(false, event.currentTarget));
el('add-root-button').addEventListener('click', (event) => repair(true, event.currentTarget));
el('download-button').addEventListener('click', () => {
  if (!output) return;
  const url = URL.createObjectURL(new Blob([output], { type: 'application/geo+json;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = safeDownloadName();
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
});
copyButton.addEventListener('click', async () => {
  const text = output;
  if (!text) return;
  const operation = Symbol();
  latestOutputCopy = operation;
  const feedback = el('output-copy-status');
  feedback.textContent = '';
  copyButton.textContent = COPY_OUTPUT_LABEL;
  try {
    await navigator.clipboard.writeText(text);
    if (latestOutputCopy !== operation) return;
    copyButton.textContent = 'Copied';
    window.setTimeout(() => {
      if (latestOutputCopy === operation) copyButton.textContent = COPY_OUTPUT_LABEL;
    }, 1800);
  } catch {
    if (latestOutputCopy !== operation) return;
    if (text.length > OUTPUT_PREVIEW_LIMIT) {
      feedback.textContent = 'Clipboard access is unavailable. Download the repaired GeoJSON for the full file.';
      return;
    }
    el('output-text').focus();
    el('output-text').select();
    feedback.textContent = 'Clipboard access is unavailable. The output is selected for manual copying.';
  }
});


let batchModule;
async function showMode() {
  const batch = location.hash === '#batch';
  el('batch').hidden = !batch;
  el('single-workspace').hidden = batch;
  el('single-mode').setAttribute('aria-current', String(!batch));
  el('batch-mode').setAttribute('aria-current', String(batch));
  if (!batch) return;
  el('workflow').scrollIntoView({ block: 'start' });
  try {
    batchModule ??= import('./queue.js');
    return await batchModule;
  } catch {
    el('batch-loading').textContent = 'Could not load batch tools. Reload the page to try again.';
  }
}

async function selectFiles(files) {
  if (files.length < 2) return loadFile(files[0]);
  inputRevision++;
  if (location.hash !== '#batch') location.hash = 'batch';
  const queue = await showMode();
  queue?.addFiles(files);
}

if (typeof location !== 'undefined') {
  window.addEventListener('hashchange', showMode);
  if (location.hash === '#batch') showMode();
}
