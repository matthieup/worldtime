#!/usr/bin/env node
// World Time — static host plus two JSON endpoints. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createWorldtime } from './lib/search.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

// ---------------------------------------------------------------- datasets

const countriesPath = path.join(publicDir, 'data', 'countries.json');
const citiesPath = path.join(root, 'data', 'cities.json');

function loadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`cannot read ${path.relative(root, file)}: ${err.message}`);
    console.error('run `npm run build-data` first.');
    process.exit(1);
  }
}

const countryDoc = loadJson(countriesPath);
const cityDoc = loadJson(citiesPath);

const countries = countryDoc.countries;
const worldtime = createWorldtime({
  cities: cityDoc.cities,
  countries,
  countryNames: cityDoc.countryNames || {},
});

// ---------------------------------------------------------------- responses

function sendJson(res, status, body, req) {
  const buf = Buffer.from(JSON.stringify(body));
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  if (buf.length > 512 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const gz = zlib.gzipSync(buf);
    headers['content-encoding'] = 'gzip';
    headers['content-length'] = gz.length;
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }
  headers['content-length'] = buf.length;
  res.writeHead(status, headers);
  res.end(buf);
}

const gzipCache = new Map();

async function sendFile(res, file, req) {
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag });
    res.end();
    return;
  }
  const headers = {
    'content-type': type,
    etag,
    'cache-control': file.includes(`${path.sep}data${path.sep}`)
      ? 'public, max-age=3600'
      : 'no-cache',
  };
  const compressible = /^(text|application\/(json|manifest))/.test(type) && stat.size > 1024;
  if (compressible && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    let gz = gzipCache.get(file);
    if (!gz || gz.mtimeMs !== stat.mtimeMs) {
      gz = { mtimeMs: stat.mtimeMs, buf: zlib.gzipSync(await fsp.readFile(file)) };
      gzipCache.set(file, gz);
    }
    headers['content-encoding'] = 'gzip';
    headers['content-length'] = gz.buf.length;
    res.writeHead(200, headers);
    res.end(gz.buf);
    return;
  }
  headers['content-length'] = stat.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------- routing

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400).end('400 Bad Request');
    return;
  }
  const route = url.pathname;

  try {
    if (route === '/api/search') {
      const q = url.searchParams.get('q') || '';
      const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit')) || 5));
      sendJson(res, 200, worldtime.search(q, limit), req);
      return;
    }

    if (route.startsWith('/api/country/')) {
      const id = decodeURIComponent(route.slice('/api/country/'.length)).toUpperCase();
      const info = worldtime.countryInfo(id);
      if (!info) {
        sendJson(res, 404, { error: 'unknown country' }, req);
        return;
      }
      sendJson(res, 200, info, req);
      return;
    }

    if (route.startsWith('/api/')) {
      sendJson(res, 404, { error: 'not found' }, req);
      return;
    }

    let rel = decodeURIComponent(route);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(publicDir, path.normalize(rel));
    if (!file.startsWith(publicDir + path.sep) && file !== publicDir) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden');
      return;
    }
    await sendFile(res, file, req);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('500 Internal Server Error');
  }
});

server.listen(port, host, () => {
  const zones = new Set(cityDoc.cities.map((c) => c.tz)).size;
  console.log(`worldtime listening on http://${host}:${port}`);
  console.log(`  ${countries.length} countries, ${cityDoc.cities.length} cities, ${zones} time zones`);
});
