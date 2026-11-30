import { injectDebugIds } from "./inject";
import { uploadSourceMaps, type UploadDeps } from "./sourcemaps";

const HOSTED_ENDPOINT = "https://observe-api.nestjs.com";

/** What `observeSourceMaps()` takes, for Vite and webpack alike. */
export interface ObserveSourceMapsOptions {
  /** The build's release, as the app passes it to `observe.init({ release })`: required, ≤ 64 characters. */
  release: string;
  /**
   * The browser app's upload token (`ut_…`). Default: `OBSERVE_UPLOAD_TOKEN`.
   * Without one nothing is uploaded, with a warning, and the build goes on.
   */
  uploadToken?: string;
  /** The API. Default: `OBSERVE_ENDPOINT`, else the hosted one. */
  endpoint?: string;
  /**
   * Where the output directory is served from, as the CLI's `--url-prefix`
   * (`~/static`). Default: the bundler's public path, when it has one.
   */
  urlPrefix?: string;
  /** Delete the `.map` files once uploaded, so a deploy does not publish them. Default `false`. */
  deleteAfter?: boolean;
  /** Inject debug ids into the bundles and their maps before the upload. Default `true`. */
  debugIds?: boolean;
  /**
   * Whether a failed upload fails the build. Default `true`: a release
   * without its source maps shows minified stacks. `false` logs what went
   * wrong and lets the build finish - for when a deploy must not wait on
   * the Observe API being reachable.
   */
  failOnError?: boolean;
}

export function checkOptions(options: ObserveSourceMapsOptions): void {
  if (!options?.release)
    throw new Error(
      "[observe] observeSourceMaps() needs a release, as the app passes to observe.init({ release }).",
    );
}

/**
 * After a build has written `dir`: debug ids into what it emitted and does
 * not carry one yet (unless `debugIds: false`), then its source maps
 * uploaded for the release. `bundler.injected` is how many scripts the
 * bundler's plugin gave an id as the bundle was generated, before anything
 * was written. A failed upload fails the build unless `failOnError` is
 * `false`; a missing token only warns.
 */
export async function afterBuild(
  dir: string,
  options: ObserveSourceMapsOptions,
  bundler: {
    urlPrefix?: string;
    include?: (name: string) => boolean;
    injected?: number;
  },
  deps: UploadDeps = { fetch, log: (line) => console.log(line) },
): Promise<void> {
  const log = (line: string) => deps.log(`[observe] ${line}`);

  try {
    if (options.debugIds !== false) {
      // What was injected as the bundle was generated is left as it is; its
      // map gets the id if the bundler wrote the map without it.
      const { injected } = await injectDebugIds(dir, bundler.include);
      const n = injected.length + (bundler.injected || 0);

      log(`Injected debug ids into ${n} script${n === 1 ? "" : "s"}.`);
    }

    const token = options.uploadToken ?? process.env.OBSERVE_UPLOAD_TOKEN;

    if (!token) {
      log(
        "No upload token (uploadToken, or OBSERVE_UPLOAD_TOKEN): source maps not uploaded.",
      );

      return;
    }

    const code = await uploadSourceMaps(
      {
        dir,
        release: options.release,
        urlPrefix: options.urlPrefix ?? bundler.urlPrefix,
        deleteAfter: options.deleteAfter,
        token,
        endpoint:
          options.endpoint || process.env.OBSERVE_ENDPOINT || HOSTED_ENDPOINT,
        include: bundler.include,
      },
      { fetch: deps.fetch, log },
    );

    if (code)
      throw new Error(
        "[observe] The source map upload failed: see the lines above.",
      );
  } catch (err) {
    if (options.failOnError !== false) throw err;

    log(
      `${String((err as Error)?.message || err).replace(/^\[observe\] /, "")} The build goes on (failOnError: false).`,
    );
  }
}

/** A public path as an upload prefix: `/app/` → `~/app/`; a URL's path; nothing for a relative or `auto` one. */
export function prefixOf(publicPath: unknown): string | undefined {
  if (typeof publicPath != "string") return;

  let path = publicPath;

  try {
    path = new URL(publicPath).pathname;
  } catch {
    // A path, then.
  }

  return path.startsWith("/") ? `~${path}` : undefined;
}
