import { formats, formatBounds } from './formats.js';

export function populateFormats(select, initial) {
  select.replaceChildren(...formats.map(({ label, id }) => new Option(label, id)));
  select.value = initial;
}

export function downloadFile(blob, name) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

// The checker dialog, map and batch exporter share the same serializers.
export function bindExport({ select, copy, save, output, status, hint, title, basename }) {
  let box, revision = 0;
  populateFormats(select, 'geojson');
  function render() {
    revision++;
    const format = formats.find(item => item.id === select.value);
    let text = '', problem = '';
    if (box) {
      try { text = formatBounds(box, format.id); }
      catch (error) { problem = error.message; }
    }
    output.textContent = text;
    status.textContent = '';
    hint.textContent = problem || (box ? format.hint : 'Enter a valid bounding box to convert.');
    hint.classList.toggle('format-warning', Boolean(problem));
    save.disabled = copy.disabled = !text;
    copy.textContent = 'Copy ' + format.label;
    save.textContent = 'Download .' + format.extension;
    if (title) title.textContent = !box ? 'Waiting for coordinates' : !text ? 'No area to export'
      : format.id === 'geojson' ? 'GeoJSON ' + JSON.parse(text).type : format.label;
    save.onclick = !text ? null : () => {
      const blob = new Blob([text], { type: format.mime });
      downloadFile(blob, basename + '.' + format.extension);
    };
    copy.onclick = !text ? null : async () => {
      const current = ++revision;
      try {
        await navigator.clipboard.writeText(text);
        if (current === revision) status.textContent = format.label + ' copied.';
      } catch {
        if (current !== revision) return;
        const range = document.createRange();
        range.selectNodeContents(output);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        status.textContent = 'Clipboard unavailable. Copy the selected text.';
      }
    };
  }
  select.onchange = render;
  return value => {
    box = value;
    render();
  };
}
