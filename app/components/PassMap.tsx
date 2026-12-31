import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { GlobeControl, Map, NavigationControl, GeoJSONSource, setWorkerUrl } from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import "maplibre-gl/dist/maplibre-gl.css";
import { findPasses, formatUtc, imagingPathForPass, type Pass, type PassResult } from "../lib/passes";
import {
  cloudCoverAt,
  cloudCoverLabel,
  cloudCoverTextClass,
  fetchCloudCover,
  type CloudCoverage,
} from "../lib/cloud-cover";
import type { TleSatellite } from "../lib/tle";

// EOxCloudless (EOX IT Services GmbH) Sentinel-2 cloud-free mosaic, 2025.
// CC BY-NC-SA 4.0 — non-commercial use only. MapLibre substitutes {x}/{y}
// into the template, so the {y}/{x} order below matches EOX's WMTS
// /default/g/{z}/{y}/{x}.jpg. Verified live: real tiles to z18, z19 → 404.
const IMAGERY_ATTRIBUTION =
  "EOxCloudless by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025)";
const STYLE = {
  version: 8 as const,
  projection: { type: "globe" as const },
  sources: {
    imagery: {
      type: "raster" as const,
      tiles: [
        "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/{z}/{y}/{x}.jpg",
      ],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 18,
      attribution: IMAGERY_ATTRIBUTION,
    },
  },
  layers: [
    { id: "imagery", type: "raster" as const, source: "imagery" },
  ],
};

function emptyFC(): FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function pointFC(lng: number, lat: number): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: {} }],
  };
}

function lineFC(coords: Array<[number, number]>): FeatureCollection {
  if (coords.length < 2) return emptyFC();
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} }],
  };
}

function polygonFC(ring: Array<[number, number]>): FeatureCollection {
  if (ring.length < 3) return emptyFC();
  const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? ring
    : [...ring, ring[0]];
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [closed] }, properties: {} }],
  };
}

function PassRow({
  pass,
  highlighted,
  onSelect,
  cloudPercent,
}: {
  pass: Pass;
  highlighted?: boolean;
  onSelect?: (pass: Pass) => void;
  /** Forecast sky (cloud) coverage at this pass, 0–100; undefined when unavailable. */
  cloudPercent?: number | null;
}) {
  const inner = (
    <>
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${highlighted ? "bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.8)]" : "bg-slate-600"}`}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-slate-100">{pass.satelliteName}</span>
        <span className="block font-mono text-xs text-sky-300/90">{formatUtc(pass.timeMs)}</span>
        {pass.modes && (
          <span className="flex flex-wrap gap-1">
            {pass.modes.map((m) => (
              <span key={m} className="rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold ring-1 bg-sky-500/10 text-sky-300 ring-sky-400/30">
                {m}
              </span>
            ))}
          </span>
        )}
        {cloudPercent != null && (
          <span className={`block font-mono text-xs ${cloudCoverTextClass(cloudPercent)}`} title={`Sky cover: ${cloudCoverLabel(cloudPercent)}`}>
            {cloudPercent}% cloud · {cloudCoverLabel(cloudPercent)}
          </span>
        )}
      </span>
      <span className="shrink-0 font-mono text-xs text-slate-400">{pass.modes ? pass.modes.join(" / ") : `${pass.swathHalfWidthKm * 2} km`}</span>
    </>
  );
  if (onSelect) {
    return (
      <button
        onClick={() => onSelect(pass)}
        className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-sky-400 ${
          highlighted
            ? "bg-sky-500/15 ring-1 ring-sky-400/50"
            : "hover:bg-white/5 hover:ring-1 hover:ring-slate-700/60"
        }`}
        title={highlighted ? "Highlighted pass" : "Highlight this pass on the map"}
      >
        {inner}
      </button>
    );
  }
  return <div className="flex items-center gap-2.5">{inner}</div>;
}

export function PassMap({ satellites }: { satellites: TleSatellite[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const mapReadyRef = useRef(false);
  const [selected, setSelected] = useState<{ lat: number; lng: number } | null>(null);
  const [result, setResult] = useState<PassResult | null>(null);
  const [computing, setComputing] = useState(false);
  const [highlightedPass, setHighlightedPass] = useState<Pass | null>(null);
  const [cloudCoverage, setCloudCoverage] = useState<CloudCoverage | null>(null);
  const [cloudState, setCloudState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  // Bottom-sheet drag offset (mobile grabber); >90px on release dismisses.
  const [dragY, setDragY] = useState(0);
  const dragRef = useRef<{ startY: number; y: number } | null>(null);
  const requestRef = useRef(0);

  // Compute passes whenever a new point is picked.
  useEffect(() => {
    if (!selected || satellites.length === 0) {
      setResult(null);
      setComputing(false);
      return;
    }
    const requestId = ++requestRef.current;
    setComputing(true);
    setResult(null);
    const nowMs = Date.now();
    // Yield so the panel can show "Calculating…" before the search runs.
    const timer = setTimeout(() => {
      const found = findPasses(satellites, selected.lat, selected.lng, nowMs);
      if (requestRef.current === requestId) {
        setResult(found);
        setComputing(false);
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [selected, satellites]);

  // Sky (cloud) coverage for the clicked point — fetched independently of
  // the pass search, so it shows while passes are still computing.
  // NDFD (NOAA) for US sites, Open-Meteo worldwide fallback.
  useEffect(() => {
    if (!selected) {
      setCloudCoverage(null);
      setCloudState("idle");
      return;
    }
    const controller = new AbortController();
    setCloudCoverage(null);
    setCloudState("loading");
    fetchCloudCover(selected.lat, selected.lng, controller.signal)
      .then((coverage) => {
        if (!controller.signal.aborted) {
          setCloudCoverage(coverage);
          setCloudState("ready");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setCloudState("error");
      });
    return () => controller.abort();
  }, [selected]);

  // Highlight the first upcoming pass by default (falling back to the last
  // pass when there is no upcoming one); clicking a row re-highlights.
  useEffect(() => {
    setHighlightedPass(result?.nextPasses[0] ?? result?.lastPass ?? null);
  }, [result]);

  // Imaging path (ground track + swath footprint) for the highlighted pass
  // only — ~900 SGP4 propagations for the in-swath segment plus a 2 s
  // pass over the ~3x-longer extended track/swath, cheap enough to
  // recompute on highlight.
  const imagingPath = useMemo(() => {
    if (!selected || !highlightedPass) return null;
    const sat = satellites.find((s) => s.satnum === highlightedPass.satnum) ?? satellites.find((s) => s.name === highlightedPass.satelliteName);
    return sat ? imagingPathForPass(sat.satrec, highlightedPass, selected.lat, selected.lng) : null;
  }, [selected, highlightedPass, satellites]);

  // Closest-approach point on the nadir ground track (the dashed line).
  // Use `track`, not `center`: for Sentinel-1 `center` mirrors the IW
  // band centre, shifted ~469 km right of the track, so picking from
  // it would put the marker off the dashed line.
  const closestPoint = imagingPath?.track.reduce(
    (best, p) => (Math.abs(p.timeMs - (highlightedPass?.timeMs ?? 0)) < Math.abs(best.timeMs - (highlightedPass?.timeMs ?? 0)) ? p : best),
    imagingPath?.track[0] ?? { lat: 0, lng: 0, timeMs: 0 },
  );

  // Latest values for the imperative map sync (called from the load handler
  // and from the sync effect below).
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const imagingPathRef = useRef(imagingPath);
  imagingPathRef.current = imagingPath;
  const closestPointRef = useRef(closestPoint);
  closestPointRef.current = closestPoint;

  const setSourceData = (map: Map, id: string, data: FeatureCollection) => {
    const src = map.getSource(id);
    if (src instanceof GeoJSONSource) src.setData(data);
  };

  const syncLayers = (map: Map) => {
    const sel = selectedRef.current;
    setSourceData(map, "selected-point", sel ? pointFC(sel.lng, sel.lat) : emptyFC());

    const path = imagingPathRef.current;
    const closest = closestPointRef.current;
    // Left/right are [lat, lng] tuples, unwrapped across the antimeridian
    // — keep them unwrapped so the swath stays continuous.
    const bandFC = (left: Array<[number, number]>, right: Array<[number, number]>): FeatureCollection => {
      if (left.length < 2 || right.length < 2) return emptyFC();
      const ring: Array<[number, number]> = [
        ...left.map(([lat, lng]) => [lng, lat] as [number, number]),
        ...right.slice().reverse().map(([lat, lng]) => [lng, lat] as [number, number]),
      ];
      return polygonFC(ring);
    };
    if (path?.bands) {
      // Sentinel-1: one polygon per SAR mode band (IW / EW / SM).
      setSourceData(map, "swath", emptyFC());
      for (const band of path.bands) {
        setSourceData(map, `swath-${band.mode.toLowerCase()}`, bandFC(band.left, band.right));
      }
    } else if (path && path.left.length >= 2 && path.right.length >= 2) {
      setSourceData(map, "swath", bandFC(path.left, path.right));
      for (const mode of ["iw", "ew", "sm"]) setSourceData(map, `swath-${mode}`, emptyFC());
    } else {
      setSourceData(map, "swath", emptyFC());
      for (const mode of ["iw", "ew", "sm"]) setSourceData(map, `swath-${mode}`, emptyFC());
    }
    setSourceData(
      map,
      "track",
      path && path.track.length >= 2
        ? lineFC(path.track.map((p) => [p.lng, p.lat] as [number, number]))
        : emptyFC(),
    );
    setSourceData(
      map,
      "closest-point",
      path && closest ? pointFC(closest.lng, closest.lat) : emptyFC(),
    );
  };

  // Create the map once. SPA mode (ssr: false), so WebGL runs client-only.
  // Point MapLibre at the worker file served/copied by the Vite plugin
  // (vite.config.ts) — its default ./maplibre-gl-worker.mjs URL is never
  // emitted by the bundler, so GeoJSON layers would never tile.
  useEffect(() => {
    setWorkerUrl(`${import.meta.env.BASE_URL}maplibre-gl-worker.mjs`);
    if (!containerRef.current) return;
    const map = new Map({
      container: containerRef.current,
      style: STYLE,
      center: [-98.5, 39.5],
      zoom: 1.6,
      attributionControl: {
        compact: false,
        customAttribution: IMAGERY_ATTRIBUTION,
      },
    });
    mapRef.current = map;
    // top-left: the pass panel overlays the right edge (bottom sheet
    // on mobile), so the controls must not share that corner.
    map.addControl(new NavigationControl({ showCompass: true }), "top-left");
    // Toggles globe <-> mercator; the style already starts on the globe.
    map.addControl(new GlobeControl(), "top-left");

    map.on("load", () => {
      map.addSource("swath", { type: "geojson", data: emptyFC() });
      // Sentinel-1 mode bands: IW (sky), EW (emerald), SM (amber).
      map.addSource("swath-iw", { type: "geojson", data: emptyFC() });
      map.addSource("swath-ew", { type: "geojson", data: emptyFC() });
      map.addSource("swath-sm", { type: "geojson", data: emptyFC() });
      map.addSource("track", { type: "geojson", data: emptyFC() });
      map.addSource("selected-point", { type: "geojson", data: emptyFC() });
      map.addSource("closest-point", { type: "geojson", data: emptyFC() });

      map.addLayer({
        id: "swath-fill",
        type: "fill",
        source: "swath",
        paint: { "fill-color": "#38bdf8", "fill-opacity": 0.18 },
      });
      map.addLayer({
        id: "swath-outline",
        type: "line",
        source: "swath",
        paint: { "line-color": "#7dd3fc", "line-width": 1 },
      });
      for (const [mode, color] of [["iw", "#38bdf8"], ["ew", "#34d399"], ["sm", "#fbbf24"]] as const) {
        map.addLayer({
          id: `swath-${mode}-fill`,
          type: "fill",
          source: `swath-${mode}`,
          paint: { "fill-color": color, "fill-opacity": 0.18 },
        });
        map.addLayer({
          id: `swath-${mode}-outline`,
          type: "line",
          source: `swath-${mode}`,
          paint: { "line-color": color, "line-width": 1 },
        });
      }
      map.addLayer({
        id: "track",
        type: "line",
        source: "track",
        paint: {
          "line-color": "#7dd3fc",
          "line-width": 2.5,
          "line-dasharray": [6, 4],
        },
      });
      map.addLayer({
        id: "selected-point",
        type: "circle",
        source: "selected-point",
        paint: {
          "circle-radius": 7,
          "circle-color": "#38bdf8",
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
        },
      });
      // Amber so the closest-approach point reads apart from the click.
      map.addLayer({
        id: "closest-point",
        type: "circle",
        source: "closest-point",
        paint: {
          "circle-radius": 7,
          "circle-color": "#fbbf24",
          "circle-stroke-width": 2,
          "circle-stroke-color": "#05080e",
        },
      });
      mapReadyRef.current = true;
      syncLayers(map);
    });

    map.on("click", (e) => {
      setSelected({ lat: e.lngLat.lat, lng: e.lngLat.lng });
    });

    return () => {
      mapReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the GeoJSON layers in step with the highlighted pass / selection.
  useEffect(() => {
    if (mapReadyRef.current && mapRef.current) {
      syncLayers(mapRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imagingPath, selected, closestPoint]);

  // Grabber drag handlers: follow the finger, dismiss past 90px, else snap back.
  const onGrabberPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, y: 0 };
    setDragY(0);
  };
  const onGrabberPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const y = Math.max(0, e.clientY - dragRef.current.startY);
    dragRef.current.y = y;
    setDragY(y);
  };
  const onGrabberPointerUp = () => {
    setDragY(0);
    if (dragRef.current && dragRef.current.y > 90) setSelected(null);
    dragRef.current = null;
  };

  const highlightedCloud = cloudCoverage && highlightedPass ? cloudCoverAt(cloudCoverage, highlightedPass.timeMs) : null;
  const nowCloud = cloudCoverage ? cloudCoverAt(cloudCoverage, Date.now()) : null;
  const hourFmt = (ms: number) => `${formatUtc(ms).slice(11, 19)} UTC`;

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />

      {!selected && (
        <div className="panel pointer-events-none absolute bottom-4 left-4 flex w-max max-w-[calc(100%-2rem)] items-center gap-2.5 px-4 py-2.5 text-sm text-slate-300 max-sm:bottom-16 max-sm:left-1/2 max-sm:-translate-x-1/2 max-sm:text-center">
          <span className="h-2 w-2 animate-pulse rounded-full bg-sky-400" aria-hidden="true" />
          Click anywhere on the globe to see satellite passes for that point.
        </div>
      )}

      {selected && (
        <>
          {/* Dim the map behind the sheet on phones; tap to dismiss. */}
          <div className="backdrop-in absolute inset-0 z-10 bg-black/55 sm:hidden" onClick={() => setSelected(null)} />
          <aside
            className="panel sheet-in absolute z-20 inset-x-0 bottom-0 max-h-[60dvh] overflow-y-auto rounded-t-3xl sm:left-auto sm:bottom-0 sm:right-0 sm:top-0 sm:max-h-none sm:w-[320px] sm:rounded-none sm:border-r-0 sm:shadow-none lg:w-[380px]"
            style={dragY ? { transform: `translateY(${dragY}px)` } : undefined}
          >
            {/* Grabber: drag down to dismiss (mobile only). */}
            <div
              className="flex touch-none justify-center pb-2 pt-3 sm:hidden"
              role="button"
              aria-label="Drag down to close"
              onPointerDown={onGrabberPointerDown}
              onPointerMove={onGrabberPointerMove}
              onPointerUp={onGrabberPointerUp}
              onPointerCancel={onGrabberPointerUp}
            >
              <div className="h-1.5 w-11 touch-none rounded-full bg-slate-500/70" />
            </div>
          <div className="flex items-center justify-between gap-3 border-b border-slate-800/80 px-4 py-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                Selected point
              </p>
              <p className="font-mono text-sm text-sky-300">
                {selected.lat.toFixed(4)}°, {selected.lng.toFixed(4)}°
              </p>
            </div>
            <button
              onClick={() => setSelected(null)}
              className="icon-btn shrink-0"
              aria-label="Close panel"
            >
              ✕
            </button>
          </div>
          <div className="px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:pb-3">
            <h3 className="mb-1.5 text-xs font-semibold tracking-wider text-slate-400 uppercase">
              Sky cover
            </h3>
            {cloudState === "loading" ? (
              <div className="flex items-center gap-2.5 py-1 text-sm text-slate-300">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" aria-hidden="true" />
                Fetching forecast sky cover…
              </div>
            ) : cloudState === "error" ? (
              <p className="py-1 text-sm text-slate-400">Sky-cover forecast unavailable for this point.</p>
            ) : cloudCoverage ? (
              <div className="space-y-1.5 text-sm">
                <p className="text-xs leading-relaxed text-slate-400">
                  Source: {cloudCoverage.source === "NDFD" ? "NDFD (NOAA api.weather.gov)" : "Open-Meteo (worldwide)"}
                  {cloudCoverage.source === "NDFD" ? " — US gridpoint skyCover" : " — hourly cloud_cover"}.
                </p>
                {nowCloud && (
                  <p>
                    <span className="text-slate-400">Now:</span> <span className={`font-mono font-semibold ${cloudCoverTextClass(nowCloud.percent)}`}>{nowCloud.percent}%</span> — {cloudCoverLabel(nowCloud.percent)} ({hourFmt(nowCloud.startMs)}–{hourFmt(nowCloud.endMs)})
                  </p>
                )}
                {highlightedPass && (
                  <p>
                    <span className="text-slate-400">Highlighted pass:</span>{" "}
                    {highlightedCloud ? (
                      <>
                        <span className={`font-mono font-semibold ${cloudCoverTextClass(highlightedCloud.percent)}`}>{highlightedCloud.percent}%</span> — {cloudCoverLabel(highlightedCloud.percent)} ({hourFmt(highlightedCloud.startMs)}–{hourFmt(highlightedCloud.endMs)})
                      </>
                    ) : (
                      <span className="text-slate-400">outside forecast range</span>
                    )}
                  </p>
                )}
              </div>
            ) : null}

            {satellites.length === 0 ? (
              <p className="py-2 text-sm text-slate-400">
                No birds selected — select at least one bird in the navbar.
              </p>
            ) : computing || !result ? (
              <div className="flex items-center gap-2.5 py-2 text-sm text-slate-300">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" aria-hidden="true" />
                Calculating passes…
              </div>
            ) : (
              <>
                <h3 className="mb-1.5 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                  Last pass
                </h3>
                {result.lastPass ? (
                  <PassRow
                    pass={result.lastPass}
                    highlighted={highlightedPass?.satnum === result.lastPass.satnum && highlightedPass?.timeMs === result.lastPass.timeMs}
                    onSelect={setHighlightedPass}
                    cloudPercent={cloudCoverage ? cloudCoverAt(cloudCoverage, result.lastPass.timeMs)?.percent : undefined}
                  />
                ) : (
                  <p className="py-1 text-sm text-slate-400">No pass in the previous 24 hours.</p>
                )}

                <h3 className="mb-1.5 mt-4 flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                  Next 48 hours
                  <span className="rounded-full border border-slate-700 bg-raised px-1.5 py-0.5 font-mono normal-case tracking-normal text-slate-300">
                    {result.nextPasses.length}
                  </span>
                </h3>
                {result.nextPasses.length > 0 ? (
                  <div className="space-y-1">
                    {result.nextPasses.map((pass) => (
                      <PassRow
                        key={`${pass.satnum}-${pass.timeMs}`}
                        pass={pass}
                        highlighted={highlightedPass?.satnum === pass.satnum && highlightedPass?.timeMs === pass.timeMs}
                        onSelect={setHighlightedPass}
                        cloudPercent={cloudCoverage ? cloudCoverAt(cloudCoverage, pass.timeMs)?.percent : undefined}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="py-1 text-sm text-slate-400">No passes in the next 48 hours.</p>
                )}

                {imagingPath && highlightedPass && (
                  <p className="mt-3 rounded-xl border border-sky-400/20 bg-sky-500/10 px-3 py-2.5 text-xs leading-relaxed text-slate-300">
                    Highlighted: <strong className="text-slate-100">{highlightedPass.satelliteName}</strong>
                    {imagingPath.bands ? (
                      <>
                        <span> — SAR mode bands offset to the right of the ground track:</span>
                        {imagingPath.bands.map((b) => (
                          <span key={b.mode} className="block">
                            {b.mode} ({b.widthKm} km, offset {b.offsetKm} km):{" "}
                            {b.coversPoint ? (
                              <>
                                <span className="font-mono text-sky-300">{formatUtc(b.entryMs)}</span> to{" "}
                                <span className="font-mono text-sky-300">{formatUtc(b.exitMs)}</span> UTC
                              </>
                            ) : (
                              <span className="text-slate-400">does not cover this point</span>
                            )}
                          </span>
                        ))}
                        <span> (dashed line = nadir ground track; shaded areas = IW / EW / SM footprints, extended ~3x along-track).</span>
                      </>
                    ) : (
                      <>
                        <span> — point in swath{" "}
                          <span className="font-mono text-sky-300">{formatUtc(imagingPath.entryMs)}</span> to{" "}
                          <span className="font-mono text-sky-300">{formatUtc(imagingPath.exitMs)}</span> UTC
                          (dashed line = ground track and shaded area = swath footprint, both extended ~3x along-track).</span>
                      </>
                    )}
                  </p>
                )}

                <p className="mt-3 text-xs leading-relaxed text-slate-500">
                  A pass means the swath contains the clicked point (Sentinel-2: 290 km,
                  Sentinel-3: 1400 km, Landsat 8/9: 185 km);
                  the time shown is the closest ground-track approach, in UTC.
                  Sentinel-1 is modelled as three right-offset SAR bands (IW 250 km,
                  EW 410 km, SM 80 km) calibrated from published acquisition plans;
                  the mode and schedule of any given pass are unknown, so Sentinel-1
                  passes are candidates, not guaranteed acquisitions. All missions
                  except Sentinel-1 are optical, so only daylight passes are shown.
                </p>
              </>
            )}
          </div>
          </aside>
        </>
      )}
    </div>
  );
}
