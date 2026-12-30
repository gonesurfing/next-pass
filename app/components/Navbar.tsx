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
    <nav className="relative z-[1001] flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2" aria-label="Navigation">
      <h1 className="text-lg font-semibold leading-none">Next Pass</h1>

      {/* Compact status */}
      {tle.status === "loading" && (
        <span className="text-xs text-gray-600">Loading TLEs…</span>
      )}
      {tle.status === "ready" && (
        <span
          className="truncate text-xs text-gray-600"
          title={
            `${tle.data.source}\n` +
            tle.data.satellites
              .map((s) => `${s.name} epoch ${formatUtc(s.epochMs)}`)
              .join("\n")
          }
        >
          {tle.data.satellites.length} birds · fetched {formatUtc(tle.data.fetchedAt)}
        </span>
      )}
      {tle.status === "error" && (
        <span className="text-xs text-red-600" title={tle.message}>
          TLEs unavailable
        </span>
      )}

      <div className="ml-auto flex items-center gap-2">
        <div className="relative" ref={birdsRef}>
          <button
            type="button"
            onClick={() => setBirdsOpen((open) => !open)}
            disabled={satellites.length === 0}
            aria-haspopup="true"
            aria-expanded={birdsOpen}
            className="rounded border px-3 py-1 text-sm font-medium disabled:opacity-50"
          >
            {birdLabel}
          </button>
          {birdsOpen && satellites.length > 0 && (
            <div
              className="absolute right-0 top-full z-50 mt-1 w-64 rounded border bg-white p-2 shadow-lg dark:bg-gray-900"
              role="group"
              aria-label="Select birds"
            >
              <div className="mb-2 flex justify-between gap-2">
                <button
                  type="button"
                  onClick={onSelectAll}
                  className="rounded border px-2 py-0.5 text-xs font-medium hover:bg-gray-100 dark:hover:bg-gray-800"
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={onSelectNone}
                  className="rounded border px-2 py-0.5 text-xs font-medium hover:bg-gray-100 dark:hover:bg-gray-800"
                >
                  None
                </button>
              </div>
              {groups.map((group) => (
                <div key={group.mission} className="mb-2 last:mb-0">
                  <p className="mb-1 text-xs font-semibold text-gray-600 dark:text-gray-400">
                    {group.mission}
                  </p>
                  <ul className="space-y-1">
                    {group.satellites.map((sat) => (
                      <li key={sat.satnum}>
                        <label className="flex cursor-pointer items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={selectedSatnums === null || selectedSatnums.includes(sat.satnum)}
                            onChange={() => onToggleSatellite(sat.satnum)}
                          />
                          <span>{sat.name}</span>
                          <span className="ml-auto text-xs text-gray-500">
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
          className="rounded border px-3 py-1 text-sm font-medium disabled:opacity-50"
        >
          {refreshing ? "Refreshing…" : "Refresh TLEs"}
        </button>
      </div>
    </nav>
  );
}
