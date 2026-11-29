#!/usr/bin/env node
// World Time — static host plus two JSON endpoints. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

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

const norm = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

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
const countryById = new Map(countries.map((c) => [c.id, c]));
const countryNames = cityDoc.countryNames || {};

const indexedCountries = countries.map((c) => ({
  country: c,
  keys: [norm(c.name), ...c.aliases.map(norm), c.id.toLowerCase()].filter(Boolean),
}));

const indexedCities = cityDoc.cities.map((c) => ({
  city: c,
  name: norm(c.name),
  ascii: norm(c.ascii),
}));

const citiesByCountry = new Map();
for (const c of cityDoc.cities) {
  let list = citiesByCountry.get(c.cc);
  if (!list) citiesByCountry.set(c.cc, (list = []));
  list.push(c);
}

const describeCity = (c) => ({
  id: c.id,
  name: c.name,
  country: c.cc,
  countryName: countryNames[c.cc] || c.cc,
  region: c.region || '',
  lat: c.lat,
  lon: c.lon,
  tz: c.tz,
  pop: c.pop,
  capital: !!c.capital,
});

// ---------------------------------------------------------------- search

function rank(keys, q) {
  let best = -1;
  for (const key of keys) {
    let r;
    if (key === q) r = 0;
    else if (key.startsWith(q)) r = 1;
    else if (key.includes(` ${q}`)) r = 2;
    else if (key.includes(q)) r = 3;
    else continue;
    if (best < 0 || r < best) best = r;
  }
  return best;
}

/**
 * GeoNames carries districts of big cities as separate places ("Paris 15
 * Vaugirard", "New York Mills"). When the parent city is also a hit, keep the
 * parent only.
 */
function pruneSubPlaces(hits) {
  const kept = [];
  for (const hit of hits) {
    const name = norm(hit.c.name);
    const isChild = kept.some(
      (parent) =>
        parent.c.cc === hit.c.cc &&
        parent.c.pop >= hit.c.pop &&
        name.startsWith(`${norm(parent.c.name)} `),
    );
    if (!isChild) kept.push(hit);
  }
  return kept;
}

function search(q, limit) {
  const query = norm(q);
  if (!query) return { countries: [], cities: [] };

  const countryHits = [];
  for (const entry of indexedCountries) {
    const r = rank(entry.keys, query);
    if (r >= 0) countryHits.push({ r, c: entry.country });
  }
  countryHits.sort((a, b) => a.r - b.r || b.c.pop - a.c.pop || a.c.name.localeCompare(b.c.name));

  const cityHits = [];
  for (const entry of indexedCities) {
    const r = rank([entry.name, entry.ascii], query);
    if (r >= 0) cityHits.push({ r, c: entry.city });
  }
  cityHits.sort((a, b) => a.r - b.r || b.c.pop - a.c.pop || a.c.name.localeCompare(b.c.name));

  const countryLimit = Math.min(6, limit);
  const cityLimit = Math.max(limit, 8);
  return {
    countries: countryHits.slice(0, countryLimit).map((h) => ({
      id: h.c.id,
      name: h.c.name,
      center: h.c.center,
      hasShape: h.c.polys.length > 0,
      pop: h.c.pop,
      cityCount: (citiesByCountry.get(h.c.id) || []).length,
    })),
    cities: pruneSubPlaces(cityHits.slice(0, 60))
      .slice(0, cityLimit)
      .map((h) => describeCity(h.c)),
  };
}

// Distinct zones for a country, each represented by its largest city, ordered
// by current UTC offset so the card reads like a real time-zone list.
function zonesFor(id, max = 8) {
  const list = citiesByCountry.get(id) || [];
  const byZone = new Map();
  for (const c of list) if (!byZone.has(c.tz)) byZone.set(c.tz, c);
  const zones = [...byZone.values()].map((c) => ({
    tz: c.tz,
    city: c.name,
    cityId: c.id,
    lat: c.lat,
    lon: c.lon,
  }));
  zones.sort((a, b) => offsetMinutes(a.tz) - offsetMinutes(b.tz) || a.city.localeCompare(b.city));
  return { zones: zones.slice(0, max), total: zones.length, cities: list.length };
}

const dtfCache = new Map();
function offsetMinutes(tz, date = new Date()) {
  let dtf = dtfCache.get(tz);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dtfCache.set(tz, dtf);
  }
  const p = {};
  for (const part of dtf.formatToParts(date)) p[part.type] = part.value;
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUTC - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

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
      sendJson(res, 200, search(q, limit), req);
      return;
    }

    if (route.startsWith('/api/country/')) {
      const id = decodeURIComponent(route.slice('/api/country/'.length)).toUpperCase();
      const country = countryById.get(id);
      if (!country) {
        sendJson(res, 404, { error: 'unknown country' }, req);
        return;
      }
      const info = zonesFor(id);
      sendJson(
        res,
        200,
        {
          country: { id: country.id, name: country.name, center: country.center, hasShape: country.polys.length > 0 },
          zones: info.zones,
          zoneCount: info.total,
          cityCount: info.cities,
        },
        req,
      );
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
