import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const output = join(root, 'dist');
const fingerprint = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);
const readSource = (path) => readFile(join(root, path), 'utf8');
function replaceRequired(source, oldValue, newValue) {
  if (!source.includes(oldValue)) throw new Error(`Build reference not found: ${oldValue}`);
  return source.replace(oldValue, newValue);
}

async function writeAsset(path, content) {
  const { name, ext } = parse(path);
  const filename = `${name}.${fingerprint(content)}${ext}`;
  await writeFile(join(output, 'assets', filename), content);
  return filename;
}

await rm(output, { recursive: true, force: true });
await mkdir(join(output, 'assets'), { recursive: true });
for (const file of [
  'favicon.svg', 'favicon.png', 'favicon.ico', 'apple-touch-icon.png', 'bbox-example.png',
  '_headers', '_redirects', 'robots.txt', 'sitemap.xml',
]) {
  await cp(join(root, file), join(output, file));
}

const plateFile = await writeAsset('iceland.svg', await readSource('iceland.svg'));
const mapFile = await writeAsset('map.js', await readSource('bbox-map/map.js'));
const mapStyle = await writeAsset('map.css', await readSource('bbox-map/map.css'));
const landFile = await writeAsset('world.svg', await readSource('bbox-map/world.svg'));
// Emit dependencies first, then include their content hashes in every importing file.
const exportsByPath = new Map([['../bbox-map/map.js', mapFile]]);
async function moduleAsset(name, dependencies = []) {
  let source = await readSource('src/' + name + '.js');
  for (const path of dependencies) {
    const filename = exportsByPath.get(path);
    if (!filename) throw new Error('Unbuilt asset: ' + path);
    source = replaceRequired(source, "'" + path + "'", "'./" + filename + "'");
  }
  const file = await writeAsset(name + '.js', source);
  exportsByPath.set('./' + name + '.js', file);
  return file;
}
await moduleAsset('engine');
await moduleAsset('worker', ['./engine.js']);
await moduleAsset('formats', ['../bbox-map/map.js']);
await moduleAsset('export', ['./formats.js']);
await moduleAsset('preview', ['../bbox-map/map.js', './export.js']);
await moduleAsset('batch', ['./engine.js']);
await moduleAsset('batch-worker', ['./batch.js']);
await moduleAsset('queue', ['./batch.js', './export.js', './formats.js', './preview.js', './batch-worker.js']);
const converterFile = await moduleAsset('converter', ['./formats.js', './export.js']);
const appFile = await moduleAsset('app', ['./engine.js', './worker.js', './preview.js', './queue.js']);
const batchStyle = await writeAsset('batch.css', await readSource('batch.css'));
const converterStyle = await writeAsset('converter.css', await readSource('bbox-map/converter.css'));

const stylesFile = await writeAsset('styles.css', await readSource('styles.css'));
const styleLink = `href="/assets/${stylesFile}"`;
for (const page of ['index.html', 'geojson-bbox-format/index.html', 'bbox-map/index.html', '404.html']) {
  let html = replaceRequired(await readSource(page), 'href="/styles.css"', styleLink);
  if (page === 'index.html') {
    html = replaceRequired(html, 'src="/iceland.svg"', `src="/assets/${plateFile}"`);
    html = replaceRequired(html, 'href="/batch.css"', `href="/assets/${batchStyle}"`);
    html = replaceRequired(html, 'src="./src/app.js"', `src="/assets/${appFile}"`);
    html = replaceRequired(html, 'data-src="/bbox-map/world.svg"', `data-src="/assets/${landFile}"`);
  } else if (page === 'bbox-map/index.html') {
    html = replaceRequired(html, 'href="/bbox-map/converter.css"', `href="/assets/${converterStyle}"`);
    html = replaceRequired(html, 'src="/src/converter.js"', `src="/assets/${converterFile}"`);
    html = replaceRequired(html, 'src="/bbox-map/map.js"', `src="/assets/${mapFile}"`);
    html = replaceRequired(html, 'href="/bbox-map/map.css"', `href="/assets/${mapStyle}"`);
    html = replaceRequired(html, 'href="/bbox-map/world.svg"', `href="/assets/${landFile}"`);
  }
  const destination = join(output, page);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, html);
}
process.stdout.write('Static site built in dist/\n');
