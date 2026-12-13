import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeText } from '../src/engine.js';
import { batchCsv, createBatchZip, createZip, processBatchText, repairedName } from '../src/batch.js';

const both = { repair: true, addRoot: true };
const point = { type: 'Point', coordinates: [1, 2] };
const nested = { type: 'Feature', properties: {}, geometry: { ...point, bbox: [0, 0, 3, 3] } };
const check = (file, options) => processBatchText('points.geojson', JSON.stringify(file), options);

test('inspects the original file without changing declared or missing boxes by default', () => {
  assert.equal(check(point).status, 'missing');
  assert.equal(check(point, { repair: true }).status, 'missing');
  assert.equal(check(point, { addRoot: true }).status, 'repaired');
  const matched = check({ ...point, bbox: [1, 2, 1, 2] }, both);
  assert.equal(matched.status, 'ok');
  assert.equal(matched.text, undefined);
  const original = { ...point, bbox: [0, 0, 3, 3] };
  const inspect = check(original);
  assert.equal(inspect.status, 'different');
  assert.equal(inspect.reason, 'broader');
  assert.deepEqual(inspect.declared, original.bbox);
  assert.deepEqual(inspect.rootBox, [1, 2, 1, 2]);
  assert.equal(inspect.text, undefined);
  assert.equal(check(original, { addRoot: true }).text, undefined);
  assert.equal(check({ ...point, bbox: [9, 8, 10, -1] }).declared, undefined);
  assert.equal(check(original, both).changed, 1);
});

test('the two repair options combine without silently changing nested boxes', () => {
  const skip = check(nested, { addRoot: true });
  assert.equal(skip.status, 'skipped');
  assert.match(skip.error, /nested/);
  assert.equal(skip.text, undefined);
  const fixed = check(nested, { repair: true });
  assert.equal(fixed.changed, 1);
  assert.equal(analyzeText(fixed.text).rootMissing, true);
  const combined = check(nested, both);
  assert.equal(combined.status, 'repaired');
  assert.equal(combined.changed, 2);
  assert.equal(combined.positions, 1);
  assert.equal(combined.rowCount, 1);
  assert.equal(combined.differences, 1);
  assert.equal(combined.rootMissing, true);
  assert.equal(analyzeText(combined.text).differences, 0);
  assert.deepEqual(JSON.parse(combined.text).bbox, [1, 2, 1, 2]);
  assert.equal(combined.document, undefined);
});

test('preserves numeric spellings and reports failed export validation', () => {
  const text = '{"type":"Point","coordinates":[1.00000000000000001,2.00],"id":9007199254740993}';
  const result = processBatchText('a.json', text, both);
  assert.match(result.text, /1\.00000000000000001,/);
  assert.match(result.text, /2\.00\s/);
  assert.match(result.text, /9007199254740993/);
  const invalid = '{"type":"Polygon","coordinates":[[[1,2],[2,3],[2,2],[1.00000000000000001,2]]]}';
  const failed = processBatchText('a.json', invalid, both);
  assert.equal(failed.status, 'error');
  assert.equal(failed.path, '$.coordinates[0]');
  assert.match(failed.error, /exact first position/);
  assert.equal(failed.text, undefined);
  assert.equal(failed.changed, 0);
  assert.equal(failed.positions, 4);
});

test('avoids partial repairs for unverifiable declarations or a requested mixed root', () => {
  const uncheckable = { type: 'Feature', geometry: null, bbox: [0, 0, 1, 1] };
  const mixed = { type: 'GeometryCollection', geometries: [nested.geometry, { ...point, coordinates: [3, 4, 5] }] };
  const ambiguous = { type: 'Polygon', coordinates: [[[-135, 80], [-45, 79], [45, 78], [135, 80], [-135, 80]]], bbox: [-180, 78, 180, 90] };
  for (const item of [mixed, ambiguous, { type: 'FeatureCollection', features: [] },
    { type: 'FeatureCollection', features: [nested, uncheckable] }]) {
    const result = check(item, both);
    assert.equal(result.status, 'skipped');
    assert.equal(result.text, undefined);
    assert.ok(result.error);
  }
  assert.equal(check(ambiguous).reason, 'polar');
  assert.equal(check(mixed, { repair: true }).changed, 1);
});

test('CSV preserves dateline orientation and numeric heights, neutralizes formulas and quotes names', () => {
  const a = check({ type: 'MultiPoint', coordinates: [[170, 5, -4], [-150, -3, 100]] });
  const b = check(point);
  const csv = batchCsv([{ ...a, name: '点, "A".json' }, b]);
  assert.ok(csv.startsWith('\uFEFFfilename,status,west,south,east,north,min_height,max_height'));
  assert.ok(csv.includes('"点, ""A"".json","missing",170,-3,-150,5,-4,100,'));
  assert.ok(csv.includes('"points.geojson","missing",1,2,1,2,,,'));
  for (const prefix of ['=', '+', '-', '@', '\t=', '\r－', '\u200B+', '  ＝']) {
    const lines = batchCsv([{ name: prefix + 'file.csv', error: prefix + '"a"\n' }]).split('\r\n');
    assert.equal(lines.length, 3);
    assert.equal(lines[1].split('"\'').length, 3);
    assert.doesNotMatch(lines[1], /[\r\n\t]/);
  }
});

test('download names are flat, bounded and unique on case-insensitive filesystems', () => {
  const used = new Set();
  assert.equal(repairedName('../地形\\Roads.JSON', used), 'Roads-bbox-fixed.geojson');
  assert.equal(repairedName('roads.geojson', used), 'roads-2-bbox-fixed.geojson');
  assert.equal(repairedName('地图.json', used, '-bounds.csv'), '地图-bounds.csv');
  assert.equal(repairedName('.../CON.log.json', used), '_CON.log-bbox-fixed.geojson');
  assert.ok(Buffer.byteLength(repairedName('𠮷'.repeat(120) + '.json', used)) <= 255);
  assert.throws(() => repairedName('map.json', used, '/../x'), /suffix/);
  assert.ok(!repairedName('../.\\../..').includes('..'));
});

async function unpack(zip) {
  assert.equal(zip.type, 'application/zip');
  const data = Buffer.from(await zip.arrayBuffer());
  const end = data.length - 22;
  assert.equal(data.readUInt32LE(end), 0x06054b50);
  let pointer = data.readUInt32LE(end + 16);
  assert.equal(pointer + data.readUInt32LE(end + 12), end);
  const files = [];
  for (let i = 0; i < data.readUInt16LE(end + 10); i++) {
    assert.equal(data.readUInt32LE(pointer), 0x02014b50);
    const offset = data.readUInt32LE(pointer + 42);
    assert.equal(data.readUInt32LE(offset), 0x04034b50);
    assert.equal(data.readUInt16LE(offset + 6), 0x800);
    assert.equal(data.readUInt16LE(offset + 8), 0);
    assert.deepEqual(data.subarray(offset + 4, offset + 30), data.subarray(pointer + 6, pointer + 32));
    const size = data.readUInt32LE(offset + 18);
    const length = data.readUInt16LE(offset + 26);
    const name = data.toString('utf8', pointer + 46, pointer + 46 + length);
    assert.equal(data.toString('utf8', offset + 30, offset + 30 + length), name);
    const start = offset + 30 + length;
    files.push({ name, text: data.toString('utf8', start, start + size), crc: data.readUInt32LE(offset + 14) });
    pointer += 46 + length;
  }
  assert.equal(pointer, end);
  return files;
}

test('ZIP stores only repaired UTF-8 copies from strings or blobs and keeps matching headers', async () => {
  const a = processBatchText('边界.geojson', JSON.stringify({ ...point, note: '地理' }), both);
  const b = { ...a, text: undefined, blob: new Blob([a.text]) };
  const files = await unpack(await createBatchZip([a, check(point), check({}, both), b]));
  assert.deepEqual(files.map(f => f.name), ['边界-bbox-fixed.geojson', '边界-2-bbox-fixed.geojson']);
  assert.ok(files.every(file => file.text === a.text));
  const crc = await unpack(await createZip([{ name: 'test.csv', blob: new Blob(['123456789']) }]));
  assert.equal(crc[0].crc, 0xcbf43926);
});

test('ZIP rejects bad paths, duplicates, missing blobs and unsupported sizes', async () => {
  const blob = new Blob(['abc']);
  for (const name of ['../a.json', 'dir\\file.csv', 'x:y', '.hidden', 'CON.txt', 'x'.repeat(256)]) {
    await assert.rejects(createZip([{ name, blob }]), /safe and unique/);
  }
  await assert.rejects(createZip([{ name: 'a', blob }, { name: 'A', blob }]), /safe and unique/);
  await assert.rejects(createZip([{ name: 'ok.json' }]), /Invalid/);
  await assert.rejects(createZip(Array(51).fill({ name: 'ok.json', blob })), /50 files/);
  await assert.rejects(createBatchZip([check(point)]), /1 to 50/);
});
