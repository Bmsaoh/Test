import { createServer } from 'node:http';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join, extname, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const projectRoot = resolve(process.cwd());
const root = resolve(projectRoot, 'dist');
const port = Number(process.env.PORT || 3000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.glb', '.gltf']);

/** @type {Map<string, { mtimeMs: number, raw: Buffer, gz: Buffer | null }>} */
const cache = new Map();

async function loadFile(path) {
  const info = await stat(path);
  if (!info.isFile()) return null;
  const key = path;
  const hit = cache.get(key);
  if (hit && hit.mtimeMs === info.mtimeMs) return hit;
  const raw = await readFile(path);
  const ext = extname(path).toLowerCase();
  const gz = COMPRESSIBLE.has(ext) && raw.length > 1024 ? gzipSync(raw, { level: 6 }) : null;
  const entry = { mtimeMs: info.mtimeMs, raw, gz };
  cache.set(key, entry);
  return entry;
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end('Method not allowed');
      return;
    }
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/__health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, app: 'apex-gp' }));
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const safeRel = normalize(rel).replace(/^(\.\.[/\\])+/, '');
    let filePath = resolve(root, '.' + sep + safeRel);
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    let entry = await loadFile(filePath).catch(() => null);
    if (!entry) {
      // SPA fallback for unknown, extension-less paths
      if (!extname(filePath)) {
        filePath = join(root, 'index.html');
        entry = await loadFile(filePath).catch(() => null);
      }
    }
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    };
    const acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    if (acceptsGzip && entry.gz) {
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      headers['Content-Length'] = entry.gz.length;
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : entry.gz);
    } else {
      headers['Content-Length'] = entry.raw.length;
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : entry.raw);
    }
  } catch (err) {
    console.error('Request error', err);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal error');
  }
});

server.listen(port, '0.0.0.0', async () => {
  console.log(`Apex GP preview server listening on http://0.0.0.0:${port} (serving ${root})`);
  const webDir = process.env.OPENCODE_WEB_DIR;
  if (webDir) {
    try {
      await mkdir(webDir, { recursive: true });
      await writeFile(join(webDir, 'deployment-output.json'), JSON.stringify({ project: projectRoot, directory: root }));
    } catch (err) {
      console.warn('Could not write deployment-output.json:', err.message);
    }
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
