import { MAX_INPUT_BYTES, batchError, processBatchText } from './batch.js';

async function processFile({ file, repair, addRoot }) {
  const name = file?.name || '';
  if (!/\.(geojson|json)$/i.test(name)) return batchError(name, 'Choose a .geojson or .json file.');
  if (file.size > MAX_INPUT_BYTES) return batchError(name, 'File exceeds the 5 MiB limit.');
  let bytes;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return batchError(name, 'Unable to read this file.');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return batchError(name, 'Save this file as valid UTF-8 and try again.');
  }
  return processBatchText(name, text, { repair, addRoot });
}

// Even when several files arrive together, keep just one analysis in memory.
let pending = Promise.resolve();
self.onmessage = ({ data }) => {
  pending = pending.then(async () => {
    const result = await processFile(data).catch(() => batchError(data.file?.name || '', 'Unable to process this file.'));
    self.postMessage({ id: data.id, ...result });
  });
  return pending;
};
