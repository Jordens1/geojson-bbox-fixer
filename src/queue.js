import { batchCsv, createBatchZip, createZip, repairedName } from './batch.js';
import { populateFormats, downloadFile } from './export.js';
import { formatBounds, formats } from './formats.js';
import { footprint, showMap } from './preview.js';

const get = id => document.getElementById(id);
const picker = get('batch-picker');
const zone = get('batch-drop');
const run = get('batch-run');
const stop = get('batch-cancel');
const list = get('batch-list');
const progress = get('batch-progress');
const repair = get('batch-repair');
const addRoot = get('batch-root');
const format = get('batch-format');
const labels = { ok: 'Matches', different: 'Mismatch', missing: 'No root bbox', skipped: 'Skipped', error: 'Error', repaired: 'Verified copy' };
const files = [];
const results = [];
let worker = null;
let saving = false;

function message(text, tone = '') {
  get('batch-message').className = ('status file-status ' + tone).trim();
  get('batch-message').textContent = text;
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(label, fn, file) {
  const control = node('button', label, 'row-inspect');
  control.type = 'button';
  control.setAttribute('aria-label', label + ' · ' + file.name);
  control.addEventListener('click', fn);
  return control;
}

function root(row) {
  if (!row || row.status === 'error' || row.status === 'skipped') return null;
  return footprint(row.rootBox);
}

function details(row) {
  if (row.error) return (row.path ? row.path + ' · ' : '') + row.error;
  const info = [row.positions.toLocaleString('en-US') + (row.positions === 1 ? ' position' : ' positions')];
  if (row.differences) info.push(row.differences + (row.differences === 1 ? ' mismatch' : ' mismatches'));
  if (row.changed) info.push(row.changed + (row.changed === 1 ? ' change' : ' changes'));
  if (row.overImportSize || row.overImportContainerCount) info.push('Copy exceeds re-import limits');
  return info.join(' · ');
}

function sizeLabel(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / 1048576).toFixed(2) + ' MiB';
}

function showRow(index) {
  const file = files[index], row = results[index];
  const item = list.children[index];
  const title = node('div');
  title.append(node('strong', file.name), node('small', sizeLabel(file.size)));
  const detail = node('div');
  if (row) {
    detail.append(node('span', labels[row.status], 'batch-badge ' + row.status), node('small', details(row)));
  } else detail.textContent = worker && index === results.length ? 'Checking…' : 'Queued';
  const bounds = node('code', root(row) ? JSON.stringify(row.rootBox) : '—');
  const actions = node('div', '', 'batch-row-actions');
  if (root(row)) {
    const map = button('View on map', () => showMap({
      path: file.name, computed: row.rootBox, declared: row.declared, reason: row.reason,
    }), file);
    map.setAttribute('aria-haspopup', 'dialog');
    actions.append(map);
  }
  if (row?.blob) actions.append(button('Save copy', () => downloadFile(row.blob, row.outputName), file));
  if (!worker && !saving) actions.append(button('Remove', () => {
    files.splice(index, 1);
    results.splice(index, 1);
    const used = new Set();
    for (const item of results) if (item.blob) item.outputName = repairedName(item.name, used);
    refresh();
    if (results.length) summary();
    else message('');
    (list.children[index]?.querySelector('button:last-child') || picker).focus({ preventScroll: true });
  }, file));
  item.replaceChildren(title, detail, bounds, actions);
}

function boundaries() {
  const used = new Set();
  const { id, extension, mime } = formats.find(item => item.id === format.value);
  const entries = [];
  for (const row of results) {
    const box = root(row);
    if (!box) continue;
    try {
      const blob = new Blob([formatBounds(box, id)], { type: mime });
      entries.push({ name: repairedName(row.name, used, '-bounds.' + extension), blob });
    } catch { /* Zero-area boxes cannot become polygons. State omissions below. */ }
  }
  return entries;
}

function showExports() {
  const section = get('batch-exports');
  section.hidden = !results.length || Boolean(worker);
  if (section.hidden) return;
  const changed = results.filter(row => row.blob).length;
  const count = boundaries().length;
  const fixed = get('batch-fixed');
  fixed.hidden = !changed;
  fixed.textContent = 'Repaired files ZIP (' + changed + ')';
  get('batch-bounds').textContent = 'Bounds ZIP (' + count + ')';
  get('batch-bounds').disabled = saving || !count;
  fixed.disabled = format.disabled = saving;
  get('batch-export-hint').textContent = saving ? 'Preparing ZIP…'
    : 'The report covers all checked files. The ZIP includes 2D bounds for ' + count + ' of ' + results.length + '.' + (count < results.length ? ' Files without usable bounds in this format are omitted. Try BBox for points or lines.' : '');
}

function summary() {
  const problems = results.filter(row => row.status === 'error' || row.status === 'skipped').length;
  const changed = results.filter(row => row.blob).length;
  const different = results.filter(row => row.differences).length;
  const missing = results.filter(row => row.rootMissing).length;
  message(results.length + ' of ' + files.length + ' checked · ' + different + ' with mismatches · ' +
    missing + ' missing root bounds · ' + changed + ' verified copies · ' + problems + ' skipped or failed',
    problems || results.length < files.length ? 'warning' : 'success');
}

function refresh() {
  const count = files.length;
  const locked = saving || Boolean(worker);
  get('batch-count').textContent = count ? count + ' of 50 files · ' +
    sizeLabel(files.reduce((total, file) => total + file.size, 0)) : 'No files selected';
  picker.disabled = get('batch-options').disabled = get('batch-clear').disabled = locked;
  get('batch-clear').hidden = !count;
  get('batch-examples').hidden = Boolean(count);
  run.disabled = locked || !count;
  stop.hidden = !worker;
  run.hidden = Boolean(worker);
  progress.hidden = !worker;
  progress.max = count || 1;
  progress.value = results.length;
  run.textContent = repair.checked || addRoot.checked ? 'Check & create copies' : results.length ? 'Check again' : 'Check files';
  get('batch-table').hidden = !count;
  list.replaceChildren(...files.map(() => node('li')));
  files.forEach((_, index) => showRow(index));
  showExports();
}

export function addFiles(incoming) {
  if (!incoming.length) return;
  if (worker || saving) return message('Finish the current operation or stop the check before adding more files.', 'warning');
  const next = files.concat(incoming);
  if (next.length > 50 || next.reduce((total, file) => total + file.size, 0) > 50 * 1024 * 1024) {
    return message('Nothing added. Choose up to 50 files and 50 MiB in total, including files already listed.', 'error');
  }
  files.push(...incoming);
  results.length = 0;
  message('');
  refresh();
}

function finish(error) {
  worker?.terminate();
  worker = null;
  refresh();
  if (error) message(error, 'error');
  else summary();
}

function start() {
  if (worker || saving || !files.length) return;
  const options = { repair: repair.checked, addRoot: addRoot.checked };
  results.length = 0;
  const used = new Set();
  let instance;
  function fail() {
    if (worker === instance) finish('The batch could not finish. Completed results are available. Retry with fewer files.');
  }
  function next() {
    const id = results.length;
    if (id === files.length) return finish();
    message('Checking ' + (id + 1) + ' of ' + files.length + ' · ' + files[id].name);
    showRow(id);
    try { instance.postMessage({ id, file: files[id], ...options }); }
    catch { fail(); }
  }
  try { instance = new Worker(new URL('./batch-worker.js', import.meta.url), { type: 'module' }); }
  catch { return finish('The batch checker could not start. Reload the page and try again.'); }
  worker = instance;
  instance.onerror = instance.onmessageerror = fail;
  instance.onmessage = ({ data }) => {
    if (worker !== instance || data.id !== results.length) return;
    if (data.status === 'repaired') {
      data.blob = new Blob([data.text], { type: 'application/geo+json' });
      data.outputName = repairedName(data.name, used);
      delete data.text;
    }
    results.push(data);
    progress.value = results.length;
    showRow(data.id);
    next();
  };
  refresh();
  next();
}

async function saveArchive(repairs) {
  if (worker || saving || !results.length) return;
  saving = true;
  refresh();
  try {
    const blob = await (repairs ? createBatchZip(results) : createZip(boundaries()));
    downloadFile(blob, repairs ? 'repaired-geojson.zip' : 'bounds-' + format.value + '.zip');
  } catch {
    message('Could not create the ZIP. Save individual files or try a smaller batch.', 'error');
  } finally {
    saving = false;
    refresh();
  }
}

run.addEventListener('click', start);
stop.addEventListener('click', () => {
  finish();
  message('Stopped. ' + results.length + ' of ' + files.length + ' checked. Run again to check all files.', 'warning');
  run.focus({ preventScroll: true });
});
get('batch-clear').addEventListener('click', () => {
  files.length = results.length = 0;
  repair.checked = addRoot.checked = false;
  message('');
  refresh();
  picker.focus({ preventScroll: true });
});
get('batch-options').addEventListener('change', () => {
  if (results.length) message('Options changed. Run again to apply them. Current downloads still reflect the last check.', 'warning');
  refresh();
});
picker.addEventListener('change', () => {
  addFiles(Array.from(picker.files));
  picker.value = '';
});
zone.addEventListener('dragover', event => { event.preventDefault(); zone.classList.add('dragging'); });
zone.addEventListener('dragleave', () => zone.classList.remove('dragging'));
zone.addEventListener('drop', event => {
  event.preventDefault();
  zone.classList.remove('dragging');
  addFiles(Array.from(event.dataTransfer.files));
});
get('batch-examples').addEventListener('click', () => {
  const sample = (name, data) => new File([JSON.stringify(data)], name + '.geojson', { type: 'application/geo+json' });
  addFiles([
    sample('Paris', { type: 'MultiPoint', coordinates: [[2.25,48.81],[2.43,48.91]], bbox: [0,0,1,1] }),
    sample('Fiji', { type: 'MultiPoint', coordinates: [[177,-20],[-178,-16]] }),
    sample('Station', { type: 'Point', coordinates: [12,55,35], bbox: [12,55,35,12,55,35] }),
  ]);
  start();
});
get('batch-csv').addEventListener('click', () => {
  downloadFile(new Blob([batchCsv(results)], { type: 'text/csv;charset=utf-8' }), 'bbox-report.csv');
});
get('batch-fixed').addEventListener('click', () => saveArchive(true));
get('batch-bounds').addEventListener('click', () => saveArchive(false));
format.addEventListener('change', showExports);
populateFormats(format, 'geojson');
refresh();
get('batch-loading').hidden = true;
get('batch-controls').hidden = false;
