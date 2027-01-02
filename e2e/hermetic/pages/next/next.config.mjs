// The hermetic e2e's Next.js app: the App Router and the Pages Router side
// by side, built by `next build` as an app would be (Turbopack, Next 16's
// default) and served by `next start` under the base path `/next`, behind
// each test's page server.
//
// The e2e builds a copy of this directory next to the installed SDK
// (.tmp/e2e-hermetic/app/next), and names the repository - whose
// node_modules hold Next and React - as the root Turbopack may read from.
const root = process.env.OBSERVE_E2E_ROOT;
if (!root) throw new Error("OBSERVE_E2E_ROOT is not set: this app is built and started by the hermetic e2e (e2e/hermetic/build.mjs)");

export default {
  basePath: "/next",
  // As `create-next-app` sets up a new app: a layout that reads the URL
  // outside of a `Suspense` boundary fails the build.
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: { root },
  outputFileTracingRoot: root,
  // The maps the e2e build reads to check where the SDK came from, and
  // that `observe-browser sourcemaps inject` gives their scripts debug ids.
  productionBrowserSourceMaps: true,
  // The app's sources are type-checked against the SDK's by the e2e's own
  // tsc run; the install it builds against is a build without declarations.
  typescript: { ignoreBuildErrors: true },
  devIndicators: false,
};
