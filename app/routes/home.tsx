import { useEffect, useState } from "react";
import type { Route } from "./+types/home";
import { Navbar, type TleState } from "../components/Navbar";
import { PassMap } from "../components/PassMap";
import { fetchTles, type TleFetchResult } from "../lib/tle";

export const meta: Route.MetaFunction = () => [
  { title: "Next Pass — Sentinel-1, Sentinel-2, Sentinel-3 & Landsat 8/9 Swath Predictor" },
  {
    name: "description",
    content: "Click anywhere to see the last and next Sentinel-1, Sentinel-2, Sentinel-3 and Landsat 8/9 swath passes for that point, with the imaging path of the highlighted pass drawn on the map.",
  },
];

const SELECTION_KEY = "next-pass:selected-satnums";

/** null (no stored value) means "all birds" — the default. */
function loadInitialSelection(): string[] | null {
  try {
    const raw = localStorage.getItem(SELECTION_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((v) => typeof v === "string")) {
      return parsed;
    }
  } catch {
    // SSR / storage unavailable: fall back to all birds.
  }
  return null;
}

export default function Home() {
  const [tle, setTle] = useState<TleState>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [selectedSatnums, setSelectedSatnums] = useState<string[] | null>(
    loadInitialSelection,
  );

  const load = async (forceRefresh = false) => {
    setRefreshing(forceRefresh);
    try {
      const data: TleFetchResult = await fetchTles(forceRefresh);
      setTle({ status: "ready", data });
    } catch (err) {
      setTle({
        status: "error",
        message: err instanceof Error ? err.message : "Failed to fetch TLEs",
      });
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist any explicit bird selection; null (default all) writes nothing.
  useEffect(() => {
    if (selectedSatnums === null) return;
    try {
      localStorage.setItem(SELECTION_KEY, JSON.stringify(selectedSatnums));
    } catch {
      // Storage unavailable: selection still applies for this session.
    }
  }, [selectedSatnums]);

  const satellites = tle.status === "ready" ? tle.data.satellites : [];
  const visibleSatellites =
    selectedSatnums === null
      ? satellites
      : satellites.filter((s) => selectedSatnums.includes(s.satnum));

  const toggleSatellite = (satnum: string) => {
    setSelectedSatnums((prev) => {
      const current = prev ?? satellites.map((s) => s.satnum);
      return current.includes(satnum)
        ? current.filter((n) => n !== satnum)
        : [...current, satnum];
    });
  };

  return (
    <main className="flex h-dvh flex-col bg-base text-slate-100">
      <Navbar
        tle={tle}
        refreshing={refreshing}
        onRefresh={() => void load(true)}
        selectedSatnums={selectedSatnums}
        onToggleSatellite={toggleSatellite}
        onSelectAll={() => setSelectedSatnums(satellites.map((s) => s.satnum))}
        onSelectNone={() => setSelectedSatnums([])}
      />

      <div className="min-h-0 flex-1">
        {tle.status === "ready" ? (
          <PassMap satellites={visibleSatellites} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-sm text-slate-400">
            {tle.status === "loading" ? (
              <>
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" aria-hidden="true" />
                <span>Loading TLEs…</span>
              </>
            ) : (
              <>
                <span className="rounded-full border border-red-400/30 bg-red-400/10 px-3 py-1 text-xs font-semibold text-red-300">
                  TLE data unavailable
                </span>
                <span>Use Refresh TLEs to retry.</span>
              </>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
