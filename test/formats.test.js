import assert from 'node:assert/strict';
import test from 'node:test';
import { formats, parseBounds, formatBounds } from '../src/formats.js';

const europe = [-10, 35, 30, 60];
const fiji = [177, -20, -178, -16];
const ids = formats.map(format => format.id);

test('each downloadable format has a working example and the same geographic extent', () => {
  assert.deepEqual(ids, ['bbox', 'geojson', 'wkt', 'csv', 'leaflet', 'overpass']);
  for (const { id, example, hint, label, extension, mime } of formats) {
    assert.ok(hint && label && example);
    assert.match(extension, /^[a-z]+$/);
    assert.match(mime, /^(application|text)\//);
    assert.deepEqual(parseBounds(example, id), europe, id);
  }
});

test('all formats preserve ordinary, wide, polar and wrapped boxes through both directions', () => {
  for (const box of [europe, fiji, [-180, -90, 180, 90], [-179, -6, 179, 1], [20, 85, 30, 90],
    [156.05, -1, -178.91234, 4.321], [179, -1, 0.1, 4], [-122.5, 37.7, -122.35, 37.82]]) {
    Object.freeze(box);
    for (const id of ids) {
      const output = formatBounds(box, id);
      assert.deepEqual(parseBounds(output, id), box, output);
    }
  }
});

test('Leaflet unwraps longitude, while Overpass keeps signed west and east', () => {
  assert.equal(formatBounds(fiji, 'leaflet'), '[[-20,177],[-16,182]]');
  assert.equal(formatBounds(fiji, 'overpass'), '-20,177,-16,-178');
  assert.equal(formatBounds([-1e-8, 0, 2e-7, 1], 'overpass'), '0,-0.00000001,1,0.0000002');
  assert.equal(formatBounds(europe, 'csv'), 'west,south,east,north\r\n-10,35,30,60');
  assert.deepEqual(parseBounds('[[-20,177],[-16,182]]', 'leaflet'), fiji);
  assert.deepEqual(parseBounds('-20,177,-16,-178', 'overpass'), fiji);
  for (const bad of ['[[-20,177],[-16,-178]]', '[[-20,177],[-16,537]]', '[[35,30],[20,40]]',
    '[[0,0],[1,361]]', '[[0,0,2],[1,2,5]]', '[0,0,1,2]', '[[0,0],[1,"2"]]']) {
    assert.throws(() => parseBounds(bad, 'leaflet'), Error, bad);
  }
  for (const bad of ['0,1,2,3,4', '0,1,0,3', '0,1,2,1', '-92,1,0,3', '1,2,3,4)']) {
    assert.throws(() => parseBounds(bad, 'overpass'), Error, bad);
  }
});

test('CSV restricts headers to unambiguous longitude-first order and accepts a single row', () => {
  for (const line of ['-10,35,30,60', 'W, S, E, N\r\n-10, 35, +30.0, 60\r\n',
    '"west","south","east","north"\n"-10","35","30","60"', '\uFEFF-1e1,35,30,60']) {
    assert.deepEqual(parseBounds(line, 'csv'), europe);
  }
  for (const input of ['s,w,n,e\n35,-10,60,30', 'west,south,north,east\n-10,35,60,30',
    '1,2,3,4\n5,6,7,8', '0,1,,3', '0x10,1,2,3', '=2,3,4,5', '1,2,3,4,', '0,1,2,Infinity', '1,2,3,1e500']) {
    assert.throws(() => parseBounds(input, 'csv'), Error, input);
  }
});

test('rectangles accept either winding and corner start, never infer a narrower longitude span', () => {
  const rectangle = [[179, 2], [179, 0], [-179, 0], [-179, 2], [179, 2]];
  const geometry = { type: 'Polygon', coordinates: [rectangle] };
  const feature = { type: 'Feature', properties: { bbox: europe }, geometry };
  const expected = [-179, 0, 179, 2];
  assert.deepEqual(parseBounds(JSON.stringify(feature), 'geojson'), expected);
  assert.deepEqual(parseBounds('polygon((179 2,179 0, -179 0, -179 2, 179 2))', 'wkt'), expected);
  assert.deepEqual(parseBounds('{"bbox":[177,-20,-178,-16]}', 'geojson'), fiji);
  assert.deepEqual(parseBounds('177,-20,-178,-16', 'bbox'), fiji);
  assert.throws(() => parseBounds(JSON.stringify({ ...feature, bbox: fiji }), 'geojson'), /disagree/);
  assert.throws(() => parseBounds(JSON.stringify({ ...geometry, crs: {} }), 'geojson'), /WGS 84/);
});

test('split rectangles on both sides of the date line can be listed in either order', () => {
  const geometry = JSON.parse(formatBounds(fiji, 'geojson'));
  assert.equal(geometry.type, 'MultiPolygon');
  geometry.coordinates.reverse();
  delete geometry.bbox;
  assert.deepEqual(parseBounds(JSON.stringify(geometry), 'geojson'), fiji);
  const wkt = 'MULTIPOLYGON (((-180 -20,-178 -20,-178 -16,-180 -16,-180 -20)),\n((177 -20,180 -20,180 -16,177 -16,177 -20)))';
  assert.deepEqual(parseBounds(wkt, 'wkt'), fiji);
  for (const invalid of [wkt.replaceAll('-180', '-179'), wkt.replaceAll('-178', '178'), wkt.replaceAll(' -20,18', ' -19,18')]) {
    assert.throws(() => parseBounds(invalid, 'wkt'), Error, invalid);
  }
  for (const box of [[180, 1, -179, 4], [179, 1, -180, 4]]) {
    const output = formatBounds(box, 'geojson');
    assert.equal(JSON.parse(output).type, 'Polygon');
    assert.deepEqual(parseBounds(output, 'geojson'), box);
  }
});

test('rejects open rings, diagonals, degenerate polygons, holes, extra dimensions and complex geometries', () => {
  const ring = [[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]];
  for (const coordinates of [[ring, ring], [ring.slice(0, 4)], [[...ring.slice(0, 4), [2, 2]]],
    [[ring[0], ring[2], ring[1], ring[3], ring[0]]], [ring.map(p => [...p, 1])], [ring.map(() => [1, 2])],
    [ring.map(([x]) => [x, 4])], [ring.map(([x, y]) => [x + 180, y])]]) {
    assert.throws(() => parseBounds(JSON.stringify({ type: 'Polygon', coordinates }), 'geojson'), Error);
  }
  for (const wkt of ['POINT (1 2)', 'POLYGON ((0 0,0 2,2 0,0 0))', 'POLYGON ((0 0,0 2,2 0,2 2,0 0))',
    'POLYGON Z ((0 0 0,0 2 0,2 2 0,2 0 0,0 0 0))', 'SRID=3857;POLYGON ((0 0,0 2,2 2,2 0,0 0))',
    'POLYGON ((0 0,0 2,2 2,2 0,0 0),(0 0,0 2,2 2,2 0,0 0))']) {
    assert.throws(() => parseBounds(wkt, 'wkt'), Error, wkt);
  }
  assert.throws(() => parseBounds('{"type":"FeatureCollection","features":[]}', 'geojson'), /checker/);
});

test('points and lines stay available for coordinate outputs, never as polygons', () => {
  for (const box of [[0, 0, 0, 0], [1, 2, 3, 2], [180, 0, -180, 3]]) {
    for (const id of ['bbox', 'csv']) assert.deepEqual(parseBounds(formatBounds(box, id), id), box);
    for (const id of ['geojson', 'wkt', 'overpass']) assert.throws(() => formatBounds(box, id), /positive width/);
  }
});

test('unknown formats, invalid dimensions, invalid ranges and missing input fail explicitly', () => {
  assert.throws(() => parseBounds('1,2,3,4', 'auto'), /supported/);
  assert.throws(() => formatBounds(europe, 'auto'), /supported/);
  for (const id of ids) {
    for (const invalid of [null, [0, 0, -2, 0, 1, 4], [0, 1, 2, -1], [1, 2, 181, 3], [0, NaN, 1, 2]]) {
      assert.throws(() => formatBounds(invalid, id), Error, id);
    }
    assert.throws(() => parseBounds('  ', id), Error);
  }
});
