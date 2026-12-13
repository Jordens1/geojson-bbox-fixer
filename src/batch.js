import { MAX_INPUT_BYTES, analyzeText, repairAnalysis } from './engine.js';

export { MAX_INPUT_BYTES };

export function batchError(name, error, path = '$') {
  return {
    name, status: 'error', error, path, rootMissing: null, rootBox: null, reason: null,
    positions: 0, rowCount: 0, differences: 0, uncheckable: 0, changed: 0,
    overImportSize: false, overImportContainerCount: false,
  };
}

// Counts and both boxes always describe the original input. Only verified outputs
// carry text, so the ZIP cannot accidentally contain an unchanged or partial copy.
export function processBatchText(name, text, { repair = false, addRoot = false } = {}) {
  const result = batchError(name, '', '');
  try {
    const analysis = analyzeText(text);
    const { rootMissing, rootBox, positions, differences, uncheckable, rows } = analysis;
    const root = rootMissing ? null : rows.at(-1);
    const reason = root?.reason ?? null;
    Object.assign(result, { rootMissing, rootBox, positions, differences, uncheckable, rowCount: rows.length, reason });
    if (root?.computed && reason !== 'malformed' && reason !== 'rounded-antimeridian') {
      result.declared = root.declared;
    }
    const add = addRoot === true && rootMissing;
    const fix = repair === true && differences > 0;
    if (uncheckable) {
      const row = rows.find(item => item.status === 'uncheckable');
      const error = row.reason === 'polar' ? 'The declared polar bbox could not be verified.'
        : row.reason === 'longitude-precision' ? 'The original longitude endpoint order could not be verified.'
          : 'A declared bbox has no coordinates to verify it against.';
      return { ...result, status: 'skipped', error, path: row.path + '.bbox' };
    }
    if (!rootBox && (add || !differences)) {
      const error = positions ? 'Mixed 2D and 3D members have no single root bbox.'
        : 'No coordinates are available for a root bbox.';
      return { ...result, status: 'skipped', error, path: '$' };
    }
    // repairAnalysis replaces every mismatch. Never opt into those edits
    // implicitly when the user only requested a missing root.
    if (add && differences && !fix) {
      return { ...result, status: 'skipped', error: 'Enable mismatch repair too, or resolve the nested differences first.' };
    }
    if (!add && !fix) {
      return { ...result, status: differences ? 'different' : rootMissing ? 'missing' : 'ok' };
    }
    const verified = repairAnalysis(analysis, { addRoot: add, includeDocument: false });
    return { ...result, ...verified, status: 'repaired' };
  } catch (error) {
    // Limit source excerpts from parse errors and unusually long property names.
    return { ...result, error: (error.message || 'Unable to process this file.').slice(0, 512), path: (error.path || '$').slice(0, 512) };
  }
}

function csvCell(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (value == null || value === '') return '';
  let text = String(value).replace(/[\p{Cc}\u2028\u2029]/gu, ' ');
  // CSV quotes do not stop spreadsheet programs from evaluating formulas.
  if (/^[\s\p{Cf}]*[=+@\-＝＋＠－]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function batchCsv(rows) {
  const lines = ['filename,status,west,south,east,north,min_height,max_height,positions,declared_boxes,differences,uncheckable,root_missing,changed,over_import_size,over_import_containers,path,error,repaired_file'];
  for (const row of rows) {
    const box = row.rootBox ?? [];
    const half = box.length / 2;
    lines.push([
      row.name, row.status, box[0], box[1], box[half], box[half + 1],
      half === 3 ? box[2] : null, half === 3 ? box[5] : null,
      row.positions, row.rowCount, row.differences, row.uncheckable, row.rootMissing,
      row.changed, row.overImportSize, row.overImportContainerCount, row.path, row.error, row.outputName,
    ].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const encoder = new TextEncoder();
const deviceName = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const nameKey = name => name.normalize('NFKC').toUpperCase();

export function repairedName(name, used = new Set(), suffix = '-bbox-fixed.geojson') {
  if (!/^[-_.a-z0-9]{1,48}$/i.test(suffix) || suffix.endsWith('.')) throw new Error('Invalid filename suffix.');
  const stem = name.normalize('NFKC').split(/[\\/]/).at(-1).replace(/\.(geojson|json)$/i, '')
    .replace(/[^\p{L}\p{N}\p{M}._-]+/gu, '-').replace(/^[.-]+|[.-]+$/g, '');
  // Four UTF-8 bytes per character still leave space for a counter and suffix.
  let base = Array.from(stem).slice(0, 48).join('') || 'geojson';
  if (deviceName.test(base) || /^\p{M}/u.test(base)) base = '_' + base;
  let next = base + suffix;
  let number = 1;
  while (used.has(nameKey(next))) next = base + '-' + (++number) + suffix;
  used.add(nameKey(next));
  return next;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

async function crc32(blob) {
  let crc = 0xffffffff;
  const reader = blob.stream().getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return (crc ^ 0xffffffff) >>> 0;
      for (let i = 0; i < value.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ value[i]) & 255];
    }
  } finally {
    reader.releaseLock();
  }
}

// ZIP32, method 0 (stored). The local and central headers share the same
// 26-byte fields after the signature (central has an extra version field).
function zipHeader(filename, size, crc, offset) {
  const central = offset !== undefined;
  const bytes = new Uint8Array((central ? 46 : 30) + filename.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
  if (central) {
    view.setUint16(4, 20, true);
    view.setUint32(42, offset, true);
  }
  const start = central ? 6 : 4;
  view.setUint16(start, 20, true);
  view.setUint16(start + 2, 0x800, true); // UTF-8 names
  view.setUint16(start + 8, 0x21, true); // 1980-01-01, no source timestamps
  view.setUint32(start + 10, crc, true);
  view.setUint32(start + 14, size, true);
  view.setUint32(start + 18, size, true);
  view.setUint16(start + 22, filename.length, true);
  bytes.set(filename, central ? 46 : 30);
  return bytes;
}

export async function createZip(entries) {
  if (!entries.length || entries.length > 50) throw new Error('Select 1 to 50 files for the ZIP.');
  const files = [];
  const directory = [];
  const used = new Set();
  let offset = 0;
  let directorySize = 0;
  for (const { name, blob } of entries) {
    const filename = encoder.encode(name);
    const key = nameKey(name);
    if (!/^[\p{L}\p{N}_-][\p{L}\p{N}\p{M}._-]*$/u.test(key) || key.endsWith('.') ||
        deviceName.test(key) || filename.length > 255 || used.has(key)) {
      throw new Error('ZIP filenames must be safe and unique.');
    }
    used.add(key);
    if (!(blob instanceof Blob) || offset + blob.size + directorySize + 98 + 2 * filename.length > 0xffffffff) {
      throw new Error('Invalid file or ZIP size.');
    }
    const crc = await crc32(blob);
    const local = zipHeader(filename, blob.size, crc);
    const central = zipHeader(filename, blob.size, crc, offset);
    files.push(local, blob);
    directory.push(central);
    offset += local.length + blob.size;
    directorySize += central.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, ...directory, end], { type: 'application/zip' });
}

export function createBatchZip(rows) {
  const used = new Set();
  const entries = rows.filter(row => row.status === 'repaired').map(row => ({
    name: repairedName(row.name, used),
    blob: row.blob ?? (typeof row.text === 'string' ? new Blob([row.text]) : null),
  }));
  return createZip(entries);
}
