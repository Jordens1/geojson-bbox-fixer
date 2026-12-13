import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const root = new URL('../', import.meta.url);
const sources = [
  'build.js', 'package.json', 'index.html', '404.html', 'styles.css', 'batch.css', 'src', 'geojson-bbox-format', 'bbox-map',
  '_headers', '_redirects', 'robots.txt', 'sitemap.xml', 'favicon.svg', 'favicon.png', 'favicon.ico',
  'apple-touch-icon.png', 'bbox-example.png', 'iceland.svg',
];

test('icon fallbacks cover browser tabs, search and home screens', async () => {
  for (const [file, size] of [['favicon.png', 96], ['apple-touch-icon.png', 180]]) {
    const png = await readFile(new URL(file, root));
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size]);
  }
  const ico = await readFile(new URL('favicon.ico', root));
  assert.equal(ico.readUInt16LE(2), 1);
  const entries = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => 6 + 16 * i);
  assert.deepEqual(entries.map((start) => [ico[start], ico[start + 1]]), [[16, 16], [32, 32], [48, 48]]);
});

test('publishes coherent versioned assets and the canonical page set', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'bbox-build-test-'));
  try {
    await Promise.all(sources.map((source) => cp(new URL(source, root), join(fixture, source), { recursive: true })));
    const build = () => execFileSync(process.execPath, ['build.js'], { cwd: fixture });
    const read = (path) => readFile(join(fixture, 'dist', path), 'utf8');

    async function readAsset(path) {
      assert.match(path, /^\/assets\/[a-z-]+\.[0-9a-f]{12}\.(js|css|svg)$/);
      const content = await read(path);
      const hash = createHash('sha256').update(content).digest('hex').slice(0, 12);
      assert.equal(basename(path).split('.')[1], hash);
      return content;
    }

    async function inspectBuild() {
      const [home, guide, map, missing, sitemap, robots, headers] = await Promise.all(
        ['index.html', 'geojson-bbox-format/index.html', 'bbox-map/index.html', '404.html', 'sitemap.xml', 'robots.txt', '_headers'].map(read),
      );
      const canonical = [home, guide, map].map((html) => html.match(/rel="canonical" href="([^"]+)"/)?.[1]);
      assert.deepEqual(canonical, ['https://bboxfixer.com/', 'https://bboxfixer.com/geojson-bbox-format/', 'https://bboxfixer.com/bbox-map/']);
      assert.deepEqual(Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (entry) => entry[1]), canonical);
      assert.match(robots, /^Sitemap: https:\/\/bboxfixer\.com\/sitemap\.xml$/m);
      for (const html of [home, guide, map, missing]) {
        assert.match(html, /<html lang="en">/);
        assert.ok(html.includes('rel="icon" href="/favicon.png" type="image/png" sizes="96x96"'));
        assert.ok(html.includes('rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any"'));
        assert.ok(html.includes('rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180"'));
      }
      for (const file of ['favicon.png', 'favicon.svg', 'favicon.ico', 'apple-touch-icon.png']) {
        assert.deepEqual(await readFile(join(fixture, 'dist', file)), await readFile(new URL(file, root)));
      }
      assert.match(headers, /^\/assets\/\*\n  Cache-Control: public, max-age=31536000, immutable$/m);
      assert.match(headers, /^\/geojson-bbox-format\/\n  Cache-Control: no-cache$/m);

      const guideLinks = [...home.matchAll(/<a\b([^>]*?\bhref="\/geojson-bbox-format\/"[^>]*)>([^<]+)<\/a>/g)];
      assert.equal(guideLinks.length, 2);
      for (const [, attributes] of guideLinks) {
        assert.match(attributes, /\btarget="_blank"/);
        assert.match(attributes, /\brel="noopener"/);
        assert.match(attributes, /aria-label="[^"]+\(new tab\)"/);
      }
      assert.match(guide, /<a href="\/#workflow">Checker<\/a>/);
      const plate = home.match(/src="(\/assets\/iceland[.][0-9a-f]{12}[.]svg)"/)[1];
      assert.match(await readAsset(plate), /Iceland/);
      for (const html of [home, map, guide]) {
        assert.match(html, /<a [^>]*aria-current="page"/);
        assert.match(html, /class="brand"/);
      }

      for (const page of [home, guide]) assert.ok(page.includes('href="/bbox-map/'));
      for (const page of [home, guide, map]) {
        assert.equal([...page.matchAll(/<h1[ >]/g)].length, 1);
        assert.doesNotMatch(page, /noindex/i);
        const apps = page.match(/"@type":"WebApplication"/g) ?? [];
        assert.equal(apps.length, page === guide ? 0 : 1);
        for (const [, json] of page.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)) {
          assert.equal(JSON.parse(json).url, page.match(/rel="canonical" href="([^"]+)"/)[1]);
        }
      }
      const mapAssets = [...map.matchAll(/(?:href|src)="(\/assets\/(?:map|world)\.[^"]+)"/g)];
      assert.equal(mapAssets.length, 3);
      for (const [, url] of mapAssets) await readAsset(url);

      const styles = home.match(/rel="stylesheet" href="([^"]+)"/)[1];
      for (const html of [guide, map, missing]) assert.ok(html.includes(`href="${styles}"`));
      await readAsset(styles);

      const app = home.match(/<script type="module" src="([^"]+)"/)[1];
      const appScript = await readAsset(app);
      const appUrl = new URL(app, canonical[0]);
      const worker = new URL(appScript.match(/new URL\('([^']+)'/)[1], appUrl).pathname;
      const engine = new URL(appScript.match(/from '([^']+)'/)[1], appUrl).pathname;
      const preview = new URL(appScript.match(/import\('([^']+)'\)/)[1], appUrl).pathname;
      const previewScript = await readAsset(preview);
      assert.ok(previewScript.includes("from './" + basename(mapAssets.find(([, url]) => url.endsWith('.js'))[1]) + "'"));
      assert.ok(home.includes('data-src="' + mapAssets.find(([, url]) => url.endsWith('.svg'))[1] + '"'));
      const workerScript = await readAsset(worker);
      assert.ok(workerScript.includes(`from './${basename(engine)}'`));
      await readAsset(engine);
      const resolve = (script, name) => {
        const file = script.match(new RegExp("'\\./(" + name + "[.][0-9a-f]{12}[.]js)'"))?.[1];
        assert.ok(file, 'Missing built import of ' + name);
        return '/assets/' + file;
      };
      assert.match(home, /id="file-input" type="file" multiple/);
      assert.ok(home.includes('id="batch"') && guide.includes('href="/#batch"'));
      for (const [page, name] of [[home, 'batch'], [map, 'converter']]) {
        await readAsset(page.match(new RegExp('href="(/assets/' + name + '[.][0-9a-f]{12}[.]css)"'))[1]);
      }
      const queue = resolve(appScript, 'queue');
      const queueScript = await readAsset(queue);
      const batchWorker = resolve(queueScript, 'batch-worker');
      const batch = resolve(queueScript, 'batch');
      assert.equal(resolve(await readAsset(batchWorker), 'batch'), batch);
      assert.equal(resolve(await readAsset(batch), 'engine'), engine);
      assert.equal(resolve(queueScript, 'preview'), preview);
      const converter = await readAsset(map.match(/src="(\/assets\/converter[.][0-9a-f]{12}[.]js)"/)[1]);
      const output = resolve(converter, 'export');
      const formats = resolve(converter, 'formats');
      assert.equal(resolve(queueScript, 'export'), output);
      assert.equal(resolve(previewScript, 'export'), output);
      assert.equal(resolve(queueScript, 'formats'), formats);
      assert.equal(resolve(await readAsset(output), 'formats'), formats);
      assert.equal(resolve(await readAsset(formats), 'map'), mapAssets.find(([, url]) => url.endsWith('.js'))[1]);
      return { styles, app, worker, engine, queue, batchWorker, batch };
    }

    build();
    const first = await inspectBuild();
    await appendFile(join(fixture, 'src/engine.js'), '\n// next synthetic release\n');
    build();
    const second = await inspectBuild();
    for (const asset of ['app', 'worker', 'engine', 'queue', 'batchWorker', 'batch']) {
      assert.notEqual(second[asset], first[asset]);
      await assert.rejects(read(first[asset]), { code: 'ENOENT' });
    }
    assert.equal(second.styles, first.styles);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
