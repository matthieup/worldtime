#!/usr/bin/env node
// Builds the datasets the site needs from public sources:
//   Natural Earth 1:110m country polygons -> public/data/countries.json
//   GeoNames cities15000                   -> data/cities.json (server search index)
//                                          -> public/data/markers.json (globe dots)
// Downloads are cached in .cache/ so re-runs are offline.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(root, '.cache');
const dataDir = path.join(root, 'data');
const publicDataDir = path.join(root, 'public', 'data');

const SOURCES = {
  countries:
    'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson',
  cities: 'https://download.geonames.org/export/dump/cities15000.zip',
  admin1: 'https://download.geonames.org/export/dump/admin1CodesASCII.txt',
  lights:
    'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0' +
    '&LAYERS=VIIRS_CityLights_2012&CRS=EPSG:4326&BBOX=-90,-180,90,180' +
    '&WIDTH=2048&HEIGHT=1024&FORMAT=image/png&TIME=2012-01-01',
};

const EXTRA_ALIASES = {
  US: ['USA', 'United States', 'America', 'U.S.', 'U.S.A.'],
  GB: ['UK', 'U.K.', 'Britain', 'Great Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
  AE: ['UAE', 'Emirates'],
  KR: ['Korea', 'South Korea'],
  KP: ['North Korea'],
  RU: ['Russian Federation'],
  CZ: ['Czech Republic'],
  NL: ['Holland', 'The Netherlands'],
  MM: ['Burma'],
  CI: ['Ivory Coast', "Cote d'Ivoire"],
  CD: ['DRC', 'Democratic Republic of the Congo', 'Zaire'],
  CG: ['Republic of the Congo', 'Congo-Brazzaville'],
  TR: ['Turkiye'],
  SZ: ['Swaziland'],
  MK: ['Macedonia'],
  CV: ['Cabo Verde'],
  TL: ['East Timor'],
  VN: ['Viet Nam'],
  LA: ['Lao'],
  SY: ['Syrian Arab Republic'],
  IR: ['Islamic Republic of Iran'],
  VE: ['Bolivarian Republic of Venezuela'],
  BO: ['Plurinational State of Bolivia'],
  TZ: ['United Republic of Tanzania'],
  MD: ['Republic of Moldova'],
  BN: ['Brunei Darussalam'],
  FM: ['Federated States of Micronesia'],
  PS: ['State of Palestine', 'West Bank', 'Gaza'],
  TW: ['Chinese Taipei', 'Republic of China'],
  VA: ['Vatican', 'Holy See'],
  SS: ['South Sudan'],
  ST: ['Sao Tome and Principe'],
  BA: ['Bosnia and Herzegovina'],
  TT: ['Trinidad and Tobago'],
  KN: ['Saint Kitts and Nevis'],
  VC: ['Saint Vincent and the Grenadines'],
  LC: ['Saint Lucia'],
  AG: ['Antigua and Barbuda'],
  DO: ['Dominican Republic'],
  CF: ['Central African Republic'],
  GQ: ['Equatorial Guinea'],
  GW: ['Guinea-Bissau'],
  PG: ['Papua New Guinea'],
  SB: ['Solomon Islands'],
  MH: ['Marshall Islands'],
  NZ: ['Aotearoa'],
  ZA: ['South Africa', 'RSA'],
};

// Full ISO 3166-1 alpha-2 names. The 1:110m layer drops micro-states and small
// territories, so anything missing there still needs a name for search results.
const FALLBACK_COUNTRY_NAMES = {
  AD: 'Andorra', AE: 'United Arab Emirates', AF: 'Afghanistan', AG: 'Antigua and Barbuda', AI: 'Anguilla',
  AL: 'Albania', AM: 'Armenia', AO: 'Angola', AQ: 'Antarctica', AR: 'Argentina', AS: 'American Samoa',
  AT: 'Austria', AU: 'Australia', AW: 'Aruba', AX: 'Aland Islands', AZ: 'Azerbaijan', BA: 'Bosnia and Herzegovina',
  BB: 'Barbados', BD: 'Bangladesh', BE: 'Belgium', BF: 'Burkina Faso', BG: 'Bulgaria', BH: 'Bahrain',
  BI: 'Burundi', BJ: 'Benin', BL: 'Saint Barthelemy', BM: 'Bermuda', BN: 'Brunei', BO: 'Bolivia',
  BQ: 'Caribbean Netherlands', BR: 'Brazil', BS: 'Bahamas', BT: 'Bhutan', BV: 'Bouvet Island', BW: 'Botswana',
  BY: 'Belarus', BZ: 'Belize', CA: 'Canada', CC: 'Cocos Islands', CD: 'DR Congo', CF: 'Central African Republic',
  CG: 'Congo', CH: 'Switzerland', CI: "Cote d'Ivoire", CK: 'Cook Islands', CL: 'Chile', CM: 'Cameroon',
  CN: 'China', CO: 'Colombia', CR: 'Costa Rica', CU: 'Cuba', CV: 'Cabo Verde', CW: 'Curacao',
  CX: 'Christmas Island', CY: 'Cyprus', CZ: 'Czechia', DE: 'Germany', DJ: 'Djibouti', DK: 'Denmark',
  DM: 'Dominica', DO: 'Dominican Republic', DZ: 'Algeria', EC: 'Ecuador', EE: 'Estonia', EG: 'Egypt',
  EH: 'Western Sahara', ER: 'Eritrea', ES: 'Spain', ET: 'Ethiopia', FI: 'Finland', FJ: 'Fiji',
  FK: 'Falkland Islands', FM: 'Micronesia', FO: 'Faroe Islands', FR: 'France', GA: 'Gabon',
  GB: 'United Kingdom', GD: 'Grenada', GE: 'Georgia', GF: 'French Guiana', GG: 'Guernsey', GH: 'Ghana',
  GI: 'Gibraltar', GL: 'Greenland', GM: 'Gambia', GN: 'Guinea', GP: 'Guadeloupe', GQ: 'Equatorial Guinea',
  GR: 'Greece', GS: 'South Georgia', GT: 'Guatemala', GU: 'Guam', GW: 'Guinea-Bissau', GY: 'Guyana',
  HK: 'Hong Kong', HM: 'Heard Island and McDonald Islands', HN: 'Honduras', HR: 'Croatia', HT: 'Haiti',
  HU: 'Hungary', ID: 'Indonesia', IE: 'Ireland', IL: 'Israel', IM: 'Isle of Man', IN: 'India',
  IO: 'British Indian Ocean Territory', IQ: 'Iraq', IR: 'Iran', IS: 'Iceland', IT: 'Italy', JE: 'Jersey',
  JM: 'Jamaica', JO: 'Jordan', JP: 'Japan', KE: 'Kenya', KG: 'Kyrgyzstan', KH: 'Cambodia', KI: 'Kiribati',
  KM: 'Comoros', KN: 'Saint Kitts and Nevis', KP: 'North Korea', KR: 'South Korea', KW: 'Kuwait',
  KY: 'Cayman Islands', KZ: 'Kazakhstan', LA: 'Laos', LB: 'Lebanon', LC: 'Saint Lucia', LI: 'Liechtenstein',
  LK: 'Sri Lanka', LR: 'Liberia', LS: 'Lesotho', LT: 'Lithuania', LU: 'Luxembourg', LV: 'Latvia',
  LY: 'Libya', MA: 'Morocco', MC: 'Monaco', MD: 'Moldova', ME: 'Montenegro', MF: 'Saint Martin',
  MG: 'Madagascar', MH: 'Marshall Islands', MK: 'North Macedonia', ML: 'Mali', MM: 'Myanmar', MN: 'Mongolia',
  MO: 'Macao', MP: 'Northern Mariana Islands', MQ: 'Martinique', MR: 'Mauritania', MS: 'Montserrat',
  MT: 'Malta', MU: 'Mauritius', MV: 'Maldives', MW: 'Malawi', MX: 'Mexico', MY: 'Malaysia', MZ: 'Mozambique',
  NA: 'Namibia', NC: 'New Caledonia', NE: 'Niger', NF: 'Norfolk Island', NG: 'Nigeria', NI: 'Nicaragua',
  NL: 'Netherlands', NO: 'Norway', NP: 'Nepal', NR: 'Nauru', NU: 'Niue', NZ: 'New Zealand', OM: 'Oman',
  PA: 'Panama', PE: 'Peru', PF: 'French Polynesia', PG: 'Papua New Guinea', PH: 'Philippines', PK: 'Pakistan',
  PL: 'Poland', PM: 'Saint Pierre and Miquelon', PN: 'Pitcairn Islands', PR: 'Puerto Rico', PS: 'Palestine',
  PT: 'Portugal', PW: 'Palau', PY: 'Paraguay', QA: 'Qatar', RE: 'Reunion', RO: 'Romania', RS: 'Serbia',
  RU: 'Russia', RW: 'Rwanda', SA: 'Saudi Arabia', SB: 'Solomon Islands', SC: 'Seychelles', SD: 'Sudan',
  SE: 'Sweden', SG: 'Singapore', SH: 'Saint Helena', SI: 'Slovenia', SJ: 'Svalbard and Jan Mayen',
  SK: 'Slovakia', SL: 'Sierra Leone', SM: 'San Marino', SN: 'Senegal', SO: 'Somalia', SR: 'Suriname',
  SS: 'South Sudan', ST: 'Sao Tome and Principe', SV: 'El Salvador', SX: 'Sint Maarten', SY: 'Syria',
  SZ: 'Eswatini', TC: 'Turks and Caicos Islands', TD: 'Chad', TF: 'French Southern Territories', TG: 'Togo',
  TH: 'Thailand', TJ: 'Tajikistan', TK: 'Tokelau', TL: 'Timor-Leste', TM: 'Turkmenistan', TN: 'Tunisia',
  TO: 'Tonga', TR: 'Turkey', TT: 'Trinidad and Tobago', TV: 'Tuvalu', TW: 'Taiwan', TZ: 'Tanzania',
  UA: 'Ukraine', UG: 'Uganda', UM: 'United States Minor Outlying Islands', US: 'United States',
  UY: 'Uruguay', UZ: 'Uzbekistan', VA: 'Vatican City', VC: 'Saint Vincent and the Grenadines',
  VE: 'Venezuela', VG: 'British Virgin Islands', VI: 'U.S. Virgin Islands', VN: 'Vietnam', VU: 'Vanuatu',
  WF: 'Wallis and Futuna', WS: 'Samoa', XK: 'Kosovo', YE: 'Yemen', YT: 'Mayotte', ZA: 'South Africa',
  ZM: 'Zambia', ZW: 'Zimbabwe',
};

const norm = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const round = (n, d) => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

async function download(key, url) {
  await fs.mkdir(cacheDir, { recursive: true });
  const file = path.join(cacheDir, key);
  try {
    return await fs.readFile(file);
  } catch {}
  process.stdout.write(`  downloading ${url}\n`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(file, buf);
  return buf;
}

// Minimal single-entry ZIP reader (GeoNames ships one .txt per archive).
function unzipFirstEntry(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: end-of-central-directory not found');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip: bad central header');
    entries.push({
      name: buf.toString('utf8', off + 46, off + 46 + buf.readUInt16LE(off + 28)),
      method: buf.readUInt16LE(off + 10),
      compSize: buf.readUInt32LE(off + 20),
      localOff: buf.readUInt32LE(off + 42),
    });
    off += 46 + buf.readUInt16LE(off + 28) + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
  }
  if (!entries.length) throw new Error('zip: no entries');
  const e = entries[0];
  if (buf.readUInt32LE(e.localOff) !== 0x04034b50) throw new Error('zip: bad local header');
  const start = e.localOff + 30 + buf.readUInt16LE(e.localOff + 26) + buf.readUInt16LE(e.localOff + 28);
  const data = buf.subarray(start, start + e.compSize);
  return { name: e.name, data: e.method === 0 ? data : zlib.inflateRawSync(data) };
}

// Signed area + centroid of a lon/lat ring, longitudes unwrapped so rings that
// straddle the antimeridian (Russia, Fiji) stay contiguous.
function ringStats(ring) {
  const n = ring.length;
  let lon = ring[0][0];
  let prev = lon;
  const xs = [lon];
  const ys = [ring[0][1]];
  for (let i = 1; i < n; i++) {
    let l = ring[i][0];
    while (l - prev > 180) l -= 360;
    while (prev - l > 180) l += 360;
    prev = l;
    xs.push(l);
    ys.push(ring[i][1]);
  }
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const cross = xs[j] * ys[i] - xs[i] * ys[j];
    a2 += cross;
    cx += (xs[j] + xs[i]) * cross;
    cy += (ys[j] + ys[i]) * cross;
  }
  if (Math.abs(a2) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx += xs[i];
      sy += ys[i];
    }
    return { area: 0, centroid: [sy / n, sx / n] };
  }
  const cxLon = cx / (3 * a2);
  const cyLat = cy / (3 * a2);
  return { area: Math.abs(a2) / 2, centroid: [cyLat, ((cxLon + 540) % 360) - 180] };
}

async function buildCountries() {
  const raw = await download('ne_110m_countries.geojson', SOURCES.countries);
  const geo = JSON.parse(raw.toString('utf8'));
  const countries = [];
  const nameByCode = new Map();

  for (const f of geo.features) {
    const p = f.properties;
    let id = p.ISO_A2_EH && p.ISO_A2_EH !== '-99' ? p.ISO_A2_EH : p.ISO_A2;
    if (!id || id === '-99') id = p.POSTAL;
    if (!id || id === '-99') continue;
    const name = p.NAME || p.ADMIN;

    const polys = [];
    const geometry = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    let best = null;
    let minLon = 180;
    let maxLon = -180;
    let minLat = 90;
    let maxLat = -90;
    for (const poly of geometry) {
      const rings = [];
      for (const ring of poly) {
        const pts = [];
        for (const [lon, lat] of ring) {
          const x = round(lon, 2);
          const y = round(lat, 2);
          const last = pts[pts.length - 1];
          if (last && last[0] === x && last[1] === y) continue;
          pts.push([x, y]);
        }
        if (pts.length > 2) {
          const first = pts[0];
          const last = pts[pts.length - 1];
          if (first[0] === last[0] && first[1] === last[1]) pts.pop();
        }
        if (pts.length < 3) continue;
        rings.push(pts);
      }
      if (!rings.length) continue;
      for (const pt of rings[0]) {
        if (pt[0] < minLon) minLon = pt[0];
        if (pt[0] > maxLon) maxLon = pt[0];
        if (pt[1] < minLat) minLat = pt[1];
        if (pt[1] > maxLat) maxLat = pt[1];
      }
      const stats = ringStats(rings[0]);
      if (!best || stats.area > best.area) best = stats;
      polys.push(rings.map((r) => r.flat()));
    }
    if (!polys.length) continue;

    const aliases = new Set(
      [p.NAME_LONG, p.NAME_SORT, p.ABBREV, p.POSTAL, p.ISO_A3, p.ISO_N3, p.FIPS_10, ...(EXTRA_ALIASES[id] || [])]
        .filter((s) => s && s !== '-99')
        .map((s) => String(s).trim())
        .filter((s) => s.length > 1),
    );
    for (const alt of String(p.NAME_ALT || '').split(',')) {
      const t = alt.trim();
      if (t.length > 1) aliases.add(t);
    }
    aliases.delete(name);

    nameByCode.set(id, name);
    countries.push({
      id,
      name,
      type: p.TYPE,
      pop: p.POP_EST || 0,
      center: [round(best.centroid[0], 2), round(best.centroid[1], 2)],
      bbox: [minLon, minLat, maxLon, maxLat],
      aliases: [...aliases].sort(),
      polys,
    });
  }

  for (const [code, name] of Object.entries(FALLBACK_COUNTRY_NAMES)) {
    if (!nameByCode.has(code)) nameByCode.set(code, name);
  }

  countries.sort((a, b) => a.name.localeCompare(b.name));
  return { countries, nameByCode };
}

async function buildCities(nameByCode) {
  const zip = await download('cities15000.zip', SOURCES.cities);
  const { data } = unzipFirstEntry(zip);

  const admin1 = new Map();
  try {
    const txt = (await download('admin1CodesASCII.txt', SOURCES.admin1)).toString('utf8');
    for (const line of txt.split('\n')) {
      const c = line.split('\t');
      if (c.length > 1) admin1.set(c[0], c[1]);
    }
  } catch (err) {
    process.stdout.write(`  admin1 lookup unavailable (${err.message}); region names omitted\n`);
  }

  const cities = [];
  const markers = [];
  const missing = new Set();

  for (const line of data.toString('utf8').split('\n')) {
    if (!line) continue;
    const c = line.split('\t');
    if (c.length < 18) continue;
    const name = c[1];
    const ascii = c[2] || name;
    const lat = Number(c[4]);
    const lon = Number(c[5]);
    const feature = c[7];
    const cc = c[8];
    const pop = Number(c[14]) || 0;
    const tz = c[17];
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || !tz || !cc) continue;
    if (!nameByCode.has(cc)) missing.add(cc);
    const region = admin1.get(`${cc}.${c[10]}`) || '';
    const record = {
      id: Number(c[0]),
      name,
      ascii,
      cc,
      region,
      lat: round(lat, 3),
      lon: round(lon, 3),
      tz,
      pop,
      capital: feature === 'PPLC',
    };
    cities.push(record);
    if (pop >= 1000000 || feature === 'PPLC') markers.push(record);
  }

  cities.sort((a, b) => b.pop - a.pop);
  markers.sort((a, b) => b.pop - a.pop);

  if (missing.size) {
    process.stdout.write(`  note: no country name for codes ${[...missing].sort().join(', ')}\n`);
  }
  return { cities, markers };
}

// ------------------------------------------------------------------- lights

// Night-lights texture: VIIRS "Earth at Night" radiance, multiplied by a splat
// of the city index so the glow follows the same populations the search uses.
// Written as an 8-bit greyscale PNG; the globe samples it on the night side.
const LIGHTS_W = 2048;
const LIGHTS_H = 1024;

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let p = 8;
  let w = 0;
  let h = 0;
  let depth = 0;
  let colorType = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const tag = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (tag === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      depth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNG unsupported');
    } else if (tag === 'IDAT') idat.push(data);
    else if (tag === 'IEND') break;
    p += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (depth !== 8 || !channels) throw new Error(`PNG depth ${depth} type ${colorType} unsupported`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const out = Buffer.alloc(w * h * channels);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const guess = a + b - c;
        const pa = Math.abs(guess - a);
        const pb = Math.abs(guess - b);
        const pc = Math.abs(guess - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`PNG filter ${filter}`);
      cur[x] = v & 255;
    }
    prev = cur;
  }
  return { w, h, channels, data: out };
}

const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function pngChunk(tag, data) {
  const body = Buffer.concat([Buffer.from(tag, 'ascii'), data]);
  let c = -1;
  for (let i = 0; i < body.length; i++) c = crcTable[(c ^ body[i]) & 255] ^ (c >>> 8);
  const buf = Buffer.alloc(12 + data.length);
  buf.writeUInt32BE(data.length, 0);
  body.copy(buf, 4);
  buf.writeUInt32BE((c ^ -1) >>> 0, 8 + data.length);
  return buf;
}

function encodeGrayPng(bytes, w, h) {
  const rows = Buffer.alloc(h * (w + 1));
  for (let y = 0; y < h; y++) bytes.copy(rows, y * (w + 1) + 1, y * w, (y + 1) * w);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Value below which `share` of the positive entries fall. */
function percentile(arr, max, share) {
  const BINS = 4096;
  const hist = new Uint32Array(BINS);
  let n = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!(v > 0)) continue;
    n++;
    hist[Math.min(BINS - 1, ((v / max) * (BINS - 1)) | 0)]++;
  }
  if (!n) return max;
  let acc = 0;
  for (let i = 0; i < BINS; i++) {
    acc += hist[i];
    if (acc >= n * share) return ((i + 0.5) / BINS) * max;
  }
  return max;
}

/** Hermite blend of 0..1 between `a` and `b` (a < b). */
function smoothstep(a, b, v) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

async function buildLights(cities) {
  const png = decodePng(await download('city-lights.png', SOURCES.lights));
  if (png.w !== LIGHTS_W || png.h !== LIGHTS_H) {
    throw new Error(`lights source is ${png.w}x${png.h}, expected ${LIGHTS_W}x${LIGHTS_H}`);
  }

  const n = LIGHTS_W * LIGHTS_H;
  const radiance = new Float32Array(n);
  let maxRadiance = 0;
  for (let i = 0, p = 0; i < n; i++, p += png.channels) {
    const v =
      (0.2126 * png.data[p] + 0.7152 * png.data[p + 1] + 0.0722 * png.data[p + 2]) / 255;
    radiance[i] = v;
    if (v > maxRadiance) maxRadiance = v;
  }

  // Population splat: one Gaussian per city, width and amplitude from pop.
  const population = new Float32Array(n);
  const pxPerDeg = LIGHTS_W / 360;
  const pyPerDeg = LIGHTS_H / 180;
  for (const c of cities) {
    const millions = c.pop / 1e6;
    const amplitude = millions ** 0.42;
    const sigma = Math.min(2.5, Math.max(0.12, 0.18 * millions ** 0.22));
    const sigmaLon = sigma / Math.max(Math.cos((c.lat * Math.PI) / 180), 0.15);
    const cx = ((c.lon + 180) / 360) * LIGHTS_W;
    const cy = ((90 - c.lat) / 180) * LIGHTS_H;
    const rx = Math.ceil(sigmaLon * pxPerDeg * 3);
    const ry = Math.ceil(sigma * pyPerDeg * 3);
    const sx = 2 * (sigmaLon * pxPerDeg) ** 2;
    const sy = 2 * (sigma * pyPerDeg) ** 2;
    for (let dy = -ry; dy <= ry; dy++) {
      const y = Math.round(cy + dy);
      if (y < 0 || y >= LIGHTS_H) continue;
      const ey = Math.exp(-(dy * dy) / sy);
      for (let dx = -rx; dx <= rx; dx++) {
        let x = Math.round(cx + dx) % LIGHTS_W;
        if (x < 0) x += LIGHTS_W;
        population[y * LIGHTS_W + x] += amplitude * Math.exp(-(dx * dx) / sx) * ey;
      }
    }
  }

  let maxPopulation = 0;
  for (let i = 0; i < n; i++) if (population[i] > maxPopulation) maxPopulation = population[i];

  // Satellite radiance gives the shape of the glow; the population splat keeps
  // terrain albedo out and pushes dense cities brighter than empty coastline.
  const RADIANCE_FLOOR = 0.055;
  const radianceRef = percentile(radiance, maxRadiance, 0.995);
  const populationRef = percentile(population, maxPopulation, 0.995);
  const out = Buffer.alloc(n);
  for (let y = 0; y < LIGHTS_H; y++) {
    // Equirect rows near the poles stretch one texel over a whole ring of the
    // globe, so ice and shipping lanes there turn into rings. Cities do not
    // live above 66 deg, and the sprite layer draws the ones that do.
    const lat = 90 - ((y + 0.5) / LIGHTS_H) * 180;
    const polar = 1 - 0.85 * smoothstep(66, 80, Math.abs(lat));
    for (let x = 0; x < LIGHTS_W; x++) {
      const i = y * LIGHTS_W + x;
      const base = Math.max(0, (radiance[i] - RADIANCE_FLOOR) / (radianceRef - RADIANCE_FLOOR));
      const gain = 0.04 + 1.5 * Math.min(1, population[i] / populationRef);
      out[i] = Math.round(255 * polar * Math.min(1, base ** 1.25 * gain) ** 0.9);
    }
  }

  await fs.writeFile(path.join(publicDataDir, 'city-lights.png'), encodeGrayPng(out, LIGHTS_W, LIGHTS_H));
}

async function main() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(publicDataDir, { recursive: true });

  process.stdout.write('countries\n');
  const { countries, nameByCode } = await buildCountries();

  process.stdout.write('cities\n');
  const { cities, markers } = await buildCities(nameByCode);

  // Micro-states and small territories have no polygon at 1:110m. Keep them
  // searchable by pinning them to their capital (or largest city).
  const known = new Set(countries.map((c) => c.id));
  const anchored = new Map();
  for (const city of cities) {
    if (known.has(city.cc)) continue;
    const current = anchored.get(city.cc);
    if (!current || (city.capital && !current.capital)) anchored.set(city.cc, city);
  }
  for (const [code, city] of [...anchored].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    countries.push({
      id: code,
      name: nameByCode.get(code) || code,
      type: 'Territory',
      pop: 0,
      center: [city.lat, city.lon],
      bbox: null,
      aliases: (EXTRA_ALIASES[code] || []).slice(),
      polys: [],
    });
  }
  countries.sort((a, b) => a.name.localeCompare(b.name));

  await fs.writeFile(
    path.join(publicDataDir, 'countries.json'),
    JSON.stringify({ source: 'Natural Earth 1:110m', countries }),
  );

  await fs.writeFile(
    path.join(dataDir, 'cities.json'),
    JSON.stringify({
      source: 'GeoNames cities15000',
      countryNames: Object.fromEntries([...nameByCode].sort()),
      cities,
    }),
  );
  await fs.writeFile(
    path.join(publicDataDir, 'markers.json'),
    JSON.stringify({
      source: 'GeoNames cities15000 (population >= 1M or national capital)',
      markers: markers.map((m) => [m.name, m.lat, m.lon, m.tz, m.pop, m.cc]),
    }),
  );

  // Compact row-per-city index the Cloudflare Worker loads from its assets.
  await fs.writeFile(
    path.join(publicDataDir, 'cities-index.json'),
    JSON.stringify({
      source: 'GeoNames cities15000',
      fields: ['id', 'name', 'ascii', 'cc', 'region', 'lat', 'lon', 'tz', 'pop', 'capital'],
      countryNames: Object.fromEntries([...nameByCode].sort()),
      cities: cities.map((c) => [
        c.id,
        c.name,
        c.ascii === c.name ? '' : c.ascii,
        c.cc,
        c.region,
        c.lat,
        c.lon,
        c.tz,
        c.pop,
        c.capital ? 1 : 0,
      ]),
    }),
  );

  process.stdout.write('lights\n');
  await buildLights(cities);

  const size = async (p) => `${((await fs.stat(p)).size / 1024).toFixed(0)} KiB`;
  process.stdout.write(
    `\n${countries.length} countries, ${cities.length} cities, ${markers.length} markers\n` +
      `  public/data/countries.json     ${await size(path.join(publicDataDir, 'countries.json'))}\n` +
      `  public/data/markers.json       ${await size(path.join(publicDataDir, 'markers.json'))}\n` +
      `  public/data/cities-index.json  ${await size(path.join(publicDataDir, 'cities-index.json'))}\n` +
      `  public/data/city-lights.png    ${await size(path.join(publicDataDir, 'city-lights.png'))}\n` +
      `  data/cities.json               ${await size(path.join(dataDir, 'cities.json'))}\n`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
