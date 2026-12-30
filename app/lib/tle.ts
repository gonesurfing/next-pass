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
      if (new RegExp(`^${mission}`, "i").test(name)) {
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

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { Accept: "text/plain" } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes("\n1 ")) throw new Error(`${url} did not return TLE data`);
  return text;
}

const CACHE_KEY = "next-pass:tle-cache-v2"; // v2: now caches all missions
const CACHE_MAX_AGE_MS = 60 * 60 * 1000; // refresh hourly

interface CachedTle {
  fetchedAt: number;
  text: string;
  source: string;
}

function readCache(): CachedTle | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedTle;
    if (Date.now() - parsed.fetchedAt > CACHE_MAX_AGE_MS) return null;
    return parsed;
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

/** Fetch one mission: group file first, then per-satellite fallbacks. */
async function fetchMission(config: MissionConfig): Promise<{ satellites: TleSatellite[]; source: string }> {
  const groupUrl = `https://celestrak.org/NORAD/elements/gp.php?NAME=${config.groupName}&FORMAT=TLE`;
  const failures: string[] = [];
  try {
    const text = await fetchText(groupUrl);
    const satellites = parseMissionTles(text, config.mission);
    if (satellites.length > 0) return { satellites, source: groupUrl };
    failures.push(`${groupUrl} returned no ${config.mission} records`);
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }

  // Per-satellite fallback: each bird is fetched and validated independently,
  // so a missing/stale element set for one bird doesn't lose the others.
  const satellites: TleSatellite[] = [];
  for (const [id, expectedName] of config.fallbackIds) {
    const url = `https://celestrak.org/NORAD/elements/gp.php?CATNR=${id}&FORMAT=TLE`;
    try {
      const text = await fetchText(url);
      const match = parseMissionTles(text, config.mission).find((s) => s.name === expectedName);
      if (match) satellites.push(match);
      else failures.push(`${url} did not return ${expectedName}`);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (satellites.length > 0) {
    return { satellites, source: `Celes-Trak (per-satellite, ${config.mission})` };
  }
  throw new Error(`No ${config.mission} TLEs could be fetched from Celes-Trak (${failures.join("; ")})`);
}

/**
 * Fetch Sentinel-1/2/3 TLEs from Celes-Trak (browser-side, no backend).
 * Each mission tries its group file first, then per-satellite files.
 * Returns cached data (under an hour old) unless `forceRefresh` is set.
 */
export async function fetchSentinelTles(forceRefresh = false): Promise<TleFetchResult> {
  if (!forceRefresh) {
    const cached = readCache();
    if (cached) {
      const satellites = parseCached(cached.text);
      if (satellites.length > 0) {
        return { satellites, source: cached.source, fetchedAt: cached.fetchedAt };
      }
    }
  }

  // Missions are independent: one failing shouldn't lose the others.
  const results = await Promise.allSettled(MISSIONS.map((m) => fetchMission(m)));
  const satellites: TleSatellite[] = [];
  const sources: string[] = [];
  const failures: string[] = [];
  for (const r of results) {
    if (r.status === "fulfilled") {
      satellites.push(...r.value.satellites);
      sources.push(r.value.source);
    } else {
      failures.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
    }
  }
  if (satellites.length > 0) {
    const fetchedAt = Date.now();
    const text = satellites.map((s) => `${s.name}\n${s.line1}\n${s.line2}`).join("\n");
    const source = [...new Set(sources)].join(" + ");
    writeCache({ fetchedAt, text, source });
    return { satellites, source, fetchedAt };
  }
  throw new Error(`No Sentinel TLEs could be fetched from Celes-Trak (${failures.join("; ")})`);
}
