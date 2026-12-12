import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_INPUT_BYTES, analyzeText } from '../src/engine.js';

const messages = [];
globalThis.self = { postMessage: (message) => messages.push(message) };
await import('../src/worker.js');

function send(data) {
  self.onmessage({ data });
  const response = messages.shift();
  assert.equal(response.id, data.id);
  return response;
}

test('repairs a large supported input when pretty printing would exceed the input limit', () => {
  const coordinates = Array.from({ length: 175_000 }, (_, index) => [index % 175, index % 85]);
  const original = { type: 'MultiPoint', coordinates };
  const text = JSON.stringify(original);
  assert.ok(Buffer.byteLength(text) < MAX_INPUT_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify(original, null, 2)) > MAX_INPUT_BYTES);
  const analysis = send({ id: 1, action: 'analyze', text });
  assert.equal(analysis.action, 'analyzed');
  const result = send({ id: 2, action: 'repair', analysisId: 1, addRoot: true });
  assert.equal(result.action, 'repaired');
  assert.equal(result.changed, 1);
  assert.equal(result.overImportSize, false);
  assert.equal(result.overImportContainerCount, false);
  assert.deepEqual(JSON.parse(result.text), { ...original, bbox: [0, 0, 174, 84] });
  assert.equal(analyzeText(result.text).differences, 0);
});

test('verifies a generated repair even when its compact result exceeds the import limit', () => {
  const original = { type: 'Point', coordinates: [2, 3], padding: '' };
  original.padding = '界'.repeat(Math.floor((MAX_INPUT_BYTES - Buffer.byteLength(JSON.stringify(original))) / 3));
  const text = JSON.stringify(original);
  assert.equal(send({ id: 3, action: 'analyze', text }).action, 'analyzed');
  const result = send({ id: 4, action: 'repair', analysisId: 3, addRoot: true });
  assert.equal(result.action, 'repaired');
  assert.equal(result.changed, 1);
  assert.ok(Buffer.byteLength(result.text) > MAX_INPUT_BYTES);
  assert.equal(result.overImportSize, true);
  assert.equal(result.overImportContainerCount, false);
  assert.deepEqual(JSON.parse(result.text), { ...original, bbox: [2, 3, 2, 3] });
  const overLimit = send({ id: 5, action: 'analyze', text: result.text });
  assert.equal(overLimit.action, 'error');
  assert.match(overLimit.message, /5 MiB/);
});

test('serves selected pages while retaining the full analysis for repair', () => {
  const box = [3, 4, 3, 4];
  const features = Array.from({ length: 205 }, (_, index) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [3, 4] },
    properties: { index },
    bbox: index === 204 ? [0, 0, 0, 0] : box,
  }));
  const original = { type: 'FeatureCollection', features };
  const analysis = send({ id: 6, action: 'analyze', text: JSON.stringify(original) });
  assert.equal(analysis.rowCount, 205);
  assert.equal(analysis.pageSize, 100);
  assert.equal(analysis.rows.length, 100);
  assert.equal(analysis.rows.at(-1).path, '$.features[99]');
  assert.equal(analysis.differences, 1);
  assert.equal(analysis.preview.index, 204);
  assert.equal(analysis.preview.row.path, '$.features[204]');

  const requestPage = { action: 'page', analysisId: 6, requestId: 60, page: 2 };
  const finalPage = send(requestPage);
  assert.equal(finalPage.analysisId, 6);
  assert.equal(finalPage.requestId, 60);
  assert.equal(finalPage.page, 2);
  assert.deepEqual(finalPage.rows.map((row) => row.path), [200, 201, 202, 203, 204].map((index) => `$.features[${index}]`));
  assert.deepEqual(finalPage.rows.at(-1), analysis.preview.row);
  for (const invalidPage of [-1, 0.5, 3]) self.onmessage({ data: { ...requestPage, page: invalidPage } });
  assert.deepEqual(messages, []);

  const repair = send({ id: 7, action: 'repair', analysisId: 6, addRoot: false });
  assert.equal(repair.changed, 1);
  assert.deepEqual(JSON.parse(repair.text), {
    ...original,
    features: [...features.slice(0, -1), { ...features.at(-1), bbox: box }],
  });
  assert.equal(send({ ...requestPage, requestId: 61, page: 0 }).rows.at(-1).path, '$.features[99]');

  assert.equal(send({ id: 8, action: 'analyze', text: '{' }).action, 'error');
  self.onmessage({ data: requestPage });
  assert.deepEqual(messages, []);
  assert.equal(send({ id: 9, action: 'repair', analysisId: 6, addRoot: false }).action, 'error');
});

test('reports a non-finite property instead of exporting it as null', () => {
  const text = '{"type":"Feature","bbox":[0,0,0,0],"geometry":{"type":"Point","coordinates":[3,4]},"properties":{"statement entries":[{"net.total":-1e400}]}}';
  assert.deepEqual(send({ id: 10, action: 'analyze', text }), {
    id: 10,
    action: 'error',
    path: '$.properties["statement entries"][0]["net.total"]',
    message: 'JSON numbers must be finite.',
  });
});

test('rejects a named root Web Mercator CRS before treating coordinates as longitude', () => {
  const named = (name) => ({ type: 'name', properties: { name } });
  const input = { type: 'MultiPoint', coordinates: [[-170, 5], [170, 7]], bbox: [-170, 5, 170, 7] };
  let id = 100;
  for (const name of [
    'EPSG:3857',
    'urn:ogc:def:crs:EPSG::3857',
    'urn:ogc:def:crs:EPSG:9.9.1:3857',
    'http://www.opengis.net/def/crs/EPSG/0/3857',
    'https://www.opengis.net/def/crs/EPSG/0/3857',
  ]) {
    const result = send({ id: id++, action: 'analyze', text: JSON.stringify({ ...input, crs: named(name) }) });
    assert.equal(result.action, 'error');
    assert.equal(result.path, '$.crs.properties.name');
    assert.match(result.message, /EPSG:3857.*WGS84 longitude and latitude/);
  }

  for (const original of [
    input,
    { ...input, crs: named('urn:ogc:def:crs:OGC:1.3:CRS84') },
    { ...input, crs: named('EPSG:4326') },
    { ...input, crs: named('vendor:local-3857') },
    { ...input, crs: { source: 'EPSG:3857' } },
    { ...input, properties: { crs: named('EPSG:3857') } },
  ]) {
    const audit = send({ id: id++, action: 'analyze', text: JSON.stringify(original) });
    assert.equal(audit.action, 'analyzed');
    assert.deepEqual(audit.rootBox, [170, 5, -170, 7]);
    const repaired = send({ id: id++, action: 'repair', analysisId: audit.id });
    assert.deepEqual(JSON.parse(repaired.text), { ...original, bbox: [170, 5, -170, 7] });
    assert.equal(analyzeText(repaired.text).differences, 0);
  }
});

test('blocks export when a coordinate literal only rounds into range', () => {
  const text = '{"type":"LineString","coordinates":[[179,0],[180.00000000000001,90]],"bbox":null}';
  const invalid = send({ id: 900, action: 'analyze', text });
  assert.equal(invalid.action, 'error');
  assert.equal(invalid.path, '$.coordinates[1]');
  assert.match(invalid.message, /Longitude must be within/);
  const repair = send({ id: 901, action: 'repair', analysisId: 900 });
  assert.equal(repair.action, 'error');
  assert.equal(repair.text, undefined);
});

test('checks the original bbox longitude order when numeric endpoints round together', () => {
  let id = 140;
  const collection = '{"type":"GeometryCollection","geometries":[' +
    '{"type":"Point","coordinates":[1,2],"bbox":[1.00000000000000001,2,1,2]},' +
    '{"type":"Point","coordinates":[3,4],"bbox":null}],"metadata":{"value":1.2300}}';
  const audit = send({ id: id++, action: 'analyze', text: collection });
  assert.equal(audit.differences, 2);
  assert.equal(audit.rows[0].reason, 'rounded-antimeridian');
  const repaired = send({ id: id++, action: 'repair', analysisId: audit.id });
  assert.deepEqual(JSON.parse(repaired.text).geometries.map(item => item.bbox), [[1, 2, 1, 2], [3, 4, 3, 4]]);
  assert.match(repaired.text, /"value": 1\.2300/);
  assert.equal(analyzeText(repaired.text).differences, 0);

  const escapedKey = String.raw`{"type":"Point","coordinates":[1,2],"\u0062b\u006F\u0078" : [ 1.00000000000000001, 2, 1, 2 ]}`;
  const escapedAudit = send({ id: id++, action: 'analyze', text: escapedKey });
  assert.equal(escapedAudit.rows[0].reason, 'rounded-antimeridian');

  for (const [west, east, longitude, expected] of [
    ['123.4567890123456', '123.45678901234559', '123.4567890123456', 'different'],
    ['123.45678901234567', '123.45678901234566', '123.45678901234567', 'different'],
    ['1e-325', '0', '0', 'different'],
    ['9.1e-323', '9e-323', '9e-323', 'different'],
    ['-1e-325', '-2e-325', '0', 'different'],
    ['0', '1e-325', '0', 'match'],
    ['1.00000000000000000', '1e0', '1', 'match'],
    ['-0e-10000000000000000', '0', '0', 'match'],
    ['1.00e-99999999999999999', '1e-99999999999999999', '0', 'match'],
    ['1e-99999999999999999', '1e-99999999999999998', '0', 'uncheckable'],
  ]) {
    const text = `{"type":"Point","coordinates":[${longitude},2,7],"bbox":[${west},2,7,${east},2,7]}`;
    const result = send({ id: id++, action: 'analyze', text });
    assert.equal(result.rows[0].status, expected, text);
    if (expected === 'different') assert.equal(result.rows[0].reason, 'rounded-antimeridian');
    if (expected === 'uncheckable') {
      assert.equal(result.rows[0].reason, 'longitude-precision');
      const blocked = send({ id: id++, action: 'repair', analysisId: result.id });
      assert.equal(blocked.action, 'error');
      assert.match(blocked.message, /could not be verified/);
    }
  }
});

test('extends the output container budget for newly written arrays while keeping the input limit', () => {
  const coordinates = [3, 4];
  const original = {
    type: 'GeometryCollection',
    geometries: [null, 'invalid', {}, [0, 0, 0, 0]].map((bbox) => ({ type: 'Point', coordinates, bbox })),
    padding: [],
  };
  // The root, geometries and padding, four points and coordinate arrays,
  // and two container-valued boxes account for thirteen containers.
  original.padding = Array.from({ length: 500_000 - 13 }, () => []);
  const input = JSON.stringify(original);
  const analysis = send({ id: 11, action: 'analyze', text: input });
  assert.equal(analysis.action, 'analyzed');
  assert.equal(analysis.differences, 4);
  assert.equal(analysis.rootMissing, true);

  const repair = send({ id: 12, action: 'repair', analysisId: 11, addRoot: true });
  assert.equal(repair.action, 'repaired');
  assert.equal(repair.changed, 5);
  assert.equal(repair.overImportSize, false);
  assert.equal(repair.overImportContainerCount, true);
  const repaired = JSON.parse(repair.text);
  const bbox = [3, 4, 3, 4];
  assert.deepEqual(repaired.bbox, bbox);
  assert.deepEqual(repaired.geometries, original.geometries.map((geometry) => ({ ...geometry, bbox })));
  assert.equal(JSON.stringify(repaired.padding), JSON.stringify(original.padding));

  original.padding.push([]);
  const overLimit = send({ id: 13, action: 'analyze', text: JSON.stringify(original) });
  assert.equal(overLimit.action, 'error');
  assert.match(overLimit.message, /too many nested containers/);
  const reimport = send({ id: 14, action: 'analyze', text: repair.text });
  assert.equal(reimport.action, 'error');
  assert.match(reimport.message, /too many nested containers/);
});

test('repairs polar slices and explicitly encoded caps through the worker', () => {
  const original = {
    type: 'GeometryCollection',
    geometries: [
      { type: 'Polygon', coordinates: [[[10, 80], [20, 80], [15, 90], [10, 80]]], bbox: [12, 80, 20, 90] },
      { type: 'Polygon', coordinates: [[[10, -80], [15, -90], [20, -80], [10, -80]]], bbox: [10, -90, 20, -80] },
      { type: 'Polygon', coordinates: [[[-180, 80], [180, 80], [180, 90], [-180, 90], [-180, 80]]], bbox: null },
    ],
  };
  const analysis = send({ id: 15, action: 'analyze', text: JSON.stringify(original) });
  assert.equal(analysis.action, 'analyzed');
  assert.equal(analysis.differences, 2);
  assert.equal(analysis.uncheckable, 0);
  assert.equal(analysis.rows[0].reason, 'outside');
  assert.equal(analysis.rows[1].status, 'match');

  const repair = send({ id: 16, action: 'repair', analysisId: 15 });
  assert.equal(repair.action, 'repaired');
  assert.equal(repair.changed, 2);
  const expected = [[10, 80, 20, 90], [10, -90, 20, -80], [-180, 80, 180, 90]];
  assert.deepEqual(JSON.parse(repair.text), {
    ...original,
    geometries: original.geometries.map((geometry, index) => ({ ...geometry, bbox: expected[index] })),
  });
  assert.equal(send({ id: 17, action: 'analyze', text: repair.text }).differences, 0);
});

test('blocks partial repair when a declared polar cap cannot be verified', () => {
  const original = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        bbox: [-180, 78, 180, 90],
        geometry: { type: 'Polygon', coordinates: [[[-135, 80], [-45, 79], [45, 78], [135, 80], [-135, 80]]] },
        properties: null,
      },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [3, 4], bbox: null }, properties: null },
    ],
  };
  const analysis = send({ id: 18, action: 'analyze', text: JSON.stringify(original) });
  assert.equal(analysis.differences, 1);
  assert.equal(analysis.uncheckable, 1);
  assert.equal(analysis.rows[0].reason, 'polar');
  const repair = send({ id: 19, action: 'repair', analysisId: 18, addRoot: true });
  assert.equal(repair.action, 'error');
  assert.match(repair.message, /could not be verified/);
});

test('paginates mixed feature boxes and repairs them without adding a root box', () => {
  const original = {
    type: 'FeatureCollection',
    features: Array.from({ length: 102 }, (_, index) => ({
      type: 'Feature',
      properties: null,
      bbox: [0, 0, 0, 0],
      geometry: { type: 'Point', coordinates: index % 2 ? [3, 4, 50] : [1, 2] },
    })),
  };
  const audit = send({ id: 20, action: 'analyze', text: JSON.stringify(original) });
  assert.equal(audit.action, 'analyzed');
  assert.equal(audit.dimensions, null);
  assert.equal(audit.positions, 102);
  assert.equal(audit.rootMissing, true);
  assert.equal(audit.rootBox, null);
  assert.equal(audit.rowCount, 102);
  assert.equal(audit.rows.length, 100);
  const page = send({ action: 'page', analysisId: 20, requestId: 1, page: 1 });
  assert.deepEqual(page.rows.map((row) => row.computed), [[1, 2, 1, 2], [3, 4, 50, 3, 4, 50]]);

  const addRoot = send({ id: 21, action: 'repair', analysisId: 20, addRoot: true });
  assert.equal(addRoot.action, 'error');
  assert.match(addRoot.message, /both 2D and 3D features/);
  const repaired = send({ id: 22, action: 'repair', analysisId: 20 });
  assert.equal(repaired.action, 'repaired');
  assert.equal(repaired.changed, 102);
  assert.equal(Object.hasOwn(JSON.parse(repaired.text), 'bbox'), false);
  assert.equal(analyzeText(repaired.text).differences, 0);
});

test('checks and repairs mixed child geometries of a root collection with no bbox', () => {
  const point = { type: 'Point', coordinates: [1, 2], bbox: [0, 0, 2, 3] };
  const line = { type: 'LineString', coordinates: [[3, 4, 50], [5, 6, 70]], bbox: [3, 4, 40, 5, 6, 80] };
  const childBoxes = new Map([[point, [1, 2, 1, 2]], [line, [3, 4, 50, 5, 6, 70]]]);
  let id = 30;
  for (const geometries of [[point, line], [line, point]]) {
    const original = { type: 'GeometryCollection', geometries };
    const audit = send({ id: id++, action: 'analyze', text: JSON.stringify(original) });
    assert.equal(audit.action, 'analyzed');
    assert.equal(audit.positions, 3);
    assert.equal(audit.dimensions, null);
    assert.equal(audit.rootMissing, true);
    assert.equal(audit.rootBox, null);
    assert.equal(audit.differences, 2);
    assert.deepEqual(audit.rows.map(row => row.path), ['$.geometries[0]', '$.geometries[1]']);
    assert.deepEqual(audit.rows.map(row => row.computed), geometries.map(child => childBoxes.get(child)));

    const addRoot = send({ id: id++, action: 'repair', analysisId: audit.id, addRoot: true });
    assert.equal(addRoot.action, 'error');
    assert.match(addRoot.message, /both 2D and 3D geometries/);
    const repaired = send({ id: id++, action: 'repair', analysisId: audit.id });
    assert.equal(repaired.action, 'repaired');
    assert.equal(repaired.changed, 2);
    assert.deepEqual(JSON.parse(repaired.text), {
      type: 'GeometryCollection', geometries: geometries.map(child => ({ ...child, bbox: childBoxes.get(child) })),
    });
    assert.equal(send({ id: id++, action: 'analyze', text: repaired.text }).differences, 0);

    for (const bbox of [null, [0, 0, 0, 5, 6, 80]]) {
      const declaredRoot = send({ id: id++, action: 'analyze', text: JSON.stringify({ ...original, bbox }) });
      assert.equal(declaredRoot.action, 'error');
      assert.match(declaredRoot.message, /Mixed 2D and 3D/);
    }
  }
});

test('bounds malformed declarations in previews and pages without changing repair', () => {
  const box = [3, 4, 3, 4];
  const elevatedBox = [3, 4, 5, 3, 4, 5];
  const foreignBox = { nested: [['区域'], [false, null]] };
  const malformedArray = [0, 0, 1, 1, foreignBox, '5', true, [8], 9, 10];
  const feature = (coordinates, bbox, properties = null) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates }, properties, bbox,
  });
  const original = {
    type: 'FeatureCollection',
    features: [
      ...Array.from({ length: 99 }, () => feature([3, 4], box)),
      feature([3, 4, 5], elevatedBox),
      feature([3, 4], foreignBox, { bbox: foreignBox }),
      feature([3, 4], malformedArray),
    ],
  };
  const report = send({ id: 23, action: 'analyze', text: JSON.stringify(original) });
  assert.equal(report.differences, 2);
  assert.equal(report.rows.length, 100);
  assert.deepEqual(report.rows[0].declared, box);
  assert.deepEqual(report.rows.at(-1).declared, elevatedBox);
  assert.equal(report.preview.index, 100);
  assert.equal(report.preview.row.declared, null);
  assert.equal(report.preview.row.reason, 'malformed');

  const page = send({ action: 'page', analysisId: 23, requestId: 2, page: 1 });
  assert.deepEqual(page.rows[0], report.preview.row);
  assert.deepEqual(page.rows[1].declared, [0, 0, 1, 1, null, null, null, null, 9]);
  assert.equal(page.rows[1].reason, 'malformed');

  const repaired = send({ id: 24, action: 'repair', analysisId: 23 });
  assert.equal(repaired.changed, 2);
  assert.deepEqual(JSON.parse(repaired.text), {
    ...original,
    features: [...original.features.slice(0, 100), feature([3, 4], box, { bbox: foreignBox }), feature([3, 4], box)],
  });
  assert.equal(send({ id: 25, action: 'analyze', text: repaired.text }).differences, 0);
});


test('blocks text-only repair export when preserved polygon endpoints differ', () => {
  const text = '{"type":"FeatureCollection","features":[{"type":"Feature","properties":null,"geometry":'
    + '{"type":"MultiPolygon","coordinates":[[[[0,0],[10,0],[10,10],[0,10],[0,0]],'
    + '[[2,2],[2,3],[3,3],[2,2.00000000000000001]]]]}}]}';
  const audit = send({ id: 25, action: 'analyze', text });
  assert.equal(audit.action, 'analyzed');
  const repaired = send({ id: 26, action: 'repair', analysisId: 25, addRoot: true });
  assert.deepEqual(repaired, {
    id: 26,
    action: 'error',
    path: '$.features[0].geometry.coordinates[0][1]',
    message: 'A polygon ring must end at its exact first position in the GeoJSON text before exporting.',
  });
});


test('text-only repair export preserves equivalent decimal endpoint spellings', () => {
  const coordinatePairs = [
    ['1.00000000000000001,-0', '100000000000000001e-17,0.0'],
    ['1e-9007199254740992,0', '10e-9007199254740993,0'],
    ['1e-9007199254740991,0', '10e-9007199254740992,0'],
  ];
  let id = 27;
  for (const [start, end] of coordinatePairs) {
    const text = `{"type":"Polygon","coordinates":[[[${start}],[3,0],[3,3],[${end}]]]}`;
    const audit = send({ id: id++, action: 'analyze', text });
    assert.equal(audit.action, 'analyzed');
    const repaired = send({ id: id++, action: 'repair', analysisId: audit.id, addRoot: true });
    assert.equal(repaired.action, 'repaired');
    for (const token of [...start.split(','), ...end.split(',')]) {
      assert.ok(repaired.text.includes(token));
    }
    assert.equal(analyzeText(repaired.text).rows[0].status, 'match');
  }
});
