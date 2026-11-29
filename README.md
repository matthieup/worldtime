# World Time

An interactive globe of the world's time. Drag the Earth to turn it, watch the
day/night terminator sweep across it, and search for any city or country to see
its clocks.

- **Turn the Earth.** Drag to spin, scroll to zoom, or let it auto-rotate.
- **Read the time off the globe.** Every city dot is labelled with its local
  time; a ring of local *solar* hours runs around the limb; the sunlit side is
  shaded by the real terminator, computed from the current solar position.
- **Search a city or a country.** 34 000 cities and every country and territory.
  Picking a city spins the globe to it and shows a clock; picking a country
  highlights its borders and lists every time zone it keeps, ordered by offset.

No runtime dependencies — Node's standard library serves the site, and the
globe is drawn with plain Canvas 2D.

## Running it

```sh
npm start                 # http://127.0.0.1:3000
```

`PORT` and `HOST` override the defaults.

The generated datasets in `data/` and `public/data/` are committed, so the
above is all you need. To rebuild them from source (requires network access):

```sh
npm run build-data
```

That downloads Natural Earth and GeoNames into `.cache/` and regenerates:

| file | contents |
| --- | --- |
| `public/data/countries.json` | country outlines, centroids, search aliases |
| `public/data/markers.json` | city dots for the globe (population ≥ 1M, or a capital) |
| `public/data/cities-index.json` | city rows the Cloudflare Worker searches (served as an asset) |
| `data/cities.json` | full city index used by the local Node server (server-side only) |

## Deploying

The site also runs as a Cloudflare Worker (`worker/index.js`): it answers
`/api/search` and `/api/country/:id` from the assets, and everything else is
served straight from `public/`. `lib/search.js` holds the ranking and zone
logic both hosts use, so local and deployed results match.

```sh
bunx wrangler deploy      # needs `wrangler login` once
```

`wrangler.jsonc` binds `public/` as the `ASSETS` asset directory and sends
`/api/*` to the Worker first.

## How the globe is drawn

Rings are projected with an **azimuthal equidistant** projection centred on the
view, which maps the whole sphere without mirroring — so the visible hemisphere
is exactly the disc of radius π/2, and clipping a country outline against the
horizon is a circle clip. The clipped ring is then re-mapped to **orthographic**
screen coordinates, so the result reads as a sphere rather than a fisheye, and
the pieces cut off by the horizon are closed along the limb with arcs — each
candidate arc is tested by sampling its midpoint against the original ring, and
a tie goes to the shorter arc. (A country that merely grazes the horizon runs
almost parallel to it, so neither midpoint lands reliably inside; taking the
long way round there would draw a ring enclosing the whole globe, which under
the even-odd fill rule punches every other country out of it.)

Day and night come from a per-pixel pass over a small offscreen buffer. Because
the sub-solar direction is fixed for the frame, the sun's elevation at a pixel
reduces to `A·√(1-ρ²) + u·B − v·C` — no trigonometry per pixel — which keeps the
terminator live at 60 fps while dragging. The sub-solar point itself is a
low-precision solar ephemeris (accurate to ~0.02°).

Times are rendered with `Intl.DateTimeFormat` against each location's IANA zone,
so daylight saving is handled by the platform's time-zone database.

## HTTP API

| endpoint | returns |
| --- | --- |
| `GET /api/search?q=&limit=` | matching countries and cities, ranked exact → prefix → substring, then by population |
| `GET /api/country/:iso2` | the country's distinct time zones (largest city per zone), ordered by current UTC offset |

## Data sources

- Country outlines: [Natural Earth](https://www.naturalearthdata.com/) 1:110m
  admin-0 (public domain).
- Cities, coordinates, time zones and population:
  [GeoNames](https://www.geonames.org/) `cities15000` (CC BY 4.0).

## Layout

```
server.js               static host + search API, no dependencies
scripts/build-data.mjs  downloads and normalises the datasets
public/index.html       page shell
public/css/style.css
public/js/time.js       time-zone formatting and the solar ephemeris
public/js/globe.js      projection, clipping, day/night, markers
public/js/app.js        search, selection, clock cards
```
