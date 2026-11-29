// Time-zone helpers and the solar position used for the day/night terminator.

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export function toVec(lat, lon) {
  const la = lat * DEG;
  const lo = lon * DEG;
  const cl = Math.cos(la);
  return [cl * Math.cos(lo), cl * Math.sin(lo), Math.sin(la)];
}

export function wrapLon(lon) {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

const clockCache = new Map();
const dateCache = new Map();

function fmt(tz, opts, cache) {
  const key = `${tz}|${opts.join()}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { ...Object.fromEntries(opts), timeZone: tz });
    cache.set(key, f);
  }
  return f;
}

const CLOCK = [
  ['hour', '2-digit'],
  ['minute', '2-digit'],
  ['second', '2-digit'],
  ['hourCycle', 'h23'],
];

/** "14:05:09" in the given IANA zone. */
export function formatClock(tz, date = new Date()) {
  return fmt(tz, CLOCK, clockCache).format(date);
}

/** "14:05" in the given IANA zone. */
export function formatClockShort(tz, date = new Date()) {
  return formatClock(tz, date).slice(0, 5);
}

/** "Saturday, 29 November 2026" in the given IANA zone. */
export function formatDate(tz, date = new Date()) {
  return fmt(
    tz,
    [
      ['weekday', 'long'],
      ['day', 'numeric'],
      ['month', 'long'],
      ['year', 'numeric'],
    ],
    dateCache,
  ).format(date);
}

/** "Sat 29 Nov" in the given IANA zone. */
export function formatDayShort(tz, date = new Date()) {
  return fmt(
    tz,
    [
      ['weekday', 'short'],
      ['day', 'numeric'],
      ['month', 'short'],
    ],
    dateCache,
  ).format(date);
}

const offsetCache = new Map();

/** Minutes east of UTC for `tz` at `date` (handles DST). */
export function tzOffsetMinutes(tz, date = new Date()) {
  let f = offsetCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    offsetCache.set(tz, f);
  }
  const p = {};
  for (const part of f.formatToParts(date)) p[part.type] = part.value;
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUTC - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** "+05:30" / "-08:00" / "+00:00". */
export function formatOffset(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const m = Math.abs(minutes);
  return `${sign}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Hours and minutes of the clock in `tz` at `date`, for day/night checks. */
export function zoneHour(tz, date = new Date()) {
  const [h, m] = formatClock(tz, date).split(':').map(Number);
  return h + m / 60;
}

/** Day (0) / night (1) blend from the local solar elevation. */
export function nightFactor(lat, lon, date = new Date()) {
  const s = subsolarPoint(date);
  const p = toVec(lat, lon);
  const sv = toVec(s.lat, s.lon);
  const dot = p[0] * sv[0] + p[1] * sv[1] + p[2] * sv[2];
  const t = 0.115;
  const x = Math.min(1, Math.max(0, (dot + t) / (2 * t)));
  return 1 - x * x * (3 - 2 * x);
}

/**
 * Sub-solar point (the place where the sun is overhead) for a moment in time.
 * Low-precision solar ephemeris; good to ~0.02 degrees.
 */
export function subsolarPoint(date = new Date()) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const d = jd - 2451545.0;
  const g = (357.529 + 0.98560028 * d) * DEG;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
  const e = (23.439 - 0.00000036 * d) * DEG;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) * RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(L)) * RAD;
  const gmstDeg = (18.697374558 + 24.06570982441908 * d) * 15;
  return { lat: dec, lon: wrapLon(ra - gmstDeg) };
}

/** Decimal UTC hours, e.g. 13.52. */
export function utcHours(date = new Date()) {
  return (
    date.getUTCHours() +
    date.getUTCMinutes() / 60 +
    date.getUTCSeconds() / 3600 +
    date.getUTCMilliseconds() / 3600000
  );
}
