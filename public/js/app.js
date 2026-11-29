// UI wiring: load the globe data, drive search, and render the clock cards.
import { Globe } from './globe.js';
import {
  formatClock,
  formatDate,
  formatOffset,
  tzOffsetMinutes,
  nightFactor,
  subsolarPoint,
} from './time.js';

const $ = (sel) => document.querySelector(sel);

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

const state = {
  byCode: new Map(),
  selection: null,
  results: [],
  active: -1,
};

const canvas = $('#globe');
const input = $('#q');
const resultsEl = $('#results');
const clearBtn = $('#clear');
const cardsEl = $('#cards');
const loadingEl = $('#loading');

const globe = new Globe(canvas, { onPick: onGlobePick, onHover: onGlobeHover });
new ResizeObserver(() => globe.resize()).observe(canvas);

// ------------------------------------------------------------------ boot

try {
  const [countriesRes, markersRes] = await Promise.all([
    fetch('/data/countries.json'),
    fetch('/data/markers.json'),
  ]);
  if (!countriesRes.ok || !markersRes.ok) throw new Error('data files missing');
  const [countriesDoc, markersDoc] = await Promise.all([countriesRes.json(), markersRes.json()]);
  globe.setCountries(countriesDoc.countries);
  globe.setMarkers(markersDoc.markers);
  for (const c of countriesDoc.countries) state.byCode.set(c.id, c);
  const sun = subsolarPoint(new Date());
  globe.setView(18, sun.lon);
  loadingEl.hidden = true;
} catch (err) {
  loadingEl.textContent = `Could not load globe data (${err.message}). Run \`npm run build-data\`.`;
}

// City lights are optional: a missing texture just leaves the night side dark.
loadCityLights();

async function loadCityLights() {
  try {
    const res = await fetch('/data/city-lights.png');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bitmap = await createImageBitmap(await res.blob());
    const scratch = document.createElement('canvas');
    scratch.width = bitmap.width;
    scratch.height = bitmap.height;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    globe.setLights(data, bitmap.width, bitmap.height);
  } catch (err) {
    console.warn(`city lights unavailable (${err.message})`);
  }
}

// ------------------------------------------------------------------ search

let searchTimer = 0;
let searchToken = 0;

input.addEventListener('input', () => {
  clearBtn.hidden = !input.value;
  clearTimeout(searchTimer);
  if (!input.value.trim()) {
    closeResults();
    return;
  }
  searchTimer = setTimeout(runSearch, 130);
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    moveActive(e.key === 'ArrowDown' ? 1 : -1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (state.active >= 0) activate(state.results[state.active]);
  } else if (e.key === 'Escape') {
    closeResults();
    input.blur();
  }
});

clearBtn.addEventListener('click', () => {
  input.value = '';
  clearBtn.hidden = true;
  closeResults();
  input.focus();
});

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== input) {
    e.preventDefault();
    input.focus();
    input.select();
  }
});

document.addEventListener('pointerdown', (e) => {
  if (!resultsEl.hidden && !e.target.closest('.search')) closeResults();
});

async function runSearch() {
  const query = input.value.trim();
  const token = ++searchToken;
  let data;
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}&limit=6`);
    data = await res.json();
  } catch {
    return;
  }
  if (token !== searchToken) return;

  state.results = [
    ...data.countries.map((c) => ({ kind: 'country', ...c })),
    ...data.cities.map((c) => ({ kind: 'city', ...c })),
  ];
  state.active = state.results.length ? 0 : -1;

  resultsEl.replaceChildren();
  if (!state.results.length) {
    resultsEl.append(el('li', 'result-empty', `No match for “${query}”`));
  } else {
    state.results.forEach((item, i) => resultsEl.append(resultRow(item, i)));
  }
  resultsEl.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  syncActive();
}

function resultRow(item, index) {
  const li = el('li', 'result');
  li.setAttribute('role', 'option');
  li.dataset.index = String(index);

  li.append(el('span', 'result-kind', item.kind === 'country' ? 'Country' : 'City'));
  li.append(el('span', 'result-name', item.name));

  if (item.kind === 'country') {
    li.append(el('span', 'result-sub', item.cityCount ? `${item.cityCount} cities in the database` : 'no cities listed'));
  } else {
    const where = [item.region, item.countryName].filter(Boolean).join(', ');
    li.append(el('span', 'result-sub', where));
    const time = el('span', 'result-time', formatClock(item.tz));
    time.dataset.clockTz = item.tz;
    li.append(time);
  }

  li.addEventListener('click', () => activate(item));
  li.addEventListener('pointerenter', () => {
    state.active = index;
    syncActive();
  });
  return li;
}

function syncActive() {
  for (const node of resultsEl.children) {
    const on = node.dataset && Number(node.dataset.index) === state.active;
    node.classList.toggle('active', !!on);
    if (on) node.setAttribute('aria-selected', 'true');
    else node.removeAttribute('aria-selected');
  }
}

function moveActive(delta) {
  if (!state.results.length) return;
  state.active = (state.active + delta + state.results.length) % state.results.length;
  syncActive();
}

function closeResults() {
  resultsEl.hidden = true;
  resultsEl.replaceChildren();
  input.setAttribute('aria-expanded', 'false');
  state.results = [];
  state.active = -1;
}

function activate(item) {
  input.value = '';
  clearBtn.hidden = true;
  closeResults();
  if (item.kind === 'country') selectCountry(item.id);
  else selectCity(item);
}

// ------------------------------------------------------------------ selection

const markerToCity = (m) => ({
  name: m.name,
  country: m.cc,
  countryName: state.byCode.get(m.cc)?.name || m.cc,
  region: '',
  lat: m.lat,
  lon: m.lon,
  tz: m.tz,
  pop: m.pop,
  id: null,
});

function selectCity(city) {
  const record = { ...city, countryName: city.countryName || state.byCode.get(city.country)?.name || city.country };
  state.selection = { kind: 'city', city: record };
  globe.selectedCity = record;
  globe.selectedCountryId = null;
  globe.ensureMarker(record);
  globe.animateTo(record.lat, record.lon, 850);
  if (globe.zoom < 1.15) globe.setZoom(1.35);
  globe.dirty = true;
  renderCards();
}

async function selectCountry(id) {
  const country = state.byCode.get(id);
  globe.selectedCountryId = id;
  globe.selectedCity = null;
  if (country?.center) globe.animateTo(country.center[0], country.center[1], 850);
  globe.dirty = true;
  state.selection = { kind: 'country', id, country, info: null };
  renderCards();

  try {
    const info = await (await fetch(`/api/country/${encodeURIComponent(id)}`)).json();
    if (state.selection?.kind === 'country' && state.selection.id === id) {
      state.selection.info = info;
      renderCards();
    }
  } catch {
    /* the country card still shows its name and shape */
  }
}

function clearSelection() {
  state.selection = null;
  globe.selectedCity = null;
  globe.selectedCountryId = null;
  globe.dirty = true;
  renderCards();
}

// ------------------------------------------------------------------ cards

function cardShell(title, code, onClose) {
  const card = el('article', 'card');
  const head = el('div', 'card-head');
  head.append(el('h2', null, title));
  if (code) head.append(el('span', 'cc', code));
  const close = el('button', 'close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', `Close ${title}`);
  close.addEventListener('click', onClose);
  head.append(close);
  card.append(head);
  return card;
}

function dayPill(lat, lon, tz) {
  const pill = el('span', 'pill');
  pill.dataset.dayTz = tz;
  pill.dataset.dayLat = String(lat);
  pill.dataset.dayLon = String(lon);
  return pill;
}

/** Google Maps' URL API with a coordinate query — no key, opens the app on phones. */
function mapsLink(lat, lon) {
  const link = el('a', 'maps-link', 'Open in Google Maps');
  link.href = `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = `${lat}, ${lon}`;
  return link;
}

function renderCards() {
  cardsEl.replaceChildren();
  const sel = state.selection;

  if (!sel) {
    cardsEl.append(
      el(
        'p',
        'empty',
        'Nothing selected yet. Pick a city to see its clock, or a country to see every zone it keeps.',
      ),
    );
    return;
  }

  if (sel.kind === 'city') {
    const c = sel.city;
    const card = cardShell(c.name, c.country, clearSelection);

    const time = el('div', 'card-time', formatClock(c.tz));
    time.dataset.clockTz = c.tz;
    card.append(time);

    const date = el('div', 'card-sub', formatDate(c.tz));
    date.dataset.dateTz = c.tz;
    card.append(date);

    const pills = el('div', 'pills');
    pills.append(dayPill(c.lat, c.lon, c.tz), el('span', 'pill', c.tz));
    const offset = el('span', 'pill');
    offset.dataset.offsetTz = c.tz;
    pills.append(offset);
    if (c.region) pills.append(el('span', 'pill', c.region));
    card.append(pills);
    card.append(mapsLink(c.lat, c.lon));

    cardsEl.append(card);
    return;
  }

  const country = sel.country;
  const card = cardShell(country?.name || sel.id, sel.id, clearSelection);
  const info = sel.info;

  if (!info) {
    card.append(el('div', 'card-sub', 'Loading zones…'));
    cardsEl.append(card);
    return;
  }

  const zoneCount = info.zoneCount;
  card.append(
    el(
      'div',
      'card-sub',
      `${zoneCount} time ${zoneCount === 1 ? 'zone' : 'zones'} · ${info.cityCount} cities in the database`,
    ),
  );
  if (country?.center) card.append(mapsLink(country.center[0], country.center[1]));

  const list = el('ul', 'zones');
  for (const zone of info.zones) {
    const row = el('li', 'zone');
    row.append(el('span', 'zone-city', zone.city));
    const clock = el('span', 'zone-clock', formatClock(zone.tz));
    clock.dataset.clockTz = zone.tz;
    row.append(clock);
    const meta = el('span', 'zone-meta');
    const off = el('span');
    off.dataset.offsetTz = zone.tz;
    meta.append(el('span', null, `${zone.tz} · `), off, el('span', null, ' · '), dayPill(zone.lat, zone.lon, zone.tz));
    row.append(meta);
    row.addEventListener('click', () =>
      selectCity({
        name: zone.city,
        country: sel.id,
        countryName: country?.name || sel.id,
        region: '',
        lat: zone.lat,
        lon: zone.lon,
        tz: zone.tz,
        pop: 0,
        id: null,
      }),
    );
    list.append(row);
  }
  card.append(list);
  if (info.zoneCount > info.zones.length) {
    card.append(el('div', 'card-sub', `+ ${info.zoneCount - info.zones.length} more zones`));
  }
  cardsEl.append(card);
}

// ------------------------------------------------------------------ globe callbacks

function onGlobePick(marker) {
  if (marker) selectCity(markerToCity(marker));
}

function onGlobeHover(marker) {
  if (!globe.dragging) canvas.style.cursor = marker ? 'pointer' : '';
}

// ------------------------------------------------------------------ controls

function bindToggle(selector, read, write) {
  const button = $(selector);
  const sync = () => button.setAttribute('aria-pressed', String(read()));
  button.addEventListener('click', () => {
    write(!read());
    sync();
  });
  sync();
}

bindToggle('#btn-auto', () => globe.autoRotate, (v) => {
  globe.autoRotate = v;
  globe.dirty = true;
});
bindToggle('#btn-night', () => globe.showNight, (v) => {
  globe.showNight = v;
  globe.dirty = true;
});
bindToggle('#btn-lights', () => globe.showLights, (v) => {
  globe.showLights = v;
  globe.dirty = true;
});
bindToggle('#btn-ring', () => globe.showRing, (v) => {
  globe.showRing = v;
  globe.dirty = true;
});
$('#btn-reset').addEventListener('click', () => {
  globe.setZoom(1);
  globe.animateTo(18, subsolarPoint(new Date()).lon, 800);
});

// ------------------------------------------------------------------ clock

const latLabel = (lat) => `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}`;
const lonLabel = (lon) => `${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;

function tick() {
  const now = new Date();
  $('#utc-clock').textContent = formatClock('UTC', now);
  for (const node of document.querySelectorAll('[data-clock-tz]')) {
    node.textContent = formatClock(node.dataset.clockTz, now);
  }
  for (const node of document.querySelectorAll('[data-date-tz]')) {
    node.textContent = formatDate(node.dataset.dateTz, now);
  }
  for (const node of document.querySelectorAll('[data-offset-tz]')) {
    node.textContent = `UTC${formatOffset(tzOffsetMinutes(node.dataset.offsetTz, now))}`;
  }
  for (const node of document.querySelectorAll('[data-day-tz]')) {
    const night = nightFactor(Number(node.dataset.dayLat), Number(node.dataset.dayLon), now) > 0.5;
    node.textContent = night ? 'Night' : 'Daylight';
    node.classList.toggle('night', night);
    node.classList.toggle('day', !night);
  }
  $('#view-coords').textContent = `${latLabel(globe.view.lat)}  ${lonLabel(globe.view.lon)}`;
}

setInterval(tick, 1000);
tick();
renderCards();
