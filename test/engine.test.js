import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeText, repairAnalysis, MAX_INPUT_BYTES } from '../src/engine.js';

const check = (object) => analyzeText(JSON.stringify(object));

test('finds a mismatch and changes only bbox data', () => {
  const input = {
    type: 'Feature',
    bbox: [0, 0, 1, 1],
    properties: { label: '<img src=x onerror=alert(1)>', nested: { bbox: [99] } },
    geometry: { type: 'Point', coordinates: [2, 3] },
  };
  const result = check(input);
  assert.equal(result.differences, 1);
  assert.deepEqual(result.rows[0].computed, [2, 3, 2, 3]);
  assert.equal(result.rows[0].reason, 'outside');
  const fixed = repairAnalysis(result);
  assert.deepEqual(fixed.document.bbox, [2, 3, 2, 3]);
  assert.deepEqual(fixed.document.properties, input.properties);
  assert.deepEqual(input.bbox, [0, 0, 1, 1]);
  assert.equal(check(fixed.document).differences, 0);
});

test('inspects root, feature and geometry boxes separately', () => {
  const document = {
    type: 'FeatureCollection',
    bbox: [0, 0, 1, 1],
    features: [{
      type: 'Feature',
      bbox: [2, 2, 3, 3],
      properties: {},
      geometry: {
        type: 'Polygon',
        bbox: [0, 0, 1, 1],
        coordinates: [[[2, 2], [3, 2], [3, 3], [2, 3], [2, 2]]],
      },
    }],
  };
  const result = check(document);
  assert.equal(result.rows.length, 3);
  assert.equal(result.differences, 2);
  assert.deepEqual(result.rows.map((row) => row.path), ['$.features[0].geometry', '$.features[0]', '$']);
  assert.deepEqual(result.rows.map((row) => row.reason), ['outside', null, 'outside']);
  const fixed = repairAnalysis(result);
  assert.equal(fixed.changed, 2);
  assert.deepEqual(fixed.document.features[0].bbox, [2, 2, 3, 3]);
  assert.equal(check(fixed.document).differences, 0);
});

test('can add a missing root bbox without adding child boxes', () => {
  const result = check({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-2, 4] } },
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [5, 7] } },
  ] });
  assert.equal(result.rootMissing, true);
  assert.deepEqual(result.rootBox, [-2, 4, 5, 7]);
  const fixed = repairAnalysis(result, { addRoot: true }).document;
  assert.deepEqual(fixed.bbox, [-2, 4, 5, 7]);
  assert.equal(Object.hasOwn(fixed.features[0], 'bbox'), false);
});

test('verifies declared boxes without sorting an undeclared root extent', (t) => {
  const audit = check({ type: 'GeometryCollection', geometries: [
    { type: 'MultiPoint', coordinates: [[-12, 6], [30, 1], [6, 9]] },
    { type: 'Point', coordinates: [3, 4], bbox: null },
  ] });
  let rootSorts = 0;
  const sort = Array.prototype.sort;
  t.after(() => { Array.prototype.sort = sort; });
  Array.prototype.sort = function (compare) {
    if (Array.isArray(this) && this.length === 4 && this.every(interval =>
      Array.isArray(interval) && interval.length === 2 && interval.every(Number.isFinite))) rootSorts++;
    return sort.call(this, compare);
  };

  const repaired = repairAnalysis(audit, { includeDocument: false });
  assert.equal(rootSorts, 0);
  const reopened = analyzeText(repaired.text);
  assert.equal(rootSorts, 1);
  assert.deepEqual(reopened.rootBox, audit.rootBox);
  assert.equal(reopened.differences, 0);
  assert.equal(reopened.rootMissing, true);

  const withRoot = repairAnalysis(audit, { addRoot: true, includeDocument: false });
  assert.equal(rootSorts, 2);
  assert.deepEqual(JSON.parse(withRoot.text).bbox, audit.rootBox);
  const wrong = [0, 0, 0, 0];
  const wrongChild = { ...audit, rows: [{ ...audit.rows[0], computed: wrong }] };
  assert.throws(() => repairAnalysis(wrongChild), /second bbox check/);
  assert.throws(() => repairAnalysis({ ...audit, rootBox: wrong }, { addRoot: true }), /second bbox check/);
});

test('text-only repair updates shared paths without mutating the source audit', () => {
  const input = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: JSON.parse('{"标签":[false,null,{"bbox":[1]}],"__proto__":{"vendor":"源"}}'),
        geometry: { type: 'GeometryCollection', bbox: false, geometries: [
          { type: 'Point', coordinates: [3, 4], bbox: null },
          { type: 'Point', coordinates: [5, 6], bbox: 'stale' },
        ] },
        bbox: null,
      },
      { type: 'Feature', properties: { bbox: [1] }, geometry: null },
    ],
  };
  const analysis = check(input);
  const output = repairAnalysis(analysis, { addRoot: true, includeDocument: false });
  const full = repairAnalysis(analysis, { addRoot: true });
  assert.deepEqual(output, {
    text: full.text, changed: 5, overImportSize: false, overImportContainerCount: false,
  });
  assert.deepEqual(analysis.document, input);
  assert.notEqual(full.document.features[0].properties, analysis.document.features[0].properties);
  assert.notEqual(full.document.features[0].geometry.geometries[0].coordinates,
    analysis.document.features[0].geometry.geometries[0].coordinates);
  assert.equal(analyzeText(output.text).differences, 0);
});

test('calculates a 3D bbox with elevation in axis order', () => {
  const result = check({ type: 'MultiPoint', bbox: [0, 0, 0, 1, 1, 1], coordinates: [[2, 3, 9], [4, 8, -5]] });
  assert.deepEqual(result.rootBox, [2, 3, -5, 4, 8, 9]);
  assert.equal(result.rows[0].reason, 'outside');
  assert.deepEqual(repairAnalysis(result).document.bbox, [2, 3, -5, 4, 8, 9]);
});

const pointFeature = (coordinates, bbox) => ({
  type: 'Feature',
  properties: null,
  geometry: { type: 'Point', coordinates },
  ...(bbox === undefined ? {} : { bbox }),
});

test('checks and repairs child boxes in either order when a mixed collection has no root bbox', () => {
  const flat = pointFeature([1, 2], [0, 0, 0, 0]);
  const elevated = pointFeature([3, 4, 50], [3, 4, 50, 3, 4, 50]);
  elevated.geometry.bbox = [3, 4, 51, 3, 4, 51];
  const plainBox = [1, 2, 1, 2];
  const elevatedBox = [3, 4, 50, 3, 4, 50];

  for (const features of [[flat, elevated], [elevated, flat]]) {
    const result = check({ type: 'FeatureCollection', features });
    assert.equal(result.positions, 2);
    assert.equal(result.dimensions, null);
    assert.equal(result.rootMissing, true);
    assert.equal(result.rootBox, null);
    assert.equal(result.canRepair, true);
    assert.deepEqual(result.rows.map((row) => row.computed),
      features[0] === flat ? [plainBox, elevatedBox, elevatedBox] : [elevatedBox, elevatedBox, plainBox]);
    assert.throws(() => repairAnalysis(result, { addRoot: true }), /both 2D and 3D features/);

    const repaired = repairAnalysis(result);
    assert.equal(repaired.changed, 2);
    assert.deepEqual(repaired.document, {
      type: 'FeatureCollection',
      features: features.map((feature) => feature === flat
        ? { ...feature, bbox: plainBox }
        : { ...feature, geometry: { ...feature.geometry, bbox: elevatedBox } }),
    });
    assert.equal(analyzeText(repaired.text).differences, 0);
  }
});

test('ignores empty features when choosing the dimension of a root bbox', () => {
  const unlocated = { type: 'Feature', properties: null, geometry: null };
  for (const coordinates of [[1, 2], [3, 4, 50]]) {
    const result = check({
      type: 'FeatureCollection',
      features: [unlocated, pointFeature(coordinates), pointFeature([])],
    });
    assert.equal(result.positions, 1);
    assert.equal(result.dimensions, coordinates.length);
    assert.deepEqual(repairAnalysis(result, { addRoot: true }).document.bbox, [...coordinates, ...coordinates]);
  }
});

test('keeps mixed dimensions unsupported beneath a declared root bbox or within one feature', () => {
  const features = [pointFeature([1, 2]), pointFeature([3, 4, 50])];
  const mixed = check({ type: 'FeatureCollection', features });
  assert.equal(mixed.rows.length, 0);
  assert.equal(mixed.canRepair, false);
  for (const bbox of [null, [1, 2, 3, 4], [1, 2, 0, 3, 4, 50]]) {
    assert.throws(() => check({ type: 'FeatureCollection', bbox, features }), /Mixed 2D and 3D/);
  }
  for (const geometry of [
    { type: 'MultiPoint', coordinates: [[1, 2], [3, 4, 50]] },
    { type: 'GeometryCollection', geometries: features.map((feature) => feature.geometry) },
  ]) {
    assert.throws(() => check({
      type: 'FeatureCollection',
      features: [{ ...features[0], geometry }],
    }), /Mixed 2D and 3D/);
  }
  const uncheckable = check({
    type: 'FeatureCollection',
    features: [...features, { type: 'Feature', properties: null, geometry: null, bbox: [1, 2, 1, 2] }],
  });
  assert.equal(uncheckable.uncheckable, 1);
  assert.throws(() => repairAnalysis(uncheckable), /could not be verified/);
});

test('uses a short crossing bbox for already-cut antimeridian geometry', () => {
  const result = check({
    type: 'MultiLineString',
    bbox: [177, -20, -178, -16],
    coordinates: [
      [[180, -18], [177, -20], [179, -19]],
      [],
      [[-180, -18], [-178, -16], [-179, -17]],
      [[178, -19], [178, -19]],
    ],
  });
  assert.deepEqual(result.rootBox, [177, -20, -178, -16]);
  assert.equal(result.differences, 0);
});

test('preserves coordinate precision at planar and wrapped longitude endpoints', () => {
  const point = check({ type: 'Point', coordinates: [1e-14, 3] });
  assert.deepEqual(point.rootBox, [1e-14, 3, 1e-14, 3]);
  assert.deepEqual(repairAnalysis(point, { addRoot: true }).document.bbox, [1e-14, 3, 1e-14, 3]);
  const wrapped = check({ type: 'MultiPoint', coordinates: [[179.99999999999997, -1], [-179.125, 1]] });
  assert.deepEqual(wrapped.rootBox, [179.99999999999997, -1, -179.125, 1]);
});

test('does not turn an uncut long line into a short crossing bbox', () => {
  const result = check({ type: 'LineString', bbox: [100, 0, -100, 0], coordinates: [[-100, 0], [100, 0]] });
  assert.deepEqual(result.rootBox, [-100, 0, 100, 0]);
  assert.equal(result.differences, 1);
  assert.equal(result.rows[0].reason, 'uncertain');
});

test('allows a larger box but describes it as a difference', () => {
  const result = check({ type: 'Point', bbox: [-10, -10, 10, 10], coordinates: [0, 0] });
  assert.equal(result.rows[0].status, 'different');
  assert.equal(result.rows[0].reason, 'broader');
  assert.deepEqual(result.rootBox, [0, 0, 0, 0]);
});

test('classifies malformed bbox values and keeps a calculated value available', () => {
  for (const bbox of [[0, 0, 1], [0, 'south', 1, 1], null, [0, 95, 1, 96], [0, 5, 1, 4]]) {
    const result = check({ type: 'Point', bbox, coordinates: [0, 0] });
    assert.equal(result.rows[0].reason, 'malformed');
    assert.deepEqual(result.rows[0].computed, [0, 0, 0, 0]);
    assert.deepEqual(repairAnalysis(result).document.bbox, [0, 0, 0, 0]);
  }
});

test('classifies a wider 3D bbox separately from an elevation that excludes data', () => {
  const broad = check({ type: 'Point', bbox: [-1, -1, -10, 1, 1, 10], coordinates: [0, 0, 5] });
  const tooLow = check({ type: 'Point', bbox: [-1, -1, 0, 1, 1, 4], coordinates: [0, 0, 5] });
  assert.deepEqual(broad.rows[0].computed, [0, 0, 5, 0, 0, 5]);
  assert.equal(broad.rows[0].reason, 'broader');
  assert.equal(tooLow.rows[0].reason, 'outside');
});

test('uses neutral classification when antimeridian coverage is ambiguous', () => {
  const result = check({
    type: 'MultiLineString',
    bbox: [176, -21, -177, -15],
    coordinates: [[[177, -20], [180, -18]], [[-180, -18], [-178, -16]]],
  });
  assert.deepEqual(result.rows[0].computed, [177, -20, -178, -16]);
  assert.equal(result.rows[0].reason, 'uncertain');
});

test('reports certain latitude and elevation exclusions for wrapped or seam bounds', () => {
  const cases = [
    { coordinates: [-179, 55], bbox: [177, 56, -178, 57] },
    { coordinates: [-179, 58], bbox: [177, 56, -178, 57] },
    { coordinates: [-179, 56, 8], bbox: [177, 55, 0, -178, 57, 7] },
    { coordinates: [-180, 56, -1], bbox: [180, 55, 0, 180, 57, 7] },
    { coordinates: [180, 2, 3], bbox: [-180, 2, 4, -180, 2, 4] },
  ];
  for (const input of cases) {
    const result = check({ type: 'Point', ...input });
    assert.equal(result.rows[0].reason, 'outside');
    assert.equal(analyzeText(repairAnalysis(result).text).differences, 0);
  }
});

test('matches exact antimeridian aliases for points and cut line segments', () => {
  const inputs = [
    { type: 'Point', coordinates: [180, 2], bbox: [-180, 2, -180, 2] },
    { type: 'Point', coordinates: [-180, 2, 3], bbox: [180, 2, 3, 180, 2, 3] },
    { type: 'Point', coordinates: [-180, 2], bbox: [180, 2, -180, 2] },
    { type: 'LineString', coordinates: [[-180, 2], [-179, 3]], bbox: [180, 2, -179 + 1e-10, 3] },
    { type: 'LineString', coordinates: [[179, 2], [180, 3]], bbox: [179, 2, -180, 3] },
  ];
  for (const input of inputs) {
    const result = check(input);
    assert.equal(result.rows[0].status, 'match');
    assert.equal(result.differences, 0);
    assert.equal(result.canRepair, false);
  }
});

test('requires exact antimeridian aliases to have the same longitude span and other axes', () => {
  const inputs = [
    { type: 'Point', coordinates: [180, 2], bbox: [-180, 2, 180, 2] },
    { type: 'Point', coordinates: [180, 2], bbox: [-180, 2, 180 - 1e-10, 2] },
    { type: 'LineString', coordinates: [[-180, 2], [180, 2]], bbox: [180, 2, -180, 2] },
    { type: 'Point', coordinates: [180, 2], bbox: [-180 + 1e-10, 2, -180 + 1e-10, 2] },
  ];
  for (const input of inputs) {
    const result = check(input);
    assert.equal(result.rows[0].reason, 'uncertain');
    assert.equal(result.differences, 1);
    assert.equal(analyzeText(repairAnalysis(result).text).differences, 0);
  }
});

test('accepts tiny rounding differences within the same longitude range type', () => {
  const inputs = [
    { type: 'Point', bbox: [1 - 1e-10, 2, 1, 2], coordinates: [1, 2] },
    { type: 'Point', bbox: [1 - 1e-10, 2, 3, 1, 2, 3], coordinates: [1, 2, 3] },
    { type: 'MultiPoint', bbox: [177 - 1e-10, -20, -178, -16], coordinates: [[177, -20], [-178, -16]] },
    { type: 'MultiPoint', bbox: [177 - 1e-10, -20, 3, -178, -16, 4], coordinates: [[177, -20, 3], [-178, -16, 4]] },
  ];
  for (const input of inputs) {
    const result = check(input);
    assert.equal(result.rows[0].status, 'match');
    assert.equal(result.differences, 0);
  }
});

test('distinguishes nearly global wrapped boxes from zero-width boxes within endpoint tolerance', () => {
  const inputs = [
    { type: 'Point', bbox: [1 + 1e-10, 2, 1, 2], coordinates: [1, 2] },
    { type: 'Point', bbox: [1 + 1e-10, 2, 3, 1, 2, 3], coordinates: [1, 2, 3] },
  ];
  for (const input of inputs) {
    const result = check(input);
    assert.equal(result.differences, 1);
    assert.equal(result.rows[0].reason, 'uncertain');
    const computed = [...input.coordinates, ...input.coordinates];
    const repaired = repairAnalysis(result);
    assert.deepEqual(repaired.document.bbox, computed);
    assert.equal(analyzeText(repaired.text).differences, 0);
  }
});

test('enforces bbox axis ranges and order before applying numeric tolerance', () => {
  const inputs = [
    { type: 'Point', coordinates: [180, 0], bbox: [180.0000000005, 0, 180, 0] },
    { type: 'Point', coordinates: [0, 90], bbox: [-180, 90.0000000005, 180, 90] },
    { type: 'Point', coordinates: [0, 0], bbox: [0, 5e-10, 0, 0] },
    { type: 'Point', coordinates: [0, 0, 0], bbox: [0, 0, 5e-10, 0, 0, 0] },
  ];
  for (const input of inputs) {
    const result = check(input);
    assert.equal(result.rows[0].reason, 'malformed');
    assert.equal(analyzeText(repairAnalysis(result).text).differences, 0);
  }
});

test('null geometry with a declared bbox blocks all automatic repair', () => {
  const result = check({ type: 'Feature', bbox: [0, 0, 1, 1], properties: {}, geometry: null });
  assert.equal(result.uncheckable, 1);
  assert.equal(result.rows[0].reason, null);
  assert.equal(result.canRepair, false);
  assert.throws(() => repairAnalysis(result), /blocked/);
});

test('empty collection without bbox stays unmodified', () => {
  const result = check({ type: 'FeatureCollection', features: [] });
  assert.equal(result.rootBox, null);
  assert.equal(result.canRepair, false);
  assert.throws(() => repairAnalysis(result, { addRoot: true }), /no coordinates/);
});

test('rejects malformed structures, mixed dimensions and out-of-range coordinates', () => {
  assert.throws(() => analyzeText('{'), /JSON syntax error/);
  assert.throws(() => check({ type: 'FeatureCollection', features: [{ type: 'Point', coordinates: [0, 0] }] }), /Expected a Feature/);
  assert.throws(() => check({ type: 'Point', coordinates: [181, 0] }), /Longitude/);
  assert.throws(() => check({ type: 'MultiPoint', coordinates: [[0, 0], [1, 1, 3]] }), /Mixed 2D and 3D/);
  assert.throws(() => check({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] }), /must end/);
});

test('rejects raw coordinate values that round to a WGS84 endpoint from outside', () => {
  for (const coordinates of [
    '180.00000000000001,0', '-1.8000000000000001e2,0',
    '0,90.000000000000001', '0,-9.0000000000000001E+1',
    '180000000.00000001e-6,0', '0,-90000000.000000001e-6',
  ]) {
    assert.throws(() => analyzeText('{"type":"Point","coordinates":[' + coordinates + ']}'),
      { name: 'GeoJSONError', message: /Longitude must be within/, path: '$.coordinates' });
  }

  const point = '[0,90.000000000000001]';
  const ring = '[[0,0],[1,0],' + point + ',[0,0]]';
  const cases = [
    ['Point', point, ''],
    ['MultiPoint', '[[0,0],' + point + ']', '[1]'],
    ['LineString', '[[0,0],' + point + ']', '[1]'],
    ['MultiLineString', '[[[0,0],[1,1]],[[0,0],' + point + ']]', '[1][1]'],
    ['Polygon', '[' + ring + ']', '[0][2]'],
    ['MultiPolygon', '[[[[0,0],[1,0],[1,1],[0,0]]],[' + ring + ']]', '[1][0][2]'],
  ];
  for (const [type, coordinates, indexes] of cases) {
    const geometry = '{"type":"' + type + '","coordinates":' + coordinates + '}';
    const input = '{"type":"FeatureCollection","features":[{"type":"Feature","properties":null,'
      + '"geometry":{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,1]},'
      + geometry + ']}}]}';
    assert.throws(() => analyzeText(input), {
      name: 'GeoJSONError', message: /Longitude must be within/,
      path: '$.features[0].geometry.geometries[1].coordinates' + indexes,
    });
  }
});

test('retains exact endpoints, inward-rounding coordinates and other decimal fields', () => {
  for (const positions of [
    ['180.0', '9e1'], ['-1.8e+2', '-90.000000'],
    ['179.99999999999999', '89.999999999999999'],
    ['-179.99999999999999', '-89.999999999999999'],
    ['90.000000000000001', '90', '180.00000000000001'],
  ]) {
    const input = '{"type":"Point","coordinates":[' + positions.join(',')
      + '],"foreign":{"position":[180.00000000000001,90.000000000000001]}}';
    const repaired = repairAnalysis(analyzeText(input), { addRoot: true });
    const [, coordinates] = repaired.text.match(/"coordinates":\s*\[([^\]]+)\]/);
    assert.deepEqual(coordinates.split(',').map(token => token.trim()), positions);
    assert.match(repaired.text, /"position":\s*\[\s*180\.00000000000001,\s*90\.000000000000001\s*\]/);
    assert.equal(analyzeText(repaired.text).differences, 0);
  }
});

test('repairs JSON with a single leading BOM without changing the serialized output', () => {
  const body = '{"type":"Point","coordinates":[1,2],"note":"边界\uFEFF 🧭"}';
  const baseline = repairAnalysis(analyzeText(body), { addRoot: true });
  const repaired = repairAnalysis(analyzeText('\uFEFF' + body), { addRoot: true });

  assert.equal(repaired.text, baseline.text);
  assert.deepEqual(JSON.parse(repaired.text), { ...JSON.parse(body), bbox: [1, 2, 1, 2] });
  for (const prefix of [' \uFEFF', '\uFEFF\uFEFF', '\uFEFF\n\uFEFF']) {
    assert.throws(() => analyzeText(prefix + body), /JSON syntax error/);
  }
});

test('enforces the input byte limit including a leading BOM', () => {
  assert.throws(() => analyzeText(' '.repeat(MAX_INPUT_BYTES + 1)), /5 MiB/);

  const text = '\uFEFF{"type":"Point","coordinates":[1,2]}';
  const atLimit = text + ' '.repeat(MAX_INPUT_BYTES - Buffer.byteLength(text));
  assert.deepEqual(analyzeText(atLimit).rootBox, [1, 2, 1, 2]);
  assert.throws(() => analyzeText(atLimit + ' '), /5 MiB/);
});

test('rejects excessive nesting even in foreign properties', () => {
  let nested = {};
  for (let index = 0; index < 70; index++) nested = { next: nested };
  assert.throws(() => check({ type: 'Point', bbox: [0, 0, 1, 1], coordinates: [1, 1], metadata: nested }), /JSON nesting exceeds/);
});

test('reports the location of a duplicate JSON key after decoding escapes', () => {
  const root = [
    '{"type":"Point","coordinates":[1,2],"note":"first",',
    '  "note":"second"}',
  ].join('\r\n');
  const nested = [
    '{"type":"Point","coordinates":[1,2],"properties":[{"note":"first",',
    '    "n\\u006fte":"second"}]}',
  ].join('\n');
  const overwritten = [
    '{"type":"Point","coordinates":[1,2],"properties":{"__proto__":{"20":0,"10":{"old":true}},',
    '  "\\u005f_proto__":null}}',
  ].join('\n');
  const numeric = [
    '{"type":"Point","coordinates":[1,2],"properties":{"20":4,"10":1,',
    ' "1\\u0030":2}}',
  ].join('\n');
  const surrogate = [
    '{"type":"Point","coordinates":[1,2],"properties":{"\\ud800":"first",',
    ' "\\uD800":"second"}}',
  ].join('\n');
  for (const [text, key, column] of [
    [root, 'note', 3],
    [nested, 'note', 5],
    [overwritten, '__proto__', 3],
    [numeric, '10', 2],
    [surrogate, '\ud800', 2],
  ]) {
    assert.throws(() => analyzeText(text), {
      name: 'GeoJSONError',
      message: 'Duplicate JSON key ' + JSON.stringify(key) + ' at line 2, column ' + column + '.',
      path: '$',
    });
  }
});

test('keeps keys in separate objects and distinct Unicode names through export and reimport', () => {
  const text = '{"type":"Point","coordinates":[1,2],"bbox":null,' +
    '"properties":[{"note":"{\\"note\\": true}","é":"composed","e\\u0301":"decomposed"},' +
    '{"n\\u006fte":"second","\\ud800":"lone","\\ud801":"other","__proto__":{"20":0,"10":1}}]}';
  const analysis = analyzeText(text);
  const repaired = repairAnalysis(analysis);
  const verified = analyzeText(repaired.text);
  assert.deepEqual(verified.document.properties, [
    { note: '{"note": true}', é: 'composed', 'e\u0301': 'decomposed' },
    { note: 'second', '\ud800': 'lone', '\ud801': 'other', ['__proto__']: { 20: 0, 10: 1 } },
  ]);
  assert.equal(verified.differences, 0);
});

test('rejects non-finite parsed numbers with the path of the numeric value', () => {
  const inputs = [
    ['{"type":"Point","coordinates":[1e400,4]}', '$.coordinates[0]'],
    ['{"type":"Point","coordinates":[3,4],"bbox":[0,0,1e400,4]}', '$.bbox[2]'],
    ['{"type":"Point","coordinates":[3,4],"foreign":{"1.name":[{"net total":-1e400}]}}', '$.foreign["1.name"][0]["net total"]'],
  ];
  for (const [text, path] of inputs) {
    assert.throws(() => analyzeText(text), { name: 'GeoJSONError', message: 'JSON numbers must be finite.', path });
  }
});

test('preserves original spellings of finite foreign numbers in the export', () => {
  const text = '{"type":"Point","coordinates":[3,4],"bbox":null,"foreign":{"rounded":9007199254740993,"largest":1.7976931348623157e308,"tiny":1e-400}}';
  const repaired = repairAnalysis(analyzeText(text));
  assert.deepEqual(repaired.document.foreign, { rounded: 9007199254740992, largest: Number.MAX_VALUE, tiny: 0 });
  assert.deepEqual(repaired.document.bbox, [3, 4, 3, 4]);
  assert.match(repaired.text, /"rounded": 9007199254740993/);
  assert.match(repaired.text, /"tiny": 1e-400/);
});

test('preserves precise coordinates and reordered property keys when a numeric bbox is replaced', () => {
  const numbersInText = 'escaped "9007199254740993" and 1.000 or 2e-400';
  const text = '{"type":"Point","coordinates":[12.1234567890123456789,4],"bbox":1e-400,' +
    '"foreign":{"10":9007199254740993,"2":9007199254740995,"nested":[1.2300,-0,1e-400],' +
    '"label":' + JSON.stringify(numbersInText) + ',"bbox":[1.2300]}}';
  const repaired = repairAnalysis(analyzeText(text));
  assert.equal(repaired.changed, 1);
  assert.match(repaired.text, /"coordinates": \[\s+12\.1234567890123456789,/);
  assert.match(repaired.text, /"2": 9007199254740995,\s+"10": 9007199254740993,/);
  assert.match(repaired.text, /"nested": \[\s+1\.2300,\s+-0,\s+1e-400\s+\]/);
  assert.ok(repaired.text.includes(`"label": ${JSON.stringify(numbersInText)}`));
  assert.match(repaired.text, /"bbox": \[\s+1\.2300\s+\]/);
  assert.equal(analyzeText(repaired.text).differences, 0);
});

test('repairs a bbox at the deepest supported geometry without extending the depth limit', () => {
  let original = { type: 'MultiPoint', coordinates: [[3, 4], [5, 6]], bbox: null };
  for (let depth = 0; depth < 31; depth++) original = { type: 'GeometryCollection', geometries: [original] };
  const repaired = repairAnalysis(check(original), { addRoot: true });
  assert.equal(repaired.changed, 2);
  assert.deepEqual(repaired.document.bbox, [3, 4, 5, 6]);
  let deepest = repaired.document;
  for (let depth = 0; depth < 31; depth++) deepest = deepest.geometries[0];
  assert.deepEqual(deepest.bbox, [3, 4, 5, 6]);
  assert.deepEqual(deepest.coordinates, [[3, 4], [5, 6]]);
  assert.throws(() => check({ type: 'GeometryCollection', geometries: [original] }), /JSON nesting exceeds/);
});

test('keeps the exact two-space formatting threshold in UTF-8 including the final newline', () => {
  const input = {
    type: 'Point',
    coordinates: [3, 4],
    foreign: { '引号"': ['你😀', '\\t\n', String.fromCharCode(0xd800), null, {}, []], padding: '' },
  };
  const fixed = { ...input, bbox: [3, 4, 3, 4] };
  const indented = () => `${JSON.stringify(fixed, null, 2)}\n`;
  input.foreign.padding = ' '.repeat(MAX_INPUT_BYTES - Buffer.byteLength(indented()));
  const atLimit = repairAnalysis(check(input), { addRoot: true });
  assert.equal(Buffer.byteLength(atLimit.text), MAX_INPUT_BYTES);
  assert.equal(atLimit.text, indented());

  input.foreign.padding += ' ';
  assert.equal(Buffer.byteLength(indented()), MAX_INPUT_BYTES + 1);
  const aboveLimit = repairAnalysis(check(input), { addRoot: true });
  assert.equal(aboveLimit.text, `${JSON.stringify(fixed)}\n`);
});

test('merging a later sibling preserves the child longitude bounds already recorded', () => {
  const original = {
    type: 'GeometryCollection',
    bbox: [0, 0, 0, 0],
    geometries: [
      { type: 'MultiPoint', coordinates: [] },
      {
        type: 'GeometryCollection',
        bbox: [0, 0, 0, 0],
        geometries: [{ type: 'MultiPoint', bbox: [0, 0, 0, 0], coordinates: [[179, 2], [-179, 4]] }],
      },
      { type: 'Point', bbox: [0, 0, 0, 0], coordinates: [30, -2] },
    ],
  };
  const analysis = check(original);
  const wrappedChild = [179, 2, -179, 4];
  assert.deepEqual(analysis.rows.map((row) => row.computed), [
    wrappedChild, wrappedChild, [30, -2, 30, -2], [30, -2, -179, 4],
  ]);
  const repaired = repairAnalysis(analysis);
  const nested = repaired.document.geometries[1];
  assert.deepEqual(nested.bbox, wrappedChild);
  assert.deepEqual(nested.geometries[0].bbox, wrappedChild);
  assert.deepEqual(nested.geometries[0].coordinates, [[179, 2], [-179, 4]]);
  assert.deepEqual(repaired.document.bbox, [30, -2, -179, 4]);
});

test('matches finite longitude slices that touch either pole', () => {
  for (const [coordinates, bbox] of [
    [[[[10, 80], [20, 80], [15, 90], [10, 80]]], [10, 80, 20, 90]],
    [[[[10, -80], [15, -90], [20, -80], [10, -80]]], [10, -90, 20, -80]],
  ]) {
    const result = check({ type: 'Polygon', coordinates, bbox });
    assert.deepEqual(result.rootBox, bbox);
    assert.equal(result.rows[0].status, 'match');
    assert.equal(result.canRepair, false);
  }
});

test('preserves explicit full longitude polar coverage and split polar arcs', () => {
  const part = (west, east) => [[[west, 80], [east, 80], [east, 90], [west, 90], [west, 80]]];
  for (const [coordinates, bbox] of [
    [[part(-180, 0), part(0, 180)], [-180, 80, 180, 90]],
    [[part(179, 180), part(-180, -179)], [179, 80, -179, 90]],
  ]) {
    const result = check({ type: 'MultiPolygon', coordinates, bbox });
    assert.deepEqual(result.rootBox, bbox);
    assert.equal(result.rows[0].status, 'match');
  }
});

test('keeps a declared polar cap when ring coverage leaves the pole uncertain', () => {
  const ring = [[-135, 80], [-45, 79], [45, 78], [135, 80], [-135, 80]];
  const original = {
    type: 'Feature',
    bbox: [-180, 78, 180, 90],
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties: null,
  };
  const cap = check(original);
  assert.equal(cap.rows[0].reason, 'polar');
  assert.equal(cap.rows[0].status, 'uncheckable');
  assert.equal(cap.rows[0].computed, null);
  assert.equal(cap.canRepair, false);
  assert.throws(() => repairAnalysis(cap), /blocked/);

  const planar = check({ ...original, bbox: [-135, 78, 135, 80] });
  assert.deepEqual(planar.rootBox, [-135, 78, 135, 80]);
  assert.equal(planar.rows[0].status, 'match');

  const halfTurn = check({
    ...original,
    geometry: { type: 'Polygon', coordinates: [[[-90, 80], [90, 80], [90, 84], [-90, 84], [-90, 80]]] },
  });
  assert.equal(halfTurn.rows[0].reason, 'polar');
});
