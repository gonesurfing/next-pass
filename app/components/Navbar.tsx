import { useEffect, useRef, useState } from "react";
import { formatUtc } from "../lib/passes";
import type { TleFetchResult } from "../lib/tle";

export type TleState =
  | { status: "loading" }
  | { status: "ready"; data: TleFetchResult }
  | { status: "error"; message: string };

interface NavbarProps {
  tle: TleState;
  refreshing: boolean;
  onRefresh: () => void;
  /** null = all birds (default, nothing persisted yet). */
  selectedSatnums: string[] | null;
  onToggleSatellite: (satnum: string) => void;
  onSelectAll: () => void;
  onSelectNone: () => void;
}

export function Navbar({
  tle,
  refreshing,
  onRefresh,
  selectedSatnums,
  onToggleSatellite,
  onSelectAll,
  onSelectNone,
}: NavbarProps) {
  const [birdsOpen, setBirdsOpen] = useState(false);
  const birdsRef = useRef<HTMLDivElement>(null);

  // Close the birds dropdown on outside click / Escape.
  useEffect(() => {
    if (!birdsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (birdsRef.current && !birdsRef.current.contains(e.target as Node)) {
        setBirdsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBirdsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [birdsOpen]);

  const satellites = tle.status === "ready" ? tle.data.satellites : [];
  const isAllSelected = selectedSatnums === null || selectedSatnums.length === satellites.length;
  const selectedCount =
    selectedSatnums === null ? satellites.length : selectedSatnums.length;
  const birdLabel =
    satellites.length === 0
      ? "Birds"
      : isAllSelected
        ? "All birds"
        : selectedCount === 0
          ? "No birds"
          : `${selectedCount} of ${satellites.length} birds`;

  // Group by mission, preserving fetch order.
  const groups: Array<{ mission: string; satellites: typeof satellites }> = [];
  for (const sat of satellites) {
    const group = groups.find((g) => g.mission === sat.mission);
    if (group) group.satellites.push(sat);
    else groups.push({ mission: sat.mission, satellites: [sat] });
  }

  // z-[1001] on the nav: above Leaflet's panes (400) / popups (700) /
  // controls (1000), so the birds dropdown renders over the map.
  return (
    <nav
      className="relative z-[1001] flex flex-col gap-y-2 border-b border-slate-800/80 bg-base/80 px-4 py-2 shadow-sm backdrop-blur-xl sm:flex-row sm:items-center sm:gap-x-4 sm:gap-y-0 sm:px-5 sm:py-3"
      aria-label="Navigation"
    >
      <div className="flex items-center gap-3">
        {/* Orbit mark: ring + satellite dot. */}
        <div className="relative h-9 w-9 shrink-0" aria-hidden="true">
          <div className="absolute inset-0 rounded-full border border-sky-400/50" />
          <div className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.8)]" />
          <div className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
        </div>
        <div className="leading-tight">
          <h1 className="text-base font-semibold tracking-tight text-slate-100">
            Next Pass
          </h1>
          <p className="hidden text-[11px] font-medium tracking-wide text-slate-400 sm:block">
            Sentinel-1 · 2 · 3 · Landsat 8 · 9 swath passes
          </p>
        </div>
      </div>

      {/* Pill + buttons share a row below the title on phones; one row on desktop. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 sm:flex-1">
        <div className="flex min-w-0 items-center gap-2 rounded-full border border-slate-800 bg-raised/70 px-2.5 py-1 text-xs">
        {tle.status === "loading" && (
          <>
            <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
            <span className="text-slate-400">Loading TLEs…</span>
          </>
        )}
        {tle.status === "ready" && (
          <>
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]" />
            <span
              className="truncate font-mono text-slate-300"
              title={
                `${tle.data.source}\n` +
                tle.data.satellites
                  .map((s) => `${s.name} epoch ${formatUtc(s.epochMs)}`)
                  .join("\n")
              }
            >
              {tle.data.satellites.length} birds<span className="hidden sm:inline"> · fetched {formatUtc(tle.data.fetchedAt)}</span>
            </span>
          </>
        )}
        {tle.status === "error" && (
          <>
            <span className="h-2 w-2 rounded-full bg-red-400" />
            <span className="text-red-300" title={tle.message}>
              TLEs unavailable
            </span>
          </>
        )}
        </div>

        {/* Anchor the dropdown to the whole button row, not the Birds button alone,
            or right-0 leaves it extending past the left edge on phones. */}
        <div className="relative ml-auto flex items-center gap-2">
        <div ref={birdsRef}>
          <button
            type="button"
            onClick={() => setBirdsOpen((open) => !open)}
            disabled={satellites.length === 0}
            aria-haspopup="true"
            aria-expanded={birdsOpen}
            className="btn"
          >
            {birdLabel}
            <span aria-hidden="true" className="text-slate-400">{birdsOpen ? "▴" : "▾"}</span>
          </button>
          {birdsOpen && satellites.length > 0 && (
            <div
              className="panel absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-10rem)] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto p-3"
              role="group"
              aria-label="Select birds"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                  Select birds
                </p>
                <div className="flex gap-1.5">
                  <button type="button" onClick={onSelectAll} className="btn-sm">
                    All
                  </button>
                  <button type="button" onClick={onSelectNone} className="btn-sm">
                    None
                  </button>
                </div>
              </div>
              {groups.map((group) => (
                <div key={group.mission} className="mb-3 last:mb-0">
                  <p className="mb-1 px-1 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                    {group.mission}
                  </p>
                  <ul className="space-y-0.5">
                    {group.satellites.map((sat) => (
                      <li key={sat.satnum}>
                        <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-slate-100 transition-colors hover:bg-white/5">
                          <input
                            type="checkbox"
                            className="h-4 w-4 shrink-0 cursor-pointer accent-sky-400"
                            checked={selectedSatnums === null || selectedSatnums.includes(sat.satnum)}
                            onChange={() => onToggleSatellite(sat.satnum)}
                          />
                          <span className="min-w-0 truncate text-sm">{sat.name}</span>
                          <span className="ml-auto shrink-0 font-mono text-[11px] text-slate-500">
                            epoch {formatUtc(sat.epochMs)}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="btn btn-primary"
        >
          {refreshing ? "Refreshing…" : "Refresh TLEs"}
        </button>
        </div>
      </div>
    </nav>
  );
}
