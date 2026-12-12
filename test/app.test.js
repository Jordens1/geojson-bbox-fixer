import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { MAX_INPUT_BYTES } from '../src/engine.js';

class Element extends EventTarget {
  value = '';
  textContent = '';
  hidden = false;
  disabled = false;
  children = [];
  attributes = new Map();
  style = {};

  get valueAsNumber() {
    return Number(this.value);
  }

  click() {
    if (!this.disabled) this.dispatchEvent(new Event('click'));
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = children;
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  focus() {
    document.activeElement = this;
    const event = new Event('focusin');
    Object.defineProperty(event, 'target', { value: this });
    document.dispatchEvent(event);
  }

  scrollIntoView() {}

  querySelector() {
    return new Element();
  }

  querySelectorAll() {
    return [];
  }
}

async function openApp(t) {
  const elements = new Map();
  const workers = [];
  const el = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const originalDocument = globalThis.document;
  const originalWorker = globalThis.Worker;
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: el, createElement: () => new Element(), body: new Element(), hasFocus: () => true,
  });
  globalThis.Worker = class extends EventTarget {
    messages = [];
    terminated = false;

    constructor() {
      super();
      workers.push(this);
    }

    postMessage(data) {
      this.messages.push(data);
    }

    terminate() {
      this.terminated = true;
    }

    reply(data) {
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
  t.after(() => {
    globalThis.document = originalDocument;
    globalThis.Worker = originalWorker;
  });
  await import(`../src/app.js?${encodeURIComponent(t.name)}`);
  const edit = (position) => {
    el('geojson-input').value = JSON.stringify({ type: 'Point', coordinates: position });
    el('geojson-input').dispatchEvent(new Event('input'));
  };
  return { el, edit, workers };
}

async function chooseFile(el, file) {
  const input = el('file-input');
  const status = el('status').textContent;
  const source = el('source-name').textContent;
  const fileStatus = el('file-status').textContent;
  input.files = [file];
  input.dispatchEvent(new Event('change'));
  for (let attempt = 0; attempt < 100; attempt++) {
    const fileError = el('file-status').textContent;
    if (el('status').textContent !== status || el('source-name').textContent !== source) return;
    if (fileError && fileError !== fileStatus) return;
    await wait(5);
  }
  assert.fail('The file chooser did not report a result.');
}

function analyzed(id, rootBox) {
  return { id, action: 'analyzed', rootBox, rootMissing: true, positions: 1, dimensions: 2, rows: [], rowCount: 0, pageSize: 100, preview: null, differences: 0, uncheckable: 0 };
}

function manyResults(worker, rowCount = 205) {
  const box = [2, 3, 2, 3];
  const last = rowCount - 1;
  const results = Array.from({ length: rowCount }, (_, index) => ({
    path: `$.features[${index}]`,
    declared: index === last ? [0, 0, 0, 0] : box,
    computed: box,
    status: index === last ? 'different' : 'match',
    reason: index === last ? 'outside' : null,
  }));
  worker.reply({
    ...analyzed(worker.messages.at(-1).id, box),
    rows: results.slice(0, 100),
    rowCount: results.length,
    preview: { index: last, row: results[last] },
    differences: 1,
    positions: results.length,
  });
  return (request = worker.messages.at(-1), fields = {}) => {
    assert.equal(request.action, 'page');
    const start = request.page * 100;
    worker.reply({ ...request, rows: results.slice(start, start + 100), ...fields });
  };
}

test('uses identical preview bands for equivalent date-line endpoints', async (t) => {
  const cases = [
    ['date-line point', [180, 2, -180, 2], [-180, 2, -180, 2], 1],
    ['east of the date line', [180, 2, -179, 3], [-180, 2, -179, 3], 1],
    ['west of the date line in 3D', [179, 2, 0, -180, 3, 4], [179, 2, 0, 180, 3, 4], 1],
    ['nonzero range on both sides', [170, 2, -175, 3], [170, 2, -175, 3], 2],
    ['full longitude', [-180, 2, 180, 3], [-180, 2, 180, 3], 1],
  ];
  for (const [label, declared, computed, segments] of cases) {
    await t.test(label, async (subtest) => {
      const { el, edit, workers } = await openApp(subtest);
      edit([180, 2]);
      el('analyze-button').click();
      const worker = workers[0];
      const row = { path: '$', declared, computed, status: 'match' };
      worker.reply({ ...analyzed(worker.messages[0].id, computed), rows: [row], rowCount: 1, preview: { row, index: 0 } });
      const declaredSegments = el('declared-track').children.map(child => child.style);
      const computedSegments = el('computed-track').children.map(child => child.style);
      assert.equal(declaredSegments.length, segments);
      assert.deepEqual(declaredSegments, computedSegments);
      if (label === 'full longitude') assert.equal(declaredSegments[0].width, '100%');
    });
  }
});

test('shows the detected crossing when displayed longitude endpoints are equal', async (t) => {
  const { el, edit, workers } = await openApp(t);
  edit([1, 2]);
  el('analyze-button').click();
  const worker = workers[0];
  const box = [1, 2, 1, 2];
  const row = { path: '$', declared: box, computed: box, status: 'different', reason: 'rounded-antimeridian' };
  worker.reply({ ...analyzed(worker.messages[0].id, box), rows: [row], rowCount: 1, preview: { row, index: 0 }, differences: 1 });

  const [east, west] = el('declared-track').children.map(segment => segment.style);
  const [point] = el('computed-track').children.map(segment => segment.style);
  assert.equal(east.left, point.left);
  assert.equal(west?.left, '0%');
  assert.ok(Math.abs(Number.parseFloat(east.width) + Number.parseFloat(west.width) - 100) < 1e-9);
  assert.equal(point.width, '0.5%');
  assert.match(el('row-list').children[0].children[2].textContent, /endpoints round to the same number/);

  edit([0, 2]);
  el('analyze-button').click();
  const next = workers.at(-1);
  const unknown = { ...row, declared: [0, 2, 0, 2], computed: null, status: 'uncheckable', reason: 'longitude-precision' };
  next.reply({ ...analyzed(next.messages[0].id, null), rows: [unknown], rowCount: 1, uncheckable: 1 });
  const [, comparison, detail] = el('row-list').children[0].children;
  assert.equal(comparison.children[1].children.at(-1).textContent, 'Extent unverified');
  assert.match(detail.textContent, /original longitude endpoint order could not be verified/);
  assert.equal(el('extent-preview').hidden, true);
});

test('starts a worker on analysis and invalidates it on the next edit', async (t) => {
  const { el, edit, workers } = await openApp(t);
  for (let i = 0; i < 30; i++) edit([i, 0]);
  assert.equal(workers.length, 0);

  el('analyze-button').click();
  assert.equal(workers.length, 1);
  const old = workers[0];
  assert.equal(old.messages[0].action, 'analyze');
  assert.equal(el('analyze-button').disabled, true);

  edit([3, 4]);
  assert.equal(old.terminated, true);
  assert.equal(workers.length, 1);
  assert.equal(el('analyze-button').disabled, false);
  old.reply(analyzed(old.messages[0].id, [29, 0, 29, 0]));
  assert.equal(el('result-content').hidden, true);
  assert.equal(el('status').textContent, 'Ready to inspect your GeoJSON.');

  el('analyze-button').click();
  assert.equal(workers.length, 2);
  const current = workers[1];
  const request = current.messages[0];
  assert.deepEqual(JSON.parse(request.text).coordinates, [3, 4]);
  current.reply(analyzed(request.id, [3, 4, 3, 4]));
  assert.equal(el('add-root-button').hidden, false);
  el('add-root-button').click();
  assert.equal(workers.length, 2);
  const repair = current.messages[1];
  assert.deepEqual(repair, { id: repair.id, action: 'repair', analysisId: request.id, addRoot: true });
  const text = '{"type":"Point","coordinates":[3,4],"bbox":[3,4,3,4]}\n';
  current.reply({ id: repair.id, action: 'repaired', text, changed: 1 });
  assert.equal(el('output-panel').hidden, false);
  assert.equal(el('output-text').value, text);
});

test('shows only the import limits exceeded by the repaired file and clears the warning on edit', async (t) => {
  const { el, edit, workers } = await openApp(t);
  const warning = el('output-import-warning');
  const box = [3, 4, 3, 4];
  const text = '{"type":"Point","coordinates":[3,4],"bbox":[3,4,3,4]}';

  for (const [overImportSize, overImportContainerCount] of [[false, false], [true, false], [false, true], [true, true]]) {
    edit([3, 4]);
    assert.equal(warning.hidden, true);
    assert.equal(warning.textContent, '');
    el('analyze-button').click();
    const worker = workers.at(-1);
    worker.reply(analyzed(worker.messages[0].id, box));
    el('add-root-button').click();
    worker.reply({ id: worker.messages[1].id, action: 'repaired', text, changed: 1, overImportSize, overImportContainerCount });

    assert.equal(warning.hidden, !(overImportSize || overImportContainerCount));
    assert.equal(warning.textContent.includes('5 MiB'), overImportSize);
    assert.equal(warning.textContent.includes('500,000 total JSON arrays and objects'), overImportContainerCount);
    assert.equal(el('output-text').value, text);
    assert.equal(el('output-panel').hidden, false);
  }
  edit([5, 6]);
  assert.equal(warning.hidden, true);
  assert.equal(warning.textContent, '');
});

test('rejects malformed UTF-8 files without discarding the current repair', async (t) => {
  const { el, edit, workers } = await openApp(t);
  const box = [3, 4, 3, 4];
  edit([3, 4]);
  const input = el('geojson-input').value;
  const name = el('source-name').textContent;
  el('analyze-button').click();
  const worker = workers[0];
  worker.reply(analyzed(worker.messages[0].id, box));
  el('add-root-button').click();
  const output = '{"type":"Point","coordinates":[3,4],"bbox":[3,4,3,4]}\n';
  worker.reply({ id: worker.messages[1].id, action: 'repaired', text: output, changed: 1 });

  const file = new File(['\uFEFF{"type":"Point","coordinates":[3,4],"bbox":null,"note":"', Uint8Array.of(0xff), '"}'], 'invalid.geojson');
  await chooseFile(el, file);
  assert.match(el('file-status').textContent, /not valid UTF-8/);
  assert.match(el('status').textContent, /Repaired 1 bbox value/);
  assert.equal(el('geojson-input').value, input);
  assert.equal(el('source-name').textContent, name);
  assert.equal(el('output-text').value, output);
  assert.equal(el('output-panel').hidden, false);
  assert.equal(worker.terminated, false);
});

test('keeps a newer file error through repair completion and a stale file read', async (t) => {
  const cases = [
    { name: 'invalid UTF-8', file: new File([Uint8Array.of(0xff)], 'invalid.geojson'), error: /not valid UTF-8/ },
    { name: 'over the size limit', file: {
      name: 'large.geojson', size: MAX_INPUT_BYTES + 1, arrayBuffer() { assert.fail('The oversized file was read.'); },
    }, error: /exceeds the 5 MiB limit/ },
  ];
  for (const { name, file, error } of cases) {
    await t.test(name, async (subtest) => {
      const { el, edit, workers } = await openApp(subtest);
      edit([3, 4]);
      const original = el('geojson-input').value;
      el('analyze-button').click();
      const worker = workers[0];
      worker.reply(analyzed(worker.messages[0].id, [3, 4, 3, 4]));
      el('add-root-button').click();
      const output = '{"type":"Point","coordinates":[3,4],"bbox":[3,4,3,4]}\n';

      let finishOlderRead;
      const picker = el('file-input');
      picker.files = [{
        name: 'pending.geojson', size: 40,
        arrayBuffer: () => new Promise(resolve => { finishOlderRead = resolve; }),
      }];
      picker.dispatchEvent(new Event('change'));
      await chooseFile(el, file);
      const failure = el('file-status').textContent;
      assert.match(failure, error);
      assert.match(el('status').textContent, /Updating bbox values/);

      worker.reply({ id: worker.messages.at(-1).id, action: 'repaired', text: output, changed: 1 });
      finishOlderRead(new TextEncoder().encode('{"type":"Point","coordinates":[8,9]}').buffer);
      await new Promise(resolve => setImmediate(resolve));
      picker.dispatchEvent(new Event('cancel'));
      assert.equal(el('file-status').textContent, failure);
      assert.match(el('status').textContent, /Repaired 1 bbox value/);
      assert.equal(el('geojson-input').value, original);
      assert.equal(el('output-text').value, output);
      assert.equal(el('output-panel').hidden, false);
      assert.equal(worker.terminated, false);

      await chooseFile(el, new File([original], 'replacement.geojson'));
      assert.equal(el('file-status').textContent, '');
      assert.equal(el('status').textContent, 'File loaded. Ready to inspect your GeoJSON.');
      edit([5, 6]);
      assert.equal(el('status').textContent, 'Ready to inspect your GeoJSON.');
    });
  }
});

test('sends decoded text including any leading BOM to the worker', async (t) => {
  const { el, workers } = await openApp(t);
  const ascii = '{"type":"Point","coordinates":[3,4]}';
  const unicode = '{"type":"Point","coordinates":[3,4],"note":"边界 �"}';
  for (const [name, parts, expected] of [
    ['ascii.geojson', [ascii], ascii],
    ['unicode.geojson', [unicode], unicode],
    ['bom.geojson', [Uint8Array.of(0xef, 0xbb, 0xbf), unicode], '\uFEFF' + unicode],
  ]) {
    await chooseFile(el, new File(parts, name));
    assert.equal(el('geojson-input').value, expected);
    assert.equal(el('source-name').textContent, name);
    el('analyze-button').click();
    assert.equal(workers.at(-1).messages[0].text, expected);
  }
});

test('worker startup errors allow retry and errors from a retired worker are ignored', async (t) => {
  const { el, edit, workers } = await openApp(t);
  const inspect = el('analyze-button');
  edit([2, 3]);
  inspect.focus();
  inspect.click();
  document.activeElement = document.body;
  const failed = workers[0];
  failed.dispatchEvent(new Event('error'));
  assert.equal(failed.terminated, true);
  assert.equal(inspect.disabled, false);
  assert.match(el('status').textContent, /analyzer could not run/);
  assert.equal(document.activeElement, inspect);

  inspect.click();
  document.activeElement = document.body;
  const current = workers[1];
  failed.dispatchEvent(new Event('error'));
  assert.equal(current.terminated, false);
  assert.equal(inspect.disabled, true);
  assert.match(el('status').textContent, /Inspecting coordinate extents/);
  current.reply({ id: current.messages.at(-1).id, action: 'error', path: '$', message: 'JSON syntax error' });
  assert.equal(document.activeElement, inspect);

  inspect.click();
  document.activeElement = document.body;
  current.reply(analyzed(current.messages.at(-1).id, [2, 3, 2, 3]));
  assert.equal(document.activeElement, inspect);

  inspect.click();
  el('sample-button').focus();
  document.activeElement = document.body;
  current.reply(analyzed(current.messages.at(-1).id, [2, 3, 2, 3]));
  assert.equal(document.activeElement, document.body);
});

test('reopens the same file without losing edits on cancel or accepting a stale read', async (t) => {
  const { el, edit } = await openApp(t);
  const picker = el('file-input');
  const editor = el('geojson-input');
  let selection = '';
  Object.defineProperty(picker, 'value', {
    get: () => selection,
    set: (value) => {
      selection = value;
      if (value === '') picker.files = [];
    },
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  function select(file) {
    if (!file || picker.value === file.name) {
      picker.dispatchEvent(new Event('cancel'));
      return;
    }
    picker.value = file.name;
    picker.files = [file];
    picker.dispatchEvent(new Event('change'));
  }

  const text = '{"type":"Point","coordinates":[2,3]}';
  const original = new File([text], 'parcel.geojson');
  select(original);
  await tick();
  assert.equal(picker.value, '');
  assert.equal(editor.value, text);

  edit([8, 9]);
  const edited = editor.value;
  select(null);
  await tick();
  assert.equal(editor.value, edited);
  assert.equal(el('source-name').textContent, 'Unsaved input');
  select(original);
  await tick();
  assert.equal(editor.value, text);
  assert.equal(el('source-name').textContent, 'parcel.geojson');
  assert.equal(el('status').textContent, 'File loaded. Ready to inspect your GeoJSON.');

  let finishOlderRead;
  select({
    name: 'slow.geojson', size: original.size,
    arrayBuffer: () => new Promise(resolve => { finishOlderRead = resolve; }),
  });
  const latest = '{"type":"Point","coordinates":[10,11]}';
  select(new File([latest], 'latest.geojson'));
  await tick();
  assert.equal(editor.value, latest);
  finishOlderRead(await original.arrayBuffer());
  await tick();
  assert.equal(editor.value, latest);
  assert.equal(el('source-name').textContent, 'latest.geojson');
  assert.equal(el('status').textContent, 'File loaded. Ready to inspect your GeoJSON.');
});

test('a short repair preview still copies the complete GeoJSON', async (t) => {
  const { el, edit, workers } = await openApp(t);
  const originalWindow = globalThis.window;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let copied = '';
  let clipboardBlocked = false;
  globalThis.window = { setTimeout() {} };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        async writeText(text) {
          if (clipboardBlocked) throw new Error('Clipboard blocked');
          copied = text;
        },
      },
    },
  });
  t.after(() => {
    globalThis.window = originalWindow;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
  });

  edit([3, 4]);
  el('analyze-button').click();
  const worker = workers[0];
  worker.reply(analyzed(worker.messages[0].id, [3, 4, 3, 4]));
  el('add-root-button').click();
  const text = JSON.stringify({ type: 'Point', coordinates: [3, 4], bbox: [3, 4, 3, 4], note: 'x'.repeat(200_000) });
  worker.reply({ id: worker.messages.at(-1).id, action: 'repaired', text, changed: 1 });
  const preview = el('output-text').value;
  assert.ok(preview.length > 0 && preview.length < text.length);
  assert.ok(text.startsWith(preview));
  assert.equal(el('output-preview-note').hidden, false);

  el('copy-button').click();
  await Promise.resolve();
  assert.equal(copied, text);

  clipboardBlocked = true;
  el('copy-button').click();
  await Promise.resolve();
  assert.match(el('output-copy-status').textContent, /Download the repaired GeoJSON for the full file/);
  assert.notEqual(document.activeElement, el('output-text'));
});

test('download names preserve Unicode within the full filename byte limit', async (t) => {
  const { el, workers } = await openApp(t);
  const oldWindow = globalThis.window;
  globalThis.window = { setTimeout: (callback) => callback() };
  t.after(() => { globalThis.window = oldWindow; });
  let fileName;
  document.body = { append(link) { fileName = link.download; link.remove = () => {}; } };
  const inputText = JSON.stringify({ type: 'Point', coordinates: [3, 4] });
  const input = new TextEncoder().encode(inputText);
  const repaired = JSON.stringify({ type: 'Point', coordinates: [3, 4], bbox: [3, 4, 3, 4] });

  for (const [source, stem] of [
    ['北京-屋顶.GEOJSON', '北京-屋顶'],
    ['𠮷'.repeat(61) + '.geojson', '𠮷'.repeat(59)],
  ]) {
    await chooseFile(el, { name: source, size: input.length, async arrayBuffer() { return input.buffer; } });
    el('analyze-button').click();
    const worker = workers.at(-1);
    worker.reply(analyzed(worker.messages[0].id, [3, 4, 3, 4]));
    el('add-root-button').click();
    worker.reply({ id: worker.messages.at(-1).id, action: 'repaired', text: repaired, changed: 1 });
    el('download-button').click();
    assert.equal(fileName, stem + '-bbox-fixed.geojson');
    assert.ok(Buffer.byteLength(fileName) <= 255);
  }
});

test('only the latest copy of the current repair can update its feedback', async (t) => {
  const { el, edit, workers } = await openApp(t);
  const operations = [];
  const timers = [];
  const originalWindow = globalThis.window;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = { setTimeout: (callback, delay) => timers.push({ callback, delay }) };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: (text) => new Promise((resolve, reject) => operations.push({ text, resolve, reject })) } },
  });
  t.after(() => {
    globalThis.window = originalWindow;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
  });

  const copyButton = el('copy-button');
  const feedback = el('output-copy-status');
  const outputText = el('output-text');
  let selected = false;
  outputText.select = () => { selected = true; };
  const box = [3, 4, 3, 4];
  const text = JSON.stringify({ type: 'Point', coordinates: [3, 4], bbox: box });
  function showRepair() {
    el('analyze-button').click();
    const worker = workers.at(-1);
    worker.reply(analyzed(worker.messages.at(-1).id, box));
    el('add-root-button').click();
    worker.reply({ id: worker.messages.at(-1).id, action: 'repaired', text, changed: 1 });
    assert.equal(outputText.value, text);
  }
  function copy() {
    copyButton.click();
    const operation = operations.at(-1);
    assert.equal(operation.text, text);
    return operation;
  }

  edit([3, 4]);
  showRepair();
  copy().resolve();
  await Promise.resolve();
  assert.equal(copyButton.textContent, 'Copied');
  assert.equal(timers[0].delay, 1800);

  const previousSuccess = copy();
  const previousFailure = copy();
  showRepair();
  assert.equal(copyButton.textContent, 'Copy JSON');
  el('geojson-input').focus();
  previousSuccess.resolve();
  previousFailure.reject(new Error('Clipboard blocked'));
  await Promise.resolve();
  assert.equal(timers.length, 1);
  assert.equal(feedback.textContent, '');
  assert.equal(document.activeElement, el('geojson-input'));
  assert.equal(selected, false);

  const olderCopy = copy();
  copy().resolve();
  await Promise.resolve();
  olderCopy.reject(new Error('Clipboard blocked'));
  await Promise.resolve();
  assert.equal(feedback.textContent, '');
  assert.equal(selected, false);

  copy().resolve();
  await Promise.resolve();
  assert.equal(timers.length, 3);
  timers[0].callback();
  timers[1].callback();
  assert.equal(copyButton.textContent, 'Copied');
  timers[2].callback();
  assert.equal(copyButton.textContent, 'Copy JSON');

  const staleCopy = copy();
  copy().reject(new Error('Clipboard blocked'));
  await Promise.resolve();
  assert.match(feedback.textContent, /selected for manual copying/);
  assert.equal(document.activeElement, outputText);
  assert.equal(selected, true);
  staleCopy.resolve();
  await Promise.resolve();
  assert.equal(timers.length, 3);
  assert.equal(copyButton.textContent, 'Copy JSON');
});

test('only the latest copy of a calculated bbox can update its row feedback', async (t) => {
  const { el, edit, workers } = await openApp(t);
  const operations = [];
  const timers = [];
  const originalWindow = globalThis.window;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = { setTimeout: (callback) => timers.push(callback) };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: { writeText: (text) => new Promise((resolve, reject) => operations.push({ text, resolve, reject })) },
    },
  });
  t.after(() => {
    globalThis.window = originalWindow;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
  });

  edit([2, 3]);
  el('analyze-button').click();
  manyResults(workers[0], 2);
  const [first, second] = el('row-list').children;
  const firstButton = first.children.at(-2).children[0];
  const secondButton = second.children.at(-2).children[0];
  const firstFeedback = first.children.at(-1);
  const secondFeedback = second.children.at(-1);

  firstButton.click();
  firstButton.click();
  secondButton.click();
  assert.deepEqual(operations.map((operation) => operation.text), ['[2,3,2,3]', '[2,3,2,3]', '[2,3,2,3]']);
  operations[1].resolve();
  operations[2].resolve();
  await Promise.resolve();
  operations[0].reject(new Error('Clipboard blocked'));
  await Promise.resolve();
  assert.equal(firstFeedback.textContent, 'Calculated bbox copied for $.features[0].');
  assert.equal(secondFeedback.textContent, 'Calculated bbox copied for $.features[1].');

  firstButton.click();
  assert.equal(firstFeedback.textContent, '');
  operations[3].resolve();
  await Promise.resolve();
  timers[0]();
  assert.equal(firstButton.textContent, 'Copied calculated bbox');
  timers[2]();
  assert.equal(firstButton.textContent, 'Copy calculated bbox');
  assert.equal(secondButton.textContent, 'Copied calculated bbox');
});

test('paginates declared boxes in source order and locates a preview beyond the first page', async (t) => {
  const { el, edit, workers } = await openApp(t);
  edit([2, 3]);
  el('analyze-button').click();
  const worker = workers[0];
  const replyPage = manyResults(worker);

  const list = el('row-list');
  const getPath = (index) => list.children[index].attributes.get('aria-label');
  assert.equal(list.children.length, 100);
  assert.equal(getPath(0), '$.features[0]');
  assert.equal(el('box-count').textContent, '205');
  assert.equal(el('difference-count').textContent, '1');
  assert.equal(el('preview-path').textContent, '$.features[204]');

  el('locate-preview-row').click();
  replyPage();
  assert.equal(list.children.length, 5);
  assert.equal(getPath(4), '$.features[204]');
  assert.equal(document.activeElement, list.children[4]);
  assert.equal(el('next-result-page').disabled, true);

  el('result-page-number').value = '2';
  el('result-page-form').dispatchEvent(new Event('submit', { cancelable: true }));
  replyPage();
  assert.equal(list.children.length, 100);
  assert.equal(getPath(0), '$.features[100]');
  assert.equal(el('result-page-status').textContent, 'Showing 101–200 of 205 bbox results');

  el('previous-result-page').focus();
  el('previous-result-page').click();
  replyPage();
  assert.equal(getPath(0), '$.features[0]');
  assert.equal(document.activeElement, list);
  edit([3, 4]);
  assert.equal(list.children.length, 0);
  assert.equal(el('result-pagination').hidden, true);
  assert.equal(el('extent-preview').hidden, true);
});

test('locates the first and last previews on a single results page', async (t) => {
  const { el, edit, workers } = await openApp(t);
  const list = el('row-list');
  const locate = el('locate-preview-row');
  edit([2, 3]);
  el('analyze-button').click();
  const worker = workers[0];
  manyResults(worker, 100);
  assert.equal(el('result-pagination').hidden, true);
  assert.equal(el('preview-path').textContent, '$.features[99]');
  assert.equal(locate.hidden, false);
  locate.click();
  assert.equal(document.activeElement, list.children[99]);

  const first = list.children[0];
  const actions = first.children.find(child => child.className === 'row-actions');
  actions.children.find(button => button.className === 'row-inspect').click();
  assert.equal(el('preview-path').textContent, '$.features[0]');
  locate.click();
  assert.equal(document.activeElement, first);
  assert.equal(worker.messages.length, 1);

  el('analyze-button').click();
  assert.equal(locate.hidden, true);
  manyResults(worker, 1);
  assert.equal(el('extent-preview').hidden, false);
  assert.equal(locate.hidden, true);

  el('analyze-button').click();
  edit([5, 6]);
  manyResults(worker, 100);
  assert.equal(worker.terminated, true);
  assert.equal(el('extent-preview').hidden, true);
  assert.equal(locate.hidden, true);
});

test('only a pending page for the current analysis can update the result list', async (t) => {
  const { el, edit, workers } = await openApp(t);
  edit([2, 3]);
  el('analyze-button').click();
  const worker = workers[0];
  const analysis = worker.messages[0];
  const replyPage = manyResults(worker);
  const list = el('row-list');
  const currentPath = () => list.children[0].attributes.get('aria-label');

  el('next-result-page').click();
  const earlier = worker.messages.at(-1);
  el('next-result-page').click();
  const latest = worker.messages.at(-1);
  assert.deepEqual([earlier.page, latest.page], [1, 2]);
  replyPage(latest, { analysisId: analysis.id + 1 });
  assert.equal(currentPath(), '$.features[0]');
  replyPage(latest);
  replyPage(earlier);
  assert.equal(currentPath(), '$.features[200]');

  el('previous-result-page').click();
  const canceled = worker.messages.at(-1);
  el('repair-button').click();
  const repair = worker.messages.at(-1);
  assert.deepEqual(repair, { id: analysis.id + 1, action: 'repair', analysisId: analysis.id, addRoot: false });
  replyPage(canceled);
  assert.equal(currentPath(), '$.features[200]');
  assert.equal(el('repair-button').disabled, true);
  el('previous-result-page').click();
  replyPage();
  assert.equal(currentPath(), '$.features[100]');
  assert.equal(el('repair-button').disabled, true);
  worker.reply({ id: repair.id, action: 'repaired', text: '{}', changed: 1 });
  assert.equal(el('output-panel').hidden, false);

  el('result-page-number').value = '3';
  el('result-page-form').dispatchEvent(new Event('submit', { cancelable: true }));
  const abandoned = worker.messages.at(-1);
  assert.equal(abandoned.page, 2);
  el('previous-result-page').click();
  assert.equal(worker.messages.at(-1), abandoned);
  assert.equal(el('result-page-number').value, '2');
  replyPage(abandoned);
  assert.equal(currentPath(), '$.features[100]');

  el('previous-result-page').click();
  const stale = worker.messages.at(-1);
  el('analyze-button').click();
  const nextAnalysis = worker.messages.at(-1);
  assert.equal(workers.length, 1);
  replyPage(stale);
  assert.equal(list.children.length, 0);
  const nextReply = manyResults(worker);
  assert.equal(nextAnalysis.id, repair.id + 1);
  replyPage(stale);
  assert.equal(currentPath(), '$.features[0]');
  el('next-result-page').click();
  const invalidated = worker.messages.at(-1);
  edit([5, 6]);
  nextReply(invalidated);
  assert.equal(list.children.length, 0);
  assert.equal(el('result-content').hidden, true);
});

test('labels mixed dimensions and offers repair of declared boxes only', async (t) => {
  const { el, edit, workers } = await openApp(t);
  edit([1, 2]);
  el('analyze-button').click();
  const worker = workers[0];
  const request = worker.messages[0];
  const rows = [[1, 2, 1, 2], [3, 4, 50, 3, 4, 50]].map((computed) => ({
    path: '$.features',
    declared: null,
    computed,
    status: 'different',
    reason: 'malformed',
  }));
  worker.reply({
    ...analyzed(request.id, null),
    positions: 2,
    dimensions: null,
    rows,
    rowCount: rows.length,
    differences: rows.length,
  });

  assert.equal(el('result-caption').textContent, 'Mixed 2D and 3D GeoJSON');
  assert.equal(el('mixed-dimensions-note').hidden, false);
  assert.equal(el('add-root-button').hidden, true);
  assert.equal(el('repair-button').hidden, false);
  assert.equal(el('row-list').children.length, 2);
  el('repair-button').click();
  const repair = worker.messages.at(-1);
  assert.equal(repair.action, 'repair');
  assert.equal(repair.addRoot, false);
});

test('a file without declared bounds shows the calculated root box for copying and clears it on edit', async (t) => {
  const { el, edit, workers } = await openApp(t);
  edit([12, 55]);
  el('analyze-button').click();
  const worker = workers[0];
  worker.reply(analyzed(worker.messages.at(-1).id, [12, 55, 12, 55]));
  const root = el('no-bbox-note');
  assert.equal(root.hidden, false);
  assert.equal(root.children[1].textContent, '[12, 55, 12, 55]');
  assert.equal(root.children[2].children[0].attributes.get('aria-label'), 'Copy calculated bbox for $');
  assert.equal(el('box-count').textContent, '0');
  edit([5, 6]);
  assert.deepEqual(root.children, []);
  el('analyze-button').click();
  const next = workers.at(-1);
  next.reply(analyzed(next.messages.at(-1).id, null));
  assert.equal(root.hidden, true);
});
