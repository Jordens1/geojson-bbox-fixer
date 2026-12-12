import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeText, MAX_INPUT_BYTES, repairAnalysis } from '../src/engine.js';

const point = '{"type":"Point","coordinates":[4,6]}';
const shape = ['9007199254740992', '9007199254740993', '-9007199254740993',
  '9007199254740993e0', '9007199254740991', '"9007199254740993"'];
const feature = (id, rootBbox = true) => `{"id":${id},"type":"Feature","properties":{"copy":{"type":"Feature","id":9007199254740993,"bbox":[99],"signedZero":-0}},"geometry":${point}${rootBbox ? ',"bbox":[0,0,1,1]' : ''}}`;
const collection = (ids) => `{"type":"FeatureCollection","features":[${ids.map((id) => feature(id)).join(',')}]}`;

function sourceIds(text) {
  // The fixture puts Feature IDs before the type, and the foreign copy puts them after it.
  return Array.from(text.matchAll(/"id"\s*:\s*("[^"]*"|[\d.eE+-]+)\s*,\s*"type"\s*:\s*"Feature"/g), (match) => match[1]);
}

test('repairs bbox without collapsing distinct numeric Feature IDs in the export text', () => {
  const text = collection(shape);
  const analyzed = analyzeText(text);
  assert.equal(analyzed.differences, shape.length);
  assert.equal(analyzed.document.features[0].id, analyzed.document.features[1].id);
  const repaired = repairAnalysis(analyzed);
  assert.deepEqual(sourceIds(repaired.text), shape);
  assert.equal(repaired.changed, shape.length);
  assert.equal(analyzeText(repaired.text).differences, 0);
  assert.equal(typeof repaired.document.features[1].id, 'number');
  assert.equal(repaired.document.features[0].properties.copy.id, 9007199254740992);
  assert.equal(Object.is(repaired.document.features[0].properties.copy.signedZero, -0), false);
  assert.deepEqual(JSON.parse(repaired.text).features[0].properties.copy.bbox, [99]);
  assert.match(repaired.text, /"copy": \{\s+"type": "Feature",\s+"id": 9007199254740993,/);
  assert.ok(Object.is(JSON.parse(repaired.text).features[0].properties.copy.signedZero, -0));
});

test('can add a root bbox and preserve the exact numeric ID of a single Feature', () => {
  const text = feature('9007199254740993', false);
  const repaired = repairAnalysis(analyzeText(text), { addRoot: true });
  const repairedWithBOM = repairAnalysis(analyzeText('\uFEFF' + text), { addRoot: true });
  assert.deepEqual(sourceIds(repaired.text), ['9007199254740993']);
  assert.deepEqual(repaired.document.bbox, [4, 6, 4, 6]);
  assert.equal(repairedWithBOM.text, repaired.text);
});

test('preserves large IDs while repairing mixed collection child boxes independently', () => {
  const spatial = feature('9007199254740993').replace(point, '{"type":"Point","coordinates":[1,2,7]}');
  const mixed = `{"type":"FeatureCollection","features":[${feature('9007199254740992')},${spatial}]}`;
  const analyzed = analyzeText(mixed);
  assert.equal(analyzed.dimensions, null);
  assert.equal(analyzed.rootBox, null);
  assert.throws(() => repairAnalysis(analyzed, { addRoot: true }), /both 2D and 3D features/);

  const repaired = repairAnalysis(analyzed);
  assert.deepEqual(sourceIds(repaired.text), shape.slice(0, 2));
  assert.deepEqual(repaired.document.features.map((item) => item.bbox), [[4, 6, 4, 6], [1, 2, 7, 1, 2, 7]]);
  assert.equal(analyzeText(repaired.text).differences, 0);
});

test('preserves the numeric ID in compact output near the import limit', () => {
  const empty = feature('9007199254740993').replace('"signedZero":-0', '"padding":""');
  const text = empty.replace('"padding":""', `"padding":"${'x'.repeat(MAX_INPUT_BYTES - empty.length)}"`);
  const repaired = repairAnalysis(analyzeText(text));
  const prefix = '{"id":9007199254740993,';
  assert.equal(repaired.text.slice(0, prefix.length), prefix);
  assert.deepEqual(sourceIds(repaired.text), ['9007199254740993']);
});

test('preserves numeric IDs without raw JSON and reviver source support', () => {
  const parse = JSON.parse;
  const rawJSON = JSON.rawJSON;
  const hadRawJSON = Object.hasOwn(JSON, 'rawJSON');
  const text = collection(['42', '9007199254740993']);
  const check = () => {
    const analyzed = analyzeText(text);
    assert.equal(analyzed.differences, 2);
    const repaired = repairAnalysis(analyzed);
    assert.deepEqual(sourceIds(repaired.text), ['42', '9007199254740993']);
    assert.equal(analyzeText(repaired.text).differences, 0);
    assert.equal(repairAnalysis(analyzeText(collection(['42']))).changed, 1);
  };
  try {
    JSON.rawJSON = undefined;
    check();
    JSON.rawJSON = rawJSON ?? (() => assert.fail('Raw output must not be attempted without the input source'));
    JSON.parse = (input, reviver) => parse(input, reviver && function (key, value) {
      return reviver.call(this, key, value);
    });
    check();
  } finally {
    JSON.parse = parse;
    if (hadRawJSON) JSON.rawJSON = rawJSON;
    else delete JSON.rawJSON;
  }
});

test('normal identifiers and Feature lookalikes in foreign properties never need a reviver', () => {
  const parse = JSON.parse;
  let revivers = 0;
  try {
    JSON.parse = (text, reviver) => {
      if (reviver) revivers++;
      return parse(text, reviver);
    };
    const repaired = repairAnalysis(analyzeText(collection(['42','"9007199254740993"'])));
    assert.equal(analyzeText(repaired.text).differences, 0);
    assert.equal(revivers, 0);
  } finally {
    JSON.parse = parse;
  }
});
