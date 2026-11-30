import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

/**
 * Debug ids: each bundle that has a source map gets an
 * id of its own, written into the bundle and its map, so an error's frames
 * find their map by id rather than by release and file name.
 *
 * - The id is a UUID made of the first 16 bytes of SHA-256 over the file as
 *   it was before injection, lowercase: the same build gets the same ids.
 * - The bundle gets a one-line registration on `globalThis.__observeDebugIds`
 *   and a `//# debugId=` comment, appended after the code and above the
 *   `//# sourceMappingURL=` line, which stays last. No line or column the
 *   map points at moves, so its `mappings` stay as they are.
 * - The map gets a top-level `"debugId"`.
 * - A file that already carries `//# debugId=` is left alone; its map is
 *   given that id if it has none (a bundler that wrote the map after the
 *   plugin injected the script).
 */

const SCRIPT = /\.(?:m|c)?js$/;

/** The last line, when it is a `sourceMappingURL` comment (and what trails it): the line, and the URL. */
const MAP_COMMENT =
  /(?:^|\n)([ \t]*\/\/[#@][ \t]*sourceMappingURL=[ \t]*(\S*)[^\r\n]*\s*)$/;

/** A script's `//# debugId=` comment, and the id it names. */
export const DEBUG_ID_COMMENT = /^[ \t]*\/\/# debugId=([0-9a-f-]*)/m;

export const DEBUG_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The id of a file's content as it was before injection. */
export function debugIdOf(content: string | Uint8Array): string {
  const h = createHash("sha256").update(content).digest("hex");

  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** What is appended: the registration (one line) and the comment. */
export const registration = (id: string): string =>
  `;!function(){try{var g=globalThis,s=(new Error).stack;s&&((g.__observeDebugIds=g.__observeDebugIds||{})[s]="${id}")}catch(e){}}();\n//# debugId=${id}`;

/**
 * The bundle with the registration after its code: above a last
 * `//# sourceMappingURL=` line, or at the end. Every line before it is kept
 * byte for byte.
 */
export function injectCode(code: string, id: string): string {
  const m = MAP_COMMENT.exec(code);

  if (!m)
    return `${code}${code && !code.endsWith("\n") ? "\n" : ""}${registration(id)}\n`;

  const line = code.length - m[1].length;

  return `${code.slice(0, line)}${registration(id)}\n${code.slice(line)}`;
}

export interface InjectResult {
  /** Paths under the directory, with forward slashes. */
  injected: string[];
  /** Already carrying a debug id. */
  skipped: string[];
}

/** Every script under `dir`, by path; `include` sees each one relative to `dir`. */
async function scripts(
  dir: string,
  include?: (name: string) => boolean,
): Promise<string[]> {
  const found: string[] = [];

  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);

      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") await walk(path);
      } else if (
        entry.isFile() &&
        SCRIPT.test(entry.name) &&
        (!include || include(relative(dir, path).split(sep).join("/")))
      ) {
        found.push(path);
      }
    }
  };

  await walk(dir);

  return found.sort();
}

/**
 * The map a bundle names in its last `sourceMappingURL` comment (a file
 * path, not a `data:` or remote URL), else `<file>.map` beside it; read as
 * JSON, or nothing.
 */
async function mapOf(
  file: string,
  code: string,
): Promise<{ path: string; map: Record<string, unknown> } | undefined> {
  const named = MAP_COMMENT.exec(code)?.[2];
  const candidates: string[] = [];

  if (named && !/^[a-z][\w+.-]*:/i.test(named) && !named.startsWith("//")) {
    let path = named.replace(/[?#].*$/, "");

    try {
      path = decodeURIComponent(path);
    } catch {
      // As written.
    }

    candidates.push(resolve(dirname(file), path));
  }

  candidates.push(`${file}.map`);

  for (const path of candidates) {
    try {
      const map = JSON.parse(await readFile(path, "utf8"));

      if (map && typeof map == "object" && !Array.isArray(map))
        return { path, map };
    } catch {
      // Missing or not a map: the next candidate.
    }
  }
}

/**
 * Injects a debug id into every `.js`, `.mjs` and `.cjs` file under `dir`
 * that has a source map, and into that map.
 */
export async function injectDebugIds(
  dir: string,
  include?: (name: string) => boolean,
): Promise<InjectResult> {
  const result: InjectResult = { injected: [], skipped: [] };

  for (const file of await scripts(dir, include)) {
    const name = relative(dir, file).split(sep).join("/");
    const bytes = await readFile(file);
    const code = bytes.toString("utf8");
    const carried = DEBUG_ID_COMMENT.exec(code);

    if (carried) {
      // The script is left as it is. Its map carries the same id, or is given it.
      const map = DEBUG_ID.test(carried[1])
        ? await mapOf(file, code)
        : undefined;

      if (map && map.map.debugId == null)
        await writeFile(
          map.path,
          JSON.stringify({ ...map.map, debugId: carried[1] }),
        );

      result.skipped.push(name);

      continue;
    }

    const found = await mapOf(file, code);

    if (!found) continue;

    const id = debugIdOf(bytes);

    await writeFile(found.path, JSON.stringify({ ...found.map, debugId: id }));
    await writeFile(file, injectCode(code, id));
    result.injected.push(name);
  }

  return result;
}

/** `observe-browser sourcemaps inject <dir>`: returns the exit code. */
export async function injectCommand(
  dir: string,
  log: (line: string) => void,
): Promise<number> {
  let result: InjectResult;

  try {
    result = await injectDebugIds(dir);
  } catch (err) {
    log(`Cannot read ${dir}: ${(err as Error).message}`);
    return 1;
  }

  const { injected, skipped } = result;

  if (!injected.length && !skipped.length) {
    log(`No scripts with a source map under ${dir}.`);
    return 1;
  }

  log(
    `Injected debug ids into ${injected.length} script${injected.length === 1 ? "" : "s"} and their source maps` +
      (skipped.length ? `; ${skipped.length} already had one.` : "."),
  );

  return 0;
}
