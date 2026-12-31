# Next Pass

A browser-only satellite swath-pass predictor. Click anywhere on a
satellite-imagery globe to see the most recent and the next 48 hours of
passes for the Sentinel-1, Sentinel-2, Sentinel-3, and Landsat 8/9
constellations over that point — and highlight any pass to see its
ground track and swath footprint drawn on the map, together with a
forecast of how cloudy the sky will be at that time.

## What it does

- **Pass search.** For a clicked lat/lng, finds every pass in the
  previous 24 hours and the next 48 hours: a pass is a closest approach
  of the satellite's ground track within the mission's swath half-width.
  Each result shows the satellite, the time of closest approach (UTC),
  the swath width. Night passes are omitted for the optical-only
  missions (all but Sentinel-1).
- **Highlighted pass.** The first upcoming pass is highlighted by
  default (or the last pass, if none are upcoming). Clicking any row
  re-highlights it, drawing the nadir ground track (dashed) and the
  swath footprint (shaded) while the point is in swath — both extended
  ~3× along-track beyond the in-swath segment so the footprint is
  visible even for grazing passes. Entry/exit times are shown.
- **Forecast sky cover.** For each pass, the forecast cloud-cover
  percentage at the pass time (and "now"), labelled Clear / Scattered /
  Broken / Overcast.
- **Bird selection.** Toggle individual satellites (grouped by mission)
  in the navbar; the selection persists in `localStorage`. TLEs can be
  force-refreshed from the navbar.
- **Responsive UI.** A side panel on desktop becomes a draggable
  bottom sheet on phones. MapLibre globe ⇄ Mercator toggle.

## Satellites tracked

| Mission | Satellites (NORAD IDs) | Swath width | Half-width used |
| --- | --- | --- | --- |
| Sentinel-1 | A (39634), B (41456), C (62261), D (66315) | IW 250 km, EW 410 km, SM 80 km | offset bands (see below) |
| Sentinel-2 | A (40697), B (42063), C (60989) | 290 km | 145 km |
| Sentinel-3 | A (41335), B (43437) | 1400 km | 700 km |
| Landsat | 8 (39084), 9 (49260) | 185 km (OLI) | 92.5 km |

## How it works

Everything runs in the browser — there is no backend. The app is a
React Router SPA (`ssr: false`), and all data fetching happens
client-side.

1. **Orbit propagation.** TLEs are parsed with `satellite.js`
   (`twoline2satrec`). A fast Keplerian screening grid (1-minute steps
   over −24 h to +48 h, using SGP4's mean-element rates so it stays
   aligned with SGP4) finds local distance minima; each candidate is
   refined to the closest approach with a golden-section search using
   full SGP4 propagation. Daylight (from a low-precision solar
   ephemeris) gates the optical-only missions — only daylight passes
   are reported; Sentinel-1 SAR passes are reported day and night.
2. **Imaging path.** For the highlighted pass only, SGP4 sub-satellite
   points are sampled every 2 s to build the in-swath ground-track
   segment and the two swath edges offset perpendicular to the track.
3. **Sky cover.** Forecast cloud cover is fetched independently of the
   pass search, so it appears while passes are still computing.

## Data sources

All sources are key-free and CORS-enabled, so they can be fetched
directly from the browser. No API keys are required.

| Purpose | Source | What is used |
| --- | --- | --- |
| Orbital elements (primary) | [Celes-Trak](https://celestrak.org/NORAD/elements/gp.php) | Per-mission group files (`NAME=SENTINEL-1` / `SENTINEL-2` / `SENTINEL-3` / `LANDSAT`, `FORMAT=TLE`), plus per-satellite `CATNR=` lookups as a last-resort fallback. |
| Orbital elements (fallback) | [GitHub mirror — `jtmiclat/celestrak-historical`](https://raw.githubusercontent.com/jtmiclat/celestrak-historical/main/raw-data/tle-data.txt) | Full TLE catalog, refreshed every 12 hours. Used when Celes-Trak stalls or returns 403/429 (rate-limit throttling). A background refresh then re-caches fresh Celes-Trak data for the next load. |
| Orbital elements (cache) | `localStorage` (`next-pass:tle-cache-v3`) | TLEs cached for up to 1 hour; an expired cache is still used as a last resort, since TLEs stay valid for days. |
| Sky cover (US) | [NOAA NDFD via `api.weather.gov`](https://api.weather.gov) | `/points/{lat},{lng}` resolves a point to a forecast grid; the raw gridpoint endpoint's `skyCover` values (percentage of sky covered by cloud) are used — the hourly forecast endpoint only carries text/icon, not the numeric value. |
| Sky cover (worldwide fallback) | [Open-Meteo](https://api.open-meteo.com/v1/forecast) | Hourly `cloud_cover` (total cloud-cover percentage), `past_days=1` + `forecast_days=3` to span the −24 h / +48 h pass window. Used outside US NDFD coverage (where `api.weather.gov` returns 404) or if NDFD fails. |
| Base map imagery | [EOxCloudless](https://cloudless.eox.at/) | Sentinel-2 cloud-free mosaic (2025), raster WMTS tiles (`/default/g/{z}/{y}/{x}.jpg`), z 0–18. CC BY-NC-SA 4.0 (non-commercial use). Attribution: EOxCloudless by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025). |
| Fonts | Google Fonts | Inter and JetBrains Mono via `fonts.googleapis.com` / `fonts.gstatic.com`. |

## Limitations

- **Sentinel-1 passes are approximate.** Its SAR swath is offset to
  the right of the ground track, and acquisitions are scheduled, not
  continuous. The model draws three mode bands (IW / EW / SM) offset
  perpendicular to the track, calibrated from published ESA
  acquisition-plan footprints; the mode and schedule of any given pass
  are unknown, so treat Sentinel-1 results as candidate passes, not
  guaranteed acquisitions.
- **Pass ≠ acquisition.** A pass means the swath contains the point.
  Actual imaging depends on scheduling and tasking. All missions
  except Sentinel-1 are optical, so only daylight passes are shown;
  Sentinel-1 (SAR) passes are shown day and night.
- **Sky cover is a forecast**, not an observation, and is snapped to
  the forecast grid / hourly intervals. Passes outside the forecast
  range show no cloud value.
- **Accuracy depends on TLE freshness.** Predictions degrade as the
  element set ages; "Refresh TLEs" fetches the latest elements.

## Tech stack

- React 19 + React Router 8 (SPA mode), TypeScript, Vite 8, Tailwind CSS 4
- MapLibre GL 6 (globe projection, GeoJSON layers)
- `satellite.js` 5 (SGP4 propagation)

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build into build/client
npm run typecheck
```

## Deployment

The app is a static SPA: the `Dockerfile` builds `build/client` and
serves it with nginx (no Node runtime at runtime), listening on
`$PORT` (8080 by default — what Cloud Run injects).

```bash
# Google Cloud Run
gcloud builds submit --tag us-docker.docker.pkg.dev/<PROJECT>/<REPO>/next-pass
gcloud run deploy next-pass \
  --image us-docker.docker.pkg.dev/<PROJECT>/<REPO>/next-pass \
  --region us-central1 \
  --allow-unauthenticated

# Local sanity check
docker build -t next-pass .
docker run -p 8080:8080 next-pass
```

## Project layout

```
app/
  routes/home.tsx        # page: TLE loading, bird selection
  components/Navbar.tsx  # status pill, bird picker, refresh
  components/PassMap.tsx # MapLibre globe, pass panel, layers
  lib/tle.ts            # TLE fetching (Celes-Trak / mirror / cache)
  lib/passes.ts        # SGP4 pass search + imaging path
  lib/cloud-cover.ts   # NDFD / Open-Meteo sky cover
docker/nginx.conf.template
```

Licensed under MIT — see [LICENSE](LICENSE).
