/**
 * Source maps for Observe from a webpack build (Next.js included):
 *
 *   // webpack.config.js
 *   const { observeSourceMaps } = require("@nestjs/observe-browser/webpack");
 *
 *   module.exports = {
 *     devtool: "hidden-source-map",
 *     plugins: [observeSourceMaps({ release: process.env.RELEASE })],
 *   };
 *
 *   // next.config.js: the client build only
 *   webpack(config, { isServer, dev }) {
 *     if (!isServer && !dev) config.plugins.push(observeSourceMaps({ release }));
 *     return config;
 *   }
 *
 * On webpack 5 it gives each script that has a source map its debug id while
 * the compilation processes its assets - right after the source maps are
 * made, so before anything is compressed and before anything is emitted.
 * What a later stage or another plugin hashes (an integrity attribute, a
 * service worker's precache list, and `[contenthash]` where
 * `optimization.realContentHash` is on, as in a production build) is the
 * script as it ships. A script that could not be read at that stage is the
 * one exception: it gets its id once it is emitted, as on webpack 4.
 *
 * Once the compilation has emitted, it uploads the maps for the release
 * (upload token from `OBSERVE_UPLOAD_TOKEN`), under `output.publicPath`
 * unless `urlPrefix` says otherwise. Watch runs are left alone.
 * `failOnError: false` lets the build finish when the upload fails. After a
 * Turbopack build, run `observe-browser sourcemaps inject` and `upload`
 * instead.
 *
 * A bundler without webpack 5's asset stages (webpack 4) gets its scripts
 * injected after it has emitted them, as `observe-browser sourcemaps
 * inject` does: there, a plugin that hashed them earlier holds the hashes
 * of the scripts as they were - pass `debugIds: false`, or inject before
 * the step that hashes.
 */
import { DEBUG_ID_COMMENT, debugIdOf, injectCode } from "../cli/inject";
import {
  afterBuild,
  checkOptions,
  prefixOf,
  type ObserveSourceMapsOptions,
} from "../cli/plugin";

export type { ObserveSourceMapsOptions } from "../cli/plugin";

const NAME = "ObserveSourceMaps";
const SCRIPT = /\.(?:m|c)?js$/;

/** An asset of a compilation, as far as this reads one. */
export interface WebpackAssetLike {
  name: string;
  /** Its content: webpack's `Source`. */
  source?: { source(): unknown };
  /** What webpack knows of it: for a script with a source map, the map's name. */
  info?: { related?: { sourceMap?: string | string[] | null } };
}

export interface WebpackCompilationLike {
  outputOptions: { path?: string; publicPath?: unknown };
  getAssets(): WebpackAssetLike[];
  /** webpack 5: replaces an asset's content while assets are being processed. */
  updateAsset?(name: string, source: unknown): void;
  hooks?: {
    /** webpack 5: the stages assets go through before they are emitted. */
    processAssets?: {
      tap(options: { name: string; stage: number }, fn: () => void): void;
    };
  };
}

/** The part of webpack's API this uses, so webpack is no dependency of this package. */
export interface WebpackCompilerLike {
  watchMode?: boolean;
  /** webpack 5 hands a plugin its own classes here, so none has to import it. */
  webpack?: {
    Compilation?: { PROCESS_ASSETS_STAGE_DEV_TOOLING?: number };
    sources?: { RawSource?: new (source: string) => unknown };
  };
  hooks: {
    /** Not handed down to child compilations: a plugin's own compiler is left alone. */
    thisCompilation?: {
      tap(
        name: string,
        fn: (compilation: WebpackCompilationLike) => void,
      ): void;
    };
    afterEmit: {
      tapPromise(
        name: string,
        fn: (compilation: WebpackCompilationLike) => Promise<void>,
      ): void;
    };
  };
}

/**
 * Gives every script of the compilation that has a source map its debug id:
 * the registration and the comment appended after its code, above a
 * `sourceMappingURL` comment, and `debugId` in the map. Returns how many.
 * A script it cannot read, or whose map is no JSON, is left as it is.
 */
function inject(
  compilation: WebpackCompilationLike,
  RawSource: new (source: string) => unknown,
): number {
  const assets = compilation.getAssets();
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  let injected = 0;

  for (const asset of assets) {
    try {
      if (!SCRIPT.test(asset.name) || !asset.source) continue;

      const related = asset.info?.related?.sourceMap;

      const mapName =
        (Array.isArray(related) ? related[0] : related) || `${asset.name}.map`;

      const map = byName.get(mapName);

      if (!map?.source) continue;

      const code = String(asset.source.source());

      if (DEBUG_ID_COMMENT.test(code)) continue;

      const id = debugIdOf(code);

      const withId = JSON.stringify({
        ...JSON.parse(String(map.source.source())),
        debugId: id,
      });

      compilation.updateAsset!(asset.name, new RawSource(injectCode(code, id)));
      compilation.updateAsset!(mapName, new RawSource(withId));
      injected++;
    } catch {
      // Left to the pass over the emitted files.
    }
  }

  return injected;
}

export function observeSourceMaps(options: ObserveSourceMapsOptions): {
  apply(compiler: WebpackCompilerLike): void;
} {
  checkOptions(options);

  return {
    apply(compiler) {
      /** Scripts given their id as each compilation processed its assets. */
      const injected = new WeakMap<object, number>();

      const stage =
        compiler.webpack?.Compilation?.PROCESS_ASSETS_STAGE_DEV_TOOLING;

      const RawSource = compiler.webpack?.sources?.RawSource;

      if (
        options.debugIds !== false &&
        compiler.hooks.thisCompilation &&
        stage != null &&
        RawSource
      ) {
        compiler.hooks.thisCompilation.tap(NAME, (compilation) => {
          if (!compilation.hooks?.processAssets || !compilation.updateAsset)
            return;

          // One past the stage that makes the source maps: every script has
          // its map by then, and its content hash is still to be worked out.
          compilation.hooks.processAssets.tap(
            { name: NAME, stage: stage + 1 },
            () => {
              if (!compiler.watchMode)
                injected.set(compilation, inject(compilation, RawSource));
            },
          );
        });
      }

      compiler.hooks.afterEmit.tapPromise(NAME, async (compilation) => {
        const dir = compilation.outputOptions.path;

        if (compiler.watchMode || !dir) return;

        const emitted = new Set(
          compilation.getAssets().map((asset) => asset.name),
        );

        // Scripts not reached above (webpack 4) get their id here, on disk.
        await afterBuild(dir, options, {
          urlPrefix: prefixOf(compilation.outputOptions.publicPath),
          include: (name) => emitted.has(name),
          injected: injected.get(compilation),
        });
      });
    },
  };
}
