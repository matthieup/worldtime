// Search, country zones and clock offsets shared by the Node host (server.js)
// and the Cloudflare Worker (worker/index.js), so both surfaces rank matches
// identically.

export const norm = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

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

const dtfCache = new Map();

export function offsetMinutes(tz, date = new Date()) {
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

export function createWorldtime({ cities, countries, countryNames = {} }) {
  const countryById = new Map(countries.map((c) => [c.id, c]));

  const indexedCountries = countries.map((c) => ({
    country: c,
    keys: [norm(c.name), ...c.aliases.map(norm), c.id.toLowerCase()].filter(Boolean),
  }));

  const indexedCities = cities.map((c) => ({
    city: c,
    name: norm(c.name),
    ascii: norm(c.ascii),
  }));

  const citiesByCountry = new Map();
  for (const c of cities) {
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

  function countryInfo(id) {
    const country = countryById.get(id);
    if (!country) return null;
    const info = zonesFor(id);
    return {
      country: { id: country.id, name: country.name, center: country.center, hasShape: country.polys.length > 0 },
      zones: info.zones,
      zoneCount: info.total,
      cityCount: info.cities,
    };
  }

  return { search, countryInfo, countryById, citiesByCountry };
}