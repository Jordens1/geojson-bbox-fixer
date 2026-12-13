import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBbox, bboxGeometry, mapViewport, drawnBbox, navigateView, editBox } from '../bbox-map/map.js';
import { analyzeText } from '../src/engine.js';

test('accepts a comma list, JSON array or top-level bbox in longitude, latitude order', () => {
  for (const text of [
    '-122.50, 37.70, -122.35, 37.82',
    '[-122.5, 3.77e1, -122.35, 37.82]',
    '{"bbox":[-122.5,37.7,-122.35,37.82],"properties":{"bbox":[0,0,1,1]}}',
  ]) {
    assert.deepEqual(parseBbox(text), [-122.5, 37.7, -122.35, 37.82]);
  }
});

test('rejects missing, malformed, non-finite, 3D and out-of-range coordinates', () => {
  for (const text of [
    '', ' ', '0,,5,6', '1,2,3,4,', '[[1,2],[3,4]]', '1e999,2,3,4', '0,null,1,1',
    '0,false,1,1', '"0",0,1,1', '0,0,1', '{"bbox":42}', '{"geometry":{"bbox":[0,0,1,1]}}',
    '-181,0,1,1', '0,0,180.01,1', '0,-91,1,1', '0,0,1,91', '1,2,3,1',
  ]) assert.throws(() => parseBbox(text), Error, text);
  assert.throws(() => parseBbox('1,2,3,4,5,6'), /elevations/);
});

test('exports a closed counterclockwise ring and retains the bbox', () => {
  const bbox = [-10, 35, 30, 60];
  assert.deepEqual(bboxGeometry(bbox), {
    type: 'Polygon', bbox, coordinates: [[[-10, 35], [30, 35], [30, 60], [-10, 60], [-10, 35]]],
  });
});

test('splits the Fiji box at the dateline and avoids zero-width pieces at ±180°', () => {
  const bbox = [177, -20, -178, -16];
  assert.deepEqual(bboxGeometry(bbox), {
    type: 'MultiPolygon', bbox, coordinates: [
      [[[177, -20], [180, -20], [180, -16], [177, -16], [177, -20]]],
      [[[-180, -20], [-178, -20], [-178, -16], [-180, -16], [-180, -20]]],
    ],
  });
  assert.equal(bboxGeometry([180, 1, -179, 2]).type, 'Polygon');
  assert.equal(bboxGeometry([179, 1, -180, 2]).type, 'Polygon');
});

test('generated geometries round-trip through the GeoJSON checker', () => {
  for (const bbox of [
    [-180, -90, 180, 90], [177, -20, -178, -16], [180, 0, -179, 1], [179, 0, -180, 1],
    [-179, 10, 179, 12], [-122.5, 37.7, -122.35, 37.82], [10, 80, 20, 90],
  ]) {
    const json = JSON.stringify(bboxGeometry(bbox));
    assert.deepEqual(parseBbox(json), bbox);
    assert.equal(analyzeText(json).rows[0].status, 'match');
  }
});

test('can preview a point or line without exporting a degenerate polygon', () => {
  for (const text of ['0,1,0,1', '1,1,1,5', '1,2,5,2', '180,0,-180,1']) {
    const bbox = parseBbox(text);
    assert.equal(bboxGeometry(bbox), null);
    assert.ok(mapViewport(bbox, false).width > 0);
  }
});

test('fits both sides of the dateline and keeps polar views on the map', () => {
  const fiji = [177, -20, -178, -16];
  const fit = mapViewport(fiji, false);
  assert.equal(fit.span, 5);
  assert.ok(fit.x < 177 && fit.x + fit.width > 182);
  assert.deepEqual(mapViewport(fiji, true), { x: -180, y: -90, width: 360, span: 5, height: 4 });
  assert.equal(mapViewport([10, 89, 11, 90], false).y, -90);
  const south = mapViewport([10, -90, 11, -89], false);
  assert.equal(south.y + south.width / 2, 90);
});

test('drawing works in either direction and preserves wide selections in World view', () => {
  assert.deepEqual(drawnBbox([-170, 62], [160, -30]), [-170, -30, 160, 62]);
  assert.deepEqual(drawnBbox([160, -30], [-170, 62]), [-170, -30, 160, 62]);
  assert.deepEqual(drawnBbox([1.23456789, -0.0000001], [-0.0000001, 3]), [0, 0, 1.234568, 3]);
});

test('drawing across a fitted dateline converts the repeated map to canonical longitudes', () => {
  for (const [a, b] of [[177, 182], [182, 177], [-183, -178]]) {
    const box = drawnBbox([a, -20], [b, -16]);
    assert.deepEqual(box, [177, -20, -178, -16]);
    assert.equal(bboxGeometry(box).type, 'MultiPolygon');
    assert.equal(analyzeText(JSON.stringify(bboxGeometry(box))).rows[0].status, 'match');
  }
  assert.deepEqual(drawnBbox([180, 5], [190, 10]), [-180, 5, -170, 10]);
  assert.deepEqual(drawnBbox([-180, 5], [-190, 10]), [170, 5, 180, 10]);
  assert.deepEqual(drawnBbox([182, 5], [190, 10]), [-178, 5, -170, 10]);
});

test('a full width selection covers the globe, a point at the dateline has no area', () => {
  assert.deepEqual(drawnBbox([-180, -90], [180, 90]), [-180, -90, 180, 90]);
  assert.deepEqual(drawnBbox([45, 0], [405, 30]), [-180, 0, 180, 30]);
  for (const x of [-180, 180]) {
    assert.deepEqual(drawnBbox([x, 5], [x, 5]), [x, 5, x, 5]);
    assert.equal(bboxGeometry(drawnBbox([x, 5], [x, 20])), null);
  }
});

test('map zoom stays centered, wraps longitude and stops at the poles', () => {
  const earth = mapViewport([-180, -90, 180, 90], true);
  const zoomed = navigateView(earth, 0, 0, .5);
  assert.deepEqual(zoomed, { x: -90, y: -45, width: 180 });
  assert.deepEqual(navigateView(zoomed, 190, -120), { x: -260, y: -90, width: 180 });
  assert.deepEqual(navigateView(zoomed, -190, 120), { x: 80, y: 0, width: 180 });
  assert.deepEqual(navigateView(zoomed, 0, 0, 4), { x: -180, y: -90, width: 360 });
  assert.equal(navigateView(zoomed, 0, 0, .001).width, .18);
  const fine = navigateView({ x: 179.96, y: -48, width: .08 }, .03, -.01, .01);
  assert.equal(fine.width, .02);
  assert.ok(Math.abs(fine.x + 179.98) < 1e-6);
  assert.ok(Math.abs(fine.y + 47.995) < 1e-6);
});

test('resize keeps the opposite corner and clamps handles crossing an edge', () => {
  const box = [10, -20, 25.12345678, 5];
  assert.deepEqual(editBox(box, 'nw', -2, 100), [8, -20, 25.12345678, 90]);
  assert.deepEqual(editBox(box, 'sw', 100, 100), [25.12345678, 5, 25.12345678, 5]);
  assert.deepEqual(editBox(box, 'se', 1, -100), [10, -90, 26.123457, 5]);
  assert.deepEqual(editBox(box, 'ne', -100, -100), [10, -20, 10, -20]);
});

test('resizing and moving across 180° preserves a continuous box and never crosses a pole', () => {
  const fiji = [177, -20, -178, -16];
  assert.deepEqual(editBox(fiji, 'ne', -4, 1), [177, -20, 178, -15]);
  assert.deepEqual(editBox(fiji, 'sw', 4, -1), [-179, -21, -178, -16]);
  assert.deepEqual(editBox(fiji, 'move', 5, 200), [-178, 86, -173, 90]);
  assert.deepEqual(editBox(fiji, 'move', -5, -200), [172, -90, 177, -86]);
  assert.deepEqual(editBox([175, 5, 179, 8], 'ne', 2, 0), [175, 5, -179, 8]);
  assert.deepEqual(editBox([-180, -90, 180, 90], 'move', 40, 10), [-180, -90, 180, 90]);
});
