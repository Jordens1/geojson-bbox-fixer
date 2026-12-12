import { analyzeText, repairAnalysis } from './engine.js';

const ROWS_PER_PAGE = 100;
let current = null;
let currentId = null;

function resultRow({ path, declared, computed, status, reason }) {
  // The ninth entry only tells the result display to show an ellipsis.
  const displayedDeclaration = Array.isArray(declared)
    ? declared.slice(0, 9).map((value) => Number.isFinite(value) ? value : null)
    : null;
  return { path, declared: displayedDeclaration, computed, status, reason };
}

function resultPage(rows, page) {
  const start = page * ROWS_PER_PAGE;
  return rows.slice(start, start + ROWS_PER_PAGE).map(resultRow);
}

function defaultPreview(rows) {
  const firstDifference = rows.findIndex((row) => row.status === 'different' && row.computed);
  const index = firstDifference < 0 ? rows.findIndex((row) => row.computed) : firstDifference;
  return index < 0 ? null : { index, row: resultRow(rows[index]) };
}

self.onmessage = ({ data }) => {
  const { id, action } = data;
  try {
    if (action === 'analyze') {
      current = null;
      currentId = null;
      current = analyzeText(data.text);
      currentId = id;
      self.postMessage({
        id,
        action: 'analyzed',
        rows: resultPage(current.rows, 0),
        rowCount: current.rows.length,
        pageSize: ROWS_PER_PAGE,
        preview: defaultPreview(current.rows),
        rootBox: current.rootBox,
        rootMissing: current.rootMissing,
        positions: current.positions,
        dimensions: current.dimensions,
        differences: current.differences,
        uncheckable: current.uncheckable,
      });
    } else if (action === 'page') {
      const { analysisId, requestId, page } = data;
      if (!current || currentId !== analysisId || !Number.isInteger(page)
        || page < 0 || page >= Math.ceil(current.rows.length / ROWS_PER_PAGE)) return;
      self.postMessage({ action: 'page', analysisId, requestId, page, rows: resultPage(current.rows, page) });
    } else if (action === 'repair') {
      if (!current || currentId !== data.analysisId) throw new Error('The input changed. Analyze it again before repairing.');
      const { text, changed, overImportSize, overImportContainerCount } = repairAnalysis(current, {
        addRoot: Boolean(data.addRoot),
        includeDocument: false,
      });
      self.postMessage({ id, action: 'repaired', text, changed, overImportSize, overImportContainerCount });
    }
  } catch (error) {
    self.postMessage({ id, action: 'error', message: error.message || 'Unable to process this GeoJSON.', path: error.path || '$' });
  }
};
