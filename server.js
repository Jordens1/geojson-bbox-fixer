import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = dirname(fileURLToPath(import.meta.url));
const servingDist = process.argv.includes('--dist');
const root = servingDist ? join(project, 'dist') : project;
const port = Number(process.env.PORT || 8788);
const host = process.env.BBOX_HOST || '127.0.0.1';
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
};
const pages = new Map([['/', 'index.html'], ['/geojson-bbox-format/', 'geojson-bbox-format/index.html'], ['/bbox-map/', 'bbox-map/index.html']]);
const assets = new Set([
  '/styles.css', '/batch.css', '/iceland.svg', '/bbox-example.png', '/robots.txt', '/sitemap.xml',
  '/favicon.svg', '/favicon.png', '/favicon.ico', '/apple-touch-icon.png',
  '/src/app.js', '/src/preview.js', '/src/worker.js', '/src/engine.js', '/src/batch.js', '/src/batch-worker.js',
  '/src/queue.js', '/src/formats.js', '/src/export.js', '/src/converter.js',
  '/bbox-map/map.css', '/bbox-map/converter.css', '/bbox-map/map.js', '/bbox-map/world.svg',
]);
const versionedAssetPath = /^\/assets\/(?:(?:app|worker|engine|map|preview|batch|batch-worker|queue|formats|export|converter)\.[a-f0-9]{12}\.js|(?:styles|map|batch|converter)\.[a-f0-9]{12}\.css|(?:world|iceland)\.[a-f0-9]{12}\.svg)$/;
const redirects = new Map([
  ['/index.html', '/'], ['/geojson-bbox-mismatch-fixer', '/'], ['/geojson-bbox-mismatch-fixer/', '/'],
  ['/geojson-bbox-format', '/geojson-bbox-format/'], ['/geojson-bbox-format/index.html', '/geojson-bbox-format/'],
  ['/bbox-map', '/bbox-map/'], ['/bbox-map/index.html', '/bbox-map/'],
]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'none'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', csp);
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const url = new URL(request.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const destination = redirects.get(pathname);
    if (destination) {
      response.writeHead(301, { Location: destination + url.search }).end();
      return;
    }
    const asset = pathname.replace(/^\/geojson-bbox-mismatch-fixer\//, '/');
    const versioned = servingDist && versionedAssetPath.test(pathname);
    const file = pages.get(pathname) ?? (versioned || assets.has(asset) ? asset.slice(1) : undefined);
    const relative = file ?? '404.html';
    const body = await readFile(join(root, relative));
    const cacheControl = versioned ? 'public, max-age=31536000, immutable' : 'no-store';
    response.writeHead(file ? 200 : 404, { 'Content-Type': types[extname(relative)], 'Cache-Control': cacheControl });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}).listen(port, host, () => {
  process.stdout.write('GeoJSON bbox fixer: http://' + host + ':' + port + '/\n');
});
