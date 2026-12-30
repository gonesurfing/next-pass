import { useEffect, useState } from "react";
import type { Route } from "./+types/home";
import { PassMap } from "../components/PassMap";
import { fetchSentinelTles, type TleFetchResult } from "../lib/tle";
import { formatUtc } from "../lib/passes";

export const meta: Route.MetaFunction = () => [
  { title: "Next Pass — Sentinel-1, Sentinel-2 & Sentinel-3 Swath Predictor" },
  {
    name: "description",
    content: "Click anywhere to see the last and next Sentinel-1, Sentinel-2 and Sentinel-3 swath passes for that point, with the imaging path of the highlighted pass drawn on the map.",
  },
];

type TleState =
  | { status: "loading" }
  | { status: "ready"; data: TleFetchResult }
  | { status: "error"; message: string };

export default function Home() {
  const [tle, setTle] = useState<TleState>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);

  const load = async (forceRefresh = false) => {
    setRefreshing(forceRefresh);
    try {
      const data = await fetchSentinelTles(forceRefresh);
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

  return (
    <main className="flex h-screen flex-col">
      <header className="border-b px-4 py-3">
        <h1 className="text-xl font-semibold">Next Pass — Sentinel-1, Sentinel-2 & Sentinel-3</h1>
        <p className="text-sm text-gray-600">
          Click anywhere on the map to see the last pass and the passes in the
          next 48 hours for that point. Click a next pass to highlight its
          imaging path on the map.
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          {tle.status === "loading" && (
            <span className="text-gray-600">Loading TLEs from Celes-Trak…</span>
          )}
          {tle.status === "ready" && (
            <>
              <span className="font-medium">
                {tle.data.satellites.map((s) => s.name).join(", ") || "No satellites"}
              </span>
              <span className="text-gray-500">
                {tle.data.satellites
                  .map((s) => `${s.name} epoch ${formatUtc(s.epochMs)}`)
                  .join(" · ")}
              </span>
              <span className="text-gray-500">
                Fetched {formatUtc(tle.data.fetchedAt)} from {tle.data.source}
              </span>
            </>
          )}
          {tle.status === "error" && (
            <span className="text-red-600">
              TLEs unavailable: {tle.message}. Clicking the map will retry
              once data loads.
            </span>
          )}
          <button
            onClick={() => void load(true)}
            disabled={refreshing}
            className="rounded border px-3 py-1 font-medium disabled:opacity-50"
          >
            {refreshing ? "Refreshing…" : "Refresh TLEs"}
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1">
        {tle.status === "ready" ? (
          <PassMap satellites={tle.data.satellites} />
        ) : (
          <div className="flex h-full items-center justify-center px-4 text-gray-600">
            {tle.status === "loading"
              ? "Loading TLEs…"
              : "TLE data unavailable — use Refresh TLEs to retry."}
          </div>
        )}
      </div>
    </main>
  );
}
