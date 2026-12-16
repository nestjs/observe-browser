// @vitest-environment node
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guard, startUploadApi, type UploadApi } from "../../test/upload-api";
import { observeSourceMaps } from "./index";

let dir: string;
let api: UploadApi;
let lines: string[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "observe-browser-vite-"));
  api = await startUploadApi();
  guard();
  lines = [];

  vi.spyOn(console, "log").mockImplementation(
    (line) => void lines.push(String(line)),
  );

  vi.stubEnv("OBSERVE_UPLOAD_TOKEN", "");
  vi.stubEnv("OBSERVE_ENDPOINT", "");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await api.close();
  await rm(dir, { recursive: true, force: true });
});

const MAP = JSON.stringify({
  version: 3,
  sources: ["src/main.ts"],
  names: [],
  mappings: "AAAA",
});

async function written(): Promise<string> {
  const out = join(dir, "dist");

  await mkdir(join(out, "assets"), { recursive: true });

  await writeFile(
    join(out, "assets", "index-3f9c.js"),
    "console.log(1);\n//# sourceMappingURL=index-3f9c.js.map\n",
  );

  await writeFile(join(out, "assets", "index-3f9c.js.map"), MAP);

  // Copied from public/, not emitted by this build: left alone.
  await writeFile(join(out, "legacy.js"), "console.log(2);\n");
  await writeFile(join(out, "legacy.js.map"), MAP);

  return out;
}

const bundle = {
  "assets/index-3f9c.js": {
    type: "chunk",
    fileName: "assets/index-3f9c.js",
    sourcemapFileName: "assets/index-3f9c.js.map",
  },
};

it("injects then uploads what the build emitted, under Vite's base", async () => {
  const out = await written();

  const plugin = observeSourceMaps({
    release: "2f1c9e7",
    uploadToken: "ut_vite",
    endpoint: api.endpoint,
  });

  expect(plugin).toMatchObject({
    name: "observe-source-maps",
    apply: "build",
    enforce: "post",
  });

  plugin.configResolved({ root: dir, base: "/app/", build: {} });
  await plugin.writeBundle({ dir: out }, bundle);

  const id = JSON.parse(
    await readFile(join(out, "assets", "index-3f9c.js.map"), "utf8"),
  ).debugId;

  expect(
    await readFile(join(out, "assets", "index-3f9c.js"), "utf8"),
  ).toContain(`//# debugId=${id}`);

  expect(await readFile(join(out, "legacy.js"), "utf8")).toBe(
    "console.log(2);\n",
  );

  expect(api.presigns).toEqual([
    {
      token: "ut_vite",
      body: {
        release: "2f1c9e7",
        files: [
          {
            name: "app/assets/index-3f9c.js.map",
            size: expect.any(Number),
            debugId: id,
          },
        ],
      },
    },
  ]);

  expect([...api.puts.keys()]).toEqual(["app/assets/index-3f9c.js.map"]);

  expect(lines).toEqual([
    "[observe] Injected debug ids into 1 script.",
    expect.stringMatching(/^\[observe\] Uploaded 1 source map /),
  ]);
});

it("takes the token and endpoint from the environment, and only injects without a token", async () => {
  const out = await written();
  const plugin = observeSourceMaps({ release: "r1" });

  plugin.configResolved({ root: dir, base: "/" });
  await plugin.writeBundle({ dir: out }, bundle);
  expect(api.presigns).toEqual([]);
  expect(lines.at(-1)).toMatch(/No upload token/);

  expect(
    await readFile(join(out, "assets", "index-3f9c.js"), "utf8"),
  ).toContain("//# debugId=");

  vi.stubEnv("OBSERVE_UPLOAD_TOKEN", "ut_env");
  vi.stubEnv("OBSERVE_ENDPOINT", api.endpoint);
  await plugin.writeBundle({ dir: out }, bundle);

  expect(
    api.presigns.map((p) => [p.token, p.body.files.map((f) => f.name)]),
  ).toEqual([["ut_env", ["assets/index-3f9c.js.map"]]]);
});

it("fails the build when the upload fails, and skips an SSR build", async () => {
  const out = await written();

  api.status = 401;

  const plugin = observeSourceMaps({
    release: "r1",
    uploadToken: "ut_bad",
    endpoint: api.endpoint,
    debugIds: false,
  });

  plugin.configResolved({ root: dir, base: "/" });

  await expect(plugin.writeBundle({ dir: out }, bundle)).rejects.toThrow(
    /upload failed/,
  );

  expect(
    await readFile(join(out, "assets", "index-3f9c.js"), "utf8"),
  ).not.toContain("debugId");

  const ssr = observeSourceMaps({
    release: "r1",
    uploadToken: "ut_x",
    endpoint: api.endpoint,
  });

  ssr.configResolved({ root: dir, build: { ssr: true } });
  await ssr.writeBundle({ dir: out }, bundle);
  expect(lines.filter((l) => l.includes("Injected"))).toEqual([]);
  expect(() => observeSourceMaps({} as any)).toThrow(/needs a release/);
});

it("injects as the bundle is generated, before anything is written, and leaves the written files as they are", async () => {
  const plugin = observeSourceMaps({ release: "r1" });

  plugin.configResolved({ root: dir, base: "/" });

  const generated: Record<string, any> = {
    "assets/index-3f9c.js": {
      type: "chunk",
      fileName: "assets/index-3f9c.js",
      sourcemapFileName: "assets/index-3f9c.js.map",
      code: "console.log(1);\n//# sourceMappingURL=index-3f9c.js.map\n",
      map: { version: 3 },
    },
    "assets/index-3f9c.js.map": {
      type: "asset",
      fileName: "assets/index-3f9c.js.map",
      source: MAP,
    },
    // No source map: nothing to find by id, so left alone.
    "assets/plain.js": {
      type: "chunk",
      fileName: "assets/plain.js",
      code: "console.log(3);\n",
    },
    "assets/site.css": {
      type: "asset",
      fileName: "assets/site.css",
      source: "body{}",
    },
  };

  expect(plugin.generateBundle.order).toBe("pre");
  plugin.generateBundle.handler({}, generated);

  const code: string = generated["assets/index-3f9c.js"].code;

  const [, id] =
    /\/\/# debugId=([0-9a-f-]{36})\n\/\/# sourceMappingURL=index-3f9c\.js\.map\n$/.exec(
      code,
    )!;

  expect(code.startsWith("console.log(1);\n;!function(){")).toBe(true);

  expect(JSON.parse(generated["assets/index-3f9c.js.map"].source)).toEqual({
    ...JSON.parse(MAP),
    debugId: id,
  });

  expect(generated["assets/index-3f9c.js"].map.debugId).toBe(id);
  expect(generated["assets/plain.js"].code).toBe("console.log(3);\n");

  // Generated again (a second output): the same id, not a second registration.
  plugin.generateBundle.handler({}, generated);
  expect(generated["assets/index-3f9c.js"].code).toBe(code);

  // The bundler writes what was generated; the pass over the written files changes none of them.
  const out = join(dir, "dist");

  await mkdir(join(out, "assets"), { recursive: true });
  await writeFile(join(out, "assets", "index-3f9c.js"), code);

  await writeFile(
    join(out, "assets", "index-3f9c.js.map"),
    generated["assets/index-3f9c.js.map"].source,
  );

  await plugin.writeBundle({ dir: out }, generated);

  expect(await readFile(join(out, "assets", "index-3f9c.js"), "utf8")).toBe(
    code,
  );

  expect(lines).toEqual([
    "[observe] Injected debug ids into 1 script.",
    expect.stringMatching(/No upload token/),
  ]);
});

it("gives a map its script's id when the bundler wrote the map without it", async () => {
  const plugin = observeSourceMaps({ release: "r1" });

  plugin.configResolved({ root: dir, base: "/" });

  const generated: Record<string, any> = {
    "assets/index-3f9c.js": {
      type: "chunk",
      fileName: "assets/index-3f9c.js",
      code: "console.log(1);\n",
      map: { version: 3 },
    },
  };

  plugin.generateBundle.handler({}, generated);

  const code: string = generated["assets/index-3f9c.js"].code;
  const [, id] = /\/\/# debugId=([0-9a-f-]{36})/.exec(code)!;
  const out = join(dir, "dist");

  await mkdir(join(out, "assets"), { recursive: true });
  await writeFile(join(out, "assets", "index-3f9c.js"), code);
  await writeFile(join(out, "assets", "index-3f9c.js.map"), MAP);
  await plugin.writeBundle({ dir: out }, generated);

  expect(
    JSON.parse(await readFile(join(out, "assets", "index-3f9c.js.map"), "utf8"))
      .debugId,
  ).toBe(id);

  expect(await readFile(join(out, "assets", "index-3f9c.js"), "utf8")).toBe(
    code,
  );
});

it("lets the build go on after a failed upload with failOnError: false, and says what failed", async () => {
  const out = await written();

  api.status = 503;

  const plugin = observeSourceMaps({
    release: "r1",
    uploadToken: "ut_x",
    endpoint: api.endpoint,
    failOnError: false,
  });

  plugin.configResolved({ root: dir, base: "/" });

  await expect(
    plugin.writeBundle({ dir: out }, bundle),
  ).resolves.toBeUndefined();

  expect(lines.at(-1)).toBe(
    "[observe] The source map upload failed: see the lines above. The build goes on (failOnError: false).",
  );
}, 20_000);

it("changes no script after another plugin has read it: what is hashed as the bundle is written is what ships", async () => {
  const { build } = await import("vite");
  const { createHash } = await import("node:crypto");

  await writeFile(
    join(dir, "index.html"),
    '<!doctype html><script type="module" src="/main.js"></script>',
  );

  await writeFile(
    join(dir, "main.js"),
    'import("./lazy.js").then((m) => m.hello());\nexport const order = (o) => o.customer.id;\n',
  );

  await writeFile(
    join(dir, "lazy.js"),
    'export const hello = () => console.log("lazy");\n',
  );

  const sha = (content: string | Uint8Array) =>
    createHash("sha384").update(content).digest("base64");

  const hashed: Record<string, string> = {};

  await build({
    root: dir,
    configFile: false,
    logLevel: "silent",
    build: {
      outDir: join(dir, "dist"),
      sourcemap: "hidden",
      minify: true,
      emptyOutDir: true,
    },
    plugins: [
      // What a subresource-integrity or precache plugin does.
      {
        name: "integrity",
        async writeBundle(
          output: { dir?: string },
          written: Record<string, { type: string }>,
        ) {
          for (const [name, item] of Object.entries(written))
            if (item.type == "chunk")
              hashed[name] = sha(await readFile(join(output.dir!, name)));
        },
      },
      observeSourceMaps({ release: "vite-2" }),
    ],
  });

  expect(Object.keys(hashed).length).toBe(2);

  for (const [name, hash] of Object.entries(hashed)) {
    const shipped = await readFile(join(dir, "dist", name));

    expect(shipped.toString()).toContain("//# debugId=");
    expect(sha(shipped), name).toBe(hash);
  }
}, 60_000);

it("runs in a real vite build: the emitted bundle injected and its map uploaded with the id", async () => {
  const { build } = await import("vite");

  await writeFile(
    join(dir, "index.html"),
    '<!doctype html><script type="module" src="/main.js"></script>',
  );

  await writeFile(
    join(dir, "main.js"),
    'export function renderOrder(order) {\n  return order.customer.id;\n}\nrenderOrder({ customer: { id: "1" } });\n',
  );

  await build({
    root: dir,
    configFile: false,
    logLevel: "silent",
    build: {
      outDir: join(dir, "dist"),
      sourcemap: "hidden",
      minify: true,
      emptyOutDir: true,
    },
    plugins: [
      observeSourceMaps({
        release: "vite-1",
        uploadToken: "ut_vite",
        endpoint: api.endpoint,
        deleteAfter: true,
      }),
    ],
  });

  const assets = await readdir(join(dir, "dist", "assets"));

  // The maps were uploaded, then deleted from the output.
  expect(assets.filter((f) => f.endsWith(".map"))).toEqual([]);

  const [script] = assets.filter((f) => f.endsWith(".js"));
  const code = await readFile(join(dir, "dist", "assets", script), "utf8");
  const [, id] = /\/\/# debugId=([0-9a-f-]{36})/.exec(code)!;

  expect(code).toContain(`[s]="${id}"`);

  expect(api.presigns[0].body.files).toEqual([
    { name: `assets/${script}.map`, size: expect.any(Number), debugId: id },
  ]);

  expect(JSON.parse(api.puts.get(`assets/${script}.map`)!).debugId).toBe(id);
}, 60_000);

it.each([
  // TanStack Start.
  { sharedPlugins: true },
  // React Router's framework mode.
  { sharedPlugins: true, sharedConfigBuild: true },
])(
  "handles the client's build and leaves the server's alone when they share the plugin: %o",
  async (shared) => {
    const { createBuilder } = await import("vite");

    await writeFile(
      join(dir, "index.html"),
      '<!doctype html><script type="module" src="/main.js"></script>',
    );

    await writeFile(join(dir, "main.js"), 'console.log("client");\n');

    await writeFile(
      join(dir, "server.js"),
      'export const handler = () => "server";\n',
    );

    const builder = await createBuilder({
      root: dir,
      configFile: false,
      logLevel: "silent",
      build: { sourcemap: "hidden" },
      environments: {
        client: { build: { outDir: "dist/client" } },
        ssr: {
          build: {
            outDir: "dist/server",
            rolldownOptions: {
              input: join(dir, "server.js"),
              output: { entryFileNames: "server.js" },
            },
          },
        },
      },
      builder: {
        ...shared,
        async buildApp({ build, environments }) {
          await build(environments.client);
          await build(environments.ssr);
        },
      },
      plugins: [
        observeSourceMaps({
          release: "vite-3",
          uploadToken: "ut_vite",
          endpoint: api.endpoint,
        }),
      ],
    });

    await builder.buildApp();

    expect(api.presigns.map((p) => p.body.files.map((f) => f.name))).toEqual([
      [expect.stringMatching(/^assets\/index-.+\.js\.map$/)],
    ]);

    expect(
      await readFile(join(dir, "dist", "server", "server.js"), "utf8"),
    ).not.toContain("debugId");
  },
  60_000,
);
