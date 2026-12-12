import assert from 'node:assert/strict';
import test from 'node:test';
import { combinedBounds, footprint, previewBounds } from '../src/preview.js';

test('preview takes only horizontal bounds and leaves the six original values intact', () => {
  const computed = [177, -20, 10, -178, -16, 50];
  const result = previewBounds({ computed, declared: [177, -20, 8, -178, -16, 70] });
  assert.deepEqual(result.computed, [177, -20, -178, -16]);
  assert.equal(result.geometry.type, 'MultiPolygon');
  assert.equal(result.different, false);
  assert.deepEqual(computed, [177, -20, 10, -178, -16, 50]);
});

test('an absent or malformed declaration never appears as a usable layer', () => {
  for (const invalid of [undefined, null, [5, 6], [0, 2, 3, 1], [0, 0, 190, 30], [1, null, 3, 4]]) {
    assert.equal(footprint(invalid), null);
    assert.equal(previewBounds({ computed: [1, 2, 1, 2], declared: invalid }).different, false);
  }
  assert.equal(previewBounds({ computed: null }), null);
  assert.equal(previewBounds({ computed: [1, 2, 1, 2] }).geometry, null);
  assert.equal(previewBounds({ computed: [1, 2, 3, 4], declared: [1, 2, 1, 4], reason: 'rounded-antimeridian' }).declared, null);
});

test('Fit both accounts for wide extents and for the nearest copy across the date line', () => {
  for (const [first, second, expected] of [
    [[0, 0, 1, 1], [2, 2, 3, 3], [0, 0, 3, 3]],
    [[175, -20, 179, -15], [-179, -21, -175, -18], [175, -21, -175, -15]],
    [[175, -20, -178, -15], [-179, -21, -175, -18], [175, -21, -175, -15]],
    [[-170, 5, 170, 10], [-12, 0, 14, 13], [-170, 0, 170, 13]],
    [[-175, 0, 175, 5], [174, 4, -174, 10], [-180, 0, 180, 10]],
  ]) {
    assert.deepEqual(combinedBounds(first, second), expected);
    assert.deepEqual(combinedBounds(second, first), expected);
  }
});
