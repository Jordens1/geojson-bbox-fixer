import { formats, formatBounds, parseBounds } from './formats.js';
import { bindExport, populateFormats } from './export.js';

const get = id => document.getElementById(id);
const raw = get('bbox');
const other = get('format-input');
const source = get('input-format');
const target = get('output-format');
const inputHelp = get('input-help');
const inputError = get('error');
const defaultHelp = inputHelp.textContent;
const renderExport = bindExport({
  select: target, copy: get('copy-geojson'), save: get('download'), output: get('geojson'),
  status: get('feedback'), hint: get('format-hint'), title: get('result'), basename: 'bbox',
});
populateFormats(source, 'bbox');

let current = null;
let fromEditor = false;
let revision = 0;
function showOutput() {
  get('copy-bbox').hidden = target.value === 'bbox';
  renderExport(current);
}
target.addEventListener('change', () => { get('copy-bbox').hidden = target.value === 'bbox'; });
const inputFormat = () => formats.find(format => format.id === source.value);

function showSource() {
  const format = inputFormat();
  const plain = format.id === 'bbox';
  other.hidden = plain;
  raw.hidden = !plain;
  get('input-label').htmlFor = plain ? raw.id : other.id;
  inputHelp.textContent = plain ? defaultHelp : format.hint;
  other.placeholder = format.example;
  other.setAttribute('aria-invalid', 'false');
  if (plain) {
    other.value = '';
    return;
  }
  try {
    other.value = current ? formatBounds(current, format.id) : '';
  } catch {
    // Polygon formats cannot represent a point or a line. Keep its four edges.
    other.value = '';
    inputHelp.textContent += ' Paste a rectangle or draw one to replace this zero-area box.';
  }
}

function update(box) {
  revision++;
  current = box;
  if (!fromEditor) showSource();
  showOutput();
  const span = get('extent-size');
  span.textContent = '';
  if (!box) return;
  const [west, south, east, north] = box;
  const width = east < west ? 180 - west + (east + 180) : east - west;
  const mid = west + width / 2;
  const short = value => Number(value.toFixed(6));
  span.textContent = 'Span ' + short(width) + '° × ' + short(north - south) + '°  ·  Center [' +
    short(mid > 180 ? mid - 360 : mid) + ', ' + short((south + north) / 2) + ']';
}

function convertInput() {
  let message = '';
  try {
    raw.value = JSON.stringify(parseBounds(other.value, source.value));
  } catch (error) {
    raw.value = '';
    message = error.message;
  }
  fromEditor = true;
  try { raw.dispatchEvent(new Event('input', { bubbles: true })); }
  finally { fromEditor = false; }
  other.setAttribute('aria-invalid', String(Boolean(message)));
  if (message) inputError.textContent = message;
}

source.addEventListener('change', () => {
  revision++;
  if (!current) {
    raw.value = '';
    inputError.textContent = 'Enter coordinates in the selected format or choose an example.';
  }
  showSource();
  if (source.value === target.value) {
    target.value = source.value === 'bbox' ? 'geojson' : 'bbox';
    showOutput();
  }
});
other.addEventListener('input', convertInput);
raw.addEventListener('bboxchange', event => update(event.detail));
const picker = get('import-bounds');
picker.addEventListener('change', async () => {
  const file = picker.files[0];
  picker.value = '';
  if (!file) return;
  const id = ++revision;
  const ext = file.name.split('.').pop().toLowerCase();
  const format = ({ csv: 'csv', wkt: 'wkt', geojson: 'geojson' })[ext] || source.value;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('Choose a file up to 5 MiB.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (revision !== id) return;
    parseBounds(text, format);
    source.value = format;
    source.dispatchEvent(new Event('change'));
    const editor = format === 'bbox' ? raw : other;
    editor.value = text;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  } catch (error) {
    if (revision === id) inputError.textContent = 'Import failed. ' + error.message + ' The current box is unchanged.';
  }
});
try { current = parseBounds(raw.value, 'bbox'); } catch { /* Map already reports invalid input. */ }
update(current);
