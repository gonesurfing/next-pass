import { useEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, MapContainer, Marker, Polygon, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import type { LeafletMouseEvent } from "leaflet";
import "leaflet/dist/leaflet.css";
import { findPasses, formatUtc, imagingPathForPass, type Pass, type PassResult } from "../lib/passes";
import type { TleSatellite } from "../lib/tle";

function ClickListener({ onClick }: { onClick: (e: LeafletMouseEvent) => void }) {
  const map = useMap();
  useEffect(() => {
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [map, onClick]);
  return null;
}

function PassRow({
  pass,
  highlighted,
  onSelect,
}: {
  pass: Pass;
  highlighted?: boolean;
  onSelect?: (pass: Pass) => void;
}) {
  const inner = (
    <>
      <span className="font-semibold">{pass.satelliteName}</span>
      <span className="font-mono text-xs">{formatUtc(pass.timeMs)}</span>
      <span className="text-xs text-gray-500">{pass.swathHalfWidthKm * 2} km</span>
      <span
        className={`rounded px-2 py-0.5 text-xs font-semibold ${
          pass.isDay ? "bg-amber-100 text-amber-800" : "bg-indigo-100 text-indigo-800"
        }`}
      >
        {pass.isDay ? "Day" : "Night"}
      </span>
    </>
  );
  if (onSelect) {
    return (
      <button
        onClick={() => onSelect(pass)}
        className={`flex w-full items-center justify-between gap-3 rounded px-2 py-1 text-left ${
          highlighted ? "bg-blue-100 ring-1 ring-blue-400" : "hover:bg-gray-100"
        }`}
        title={highlighted ? "Highlighted pass" : "Highlight this pass on the map"}
      >
        {inner}
      </button>
    );
  }
  return <div className="flex items-center justify-between gap-3">{inner}</div>;
}

export function PassMap({ satellites }: { satellites: TleSatellite[] }) {
  const [selected, setSelected] = useState<{ lat: number; lng: number } | null>(null);
  const [result, setResult] = useState<PassResult | null>(null);
  const [computing, setComputing] = useState(false);
  const [highlightedPass, setHighlightedPass] = useState<Pass | null>(null);
  const markerRef = useRef<import("leaflet").Marker | null>(null);
  const requestRef = useRef(0);

  // Compute passes whenever a new point is picked (previous marker/popup
  // is replaced, so a new click clears the old result).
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
    // Yield so the popup can show "Calculating…" before the search runs.
    const timer = setTimeout(() => {
      const found = findPasses(satellites, selected.lat, selected.lng, nowMs);
      if (requestRef.current === requestId) {
        setResult(found);
        setComputing(false);
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [selected, satellites]);

  // Highlight the first upcoming pass by default (falling back to the last
  // pass when there is no upcoming one); clicking a row re-highlights.
  useEffect(() => {
    setHighlightedPass(result?.nextPasses[0] ?? result?.lastPass ?? null);
  }, [result]);

  // Open the popup as soon as the marker for the new click mounts.
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => markerRef.current?.openPopup(), 50);
    return () => clearTimeout(timer);
  }, [selected]);

  // Imaging path (ground track + swath footprint) for the highlighted pass
  // only — ~60 SGP4 propagations, cheap enough to recompute on highlight.
  const imagingPath = useMemo(() => {
    if (!selected || !highlightedPass) return null;
    const sat = satellites.find((s) => s.satnum === highlightedPass.satnum) ?? satellites.find((s) => s.name === highlightedPass.satelliteName);
    return sat ? imagingPathForPass(sat.satrec, highlightedPass, selected.lat, selected.lng) : null;
  }, [selected, highlightedPass, satellites]);

  const closestPoint = imagingPath?.center.reduce(
    (best, p) => (Math.abs(p.timeMs - (highlightedPass?.timeMs ?? 0)) < Math.abs(best.timeMs - (highlightedPass?.timeMs ?? 0)) ? p : best),
    imagingPath?.center[0] ?? { lat: 0, lng: 0, timeMs: 0 },
  );

  const handleClick = (e: LeafletMouseEvent) => {
    setSelected({ lat: e.latlng.lat, lng: e.latlng.lng });
  };

  return (
    <MapContainer center={[39.5, -98.5]} zoom={4} className="h-full w-full">
      <ClickListener onClick={handleClick} />
      <TileLayer
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      />

      {imagingPath && (
        <>
          {imagingPath.left.length >= 2 && (
            <Polygon
              positions={[...imagingPath.left, ...imagingPath.right.slice().reverse()]}
              fillColor="#2563eb"
              fillOpacity={0.15}
              color="#2563eb"
              weight={1}
            />
          )}
          {imagingPath.center.length >= 2 && (
            <Polyline
              positions={imagingPath.center.map((p) => [p.lat, p.lng] as [number, number])}
              color="#2563eb"
              weight={3}
              dashArray="6 4"
            />
          )}
          {closestPoint && (
            <CircleMarker center={[closestPoint.lat, closestPoint.lng]} radius={6} color="#2563eb" fillColor="#2563eb" />
          )}
        </>
      )}

      {selected && (
        <Marker
          key={`${selected.lat},${selected.lng}`}
          ref={markerRef}
          position={[selected.lat, selected.lng]}
        >
          <Popup maxWidth={360} minWidth={280}>
            <div className="max-h-[60vh] overflow-y-auto">
              <p className="mb-2 text-xs text-gray-500">
                {selected.lat.toFixed(4)}°, {selected.lng.toFixed(4)}°
              </p>
              {satellites.length === 0 ? (
                <p className="py-2 text-sm text-gray-500">
                  No birds selected — select at least one bird in the navbar.
                </p>
              ) : computing || !result ? (
                <p className="py-2">Calculating passes…</p>
              ) : (
                <>
                  <h3 className="mb-1 font-semibold">Last pass</h3>
                  {result.lastPass ? (
                    <PassRow
                      pass={result.lastPass}
                      highlighted={highlightedPass?.satnum === result.lastPass.satnum && highlightedPass?.timeMs === result.lastPass.timeMs}
                      onSelect={setHighlightedPass}
                    />
                  ) : (
                    <p className="py-1 text-sm text-gray-500">No pass in the previous 24 hours.</p>
                  )}

                  <h3 className="mb-1 mt-3 font-semibold">Next 48 hours</h3>
                  {result.nextPasses.length > 0 ? (
                    <div className="space-y-1">
                      {result.nextPasses.map((pass) => (
                        <PassRow
                          key={`${pass.satnum}-${pass.timeMs}`}
                          pass={pass}
                          highlighted={highlightedPass?.satnum === pass.satnum && highlightedPass?.timeMs === pass.timeMs}
                          onSelect={setHighlightedPass}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="py-1 text-sm text-gray-500">No passes in the next 48 hours.</p>
                  )}

                  {imagingPath && highlightedPass && (
                    <p className="mt-2 text-xs text-gray-600">
                      Highlighted: <strong>{highlightedPass.satelliteName}</strong> — point in swath{" "}
                      {formatUtc(imagingPath.entryMs)} to {formatUtc(imagingPath.exitMs)} UTC
                      (dashed line = ground track, shaded area = swath footprint).
                    </p>
                  )}

                  <p className="mt-3 text-xs text-gray-500">
                    A pass means the swath contains the clicked point (Sentinel-2: 290 km,
                    Sentinel-1 IW: 250 km, Sentinel-3: 1400 km); the time shown is the
                    closest ground-track approach, in UTC. Sentinel-1 passes are
                    approximate — its SAR swath is offset from the ground track and
                    acquisitions are scheduled.
                  </p>
                </>
              )}
            </div>
          </Popup>
        </Marker>
      )}
    </MapContainer>
  );
}
