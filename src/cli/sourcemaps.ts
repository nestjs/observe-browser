import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { DEBUG_ID } from "./inject";

/**
 * Limits the API enforces (15 MB a file is the most it reads of a map),
 * checked before anything is sent. A release took 500 files until the API
 * raised it to 1,000 on 2026-12-02: a build that splits a chunk per route
 * passes 500 scripts without being large.
 */
export const LIMITS = {
  files: 1000,
  fileBytes: 15 * 1024 * 1024,
  releaseBytes: 500 * 1024 * 1024,
  releaseLength: 64,
};

const CONCURRENCY = 4;
const ATTEMPTS = 3;

/**
 * How long one request may take, each attempt: 30 s to ask for the upload
 * URLs, 2 minutes to PUT a map of up to 15 MB. An API that takes the
 * connection and never answers must not hold a build for good.
 */
const PRESIGN_TIMEOUT_MS = 30_000;
const PUT_TIMEOUT_MS = 120_000;

const within = (ms: number): AbortSignal | undefined =>
  typeof AbortSignal != "undefined" && typeof AbortSignal.timeout == "function"
    ? AbortSignal.timeout(ms)
    : undefined;

export interface UploadOptions {
  dir: string;
  release: string;
  /** Prepended to each file's path under `dir`: `~/assets` → `assets/…`. */
  urlPrefix?: string;
  deleteAfter?: boolean;
  token: string;
  endpoint: string;
  /** Only the maps it keeps, by path under `dir` with forward slashes (a bundler's own output). */
  include?: (name: string) => boolean;
}

export interface UploadDeps {
  fetch: typeof fetch;
  log: (line: string) => void;
}

interface MapFile {
  path: string;
  name: string;
  size: number;
  /** The map's own `debugId` (`sourcemaps inject`), when it has one. */
  debugId?: string;
}

/** Every `.map` under `dir`, by path relative to it with forward slashes. */
async function findMaps(
  dir: string,
  include?: (name: string) => boolean,
): Promise<MapFile[]> {
  const found: MapFile[] = [];

  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const name = relative(dir, path).split(sep).join("/");

      if (entry.isDirectory()) await walk(path);
      else if (
        entry.isFile() &&
        entry.name.endsWith(".map") &&
        (!include || include(name))
      ) {
        found.push({ path, name, size: (await stat(path)).size });
      }
    }
  };

  await walk(dir);

  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** A map's top-level `debugId`, read only from a map small enough to upload. */
async function debugIdOf(file: MapFile): Promise<string | undefined> {
  if (file.size > LIMITS.fileBytes) return;

  try {
    const id = JSON.parse(await readFile(file.path, "utf8"))?.debugId;

    if (typeof id == "string" && DEBUG_ID.test(id)) return id;
  } catch {
    // Not JSON: the API says what is wrong with it.
  }
}

/** `~/assets/`, `/assets`, `assets` → `assets/`; none → ``. */
export function normalisePrefix(prefix: string | undefined): string {
  const trimmed = (prefix ?? "")
    .replace(/^~/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");

  return trimmed ? `${trimmed}/` : "";
}

async function withRetries<T>(
  attempt: () => Promise<T>,
  retryable: (result: T) => boolean,
): Promise<T> {
  let last: T | undefined;
  let error: unknown;

  for (let i = 0; i < ATTEMPTS; i++) {
    try {
      last = await attempt();
      error = undefined;
      if (!retryable(last)) return last;
    } catch (err) {
      error = err;
    }

    await new Promise((done) => setTimeout(done, 250 * 2 ** i));
  }

  if (error !== undefined) throw error;

  return last!;
}

/** The maps to upload, and how they are sent: named as they will be served. */
interface Upload {
  /** As found on disk: what `deleteAfter` deletes. */
  maps: MapFile[];
  /** The same, each under the URL prefix and with its debug id. */
  files: MapFile[];
  total: number;
}

/** What is wrong with the options, if anything is. */
function problemWith(options: UploadOptions): string | undefined {
  if (!options.token) {
    return "OBSERVE_UPLOAD_TOKEN is not set: create one with the browser app's key (it starts with ut_).";
  }

  if (!options.release || options.release.length > LIMITS.releaseLength) {
    return `--release is required, at most ${LIMITS.releaseLength} characters.`;
  }
}

/** The build's maps, within what the API takes of a release; or what is wrong with them. */
async function collect(options: UploadOptions): Promise<Upload | string> {
  let maps: MapFile[];

  try {
    maps = await findMaps(options.dir, options.include);
  } catch (err) {
    return `Cannot read ${options.dir}: ${(err as Error).message}`;
  }

  if (!maps.length) return `No .map files under ${options.dir}.`;

  const prefix = normalisePrefix(options.urlPrefix);
  const files = maps.map((m) => ({ ...m, name: prefix + m.name }));
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const tooBig = files.find((f) => f.size > LIMITS.fileBytes);

  if (tooBig) {
    return `${tooBig.name} is ${tooBig.size} bytes; the limit is 15 MB per file, the most the API reads a map.`;
  }

  if (files.length > LIMITS.files || total > LIMITS.releaseBytes) {
    return `${files.length} files, ${total} bytes: the limits are ${LIMITS.files} files and 500 MB per release.`;
  }

  // Each map's debug id, so the API finds it by id first.
  for (const f of files) f.debugId = await debugIdOf(f);

  return { maps, files, total };
}

/**
 * Asks the API for a presigned PUT URL per file (`POST
 * /browser/v1/source-maps`): the URLs by file name, or why there are none.
 */
async function presign(
  options: UploadOptions,
  files: MapFile[],
  deps: UploadDeps,
): Promise<Map<string, string> | string> {
  const endpoint = options.endpoint.replace(/\/+$/, "");
  let res: Response;

  try {
    res = await withRetries(
      () =>
        deps.fetch(`${endpoint}/browser/v1/source-maps`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-observe-upload-token": options.token,
          },
          signal: within(PRESIGN_TIMEOUT_MS),
          body: JSON.stringify({
            release: options.release,
            files: files.map(({ name, size, debugId }) => ({
              name,
              size,
              debugId,
            })),
          }),
        }),
      (r) => r.status >= 500,
    );
  } catch (err) {
    return `Could not reach ${endpoint}: ${(err as Error).message}`;
  }

  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);

    return res.status === 401
      ? "The upload token was refused (401). Check OBSERVE_UPLOAD_TOKEN, or rotate the browser key."
      : `The API answered ${res.status}${detail ? `: ${detail}` : ""}.`;
  }

  const { uploads } = (await res.json()) as {
    uploads?: { name: string; url: string }[];
  };

  return new Map((uploads ?? []).map((u) => [u.name, u.url]));
}

/** PUTs one map to its URL. Why it failed, if it did. */
async function put(
  file: MapFile,
  url: string | undefined,
  deps: UploadDeps,
): Promise<string | undefined> {
  if (!url) return "no upload URL in the reply";

  try {
    const body = await readFile(file.path);

    const res = await withRetries(
      () =>
        deps.fetch(url, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body,
          signal: within(PUT_TIMEOUT_MS),
        }),
      (r) => r.status >= 500,
    );

    if (!res.ok) return String(res.status);
  } catch (err) {
    return (err as Error).message;
  }
}

/** PUTs every map, a few at a time. Those that failed, each with why. */
async function putAll(
  files: MapFile[],
  urls: Map<string, string>,
  deps: UploadDeps,
): Promise<string[]> {
  const failed: string[] = [];
  let next = 0;

  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      const why = await put(file, urls.get(file.name), deps);

      if (why !== undefined) failed.push(`${file.name} (${why})`);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker),
  );

  return failed;
}

/**
 * Uploads a build's source maps for a release: asks the API for a presigned
 * PUT URL per `.map` file (`POST /browser/v1/source-maps`), then PUTs each
 * file there. Returns the process exit code.
 *
 * With `deleteAfter`, the maps are deleted once every one uploaded, so a
 * deploy of `dir` does not publish them.
 */
export async function uploadSourceMaps(
  options: UploadOptions,
  deps: UploadDeps,
): Promise<number> {
  const { log } = deps;
  const stop = (why: string): number => (log(why), 1);
  const problem = problemWith(options);

  if (problem) return stop(problem);

  const upload = await collect(options);

  if (typeof upload == "string") return stop(upload);

  const { maps, files, total } = upload;
  const urls = await presign(options, files, deps);

  if (typeof urls == "string") return stop(urls);

  const failed = await putAll(files, urls, deps);

  if (failed.length) {
    log(
      `Uploaded ${files.length - failed.length} of ${files.length} source maps for ${options.release}. Failed:`,
    );

    for (const f of failed) log(`  ${f}`);

    return 1;
  }

  log(
    `Uploaded ${files.length} source map${files.length === 1 ? "" : "s"} (${total} bytes) for release ${options.release}.`,
  );

  if (options.deleteAfter) {
    for (const m of maps) await unlink(m.path);

    log(
      `Deleted ${maps.length} .map file${maps.length === 1 ? "" : "s"} from ${options.dir}.`,
    );
  }

  return 0;
}
