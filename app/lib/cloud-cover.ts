/**
 * Forecast sky (cloud) coverage for a clicked point.
 *
 * US sites use the National Digital Forecast Database (NDFD) via NOAA's
 * api.weather.gov: /points resolves a lat/lng to a forecast grid, and the
 * raw gridpoint endpoint carries `skyCover` as a percentage of the sky
 * covered by cloud, in hourly (then coarser) validTime intervals. The
 * /forecast/hourly endpoint does NOT carry the numeric value — it only
 * has shortForecast/icon text — so the raw gridpoint data is the source.
 *
 * Outside US coverage api.weather.gov answers 404 ("Data Unavailable For
 * Requested Point"), so those points fall back to Open-Meteo, which is
 * worldwide and key-free: its hourly `cloud_cover` is the same kind of
 * total cloud-cover percentage. past_days=1 + forecast_days=3 spans the
 * app's -24h / +48h pass window.
 *
 * Both APIs serve CORS (`Access-Control-Allow-Origin: *`), so this runs
 * browser-side like the TLE fetching, with no backend.
 */

export type CloudCoverSource = "NDFD" | "Open-Meteo";

export interface CloudCoverSample {
  /** Start of the forecast interval, ms since Unix epoch (UTC). */
  startMs: number;
  /** End of the forecast interval (exclusive), ms since Unix epoch. */
  endMs: number;
  /** Percentage of the sky covered by cloud, 0–100. */
  percent: number;
}

export interface CloudCoverage {
  source: CloudCoverSource;
  /** Lat/lng actually requested (the API may snap to a grid point). */
  lat: number;
  lng: number;
  /** When the data was fetched, ms since Unix epoch. */
  fetchedAt: number;
  samples: CloudCoverSample[];
}

/** Parse an ISO 8601 duration like "PT1H", "PT2H", "P7DT10H", "P1DT14H". */
export function parseIsoDurationMs(duration: string): number {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(duration);
  if (!match) return 0;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

/** The sample covering `timeMs`, or null if outside the forecast range. */
export function cloudCoverAt(coverage: CloudCoverage, timeMs: number): CloudCoverSample | null {
  for (const sample of coverage.samples) {
    if (timeMs >= sample.startMs && timeMs < sample.endMs) return sample;
  }
  // A pass exactly on the final interval's end still belongs to it.
  const last = coverage.samples[coverage.samples.length - 1];
  if (last && timeMs === last.endMs) return last;
  return null;
}

/** Plain-English label for a sky-cover percentage. */
export function cloudCoverLabel(percent: number): string {
  if (percent <= 10) return "Clear";
  if (percent <= 40) return "Scattered";
  if (percent <= 75) return "Broken";
  return "Overcast";
}

/** Tailwind text colour for a sky-cover percentage (clear = green). */
export function cloudCoverTextClass(percent: number): string {
  if (percent <= 10) return "text-emerald-300";
  if (percent <= 40) return "text-lime-300";
  if (percent <= 75) return "text-amber-300";
  return "text-slate-300";
}

async function fetchJson(url: string, signal: AbortSignal): Promise<Response> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "next-pass" },
    signal,
  });
  return res;
}

function parseNdfdSkyCover(data: unknown): CloudCoverSample[] {
  const skyCover = (data as { properties?: { skyCover?: unknown } })?.properties?.skyCover;
  if (!skyCover || typeof skyCover !== "object") return [];
  const values = (skyCover as { values?: unknown }).values;
  if (!Array.isArray(values)) return [];
  const samples: CloudCoverSample[] = [];
  for (const entry of values) {
    if (!entry || typeof entry !== "object") continue;
    const { validTime, value } = entry as { validTime?: unknown; value?: unknown };
    if (typeof validTime !== "string" || typeof value !== "number" || !Number.isFinite(value)) continue;
    const [startIso, duration] = validTime.split("/");
    const startMs = Date.parse(startIso);
    const durationMs = parseIsoDurationMs(duration ?? "");
    if (Number.isNaN(startMs) || durationMs <= 0) continue;
    samples.push({ startMs, endMs: startMs + durationMs, percent: Math.round(value) });
  }
  return samples.sort((a, b) => a.startMs - b.startMs);
}

/**
 * NDFD sky cover for a US point, or null when the point is outside US
 * coverage (404) or carries no skyCover data. Throws on other failures
 * (network / non-404 HTTP errors) so the caller can fall back.
 */
async function fetchNdfdCloudCover(lat: number, lng: number, signal: AbortSignal): Promise<CloudCoverage | null> {
  const pointsRes = await fetchJson(`https://api.weather.gov/points/${lat.toFixed(4)},${lng.toFixed(4)}`, signal);
  if (pointsRes.status === 404) return null; // Outside US coverage.
  if (!pointsRes.ok) throw new Error(`api.weather.gov /points -> HTTP ${pointsRes.status}`);
  const points = await pointsRes.json();
  const gridDataUrl = (points as { properties?: { forecastGridData?: unknown } })?.properties?.forecastGridData;
  // Only follow a grid URL from api.weather.gov itself — never fetch a
  // server-supplied URL on an arbitrary host/scheme.
  if (typeof gridDataUrl !== "string" || !gridDataUrl.startsWith("https://api.weather.gov/")) return null;
  const gridRes = await fetchJson(gridDataUrl, signal);
  if (!gridRes.ok) throw new Error(`api.weather.gov gridpoint -> HTTP ${gridRes.status}`);
  const samples = parseNdfdSkyCover(await gridRes.json());
  if (samples.length === 0) return null;
  return { source: "NDFD", lat, lng, fetchedAt: Date.now(), samples };
}

/** Open-Meteo hourly cloud_cover (worldwide fallback). */
async function fetchOpenMeteoCloudCover(lat: number, lng: number, signal: AbortSignal): Promise<CloudCoverage | null> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&hourly=cloud_cover&forecast_days=3&past_days=1&timezone=UTC`;
  const res = await fetchJson(url, signal);
  if (!res.ok) throw new Error(`Open-Meteo -> HTTP ${res.status}`);
  const data = (await res.json()) as {
    hourly?: { time?: unknown; cloud_cover?: unknown };
  };
  const times = data.hourly?.time;
  const percents = data.hourly?.cloud_cover;
  if (!Array.isArray(times) || !Array.isArray(percents)) return null;
  const samples: CloudCoverSample[] = [];
  for (let i = 0; i < times.length && i < percents.length; i++) {
    if (typeof times[i] !== "string" || typeof percents[i] !== "number" || !Number.isFinite(percents[i])) continue;
    const startMs = Date.parse(`${times[i]}Z`);
    if (Number.isNaN(startMs)) continue;
    samples.push({ startMs, endMs: startMs + 3_600_000, percent: Math.round(percents[i]) });
  }
  return samples.length > 0 ? { source: "Open-Meteo", lat, lng, fetchedAt: Date.now(), samples } : null;
}

// Short in-memory cache keyed by the clicked point, so re-clicking the
// same spot (or toggling birds) doesn't re-fetch. The APIs update
// roughly hourly, so 10 minutes is safe.
const CACHE_KEY_PREFIX = "next-pass:cloud-cover";
const CACHE_MAX_AGE_MS = 10 * 60 * 1000;
const cache = new Map<string, CloudCoverage>();

function cacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(3)},${lng.toFixed(3)}`;
}

/**
 * Sky cover for a point: NDFD first (US), Open-Meteo fallback
 * (worldwide, and also if NDFD fails). Throws only if both fail.
 */
export async function fetchCloudCover(lat: number, lng: number, signal?: AbortSignal): Promise<CloudCoverage> {
  const key = cacheKey(lat, lng);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.fetchedAt <= CACHE_MAX_AGE_MS) return cached;

  let ndfdError = "";
  try {
    const ndfd = await fetchNdfdCloudCover(lat, lng, signal ?? new AbortController().signal);
    if (ndfd) {
      cache.set(key, ndfd);
      return ndfd;
    }
  } catch (err) {
    ndfdError = err instanceof Error ? err.message : String(err);
  }
  try {
    const fallback = await fetchOpenMeteoCloudCover(lat, lng, signal ?? new AbortController().signal);
    if (fallback) {
      cache.set(key, fallback);
      return fallback;
    }
    throw new Error("Open-Meteo returned no cloud_cover data");
  } catch (err) {
    throw new Error(
      `No sky-cover data (${ndfdError ? `NDFD: ${ndfdError}; ` : ""}Open-Meteo: ${err instanceof Error ? err.message : String(err)})`,
    );
  }
}
