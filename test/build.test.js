import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const root = new URL('../', import.meta.url);
const sources = [
  'build.js', 'package.json', 'index.html', '404.html', 'styles.css', 'src', 'geojson-bbox-format', 'bbox-map',
  '_headers', '_redirects', 'robots.txt', 'sitemap.xml', 'favicon.svg', 'favicon.png', 'bbox-example.png',
];

test('publishes coherent versioned assets and the canonical page set', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'bbox-build-test-'));
  try {
    await Promise.all(sources.map((source) => cp(new URL(source, root), join(fixture, source), { recursive: true })));
    const build = () => execFileSync(process.execPath, ['build.js'], { cwd: fixture });
    const read = (path) => readFile(join(fixture, 'dist', path), 'utf8');

    async function readAsset(path) {
      assert.match(path, /^\/assets\/[a-z]+\.[0-9a-f]{12}\.(js|css|svg)$/);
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
      for (const html of [home, guide, map, missing]) assert.match(html, /<html lang="en">/);
      assert.match(headers, /^\/assets\/\*\n  Cache-Control: public, max-age=31536000, immutable$/m);
      assert.match(headers, /^\/geojson-bbox-format\/\n  Cache-Control: no-cache$/m);

      const guideLinks = [...home.matchAll(/<a\b([^>]*?\bhref="\/geojson-bbox-format\/"[^>]*)>([^<]+)<\/a>/g)];
      assert.equal(guideLinks.length, 2);
      for (const [, attributes, label] of guideLinks) {
        assert.match(attributes, /\btarget="_blank"/);
        assert.match(attributes, /\brel="noopener"/);
        assert.match(label, /\(new tab\)$/);
      }
      assert.match(guide, /<a href="\/#workflow">Open checker<\/a>/);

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
      return { styles, app, worker, engine };
    }

    build();
    const first = await inspectBuild();
    await appendFile(join(fixture, 'src/engine.js'), '\n// next synthetic release\n');
    build();
    const second = await inspectBuild();
    for (const asset of ['app', 'worker', 'engine']) {
      assert.notEqual(second[asset], first[asset]);
      await assert.rejects(read(first[asset]), { code: 'ENOENT' });
    }
    assert.equal(second.styles, first.styles);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
