import * as satellite from "satellite.js";
import { SWATH_HALF_WIDTHS_KM } from "./passes";

export interface TleSatellite {
  /** Display name from the TLE header, e.g. "Sentinel-2A". */
  name: string;
  /** Mission, e.g. "Sentinel-2". */
  mission: string;
  satnum: string;
  line1: string;
  line2: string;
  satrec: satellite.SatRec;
  /** Epoch of the element set, in milliseconds since the Unix epoch. */
  epochMs: number;
  /** Half-width of this mission's swath, km (see passes.ts). */
  swathHalfWidthKm: number;
}

export interface TleFetchResult {
  satellites: TleSatellite[];
  source: string;
  fetchedAt: number;
}

interface MissionConfig {
  /** Mission label, e.g. "Sentinel-1". */
  mission: string;
  /** Celes-Trak group query, e.g. "SENTINEL-1". */
  groupName: string;
  /**
   * Optional regex (case-insensitive) for TLE header names in this
   * mission. Defaults to `^${mission}`; Landsat needs one because
   * the headers are "LANDSAT 8" / "LANDSAT 9" and the LANDSAT group
   * also contains Landsat 7, which must be excluded.
   */
  namePattern?: string;
  /** Per-satellite fallback: [NORAD catalog number, expected display name]. */
  fallbackIds: Array<[number, string]>;
}

const MISSIONS: MissionConfig[] = [
  {
    mission: "Sentinel-2",
    groupName: "SENTINEL-2",
    // A 40697, B 42063, C 60989.
    fallbackIds: [
      [40697, "Sentinel-2A"],
      [42063, "Sentinel-2B"],
      [60989, "Sentinel-2C"],
    ],
  },
  {
    mission: "Sentinel-1",
    groupName: "SENTINEL-1",
    // A 39634, B 41456, C 62261, D 66315.
    fallbackIds: [
      [39634, "Sentinel-1A"],
      [41456, "Sentinel-1B"],
      [62261, "Sentinel-1C"],
      [66315, "Sentinel-1D"],
    ],
  },
  {
    mission: "Sentinel-3",
    groupName: "SENTINEL-3",
    // A 41335, B 43437.
    fallbackIds: [
      [41335, "Sentinel-3A"],
      [43437, "Sentinel-3B"],
    ],
  },
  {
    mission: "Landsat",
    groupName: "LANDSAT",
    namePattern: "^LANDSAT [89](\\s|$)",
    // 8: 39084, 9: 49260. Headers are "LANDSAT 8" / "LANDSAT 9".
    fallbackIds: [
      [39084, "LANDSAT 8"],
      [49260, "LANDSAT 9"],
    ],
  },
];

/** Parse a 3-line TLE block into a satellite, or null if unusable. */
function parseBlock(name: string, line1: string, line2: string, mission: string): TleSatellite | null {
  if (!line1.startsWith("1 ") || !line2.startsWith("2 ")) return null;
  try {
    const satrec = satellite.twoline2satrec(line1, line2);
    if (!satrec || !satrec.jdsatepoch) return null;
    // Julian day -> Unix ms (JD 2440587.5 == 1970-01-01T00:00:00Z).
    const epochMs = (satrec.jdsatepoch - 2440587.5) * 86_400_000;
    return {
      name: name.trim() || `NORAD ${satrec.satnum}`,
      mission,
      satnum: satrec.satnum,
      line1,
      line2,
      satrec,
      epochMs,
      swathHalfWidthKm: SWATH_HALF_WIDTHS_KM[mission] ?? 145,
    };
  } catch {
    return null;
  }
}

/** Extract all blocks for one mission from a TLE text file. */
export function parseMissionTles(text: string, mission: string): TleSatellite[] {
  const lines = text.split(/\r?\n/);
  const out: TleSatellite[] = [];
  let pendingName = "";
  for (let i = 0; i < lines.length - 1; i++) {
    const line1 = lines[i].trim();
    const line2 = lines[i + 1]?.trim() ?? "";
    if (line1.startsWith("1 ") && line2.startsWith("2 ")) {
      const name = pendingName;
      pendingName = "";
      const pattern = MISSIONS.find((m) => m.mission === mission)?.namePattern ?? `^${mission}`;
      if (new RegExp(pattern, "i").test(name)) {
        const parsed = parseBlock(name, line1, line2, mission);
        if (parsed) out.push(parsed);
      }
      i++; // skip line2
    } else {
      pendingName = line1;
    }
  }
  return out;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Celes-Trak sometimes answers 403/429 (rate-limit / IP throttling) to
// bursts of requests. Retry those once with backoff instead of giving up
// immediately; other errors are not retried. Each attempt is time-boxed
// (10 s) so a stalled connection can't hang the page indefinitely.
async function fetchText(url: string, attempts = 2, timeoutMs = 10_000): Promise<string> {
  let lastErr = "";
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: { Accept: "text/plain" }, signal: controller.signal });
      if (res.ok) {
        const text = await res.text();
        if (text.includes("\n1 ")) return text;
        lastErr = `${url} did not return TLE data`;
      } else {
        lastErr = `${url} -> HTTP ${res.status}`;
        if (res.status !== 403 && res.status !== 429 && res.status < 500) break;
      }
    } catch (err) {
      lastErr = err instanceof Error ? `${url} -> ${err.message}` : `${url} failed`;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < attempts - 1) await sleep(1200);
  }
  throw new Error(lastErr || `${url} failed`);
}

// Fallback source when Celes-Trak blocks the browser: a GitHub mirror
// of the full catalog, refreshed every 12 hours (raw.githubusercontent
// serves CORS, so this works browser-side).
const MIRROR_URL = "https://raw.githubusercontent.com/jtmiclat/celestrak-historical/main/raw-data/tle-data.txt";

const CACHE_KEY = "next-pass:tle-cache-v3"; // v3: now caches Landsat 8/9 too
const CACHE_MAX_AGE_MS = 60 * 60 * 1000; // refresh hourly

interface CachedTle {
  fetchedAt: number;
  text: string;
  source: string;
}

function readCacheRaw(): CachedTle | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as CachedTle;
  } catch {
    return null;
  }
}

function writeCache(entry: CachedTle) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(entry));
  } catch {
    // Storage full / unavailable: fall back to live fetches.
  }
}

/** Parse a cached combined TLE text back into all missions. */
function parseCached(text: string): TleSatellite[] {
  const out: TleSatellite[] = [];
  for (const m of MISSIONS) out.push(...parseMissionTles(text, m.mission));
  return out;
}

/** Per-satellite Celes-Trak fallback for one mission (last resort). */
async function fetchMissionFallback(config: MissionConfig, failures: string[]): Promise<TleSatellite[]> {
  const satellites: TleSatellite[] = [];
  for (const [id, expectedName] of config.fallbackIds) {
    const url = `https://celestrak.org/NORAD/elements/gp.php?CATNR=${id}&FORMAT=TLE`;
    try {
      const text = await fetchText(url);
      const match = parseMissionTles(text, config.mission).find((s) => s.name.toUpperCase() === expectedName.toUpperCase());
      if (match) satellites.push(match);
      else failures.push(`${url} did not return ${expectedName}`);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
    // Space the fallback requests out so a burst doesn't trip throttling.
    await sleep(400);
  }
  return satellites;
}

/**
 * Background freshness refresh: when the mirror served the birds, try
 * Celes-Trak group files in the background and cache them, so the next
 * load gets fresh elements. Fire-and-forget; failures are ignored.
 */
async function refreshFromCelestrakInBackground(): Promise<void> {
  try {
    const satellites: TleSatellite[] = [];
    const sources: string[] = [];
    for (const m of MISSIONS) {
      const groupUrl = `https://celestrak.org/NORAD/elements/gp.php?NAME=${m.groupName}&FORMAT=TLE`;
      try {
        const found = parseMissionTles(await fetchText(groupUrl, 1), m.mission);
        if (found.length > 0) {
          satellites.push(...found);
          sources.push(groupUrl);
        }
      } catch {
        // Mirror data is already in use; nothing to do.
      }
    }
    if (satellites.length > 0) {
      writeCache({
        fetchedAt: Date.now(),
        text: satellites.map((s) => `${s.name}\n${s.line1}\n${s.line2}`).join("\n"),
        source: [...new Set(sources)].join(" + "),
      });
    }
  } catch {
    // Ignore: the mirror result is already displayed.
  }
}

let inflight: Promise<TleFetchResult> | null = null;

/**
 * Fetch Sentinel-1/2/3 and Landsat 8/9 TLEs (browser-side, no backend). Mirror-first:
 * the GitHub mirror loads in well under a second even when Celes-Trak
 * stalls or 403s, and a background refresh keeps the cache fresh.
 * Returns cached data (under an hour old) unless `forceRefresh` is set.
 * Concurrent calls share one in-flight fetch (StrictMode double-effects).
 */
export async function fetchTles(forceRefresh = false): Promise<TleFetchResult> {
  if (!forceRefresh && inflight) return inflight;
  const promise = fetchTlesImpl(forceRefresh);
  inflight = promise;
  try {
    return await promise;
  } finally {
    if (inflight === promise) inflight = null;
  }
}

async function fetchTlesImpl(forceRefresh = false): Promise<TleFetchResult> {
  const cached = readCacheRaw();
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt <= CACHE_MAX_AGE_MS) {
    const satellites = parseCached(cached.text);
    if (satellites.length > 0) {
      return { satellites, source: cached.source, fetchedAt: cached.fetchedAt };
    }
  }

  const failures: string[] = [];
  // Probe Celes-Trak with a short timeout: if it answers quickly, use it
  // (fresh elements, all birds). If it stalls or 403s, fall back to the
  // mirror instead of waiting on every group file.
  const probe = MISSIONS[0];
  const probeUrl = `https://celestrak.org/NORAD/elements/gp.php?NAME=${probe.groupName}&FORMAT=TLE`;
  let probeSatellites: TleSatellite[] = [];
  try {
    probeSatellites = parseMissionTles(await fetchText(probeUrl, 1, 3_000), probe.mission);
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }
  if (probeSatellites.length === 0) {
    try {
      const text = await fetchText(MIRROR_URL);
      const satellites = MISSIONS.flatMap((m) => parseMissionTles(text, m.mission));
      if (satellites.length > 0) {
        const fetchedAt = Date.now();
        const source = "GitHub mirror (celestrak-historical)";
        writeCache({
          fetchedAt,
          text: satellites.map((s) => `${s.name}\n${s.line1}\n${s.line2}`).join("\n"),
          source,
        });
        void refreshFromCelestrakInBackground();
        return { satellites, source, fetchedAt };
      }
      failures.push("GitHub mirror returned no records");
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  const satellites: TleSatellite[] = [...probeSatellites];
  const sources: string[] = probeSatellites.length > 0 ? [probeUrl] : [];

  // Remaining missions: Celes-Trak group files, sequentially (a burst
  // of gp.php requests trips its 403 throttling).
  const missing: MissionConfig[] = probeSatellites.length === 0 ? [probe] : [];
  for (const m of MISSIONS.slice(1)) {
    const groupUrl = `https://celestrak.org/NORAD/elements/gp.php?NAME=${m.groupName}&FORMAT=TLE`;
    try {
      const found = parseMissionTles(await fetchText(groupUrl), m.mission);
      if (found.length > 0) {
        satellites.push(...found);
        sources.push(groupUrl);
      } else {
        failures.push(`${groupUrl} returned no ${m.mission} records`);
        missing.push(m);
      }
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
      missing.push(m);
    }
  }
  // Still missing: try the mirror for those missions, then per-satellite
  // Celes-Trak fallbacks, one mission at a time.
  if (missing.length > 0) {
    try {
      const text = await fetchText(MIRROR_URL);
      for (const m of missing) {
        const found = parseMissionTles(text, m.mission);
        if (found.length > 0) {
          satellites.push(...found);
          sources.push("GitHub mirror (celestrak-historical)");
        }
      }
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  for (const m of missing.filter((m) => !satellites.some((s) => s.mission === m.mission))) {
    const found = await fetchMissionFallback(m, failures);
    if (found.length > 0) {
      satellites.push(...found);
      sources.push(`Celes-Trak (per-satellite, ${m.mission})`);
    }
  }
  if (satellites.length > 0) {
    const fetchedAt = Date.now();
    const text = satellites.map((s) => `${s.name}\n${s.line1}\n${s.line2}`).join("\n");
    const source = [...new Set(sources)].join(" + ");
    writeCache({ fetchedAt, text, source });
    return { satellites, source, fetchedAt };
  }
  // Last resort: stale (expired) cache is still usable for pass prediction
  // — TLEs stay valid for days — rather than showing "unavailable".
  if (cached) {
    const stale = parseCached(cached.text);
    if (stale.length > 0) {
      return {
        satellites: stale,
        source: `${cached.source} (stale cache — Celes-Trak unreachable)`,
        fetchedAt: cached.fetchedAt,
      };
    }
  }
  throw new Error(`No TLEs could be fetched (${failures.join("; ")})`);
}
