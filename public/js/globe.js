// Canvas globe renderer.
//
// Projection: azimuthal equidistant about the view centre, which is a faithful
// map of the *whole* sphere (one point excepted), so the visible hemisphere is
// simply the disc of radius pi/2. Rings are clipped against that disc there —
// which keeps the horizon maths exact — and then re-mapped to orthographic
// screen coordinates, so the globe reads like a sphere rather than a fisheye.
import { DEG, RAD, toVec, wrapLon, subsolarPoint, formatClockShort, utcHours } from './time.js';

const CLIP_R = Math.PI / 2; // visible hemisphere, in the equidistant plane
const MAX_STEP = 2.2 * DEG; // ring densification step
const ARC_STEP = 2.2 * DEG; // horizon-arc sampling step
const TWILIGHT = 0.115; // sun-elevation blend width (~6.6 degrees)
const NIGHT_SIZE = 320; // day/night overlay resolution

const COLORS = {
  land: '#3e7a5b',
  landEdge: 'rgba(9,26,20,0.5)',
  highlight: '#ffc247',
  limb: 'rgba(150,200,255,0.35)',
  ring: 'rgba(178,208,255,0.26)',
  ringText: 'rgba(186,214,255,0.6)',
  marker: '#eaf2ff',
  markerEdge: 'rgba(6,14,26,0.9)',
  selected: '#ffb545',
  text: '#e6eefc',
  textDim: 'rgba(226,238,252,0.75)',
};

// Scratch buffers, reused across rings to keep the frame allocation-free.
const AX = [];
const AY = [];
const OX = [];
const OY = [];
const OF = [];

/** Ray-cast point-in-polygon over a ring of plain coordinate arrays. */
function pointInRing(x, y, rx, ry, n) {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = ry[i];
    const yj = ry[j];
    if (yi > y !== yj > y && x < ((rx[j] - rx[i]) * (y - yi)) / (yj - yi) + rx[i]) inside = !inside;
  }
  return inside;
}

/** Interpolate a ring of unit vectors so no segment exceeds MAX_STEP. */
function densify(coords, out) {
  const n = coords.length / 2;
  let px = 0;
  let py = 0;
  let pz = 0;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = toVec(coords[i * 2 + 1], coords[i * 2]);
    if (i > 0) {
      const dot = Math.min(1, Math.max(-1, px * x + py * y + pz * z));
      const ang = Math.acos(dot);
      if (ang > MAX_STEP) {
        const steps = Math.min(64, Math.ceil(ang / MAX_STEP));
        const s = Math.sin(ang);
        for (let k = 1; k < steps; k++) {
          const t = k / steps;
          let ix;
          let iy;
          let iz;
          if (s < 1e-9) {
            ix = px + (x - px) * t;
            iy = py + (y - py) * t;
            iz = pz + (z - pz) * t;
          } else {
            const a = Math.sin((1 - t) * ang) / s;
            const b = Math.sin(t * ang) / s;
            ix = a * px + b * x;
            iy = a * py + b * y;
            iz = a * pz + b * z;
          }
          const inv = 1 / Math.sqrt(ix * ix + iy * iy + iz * iz);
          out.push(ix * inv, iy * inv, iz * inv);
        }
      }
    }
    out.push(x, y, z);
    px = x;
    py = y;
    pz = z;
  }
}

/** Bounding cap (centre direction + angular radius) for a set of rings. */
function boundingCap(rings) {
  let mx = 0;
  let my = 0;
  let mz = 0;
  let count = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 3) {
      mx += ring[i];
      my += ring[i + 1];
      mz += ring[i + 2];
      count++;
    }
  }
  const len = Math.sqrt(mx * mx + my * my + mz * mz);
  if (!count || len < 1e-9) return null;
  const cx = mx / len;
  const cy = my / len;
  const cz = mz / len;
  let worst = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 3) {
      const dot = Math.min(1, Math.max(-1, ring[i] * cx + ring[i + 1] * cy + ring[i + 2] * cz));
      const ang = Math.acos(dot);
      if (ang > worst) worst = ang;
    }
  }
  return [cx, cy, cz, worst];
}

export class Globe {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.onPick = opts.onPick || (() => {});
    this.onHover = opts.onHover || (() => {});

    this.view = { lat: 25, lon: 10 };
    this.zoom = 1;
    this.zoomMin = 0.62;
    this.zoomMax = 2.1;

    this.countries = [];
    this.markers = [];
    this.selectedCity = null;
    this.selectedCountryId = null;
    this.hovered = null;

    this.showRing = true;
    this.showNight = true;
    this.autoRotate = false;
    this.autoRotateSpeed = 2.4; // degrees per second

    this.dpr = 1;
    this.width = 0;
    this.height = 0;
    this.cx = 0;
    this.cy = 0;
    this.R = 1;

    this.velocity = { lon: 0, lat: 0 };
    this.animation = null;
    this.dragging = false;
    this.dirty = true;
    this.lastFrame = 0;
    this.lastRender = 0;
    this.night = document.createElement('canvas');
    this.night.width = NIGHT_SIZE;
    this.night.height = NIGHT_SIZE;
    this.nightCtx = this.night.getContext('2d');
    this.nightImage = this.nightCtx.createImageData(NIGHT_SIZE, NIGHT_SIZE);

    this._bind();
    this.resize();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  // ------------------------------------------------------------ data

  setCountries(countries) {
    this.countries = countries.map((c) => {
      const polys = c.polys.map((rings) => {
        const dense = rings.map((coords) => {
          const out = [];
          densify(coords, out);
          return out;
        });
        return { rings: dense, cap: boundingCap(dense) };
      });
      return { ...c, _polys: polys };
    });
    this.dirty = true;
  }

  setMarkers(markers) {
    this.markers = markers.map(([name, lat, lon, tz, pop, cc]) => ({
      name,
      lat,
      lon,
      tz,
      pop,
      cc,
      v: toVec(lat, lon),
      _label: '',
      _labelAt: -1,
    }));
    this.dirty = true;
  }

  // ------------------------------------------------------------ view

  setView(lat, lon, markDirty = true) {
    this.view.lat = Math.max(-89.5, Math.min(89.5, lat));
    this.view.lon = wrapLon(lon);
    if (markDirty) this.dirty = true;
  }

  /** Ease the view to a coordinate, taking the short way round in longitude. */
  animateTo(lat, lon, ms = 750) {
    const from = { ...this.view };
    const to = { lat: Math.max(-89.5, Math.min(89.5, lat)), lon: wrapLon(lon) };
    let delta = to.lon - from.lon;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    this.animation = { from, to, delta, start: performance.now(), ms };
    this.dirty = true;
  }

  setZoom(z, markDirty = true) {
    this.zoom = Math.max(this.zoomMin, Math.min(this.zoomMax, z));
    if (markDirty) this.dirty = true;
  }

  // ------------------------------------------------------------ sizing

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === this.width && h === this.height && dpr === this.dpr) return;
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.dirty = true;
  }

  // ------------------------------------------------------------ interaction

  _bind() {
    const canvas = this.canvas;
    let lastX = 0;
    let lastY = 0;
    let moved = 0;
    let downAt = 0;

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      this.dragging = true;
      this.animation = null;
      this.velocity.lon = 0;
      this.velocity.lat = 0;
      lastX = e.clientX;
      lastY = e.clientY;
      moved = 0;
      downAt = performance.now();
      canvas.classList.add('grabbing');
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this.dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
        const k = RAD / this.R;
        this.setView(this.view.lat + dy * k, this.view.lon - dx * k);
        this.velocity.lon = -dx * k;
        this.velocity.lat = dy * k;
      } else {
        const rect = canvas.getBoundingClientRect();
        const hit = this.pick(e.clientX - rect.left, e.clientY - rect.top);
        if (hit !== this.hovered) {
          this.hovered = hit;
          this.dirty = true;
          this.onHover(hit);
        }
      }
    });

    const end = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      canvas.classList.remove('grabbing');
      if (moved < 5 && performance.now() - downAt < 500) {
        const rect = canvas.getBoundingClientRect();
        const hit = this.pick(e.clientX - rect.left, e.clientY - rect.top);
        this.onPick(hit);
        this.velocity.lon = 0;
        this.velocity.lat = 0;
      }
      this.dirty = true;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', () => {
      this.dragging = false;
      canvas.classList.remove('grabbing');
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left - this.cx;
        const my = e.clientY - rect.top - this.cy;
        const before = this.zoom;
        this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0015), false);
        const ratio = this.zoom / before;
        if (ratio !== 1 && this.R > 1) {
          // Keep the point under the cursor roughly fixed.
          const k = 1 - ratio;
          this.setView(this.view.lat - (my * k * RAD) / this.R, this.view.lon + (mx * k * RAD) / this.R, false);
        }
        this.dirty = true;
      },
      { passive: false },
    );

    canvas.addEventListener('dblclick', () => {
      this.animateTo(this.view.lat, this.view.lon);
      this.setZoom(1);
    });
  }

  /** Nearest marker within `slack` CSS pixels of (x, y). */
  pick(x, y, slack = 14) {
    let best = null;
    let bestDist = slack * slack;
    for (const m of this.markers) {
      const p = this._project(m.v);
      if (!p) continue;
      const dx = p[0] - x;
      const dy = p[1] - y;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = m;
      }
    }
    return best;
  }

  /**
   * Make sure a searched city is drawn, even when it is too small for the
   * bundled marker set. Only the most recent handful are kept.
   */
  ensureMarker(city) {
    const existing = this.markers.find((m) => m.name === city.name && m.tz === city.tz);
    if (existing) return existing;
    const marker = {
      name: city.name,
      lat: city.lat,
      lon: city.lon,
      tz: city.tz,
      pop: city.pop || 0,
      cc: city.country,
      v: toVec(city.lat, city.lon),
      _label: '',
      _labelAt: -1,
      temporary: true,
    };
    this.markers.push(marker);
    const temporary = this.markers.filter((m) => m.temporary);
    if (temporary.length > 6) {
      const drop = temporary[0];
      this.markers.splice(this.markers.indexOf(drop), 1);
    }
    this.dirty = true;
    return marker;
  }

  // ------------------------------------------------------------ projection

  /** Screen position of a unit vector, or null when it is on the far side. */
  _project(v) {
    const b = this._basis;
    const d = v[0] * b.vx + v[1] * b.vy + v[2] * b.vz;
    if (d <= 0) return null;
    const tx = v[0] - d * b.vx;
    const ty = v[1] - d * b.vy;
    const tz = v[2] - d * b.vz;
    const sx = tx * b.rx + ty * b.ry + tz * b.rz;
    const sy = tx * b.ux + ty * b.uy + tz * b.uz;
    return [this.cx + this.R * sx, this.cy - this.R * sy];
  }

  _setBasis() {
    const lat = this.view.lat * DEG;
    const lon = this.view.lon * DEG;
    const sl = Math.sin(lat);
    const cl = Math.cos(lat);
    const so = Math.sin(lon);
    const co = Math.cos(lon);
    this._basis = {
      vx: cl * co,
      vy: cl * so,
      vz: sl,
      rx: -so,
      ry: co,
      rz: 0,
      ux: -sl * co,
      uy: -sl * so,
      uz: cl,
      lat,
      lon,
    };
  }

  /**
   * Trace one ring onto the current path. The ring arrives as a flat list of
   * unit vectors; returns false when nothing of it is on the visible side.
   *
   * The ring is projected into the equidistant plane, where the visible
   * hemisphere is the disc of radius CLIP_R, and clipped against that disc.
   * Spans cut off by the horizon are closed with arcs along it — see _arc.
   */
  _traceRing(ring, ctx) {
    const b = this._basis;
    const n = ring.length / 3;
    if (n < 3) return false;

    AX.length = 0;
    AY.length = 0;
    let visible = 0;
    for (let i = 0; i < n; i++) {
      const px = ring[i * 3];
      const py = ring[i * 3 + 1];
      const pz = ring[i * 3 + 2];
      const d = px * b.vx + py * b.vy + pz * b.vz;
      const tx = px - d * b.vx;
      const ty = py - d * b.vy;
      const tz = pz - d * b.vz;
      const s = Math.sqrt(tx * tx + ty * ty + tz * tz);
      let X = 0;
      let Y = 0;
      if (s > 1e-12) {
        const k = Math.acos(Math.min(1, Math.max(-1, d))) / s;
        X = (tx * b.rx + ty * b.ry + tz * b.rz) * k;
        Y = (tx * b.ux + ty * b.uy + tz * b.uz) * k;
      }
      AX.push(X);
      AY.push(Y);
      if (d > 0) visible++;
    }
    if (!visible) return false;

    // Clip against the visible-hemisphere disc.
    OX.length = 0;
    OY.length = 0;
    OF.length = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = AX[i];
      const ay = AY[i];
      const bx = AX[j];
      const by = AY[j];
      const ia = ax * ax + ay * ay <= CLIP_R * CLIP_R;
      const ib = bx * bx + by * by <= CLIP_R * CLIP_R;
      if (ia) {
        OX.push(ax);
        OY.push(ay);
        OF.push(0);
      }
      if (ia !== ib) {
        const dx = bx - ax;
        const dy = by - ay;
        const a = dx * dx + dy * dy;
        let t = 0.5;
        if (a > 1e-18) {
          const bb = 2 * (ax * dx + ay * dy);
          const cc = ax * ax + ay * ay - CLIP_R * CLIP_R;
          const disc = bb * bb - 4 * a * cc;
          const sq = disc > 0 ? Math.sqrt(disc) : 0;
          const t1 = (-bb - sq) / (2 * a);
          const t2 = (-bb + sq) / (2 * a);
          t = t1 >= 0 && t1 <= 1 ? t1 : t2 >= 0 && t2 <= 1 ? t2 : 0.5;
        }
        OX.push(ax + t * dx);
        OY.push(ay + t * dy);
        OF.push(1);
      }
    }

    if (OX.length < 3) return false;

    // Replace each clipped-out span with an arc along the horizon.
    const count = OX.length;
    const fx = [];
    const fy = [];
    for (let i = 0; i < count; i++) {
      fx.push(OX[i]);
      fy.push(OY[i]);
      const j = (i + 1) % count;
      if (OF[i] && OF[j]) this._arc(fx, fy, OX[i], OY[i], OX[j], OY[j], AX, AY, n);
    }

    let s = this._toScreen(fx[0], fy[0]);
    ctx.moveTo(s[0], s[1]);
    for (let i = 1; i < fx.length; i++) {
      s = this._toScreen(fx[i], fy[i]);
      ctx.lineTo(s[0], s[1]);
    }
    ctx.closePath();
    return true;
  }

  /** Equidistant plane -> screen, so the limb stays a circle. */
  _toScreen(X, Y) {
    const r = Math.sqrt(X * X + Y * Y);
    if (r < 1e-9) return [this.cx, this.cy];
    const k = (this.R * Math.sin(Math.min(r, CLIP_R))) / r;
    return [this.cx + X * k, this.cy - Y * k];
  }

  /**
   * Sample the horizon between two limb points, taking the side the ring
   * actually covers (tested at the midpoint of each candidate arc).
   *
   * A country that only grazes the horizon has no reliable interior to test —
   * its boundary runs almost parallel to the horizon, so both midpoints can
   * land on the same side. There the shorter arc is the only sane answer:
   * taking the long way round draws a ring enclosing the entire globe, which
   * under the even-odd fill rule punches every other country out of it.
   */
  _arc(outX, outY, x1, y1, x2, y2, rx, ry, n) {
    const TAU = Math.PI * 2;
    const a1 = Math.atan2(y1, x1);
    const a2 = Math.atan2(y2, x2);
    let delta = a2 - a1;
    delta = (((delta + Math.PI) % TAU) + TAU) % TAU - Math.PI;
    const ccw = delta < 0 ? delta + TAU : delta;
    const cw = delta > 0 ? delta - TAU : delta;
    const ccwIn = pointInRing(Math.cos(a1 + ccw / 2) * CLIP_R, Math.sin(a1 + ccw / 2) * CLIP_R, rx, ry, n);
    const cwIn = pointInRing(Math.cos(a1 + cw / 2) * CLIP_R, Math.sin(a1 + cw / 2) * CLIP_R, rx, ry, n);
    const sweep = ccwIn !== cwIn ? (ccwIn ? ccw : cw) : Math.abs(ccw) <= Math.abs(cw) ? ccw : cw;
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP));
    for (let k = 1; k < steps; k++) {
      const a = a1 + (sweep * k) / steps;
      outX.push(Math.cos(a) * CLIP_R);
      outY.push(Math.sin(a) * CLIP_R);
    }
  }

  // ------------------------------------------------------------ frame

  _loop(now) {
    requestAnimationFrame(this._loop);
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;

    if (this.animation) {
      const a = this.animation;
      const t = Math.min(1, (now - a.start) / a.ms);
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      this.setView(a.from.lat + (a.to.lat - a.from.lat) * e, a.from.lon + a.delta * e, false);
      if (t >= 1) this.animation = null;
      this.dirty = true;
    } else if (!this.dragging && (Math.abs(this.velocity.lon) > 0.02 || Math.abs(this.velocity.lat) > 0.02)) {
      this.setView(this.view.lat + this.velocity.lat * dt * 8, this.view.lon + this.velocity.lon * dt * 8, false);
      const decay = Math.exp(-dt * 4.5);
      this.velocity.lon *= decay;
      this.velocity.lat *= decay;
      this.dirty = true;
    } else if (!this.dragging && this.autoRotate) {
      this.setView(this.view.lat, this.view.lon + this.autoRotateSpeed * dt, false);
      this.dirty = true;
    }

    if (!this.dirty && now - this.lastRender < 250) return;
    this.lastRender = now;
    this.dirty = false;
    this.render();
  }

  render() {
    const ctx = this.ctx;
    const W = this.width;
    const H = this.height;
    if (!W || !H) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    this.cx = W / 2;
    this.cy = H / 2;
    this.R = Math.min(W, H) * 0.5 * 0.8 * this.zoom;
    this._setBasis();

    const now = new Date();
    const sun = subsolarPoint(now);
    const b = this._basis;

    // --- atmosphere
    const glow = ctx.createRadialGradient(this.cx, this.cy, this.R * 0.96, this.cx, this.cy, this.R * 1.22);
    glow.addColorStop(0, 'rgba(96,166,255,0.30)');
    glow.addColorStop(0.55, 'rgba(70,130,220,0.10)');
    glow.addColorStop(1, 'rgba(60,110,200,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, this.R * 1.22, 0, Math.PI * 2);
    ctx.fill();

    // --- ocean
    const ocean = ctx.createRadialGradient(
      this.cx - this.R * 0.3,
      this.cy - this.R * 0.3,
      this.R * 0.1,
      this.cx,
      this.cy,
      this.R * 1.05,
    );
    ocean.addColorStop(0, '#1b4570');
    ocean.addColorStop(0.6, '#123252');
    ocean.addColorStop(1, '#0a1e33');
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, this.R, 0, Math.PI * 2);
    ctx.fillStyle = ocean;
    ctx.fill();

    // --- land
    ctx.save();
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, this.R, 0, Math.PI * 2);
    ctx.clip();

    const landPath = new Path2D();
    for (const country of this.countries) {
      for (const poly of country._polys) {
        if (poly.cap) {
          const c = poly.cap;
          // Cap radius >= pi/2 means the shape can reach anywhere.
          const threshold = c[3] >= Math.PI / 2 ? -1 : -Math.sin(c[3]);
          if (c[0] * b.vx + c[1] * b.vy + c[2] * b.vz < threshold) continue;
        }
        for (const ring of poly.rings) this._traceRing(ring, landPath);
      }
    }
    ctx.fillStyle = COLORS.land;
    ctx.fill(landPath, 'evenodd');
    ctx.strokeStyle = COLORS.landEdge;
    ctx.lineWidth = 0.6;
    ctx.stroke(landPath);

    // --- daylight bloom over the sunlit side
    const sunV = toVec(sun.lat, sun.lon);
    const sunScreen = this._project(sunV);
    if (sunScreen) {
      const bloom = ctx.createRadialGradient(sunScreen[0], sunScreen[1], 0, sunScreen[0], sunScreen[1], this.R * 1.1);
      bloom.addColorStop(0, 'rgba(255,238,190,0.22)');
      bloom.addColorStop(0.5, 'rgba(255,226,150,0.07)');
      bloom.addColorStop(1, 'rgba(255,220,140,0)');
      ctx.fillStyle = bloom;
      ctx.beginPath();
      ctx.arc(this.cx, this.cy, this.R, 0, Math.PI * 2);
      ctx.fill();
    }

    // --- night side
    if (this.showNight) {
      const A = b.vx * sunV[0] + b.vy * sunV[1] + b.vz * sunV[2];
      const B = b.rx * sunV[0] + b.ry * sunV[1] + b.rz * sunV[2];
      const C = b.ux * sunV[0] + b.uy * sunV[1] + b.uz * sunV[2];
      const data = this.nightImage.data;
      const S = NIGHT_SIZE;
      let p = 0;
      for (let py = 0; py < S; py++) {
        const v = ((py + 0.5) / S) * 2 - 1;
        for (let px = 0; px < S; px++, p += 4) {
          const u = ((px + 0.5) / S) * 2 - 1;
          const rho2 = u * u + v * v;
          if (rho2 >= 1) continue;
          const dot = A * Math.sqrt(1 - rho2) + u * B - v * C;
          let x = (dot + TWILIGHT) / (2 * TWILIGHT);
          x = x < 0 ? 0 : x > 1 ? 1 : x;
          const alpha = (1 - x * x * (3 - 2 * x)) * 0.84;
          if (alpha <= 0.002) {
            data[p + 3] = 0; // the buffer is reused, so daylit pixels must clear
            continue;
          }
          data[p] = 4;
          data[p + 1] = 9;
          data[p + 2] = 22;
          data[p + 3] = (alpha * 255) | 0;
        }
      }
      this.nightCtx.putImageData(this.nightImage, 0, 0);
      ctx.drawImage(this.night, this.cx - this.R, this.cy - this.R, this.R * 2, this.R * 2);
    }

    // --- country highlight
    if (this.selectedCountryId) {
      const country = this.countries.find((c) => c.id === this.selectedCountryId);
      if (country) {
        const path = new Path2D();
        let any = false;
        for (const poly of country._polys) {
          for (const ring of poly.rings) if (this._traceRing(ring, path)) any = true;
        }
        if (any) {
          ctx.fillStyle = 'rgba(255,194,71,0.34)';
          ctx.fill(path, 'evenodd');
          ctx.strokeStyle = 'rgba(255,208,110,0.95)';
          ctx.lineWidth = 1.4;
          ctx.stroke(path);
        }
      }
    }
    ctx.restore();

    // --- limb
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, this.R, 0, Math.PI * 2);
    ctx.strokeStyle = COLORS.limb;
    ctx.lineWidth = 1;
    ctx.stroke();

    if (this.showRing) this._drawHourRing(now);

    // --- sun marker
    if (sunScreen) {
      ctx.beginPath();
      ctx.arc(sunScreen[0], sunScreen[1], 4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,236,170,0.95)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,214,120,0.5)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    this._drawMarkers(now);
  }

  /** Ring of local *solar* hours: the hour it is right now at each meridian. */
  _drawHourRing(now) {
    const ctx = this.ctx;
    const b = this._basis;
    const utc = utcHours(now);
    const R0 = this.R * 1.055;
    ctx.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let h = 0; h < 24; h++) {
      const lon = wrapLon((h - utc) * 15);
      const p = toVec(0, lon);
      const d = p[0] * b.vx + p[1] * b.vy + p[2] * b.vz;
      const tx = p[0] - d * b.vx;
      const ty = p[1] - d * b.vy;
      const tz = p[2] - d * b.vz;
      const s = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (s < 1e-6) continue;
      const sx = (tx * b.rx + ty * b.ry + tz * b.rz) / s;
      const sy = (tx * b.ux + ty * b.uy + tz * b.uz) / s;
      const dirX = sx;
      const dirY = -sy;
      const x = this.cx + dirX * R0;
      const y = this.cy + dirY * R0;
      const major = h % 6 === 0;
      const inner = this.R * (major ? 1.015 : 1.03);
      ctx.beginPath();
      ctx.moveTo(this.cx + dirX * inner, this.cy + dirY * inner);
      ctx.lineTo(this.cx + dirX * this.R * 1.045, this.cy + dirY * this.R * 1.045);
      ctx.strokeStyle = major ? 'rgba(178,208,255,0.55)' : COLORS.ring;
      ctx.lineWidth = major ? 1.4 : 1;
      ctx.stroke();
      if (major) {
        ctx.fillStyle = COLORS.ringText;
        ctx.fillText(String(h).padStart(2, '0'), this.cx + dirX * this.R * 1.095, this.cy + dirY * this.R * 1.095);
      }
    }
  }

  _drawMarkers(now) {
    const ctx = this.ctx;
    const placed = [];
    const labels = [];
    const selected = this.selectedCity;
    const second = Math.floor(now.getTime() / 1000);
    // Zooming in reveals progressively smaller cities.
    const labelMinPop = 9e6 / this.zoom ** 2.5;

    for (const m of this.markers) {
      const p = this._project(m.v);
      if (!p) continue;
      if (m._labelAt !== second) {
        m._label = formatClockShort(m.tz, now);
        m._labelAt = second;
      }
      const isSel = selected && selected.name === m.name && selected.tz === m.tz;
      const isHov = this.hovered === m;
      const r = isSel ? 4.5 : isHov ? 4 : m.pop >= 8e6 ? 3 : 2.2;
      ctx.beginPath();
      ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
      ctx.fillStyle = isSel ? COLORS.selected : isHov ? '#ffffff' : COLORS.marker;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = isSel ? 'rgba(60,32,0,0.85)' : COLORS.markerEdge;
      ctx.stroke();

      const wantLabel = isSel || isHov || m.pop >= labelMinPop;
      if (wantLabel) labels.push({ m, p, isSel, isHov, rank: (isSel ? 1e12 : isHov ? 5e11 : 0) + m.pop });
    }

    labels.sort((a, b) => b.rank - a.rank);
    ctx.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const { m, p, isSel, isHov } of labels) {
      const text = `${m.name} ${m._label}`;
      const w = ctx.measureText(text).width;
      const x = p[0] + 8;
      const y = p[1] - 8;
      const box = [x - 4, y - 8, w + 10, 16];
      if (!isSel && !isHov && placed.some((q) => overlap(q, box))) continue;
      placed.push(box);
      ctx.fillStyle = 'rgba(6,13,24,0.62)';
      roundRect(ctx, box[0], box[1], box[2], box[3], 4);
      ctx.fill();
      ctx.fillStyle = isSel ? '#ffd27f' : isHov ? '#ffffff' : COLORS.text;
      ctx.fillText(text, x, y);
    }
  }
}

function overlap(a, b) {
  return a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
