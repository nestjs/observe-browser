import type { Config } from "@react-router/dev/config";

// SPA mode: `react-router build` writes build/client, which the page server
// serves as files, index.html for every route under the basename. The
// basename is Vite's `base`, trailing slash and all, so the app's home is
// `/rr-framework/`.
export default { ssr: false, basename: "/rr-framework/" } satisfies Config;
