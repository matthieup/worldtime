// Cloudflare Worker: serves /api/search and /api/country/:id, everything else
// falls through to the static assets in public/ (wrangler assets binding).
import { createWorldtime } from '../lib/search.js';

const FIELDS = ['id', 'name', 'ascii', 'cc', 'region', 'lat', 'lon', 'tz', 'pop', 'capital'];

let ready;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function assetJson(env, url, path) {
  const res = await env.ASSETS.fetch(new URL(path, url));
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

/** Lazily load the datasets once per isolate; the index is immutable. */
function worldtime(env, url) {
  if (!ready) {
    ready = (async () => {
      const [citiesDoc, countriesDoc] = await Promise.all([
        assetJson(env, url, '/data/cities-index.json'),
        assetJson(env, url, '/data/countries.json'),
      ]);
      const cities = citiesDoc.cities.map((row) => {
        const c = {};
        for (let i = 0; i < FIELDS.length; i++) c[FIELDS[i]] = row[i];
        c.ascii ||= c.name;
        c.capital = !!c.capital;
        return c;
      });
      return createWorldtime({
        cities,
        countries: countriesDoc.countries,
        countryNames: citiesDoc.countryNames || {},
      });
    })().catch((err) => {
      ready = undefined;
      throw err;
    });
  }
  return ready;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = url.pathname;

    if (!route.startsWith('/api/')) return env.ASSETS.fetch(request);

    try {
      const index = await worldtime(env, url);

      if (route === '/api/search') {
        const q = url.searchParams.get('q') || '';
        const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit')) || 5));
        return json(index.search(q, limit));
      }

      if (route.startsWith('/api/country/')) {
        const id = decodeURIComponent(route.slice('/api/country/'.length)).toUpperCase();
        const info = index.countryInfo(id);
        if (!info) return json({ error: 'unknown country' }, 404);
        return json(info);
      }

      return json({ error: 'not found' }, 404);
    } catch (err) {
      return json({ error: 'internal error', detail: String(err && err.message) }, 500);
    }
  },
};