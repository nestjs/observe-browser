// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { SourceMap } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { parseStack } from "../core/errors/stack";
import { main } from "./index";
import {
  DEBUG_ID,
  debugIdOf,
  injectCode,
  injectDebugIds,
  registration,
} from "./inject";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "observe-browser-inject-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const MAP = JSON.stringify({
  version: 3,
  sources: ["src/main.ts"],
  names: [],
  mappings: "AAAA",
});

/** A debug id: the first 16 bytes of SHA-256 over the file before injection, as a lowercase UUID. */
const expectedId = (content: string) => {
  const h = createHash("sha256").update(content).digest("hex");

  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

it("appends the registration and the comment after the code, above the sourceMappingURL line, and adds the id to the map", async () => {
  const code =
    "console.log(1);\nconsole.log(2);\n//# sourceMappingURL=main-3f9c.js.map\n";

  await writeFile(join(dir, "main-3f9c.js"), code);
  await writeFile(join(dir, "main-3f9c.js.map"), MAP);

  expect(await injectDebugIds(dir)).toEqual({
    injected: ["main-3f9c.js"],
    skipped: [],
  });

  const id = expectedId(code);

  expect(id).toMatch(DEBUG_ID);
  expect(debugIdOf(code)).toBe(id);

  expect(await readFile(join(dir, "main-3f9c.js"), "utf8")).toBe(
    "console.log(1);\nconsole.log(2);\n" +
      `;!function(){try{var g=globalThis,s=(new Error).stack;s&&((g.__observeDebugIds=g.__observeDebugIds||{})[s]="${id}")}catch(e){}}();\n` +
      `//# debugId=${id}\n` +
      "//# sourceMappingURL=main-3f9c.js.map\n",
  );

  expect(
    JSON.parse(await readFile(join(dir, "main-3f9c.js.map"), "utf8")),
  ).toEqual({ ...JSON.parse(MAP), debugId: id });
});

it("keeps every line before it byte for byte, with or without a final newline or a comment", () => {
  const id = "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9";

  expect(injectCode("a()\r\nb()\r\n//# sourceMappingURL=x.map", id)).toBe(
    `a()\r\nb()\r\n${registration(id)}\n//# sourceMappingURL=x.map`,
  );

  expect(injectCode("//# sourceMappingURL=x.map\n", id)).toBe(
    `${registration(id)}\n//# sourceMappingURL=x.map\n`,
  );

  expect(injectCode("a()\nb()", id)).toBe(`a()\nb()\n${registration(id)}\n`);
  expect(injectCode("a()\n", id)).toBe(`a()\n${registration(id)}\n`);

  // A sourceMappingURL comment that is not the last line is code, as far as this goes.
  expect(injectCode("//# sourceMappingURL=x.map\na()", id)).toBe(
    `//# sourceMappingURL=x.map\na()\n${registration(id)}\n`,
  );
});

it("is deterministic, and leaves a file that already has a debug id alone", async () => {
  const code = "export const a = 1;\n//# sourceMappingURL=a.js.map";

  for (const sub of ["one", "two"]) {
    await mkdir(join(dir, sub));
    await writeFile(join(dir, sub, "a.js"), code);
    await writeFile(join(dir, sub, "a.js.map"), MAP);
  }

  await injectDebugIds(dir);

  const one = await readFile(join(dir, "one", "a.js"), "utf8");

  expect(await readFile(join(dir, "two", "a.js"), "utf8")).toBe(one);

  expect(await injectDebugIds(dir)).toEqual({
    injected: [],
    skipped: ["one/a.js", "two/a.js"],
  });

  expect(await readFile(join(dir, "one", "a.js"), "utf8")).toBe(one);
});

it("finds a map through the comment or beside the file, and leaves a script without one alone", async () => {
  await mkdir(join(dir, "js"));
  await mkdir(join(dir, "maps"));

  await writeFile(
    join(dir, "js", "named.mjs"),
    "a()\n//# sourceMappingURL=../maps/named%20map.json?v=1",
  );

  await writeFile(join(dir, "maps", "named map.json"), MAP);
  await writeFile(join(dir, "js", "beside.cjs"), "b()\n");
  await writeFile(join(dir, "js", "beside.cjs.map"), MAP);

  await writeFile(
    join(dir, "js", "inline.js"),
    "c()\n//# sourceMappingURL=data:application/json;base64,e30=",
  );

  await writeFile(join(dir, "js", "none.js"), "d()\n");
  await writeFile(join(dir, "js", "broken.js"), "e()\n");
  await writeFile(join(dir, "js", "broken.js.map"), "not json");

  expect(await injectDebugIds(dir)).toEqual({
    injected: ["js/beside.cjs", "js/named.mjs"],
    skipped: [],
  });

  expect(await readFile(join(dir, "js", "none.js"), "utf8")).toBe("d()\n");

  expect(await readFile(join(dir, "js", "inline.js"), "utf8")).not.toContain(
    "debugId",
  );

  expect(
    JSON.parse(await readFile(join(dir, "maps", "named map.json"), "utf8"))
      .debugId,
  ).toMatch(DEBUG_ID);
});

it("leaves an injected bundle resolving every position to the same source as before", async () => {
  const src = join(dir, "src");

  await mkdir(src);

  await writeFile(
    join(src, "orders.ts"),
    "export function renderOrder(order: { customer?: { id: string } }) {\n  return order.customer!.id.toUpperCase();\n}\n",
  );

  await writeFile(
    join(src, "main.ts"),
    'import { renderOrder } from "./orders";\nexport function boot() {\n  return renderOrder({});\n}\n',
  );

  const out = join(dir, "dist");

  await build({
    entryPoints: [join(src, "main.ts")],
    bundle: true,
    minify: true,
    sourcemap: true,
    format: "esm",
    outfile: join(out, "main.js"),
    logLevel: "silent",
  });

  const before = await readFile(join(out, "main.js"), "utf8");

  const mapBefore = JSON.parse(
    await readFile(join(out, "main.js.map"), "utf8"),
  );

  // Every token of the generated code, by line and column, through the original map.
  const positions = before
    .split("\n")
    .flatMap((line, l) =>
      [...line.matchAll(/\w+/g)].map((m) => [l, m.index!] as const),
    );

  const resolve = (map: unknown) =>
    positions.map(([l, c]) => new SourceMap(map as any).findEntry(l, c));

  const resolved = resolve(mapBefore);

  expect(
    resolved.some(
      (e: any) =>
        e.originalSource?.endsWith("orders.ts") && e.originalLine == 1,
    ),
  ).toBe(true);

  await injectDebugIds(out);

  const after = await readFile(join(out, "main.js"), "utf8");
  const mapAfter = JSON.parse(await readFile(join(out, "main.js.map"), "utf8"));

  expect(mapAfter.mappings).toBe(mapBefore.mappings);

  const kept = before.split("\n").slice(0, -2);

  expect(after.split("\n").slice(0, kept.length)).toEqual(kept);
  expect(resolve(mapAfter)).toEqual(resolved);

  expect(after.trimEnd().split("\n").at(-1)).toBe(
    "//# sourceMappingURL=main.js.map",
  );
});

it("registers the bundle's URL with its id when it runs, as the core's stack parser reads it", async () => {
  await writeFile(
    join(dir, "app.js"),
    "globalThis.ran = true;\n//# sourceMappingURL=app.js.map\n",
  );

  await writeFile(join(dir, "app.js.map"), MAP);
  await injectDebugIds(dir);

  const id = JSON.parse(
    await readFile(join(dir, "app.js.map"), "utf8"),
  ).debugId;

  const context: Record<string, any> = {};

  runInNewContext(await readFile(join(dir, "app.js"), "utf8"), context, {
    filename: "https://app.test/assets/app.js",
  });

  expect(context.ran).toBe(true);

  const keys = Object.keys(context.__observeDebugIds);

  expect(keys).toHaveLength(1);
  expect(parseStack(keys[0])[0].u).toBe("https://app.test/assets/app.js");
  expect(context.__observeDebugIds[keys[0]]).toBe(id);
});

it("runs as observe-browser sourcemaps inject <dir>", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});

  await writeFile(join(dir, "a.js"), "a()\n");
  await writeFile(join(dir, "a.js.map"), MAP);
  expect(await main(["sourcemaps", "inject", dir])).toBe(0);
  expect(await main(["sourcemaps", "inject", dir])).toBe(0);

  expect(log.mock.calls.map(([line]) => line)).toEqual([
    "Injected debug ids into 1 script and their source maps.",
    "Injected debug ids into 0 scripts and their source maps; 1 already had one.",
  ]);

  const empty = await mkdtemp(join(tmpdir(), "observe-browser-inject-empty-"));

  expect(await main(["sourcemaps", "inject", empty])).toBe(1);
  await rm(empty, { recursive: true, force: true });
});
