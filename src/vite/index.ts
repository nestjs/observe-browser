/**
 * Source maps for Observe from a Vite build:
 *
 *   // vite.config.ts
 *   import { observeSourceMaps } from "@nestjs/observe-browser/vite";
 *
 *   export default defineConfig({
 *     build: { sourcemap: "hidden" },
 *     plugins: [observeSourceMaps({ release: process.env.RELEASE! })],
 *   });
 *
 * As the client bundle is generated it injects a debug id into each script
 * that has a source map, and into the map - before anything is written, so
 * this plugin changes no file after the build has written it: what another
 * plugin hashes once the bundle is written (an integrity attribute, a
 * service worker's precache list) is the script as it ships. (Vite itself
 * still rewrites an entry chunk after plugins' `generateBundle`, with or
 * without this one: a hash taken there was never the shipped file's.) Once
 * the build is written it uploads the maps for the release
 * (upload token from `OBSERVE_UPLOAD_TOKEN`), as `observe-browser sourcemaps
 * upload` would. Files go under Vite's `base` unless `urlPrefix` says
 * otherwise. Dev servers and SSR builds are left alone.
 */
import { dirname, resolve } from "node:path";
import { DEBUG_ID_COMMENT, debugIdOf, injectCode } from "../cli/inject";
import {
  afterBuild,
  checkOptions,
  prefixOf,
  type ObserveSourceMapsOptions,
} from "../cli/plugin";

export type { ObserveSourceMapsOptions } from "../cli/plugin";

/** What this reads of a bundle's entries: a chunk's code and map, an asset's source. */
type BundleItem = {
  type?: string;
  fileName?: string;
  sourcemapFileName?: string | null;
  code?: string;
  map?: unknown;
  source?: unknown;
};

/** The part of Vite's plugin API this uses, so Vite is no dependency of this package. */
export interface ObserveVitePlugin {
  name: string;
  apply: "build";
  enforce: "post";
  configResolved(config: {
    root?: string;
    base?: string;
    build?: { ssr?: unknown };
  }): void;
  generateBundle: {
    order: "pre";
    handler(output: unknown, bundle: Record<string, BundleItem>): void;
  };
  writeBundle(
    output: { dir?: string; file?: string },
    bundle: Record<string, BundleItem>,
  ): Promise<void>;
}

export function observeSourceMaps(
  options: ObserveSourceMapsOptions,
): ObserveVitePlugin {
  checkOptions(options);

  let base: string | undefined;
  let root = process.cwd();
  let ssr = false;

  // TanStack Start and React Router build the client and the server in one
  // go and share the plugins between the two, so the build `configResolved`
  // last heard of may not be the one a hook runs for. From Vite 6 on, the
  // hook's own context says which it is.
  const isServer = (context: unknown) => {
    const { environment } = context as {
      environment?: { config: { consumer?: string } };
    };

    return environment ? environment.config.consumer == "server" : ssr;
  };

  return {
    name: "observe-source-maps",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      base = config.base;
      root = config.root || root;
      ssr = !!config.build?.ssr;
    },
    generateBundle: {
      // First among the plugins: whatever reads the bundle after this reads
      // the scripts as they will be written.
      order: "pre",
      handler(_output, bundle) {
        if (isServer(this) || options.debugIds === false) return;

        for (const item of Object.values(bundle)) {
          try {
            injectChunk(item, bundle);
          } catch {
            // This script is left to the pass over the written files.
          }
        }
      },
    },
    async writeBundle(output, bundle) {
      const dir = output.dir || (output.file && dirname(output.file));

      if (isServer(this) || !dir) return;

      const [emitted, injected] = emittedBy(bundle, options.debugIds !== false);

      // Scripts the pass above could not reach get their id here, and a map
      // written without its script's id is given it.
      await afterBuild(resolve(root, dir), options, {
        urlPrefix: prefixOf(base),
        include: (name) => emitted.has(name),
        injected,
      });
    },
  };
}

/**
 * Gives one script of the bundle its debug id: appended to its code, and
 * written into its map. Only a script with a source map: the id is how its
 * frames find it.
 */
function injectChunk(
  item: BundleItem,
  bundle: Record<string, BundleItem>,
): void {
  if (
    item.type !== "chunk" ||
    typeof item.code != "string" ||
    DEBUG_ID_COMMENT.test(item.code)
  ) {
    return;
  }

  const map = bundle[item.sourcemapFileName || `${item.fileName}.map`];

  if (!item.map && !map) return;

  const id = debugIdOf(item.code);
  const code = injectCode(item.code, id);

  item.code = code;

  // A bundler that hands out copies takes no change: the script is then
  // injected on disk once the build is written, as before.
  if (item.code !== code) return;

  if (item.map && typeof item.map == "object") {
    (item.map as { debugId?: string }).debugId = id;
  }

  if (map && typeof map.source == "string") {
    map.source = JSON.stringify({ ...JSON.parse(map.source), debugId: id });
  }
}

/**
 * What a build emitted - its chunks and assets, and each chunk's map - and,
 * when asked to count them, how many of its scripts were given their debug
 * id as the bundle was generated.
 */
function emittedBy(
  bundle: Record<string, BundleItem>,
  countInjected: boolean,
): [emitted: Set<string>, injected: number] {
  const emitted = new Set<string>();
  let injected = 0;

  for (const [name, item] of Object.entries(bundle)) {
    emitted.add(name);
    if (item.type !== "chunk") continue;

    emitted.add(item.sourcemapFileName || `${name}.map`);

    if (
      countInjected &&
      typeof item.code == "string" &&
      DEBUG_ID_COMMENT.test(item.code)
    ) {
      injected++;
    }
  }

  return [emitted, injected];
}
