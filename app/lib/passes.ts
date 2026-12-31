import * as satellite from "satellite.js";
import type { TleSatellite } from "./tle";

/**
 * Swath half-widths (km), by mission. A point is "in swath" when the
 * nadir ground track comes within this distance of it.
 *
 * - Sentinel-2: 290 km swath -> 145 km. The real swath is nadir-centred.
 * - Sentinel-1: 250 km IW swath -> 125 km. Approximation only: the SAR
 *   swath is offset to one side of the ground track (look angle ~31-46 deg)
 *   and acquisitions are scheduled, not continuous — treat these as
 *   approximate / candidate passes, not guaranteed acquisitions.
 * - Sentinel-3: 1400 km swath (OLCI / SLSTR single view) -> 700 km.
 * - Landsat 8 / 9: 185 km swath (OLI, nadir-centred) -> 92.5 km. Optical
 *   only, so acquisitions happen on daylight passes.
 */
export const SWATH_HALF_WIDTH_KM = 145;
export const SWATH_HALF_WIDTHS_KM: Record<string, number> = {
  "Sentinel-1": 125,
  "Sentinel-2": 145,
  "Sentinel-3": 700,
  "Landsat": 92.5,
};

export interface Pass {
  satelliteName: string;
  satnum: string;
  /** Mission, e.g. "Sentinel-2". */
  mission: string;
  /** Time of closest ground-track approach, ms since Unix epoch. */
  timeMs: number;
  /** Closest ground-track distance, km. */
  distanceKm: number;
  /** Half-width of this mission's swath, km. */
  swathHalfWidthKm: number;
  isDay: boolean;
}

export interface PassResult {
  lastPass: Pass | null;
  nextPasses: Pass[];
}

const EARTH_MU = 398600.4418; // km^3/s^2
const TWO_PI = Math.PI * 2;

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Julian day for a Unix timestamp (UTC). */
function julianDay(dateMs: number): number {
  const d = new Date(dateMs);
  return (
    367 * d.getUTCFullYear() -
    Math.floor(7 * (d.getUTCFullYear() + Math.floor((d.getUTCMonth() + 9) / 12)) * 0.25) +
    Math.floor(275 * (d.getUTCMonth() + 1) / 9) +
    d.getUTCDate() +
    1721013.5 +
    ((d.getUTCMilliseconds() / 60000 + d.getUTCSeconds() / 60 + d.getUTCMinutes()) / 60 + d.getUTCHours()) / 24
  );
}

function normalizeAngle(rad: number): number {
  return ((rad % TWO_PI) + TWO_PI) % TWO_PI;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Fast Keplerian sub-satellite point from the TLE mean elements.
 * Used only to screen orbits; final pass times are refined with SGP4.
 */
function keplerSubpoint(satrec: satellite.SatRec, dateMs: number): { lat: number; lng: number } {
  const epochMs = (satrec.jdsatepoch - 2440587.5) * 86_400_000;
  const dtMin = (dateMs - epochMs) / 60_000;
  const e = satrec.ecco;
  // Use SGP4's mean-element rates (mdot / argpdot / nodedot) so the screen
  // stays aligned with SGP4 over days; plain no/argpo/nodeo drift ~18°.
  const M = normalizeAngle(satrec.mo + satrec.mdot * dtMin);

  // Solve Kepler's equation E - e*sin(E) = M by Newton iteration.
  let E = e < 0.8 ? M : Math.PI;
  for (let i = 0; i < 6; i++) {
    const f = E - e * Math.sin(E) - M;
    E -= f / (1 - e * Math.cos(E));
  }
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  // satrec.no is in rad/min; EARTH_MU is in km^3/s^2, so convert to rad/s.
  const a = Math.cbrt(EARTH_MU / (satrec.no / 60) ** 2); // semi-major axis, km
  const r = a * (1 - e * Math.cos(E));
  const xOrb = r * Math.cos(nu);
  const yOrb = r * Math.sin(nu);

  const nodeo = satrec.nodeo + satrec.nodedot * dtMin;
  const argpo = satrec.argpo + satrec.argpdot * dtMin;
  const cosO = Math.cos(nodeo);
  const sinO = Math.sin(nodeo);
  const cosI = Math.cos(satrec.inclo);
  const sinI = Math.sin(satrec.inclo);
  const cosW = Math.cos(argpo);
  const sinW = Math.sin(argpo);

  const x = (cosO * cosW - sinO * sinW * cosI) * xOrb + (-cosO * sinW - sinO * cosW * cosI) * yOrb;
  const y = (sinO * cosW + cosO * sinW * cosI) * xOrb + (-sinO * sinW + cosO * cosW * cosI) * yOrb;
  const z = sinW * sinI * xOrb + cosW * sinI * yOrb;

  const geo = satellite.eciToGeodetic({ x, y, z }, satellite.gstime(new Date(dateMs)));
  let lng = radToDeg(geo.longitude);
  if (lng > 180) lng -= 360;
  if (lng < -180) lng += 360;
  return { lat: radToDeg(geo.latitude), lng };
}

/** Ground-track distance at a time, using full SGP4 propagation. */
function sgp4DistanceKm(satrec: satellite.SatRec, dateMs: number, lat: number, lng: number): number {
  const result = satellite.propagate(satrec, new Date(dateMs));
  if (!result || typeof result.position === "boolean") return Number.POSITIVE_INFINITY;
  const geo = satellite.eciToGeodetic(result.position, satellite.gstime(new Date(dateMs)));
  return haversineKm(lat, lng, radToDeg(geo.latitude), radToDeg(geo.longitude));
}

/** Golden-section search for the minimum of distance(t) near t0. */
function refineClosestApproach(satrec: satellite.SatRec, t0Ms: number, lat: number, lng: number): { timeMs: number; distanceKm: number } {
  let a = t0Ms - 90_000;
  let b = t0Ms + 90_000;
  const ratio = (Math.sqrt(5) - 1) / 2;
  let c = b - ratio * (b - a);
  let d = a + ratio * (b - a);
  let fc = sgp4DistanceKm(satrec, c, lat, lng);
  let fd = sgp4DistanceKm(satrec, d, lat, lng);
  for (let i = 0; i < 28; i++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - ratio * (b - a);
      fc = sgp4DistanceKm(satrec, c, lat, lng);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + ratio * (b - a);
      fd = sgp4DistanceKm(satrec, d, lat, lng);
    }
  }
  const timeMs = (a + b) / 2;
  return { timeMs, distanceKm: sgp4DistanceKm(satrec, timeMs, lat, lng) };
}

/** Sun right ascension / declination (low-precision, Meeus), in radians. */
function sunRaDec(dateMs: number): { ra: number; decl: number } {
  const jd = julianDay(dateMs);
  const t = (jd - 2451545.0) / 36525;
  const meanLng = ((280.46646 + 36000.76983 * t + 0.0003032 * t * t) % 360) * (Math.PI / 180);
  const meanAnom = ((357.52911 + 35999.05029 * t - 0.0000142 * t * t) % 360) * (Math.PI / 180);
  const centre =
    (1.914602 - 0.004817 * t) * Math.sin(meanAnom) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * meanAnom) +
    0.000287 * Math.sin(3 * meanAnom);
  const trueLng = meanLng + centre * (Math.PI / 180);
  const obliquity = (23.439291 - 0.0001303 * t) * (Math.PI / 180);
  return {
    ra: Math.atan2(Math.sin(trueLng) * Math.cos(obliquity), Math.cos(trueLng)),
    decl: Math.asin(Math.sin(obliquity) * Math.sin(trueLng)),
  };
}

/** Is the Sun above the horizon at the target at this time? */
function isDaylight(lat: number, lng: number, dateMs: number): boolean {
  const sun = sunRaDec(dateMs);
  const gmst = satellite.gstime(new Date(dateMs));
  const cosDecl = Math.cos(sun.decl);
  // Sun direction in ECI, rotated into Earth-fixed frame by GMST.
  const xEci = cosDecl * Math.cos(sun.ra);
  const yEci = cosDecl * Math.sin(sun.ra);
  const xEcf = Math.cos(gmst) * xEci + Math.sin(gmst) * yEci;
  const yEcf = -Math.sin(gmst) * xEci + Math.cos(gmst) * yEci;
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180;
  const sinElevation =
    xEcf * Math.cos(latRad) * Math.cos(lngRad) +
    yEcf * Math.cos(latRad) * Math.sin(lngRad) +
    Math.sin(sun.decl) * Math.sin(latRad);
  return sinElevation > 0;
}

/**
 * Find every swath pass for a point: the most recent pass before `nowMs`
 * and all passes in the next 48 hours. A pass is a closest approach of
 * the ground track within the mission's swath half-width.
 */
export function findPasses(
  satellites: TleSatellite[],
  lat: number,
  lng: number,
  nowMs: number,
): PassResult {
  const startMs = nowMs - 24 * 60 * 60 * 1000;
  const endMs = nowMs + 48 * 60 * 60 * 1000;
  const stepMs = 60_000; // 1-minute Keplerian screening grid
  const passes: Pass[] = [];

  for (const sat of satellites) {
    const halfWidth = sat.swathHalfWidthKm;
    const samples: number[] = [];
    for (let t = startMs; t <= endMs; t += stepMs) {
      const sub = keplerSubpoint(sat.satrec, t);
      samples.push(haversineKm(lat, lng, sub.lat, sub.lng));
    }

    // One local minimum per orbit; refine each candidate with SGP4. The
    // prefilter must exceed the half-width by the ground-track travel in
    // half a sample interval (~30 s x 7 km/s ~ 210 km), or a shallow
    // Sentinel-3 (700 km) pass would be screened out before refinement.
    const prefilterKm = halfWidth + 250;
    for (let i = 1; i < samples.length - 1; i++) {
      if (samples[i] < samples[i - 1] && samples[i] <= samples[i + 1] && samples[i] < prefilterKm) {
        const refined = refineClosestApproach(sat.satrec, startMs + i * stepMs, lat, lng);
        if (refined.distanceKm <= halfWidth) {
          passes.push({
            satelliteName: sat.name,
            satnum: sat.satnum,
            mission: sat.mission,
            timeMs: refined.timeMs,
            distanceKm: refined.distanceKm,
            swathHalfWidthKm: halfWidth,
            isDay: isDaylight(lat, lng, refined.timeMs),
          });
        }
      }
    }
  }

  passes.sort((a, b) => a.timeMs - b.timeMs);
  const past = passes.filter((p) => p.timeMs <= nowMs);
  const future = passes.filter((p) => p.timeMs > nowMs);
  return { lastPass: past[past.length - 1] ?? null, nextPasses: future };
}

export type LatLngTuple = [number, number];

export interface ImagingPath {
  /** Nadir ground track while the target is in swath (lng unwrapped for
   *  polyline continuity across the antimeridian). */
  center: Array<{ lat: number; lng: number; timeMs: number }>;
  /** Ground track extended ~3x along-track beyond `center` (same
   *  unwrapping), sampled every 2 s. The swath edges below follow
   *  this extended track, so the footprint extends the same amount
   *  as the dashed track. */
  track: Array<{ lat: number; lng: number; timeMs: number }>;
  /** Swath edges, offset perpendicular to the extended ground track
   *  by the half-width. */
  left: LatLngTuple[];
  right: LatLngTuple[];
  entryMs: number;
  exitMs: number;
}

/** SGP4 sub-satellite point at a time. */
function sgp4Subpoint(satrec: satellite.SatRec, dateMs: number): { lat: number; lng: number } {
  const result = satellite.propagate(satrec, new Date(dateMs));
  const geo = result && typeof result.position !== "boolean"
    ? satellite.eciToGeodetic(result.position, satellite.gstime(new Date(dateMs)))
    : { latitude: 0, longitude: 0 };
  let lng = radToDeg(geo.longitude);
  if (lng > 180) lng -= 360;
  if (lng < -180) lng += 360;
  return { lat: radToDeg(geo.latitude), lng };
}

/** Destination point at `distKm` from (lat,lng) along `bearingRad`. */
function destinationPoint(lat: number, lng: number, bearingRad: number, distKm: number): { lat: number; lng: number } {
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180;
  const delta = distKm / 6371;
  const lat2 = Math.asin(
    Math.sin(latRad) * Math.cos(delta) + Math.cos(latRad) * Math.sin(delta) * Math.cos(bearingRad),
  );
  const lng2 = lngRad + Math.atan2(
    Math.sin(bearingRad) * Math.sin(delta) * Math.cos(latRad),
    Math.cos(delta) - Math.sin(latRad) * Math.sin(lat2),
  );
  let outLng = radToDeg(lng2);
  if (outLng > 180) outLng -= 360;
  if (outLng < -180) outLng += 360;
  return { lat: radToDeg(lat2), lng: outLng };
}

function bearingRad(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLng = toRad(lng2 - lng1);
  return Math.atan2(
    Math.sin(dLng) * Math.cos(toRad(lat2)),
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng),
  );
}

/** Unwrap lngs sequentially (first point as-is) so a polyline stays
 *  continuous across the antimeridian. */
function unwrapTimedPoints(points: Array<{ lat: number; lng: number; timeMs: number }>): Array<{ lat: number; lng: number; timeMs: number }> {
  const out: Array<{ lat: number; lng: number; timeMs: number }> = [];
  for (const p of points) {
    let lng = p.lng;
    if (out.length > 0) {
      while (lng - out[out.length - 1].lng > 180) lng -= 360;
      while (lng - out[out.length - 1].lng < -180) lng += 360;
    }
    out.push({ lat: p.lat, lng, timeMs: p.timeMs });
  }
  return out;
}

function unwrapLngs(points: Array<{ lat: number; lng: number; timeMs?: number }>): LatLngTuple[] {
  const out: LatLngTuple[] = [];
  let prev = 0;
  for (const p of points) {
    let lng = p.lng;
    if (out.length > 0) {
      while (lng - prev > 180) lng -= 360;
      while (lng - prev < -180) lng += 360;
    }
    out.push([p.lat, lng]);
    prev = lng;
  }
  return out;
}

/**
 * Imaging path for one pass: the ground-track segment while the target is
 * within the swath, plus the two swath edges offset perpendicular to it.
 * Samples SGP4 every 2 s around the closest approach (up to +-15 min),
 * keeping the contiguous segment containing the closest approach.
 * ~900 propagations for the in-swath segment, plus a second 2 s pass
 * over the extended track (which also drives the swath edges);
 * call only for the highlighted pass. The 2 s step
 * matters: a grazing Sentinel-1/2 swath chord can be only a few seconds
 * long, and a 10 s grid would miss it entirely, collapsing the path to
 * a single fallback point (no track or swath drawn).
 */
export function imagingPathForPass(
  satrec: satellite.SatRec,
  pass: Pass,
  lat: number,
  lng: number,
): ImagingPath {
  const stepMs = 2_000;
  const windowMs = 15 * 60_000;
  const sampled: Array<{ timeMs: number; lat: number; lng: number; distanceKm: number }> = [];
  for (let t = pass.timeMs - windowMs; t <= pass.timeMs + windowMs; t += stepMs) {
    const sub = sgp4Subpoint(satrec, t);
    sampled.push({ timeMs: t, lat: sub.lat, lng: sub.lng, distanceKm: haversineKm(lat, lng, sub.lat, sub.lng) });
  }
  const centreIdx = sampled.reduce(
    (best, s, i) => (Math.abs(s.timeMs - pass.timeMs) < Math.abs(sampled[best].timeMs - pass.timeMs) ? i : best),
    0,
  );
  let lo = centreIdx;
  let hi = centreIdx;
  while (lo > 0 && sampled[lo - 1].distanceKm <= pass.swathHalfWidthKm) lo--;
  while (hi < sampled.length - 1 && sampled[hi + 1].distanceKm <= pass.swathHalfWidthKm) hi++;
  let center = sampled.slice(lo, hi + 1);
  if (center.length === 0 || center[0].distanceKm > pass.swathHalfWidthKm && center.length === 1) {
    // Grazing pass: no 10 s sample landed inside the swath. Fall back to
    // the closest-approach point itself.
    const sub = sgp4Subpoint(satrec, pass.timeMs);
    center = [{ timeMs: pass.timeMs, lat: sub.lat, lng: sub.lng, distanceKm: pass.distanceKm }];
  }

  // Extend both the drawn ground track and the swath footprint ~3x
  // along-track beyond the in-swath segment: 1.5x the swath
  // half-duration on each side, plus 1.5 swath half-widths of travel
  // (~7 km/s ground speed) so even a grazing pass gets a usable
  // footprint. Capped at +-30 min so a Sentinel-3 pass never draws
  // a near-full orbit. `center`/`entryMs`/`exitMs` still describe
  // only the target-in-swath segment; only the drawn track and
  // swath edges are longer.
  const swathHalfDurationMs = Math.max(
    pass.timeMs - center[0].timeMs,
    center[center.length - 1].timeMs - pass.timeMs,
  );
  const trackHalfWindowMs = Math.min(
    30 * 60_000,
    1.5 * swathHalfDurationMs + (1.5 * pass.swathHalfWidthKm / 7.0) * 1000,
  );
  const trackRaw: Array<{ lat: number; lng: number; timeMs: number }> = [];
  for (let t = pass.timeMs - trackHalfWindowMs; t <= pass.timeMs + trackHalfWindowMs; t += stepMs) {
    const sub = sgp4Subpoint(satrec, t);
    trackRaw.push({ timeMs: t, lat: sub.lat, lng: sub.lng });
  }
  const left: Array<{ lat: number; lng: number }> = [];
  const right: Array<{ lat: number; lng: number }> = [];
  trackRaw.forEach((p, i) => {
    const prev = trackRaw[Math.max(0, i - 1)];
    const next = trackRaw[Math.min(trackRaw.length - 1, i + 1)];
    const trackBearing = prev === next ? 0 : bearingRad(prev.lat, prev.lng, next.lat, next.lng);
    left.push(destinationPoint(p.lat, p.lng, trackBearing - Math.PI / 2, pass.swathHalfWidthKm));
    right.push(destinationPoint(p.lat, p.lng, trackBearing + Math.PI / 2, pass.swathHalfWidthKm));
  });
  return {
    center: unwrapTimedPoints(center),
    track: unwrapTimedPoints(trackRaw),
    left: unwrapLngs(left),
    right: unwrapLngs(right),
    entryMs: center[0].timeMs,
    exitMs: center[center.length - 1].timeMs,
  };
}

/** Format a timestamp as "YYYY-MM-DD HH:mm:ss UTC". */
export function formatUtc(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d+Z$/, " UTC");
}
