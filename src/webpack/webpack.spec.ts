// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guard, startUploadApi, type UploadApi } from "../../test/upload-api";
import {
  observeSourceMaps,
  type WebpackCompilationLike,
  type WebpackCompilerLike,
} from "./index";

let dir: string;
let api: UploadApi;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "observe-browser-webpack-"));
  api = await startUploadApi();
  guard();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await api.close();
  await rm(dir, { recursive: true, force: true });
});

const MAP = JSON.stringify({
  version: 3,
  sources: ["src/main.ts"],
  names: [],
  mappings: "AAAA",
});

/** A compiler as far as the plugin reads one: its afterEmit hook and watch mode. */
function compiler(watchMode = false) {
  let emit: ((c: WebpackCompilationLike) => Promise<void>) | undefined;

  const c: WebpackCompilerLike = {
    watchMode,
    hooks: {
      afterEmit: {
        tapPromise: (name, fn) =>
          void ((emit = fn), expect(name).toBe("ObserveSourceMaps")),
      },
    },
  };

  return {
    c,
    emit: (compilation: WebpackCompilationLike) => emit!(compilation),
  };
}

it("injects then uploads what the compilation emitted, under output.publicPath (Next's /_next/)", async () => {
  // A Next client build: .next/static/chunks, served from /_next/static/chunks.
  await mkdir(join(dir, "static", "chunks"), { recursive: true });
  await mkdir(join(dir, "server"), { recursive: true });

  await writeFile(
    join(dir, "static", "chunks", "main-ab12.js"),
    "console.log(1);\n//# sourceMappingURL=main-ab12.js.map",
  );

  await writeFile(join(dir, "static", "chunks", "main-ab12.js.map"), MAP);
  await writeFile(join(dir, "server", "page.js"), "module.exports = 1;\n");
  await writeFile(join(dir, "server", "page.js.map"), MAP);

  const { c, emit } = compiler();

  observeSourceMaps({
    release: "next-1",
    uploadToken: "ut_next",
    endpoint: api.endpoint,
  }).apply(c);

  await emit({
    outputOptions: { path: dir, publicPath: "/_next/" },
    getAssets: () => [
      { name: "static/chunks/main-ab12.js" },
      { name: "static/chunks/main-ab12.js.map" },
    ],
  });

  const id = JSON.parse(
    await readFile(join(dir, "static", "chunks", "main-ab12.js.map"), "utf8"),
  ).debugId;

  expect(id).toMatch(/^[0-9a-f-]{36}$/);

  expect(await readFile(join(dir, "server", "page.js"), "utf8")).toBe(
    "module.exports = 1;\n",
  );

  expect(api.presigns.map((p) => p.body)).toEqual([
    {
      release: "next-1",
      files: [
        {
          name: "_next/static/chunks/main-ab12.js.map",
          size: expect.any(Number),
          debugId: id,
        },
      ],
    },
  ]);
});

describe("in a real webpack build", () => {
  const sha = async (content: unknown) =>
    (await import("node:crypto"))
      .createHash("sha384")
      .update(content as string)
      .digest("base64");

  it("is a plugin by webpack's own types", () => {
    const plugin: import("webpack").WebpackPluginInstance = observeSourceMaps({
      release: "wp-0",
    });

    const config: import("webpack").Configuration = {
      plugins: [plugin, observeSourceMaps({ release: "wp-0" })],
    };

    expect(config.plugins).toHaveLength(2);
  });

  /** A two-chunk app, built into `dir/<out>`; resolves with the names of what was emitted. */
  async function build(
    out: string,
    config: Record<string, unknown>,
    plugins: unknown[],
  ): Promise<string[]> {
    const { default: webpack } = await import("webpack");

    await writeFile(
      join(dir, "main.js"),
      'import("./lazy.js").then((m) => m.hello());\nexport function renderOrder(order) {\n  return order.customer.id;\n}\nrenderOrder({ customer: { id: "1" } });\n',
    );

    await writeFile(
      join(dir, "lazy.js"),
      'export const hello = () => console.log("lazy");\n',
    );

    return new Promise((resolve, reject) => {
      webpack(
        {
          mode: "production",
          context: dir,
          entry: { main: "./main.js" },
          devtool: "hidden-source-map",
          ...config,
          output: {
            path: join(dir, out),
            publicPath: "/static/",
            ...(config.output as object),
          },
          plugins,
        } as never,
        (err, stats) => {
          if (err || !stats || stats.hasErrors())
            return reject(err || new Error(stats?.toString()));

          resolve(Object.keys(stats.compilation.assets).sort());
        },
      );
    });
  }

  it("gives each script its id before another plugin hashes it, and changes no file once it is emitted", async () => {
    const hashed: Record<string, string> = {};

    // What a subresource-integrity or precache plugin does, at the stage webpack gives it.
    const integrity = {
      apply(compiler: any) {
        compiler.hooks.thisCompilation.tap("integrity", (compilation: any) => {
          compilation.hooks.processAssets.tapPromise(
            {
              name: "integrity",
              stage:
                compiler.webpack.Compilation
                  .PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE,
            },
            async () => {
              for (const asset of compilation.getAssets())
                if (asset.name.endsWith(".js"))
                  hashed[asset.name] = await sha(asset.source.source());
            },
          );
        });
      },
    };

    const names = await build(
      "dist",
      { output: { filename: "[name].js", chunkFilename: "[name].chunk.js" } },
      [
        integrity,
        observeSourceMaps({
          release: "wp-1",
          uploadToken: "ut_wp",
          endpoint: api.endpoint,
        }),
      ],
    );

    const scripts = names.filter((name) => name.endsWith(".js"));

    expect(scripts).toHaveLength(2);
    expect(Object.keys(hashed).sort()).toEqual(scripts);

    const ids: Record<string, string> = {};

    for (const name of scripts) {
      const shipped = await readFile(join(dir, "dist", name), "utf8");
      const [, id] = /\/\/# debugId=([0-9a-f-]{36})\n?$/.exec(shipped)!;

      expect(shipped).toContain(`[s]="${id}"`);

      // The hash the other plugin took is the hash of the file as emitted.
      expect(await sha(shipped), name).toBe(hashed[name]);

      expect(
        JSON.parse(await readFile(join(dir, "dist", `${name}.map`), "utf8"))
          .debugId,
      ).toBe(id);

      ids[`static/${name}.map`] = id;
    }

    // The maps went up with their ids, under output.publicPath.
    expect(
      Object.fromEntries(
        api.presigns[0].body.files.map((f) => [f.name, f.debugId]),
      ),
    ).toEqual(ids);

    expect([...api.puts.keys()].sort()).toEqual(Object.keys(ids).sort());
  }, 60_000);

  it("is counted in [contenthash], keeps a sourceMappingURL comment last, and leaves a script without a map alone", async () => {
    const hashing = {
      output: {
        filename: "[name].[contenthash].js",
        chunkFilename: "[name].[contenthash].js",
      },
      optimization: { realContentHash: true },
    };

    const withIds = await build("with", { ...hashing, devtool: "source-map" }, [
      observeSourceMaps({ release: "wp-2" }),
    ]);

    const without = await build(
      "without",
      { ...hashing, devtool: "source-map" },
      [observeSourceMaps({ release: "wp-2", debugIds: false })],
    );

    const main = (names: string[]) =>
      names.find((name) => /^main\..*\.js$/.test(name))!;

    // Another content, so another name: the hash was taken after the id went in.
    expect(main(withIds)).not.toBe(main(without));

    const shipped = await readFile(join(dir, "with", main(withIds)), "utf8");

    expect(shipped).toMatch(
      /\/\/# debugId=[0-9a-f-]{36}\n\/\/# sourceMappingURL=main\.[0-9a-f]+\.js\.map$/,
    );

    expect(
      await readFile(join(dir, "without", main(without)), "utf8"),
    ).not.toContain("debugId");

    const noMaps = await build(
      "plain",
      {
        devtool: false,
        output: { filename: "[name].js", chunkFilename: "[name].chunk.js" },
      },
      [observeSourceMaps({ release: "wp-2" })],
    );

    expect(noMaps.filter((name) => name.endsWith(".map"))).toEqual([]);

    expect(await readFile(join(dir, "plain", "main.js"), "utf8")).not.toContain(
      "debugId",
    );
  }, 60_000);
});

it("leaves watch runs alone, and fails the build when the upload fails", async () => {
  await writeFile(join(dir, "main.js"), "console.log(1);\n");
  await writeFile(join(dir, "main.js.map"), MAP);

  const compilation = {
    outputOptions: { path: dir, publicPath: "auto" },
    getAssets: () => [{ name: "main.js" }, { name: "main.js.map" }],
  };

  const watching = compiler(true);

  observeSourceMaps({
    release: "r1",
    uploadToken: "ut_x",
    endpoint: api.endpoint,
  }).apply(watching.c);

  await watching.emit(compilation);

  expect(await readFile(join(dir, "main.js"), "utf8")).toBe(
    "console.log(1);\n",
  );

  api.status = 500;

  const once = compiler();

  observeSourceMaps({
    release: "r1",
    uploadToken: "ut_x",
    endpoint: api.endpoint,
  }).apply(once.c);

  await expect(once.emit(compilation)).rejects.toThrow(/upload failed/);
});
