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
for (const file of ['favicon.svg', 'favicon.png', 'bbox-example.png', '_headers', '_redirects', 'robots.txt', 'sitemap.xml']) {
  await cp(join(root, file), join(output, file));
}

const mapFile = await writeAsset('map.js', await readSource('bbox-map/map.js'));
const mapStyle = await writeAsset('map.css', await readSource('bbox-map/map.css'));
const landFile = await writeAsset('world.svg', await readSource('bbox-map/world.svg'));
const preview = replaceRequired(await readSource('src/preview.js'), "from '../bbox-map/map.js'", `from './${mapFile}'`);
const previewFile = await writeAsset('preview.js', preview);
const engineFile = await writeAsset('engine.js', await readSource('src/engine.js'));

const worker = replaceRequired(await readSource('src/worker.js'), "from './engine.js'", `from './${engineFile}'`);
const workerFile = await writeAsset('worker.js', worker);

let app = replaceRequired(await readSource('src/app.js'), "from './engine.js'", `from './${engineFile}'`);
app = replaceRequired(app, "new URL('./worker.js', import.meta.url)", `new URL('./${workerFile}', import.meta.url)`);
app = replaceRequired(app, "import('./preview.js')", `import('./${previewFile}')`);
const appFile = await writeAsset('app.js', app);

const stylesFile = await writeAsset('styles.css', await readSource('styles.css'));
const styleLink = `href="/assets/${stylesFile}"`;
for (const page of ['index.html', 'geojson-bbox-format/index.html', 'bbox-map/index.html', '404.html']) {
  let html = replaceRequired(await readSource(page), 'href="/styles.css"', styleLink);
  if (page === 'index.html') {
    html = replaceRequired(html, 'src="./src/app.js"', `src="/assets/${appFile}"`);
    html = replaceRequired(html, 'data-src="/bbox-map/world.svg"', `data-src="/assets/${landFile}"`);
  } else if (page === 'bbox-map/index.html') {
    html = replaceRequired(html, 'src="/bbox-map/map.js"', `src="/assets/${mapFile}"`);
    html = replaceRequired(html, 'href="/bbox-map/map.css"', `href="/assets/${mapStyle}"`);
    html = replaceRequired(html, 'href="/bbox-map/world.svg"', `href="/assets/${landFile}"`);
  }
  const destination = join(output, page);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, html);
}
process.stdout.write('Static site built in dist/\n');
