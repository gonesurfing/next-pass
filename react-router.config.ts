import type { Config } from "@react-router/dev/config";

export default {
  // SPA mode: no server rendering; the map and TLE fetching run entirely
  // in the browser.
  ssr: false,
} satisfies Config;
