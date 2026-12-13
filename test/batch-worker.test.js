import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_INPUT_BYTES } from '../src/engine.js';

test('a failed file never stops later requests, even if queued together', async t => {
  const messages = [];
  globalThis.self = { postMessage: message => messages.push(message) };
  t.after(() => { delete globalThis.self; });
  await import('../src/batch-worker.js');
  const good = '\uFEFF{"type":"Point","coordinates":[2,3]}';
  const files = [
    new File([good], 'wrong.txt'),
    { name: 'big.json', size: MAX_INPUT_BYTES + 1 },
    { name: 'read.json', size: 2, async arrayBuffer() { throw new Error('unavailable'); } },
    new File([Uint8Array.of(255)], 'utf8.json'),
    new File(['{'], 'invalid.json'),
    new File([good], 'good.GEOJSON'),
  ];
  await Promise.all(files.map((file, id) => self.onmessage({ data: { id, file, addRoot: true } })));
  assert.deepEqual(messages.map(m => m.id), [0, 1, 2, 3, 4, 5]);
  for (const [i, reason] of [/geojson/, /5 MiB/, /read/, /UTF-8/, /syntax/].entries()) {
    assert.equal(messages[i].status, 'error');
    assert.match(messages[i].error, reason);
    assert.equal(messages[i].text, undefined);
  }
  assert.equal(messages[5].status, 'repaired');
  assert.equal(messages[5].name, 'good.GEOJSON');
  assert.deepEqual(JSON.parse(messages[5].text).bbox, [2, 3, 2, 3]);
  assert.equal(await files[5].text(), good.slice(1));
});
