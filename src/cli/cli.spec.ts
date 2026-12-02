// @vitest-environment node
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, parseArgs } from "./index";
import { normalisePrefix, uploadSourceMaps } from "./sourcemaps";

interface FakeApi {
  endpoint: string;
  requests: {
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }[];
  puts: Map<string, Buffer>;
  /** Status for the next PUTs, consumed in order; then 200. */
  putStatuses: number[];
  presignStatus: number;
  close(): Promise<void>;
}

/** The two halves of an upload: the API's presign call, and the PUT to the URL it gives. */
async function fakeApi(): Promise<FakeApi> {
  const api: Omit<FakeApi, "endpoint" | "close"> = {
    requests: [],
    puts: new Map(),
    putStatuses: [],
    presignStatus: 200,
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];

    req.on("data", (c) => chunks.push(c));

    req.on("end", () => {
      const body = Buffer.concat(chunks);

      api.requests.push({
        method: req.method!,
        url: req.url!,
        headers: req.headers,
        body,
      });

      if (req.method === "POST" && req.url === "/browser/v1/source-maps") {
        if (api.presignStatus !== 200) {
          res.statusCode = api.presignStatus;
          return res.end(JSON.stringify({ message: "nope" }));
        }

        const { files } = JSON.parse(body.toString());
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

        res.setHeader("content-type", "application/json");

        return res.end(
          JSON.stringify({
            uploads: files.map((f: { name: string }) => ({
              name: f.name,
              url: `${base}/s3/${encodeURIComponent(f.name)}?X-Amz-Signature=abc`,
            })),
          }),
        );
      }

      if (req.method === "PUT" && req.url!.startsWith("/s3/")) {
        const status = api.putStatuses.shift() ?? 200;

        if (status === 200)
          api.puts.set(
            decodeURIComponent(req.url!.slice(4).split("?")[0]),
            body,
          );

        res.statusCode = status;

        return res.end();
      }

      res.statusCode = 404;
      res.end();
    });
  });

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  // The same object the server reads, so a test can change its answers.
  return Object.assign(api, {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  });
}

const INDEX_MAP = JSON.stringify({
  version: 3,
  sources: ["src/main.ts"],
  mappings: "AAAA",
});

const ORDERS_MAP = JSON.stringify({
  version: 3,
  sources: ["src/orders.ts"],
  mappings: "",
});

let dir: string;
let api: FakeApi;
let lines: string[];

const deps = () => ({ fetch, log: (line: string) => lines.push(line) });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "observe-browser-cli-"));
  await mkdir(join(dir, "assets", "chunks"), { recursive: true });
  await writeFile(join(dir, "index.html"), "<!doctype html>");

  await writeFile(
    join(dir, "assets", "index-3f9c2a.js"),
    "console.log(1)\n//# sourceMappingURL=index-3f9c2a.js.map",
  );

  await writeFile(join(dir, "assets", "index-3f9c2a.js.map"), INDEX_MAP);

  await writeFile(
    join(dir, "assets", "chunks", "orders-77aa.js.map"),
    ORDERS_MAP,
  );

  api = await fakeApi();
  lines = [];
});

afterEach(async () => {
  await api.close();
  await rm(dir, { recursive: true, force: true });
});

const options = (
  extra: Partial<Parameters<typeof uploadSourceMaps>[0]> = {},
) => ({
  dir,
  release: "2f1c9e7",
  token: "ut_secret",
  endpoint: api.endpoint,
  ...extra,
});

it("asks for presigned URLs, then PUTs each map there", async () => {
  expect(await uploadSourceMaps(options({ urlPrefix: "~/" }), deps())).toBe(0);

  const [presign] = api.requests;

  expect(presign.method).toBe("POST");
  expect(presign.url).toBe("/browser/v1/source-maps");
  expect(presign.headers["x-observe-upload-token"]).toBe("ut_secret");
  expect(presign.headers["content-type"]).toBe("application/json");

  expect(JSON.parse(presign.body.toString())).toEqual({
    release: "2f1c9e7",
    files: [
      { name: "assets/chunks/orders-77aa.js.map", size: ORDERS_MAP.length },
      { name: "assets/index-3f9c2a.js.map", size: INDEX_MAP.length },
    ],
  });

  expect([...api.puts.keys()].sort()).toEqual([
    "assets/chunks/orders-77aa.js.map",
    "assets/index-3f9c2a.js.map",
  ]);

  expect(
    JSON.parse(api.puts.get("assets/index-3f9c2a.js.map")!.toString()).sources,
  ).toEqual(["src/main.ts"]);

  expect(lines.at(-1)).toBe(
    `Uploaded 2 source maps (${ORDERS_MAP.length + INDEX_MAP.length} bytes) for release 2f1c9e7.`,
  );
});

it("puts the files under --url-prefix", async () => {
  await writeFile(join(dir, "assets", "index-3f9c2a.js.map"), "{}");

  await uploadSourceMaps(
    options({ dir: join(dir, "assets"), urlPrefix: "~/static/js/" }),
    deps(),
  );

  expect(
    JSON.parse(api.requests[0].body.toString()).files.map(
      (f: { name: string }) => f.name,
    ),
  ).toEqual([
    "static/js/chunks/orders-77aa.js.map",
    "static/js/index-3f9c2a.js.map",
  ]);

  expect(normalisePrefix("/assets")).toBe("assets/");
  expect(normalisePrefix(undefined)).toBe("");
});

it("deletes the maps with --delete-after once all uploaded, and only the maps", async () => {
  expect(await uploadSourceMaps(options({ deleteAfter: true }), deps())).toBe(
    0,
  );

  expect((await readdir(join(dir, "assets"))).sort()).toEqual([
    "chunks",
    "index-3f9c2a.js",
  ]);

  expect(await readdir(join(dir, "assets", "chunks"))).toEqual([]);
});

it("retries a PUT that failed with 5xx, and fails without deleting on a 4xx", async () => {
  api.putStatuses = [503];
  expect(await uploadSourceMaps(options(), deps())).toBe(0);
  expect(api.puts.size).toBe(2);

  api.puts.clear();
  api.putStatuses = [403, 200];

  expect(await uploadSourceMaps(options({ deleteAfter: true }), deps())).toBe(
    1,
  );

  expect(lines.join("\n")).toMatch(
    /Uploaded 1 of 2 source maps for 2f1c9e7\. Failed:\n {2}\S+ \(403\)/,
  );

  expect(await readdir(join(dir, "assets"))).toContain("index-3f9c2a.js.map");
});

it("explains a refused token and uploads nothing", async () => {
  api.presignStatus = 401;
  expect(await uploadSourceMaps(options(), deps())).toBe(1);

  expect(lines).toEqual([
    expect.stringContaining("upload token was refused (401)"),
  ]);

  expect(api.requests).toHaveLength(1);
});

it("sends each map's debug id, when it has one", async () => {
  const id = "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9";

  await writeFile(
    join(dir, "assets", "index-3f9c2a.js.map"),
    JSON.stringify({ ...JSON.parse(INDEX_MAP), debugId: id }),
  );

  expect(await uploadSourceMaps(options(), deps())).toBe(0);

  expect(JSON.parse(api.requests[0].body.toString()).files).toEqual([
    { name: "assets/chunks/orders-77aa.js.map", size: ORDERS_MAP.length },
    {
      name: "assets/index-3f9c2a.js.map",
      size: expect.any(Number),
      debugId: id,
    },
  ]);
});

it("refuses a map over 15 MB, the most the API reads, naming the cap", async () => {
  await writeFile(
    join(dir, "assets", "big.js.map"),
    Buffer.alloc(15 * 1024 * 1024 + 1, 32),
  );

  expect(await uploadSourceMaps(options(), deps())).toBe(1);

  expect(lines).toEqual([
    expect.stringMatching(
      /^assets\/big\.js\.map is 15728641 bytes; the limit is 15 MB per file/,
    ),
  ]);

  expect(api.requests).toHaveLength(0);
});

it("uploads only the maps include keeps", async () => {
  expect(
    await uploadSourceMaps(
      options({ include: (name) => name.startsWith("assets/chunks/") }),
      deps(),
    ),
  ).toBe(0);

  expect(
    JSON.parse(api.requests[0].body.toString()).files.map(
      (f: { name: string }) => f.name,
    ),
  ).toEqual(["assets/chunks/orders-77aa.js.map"]);
});

it("checks the token, the release and the limits before sending anything", async () => {
  expect(await uploadSourceMaps(options({ token: "" }), deps())).toBe(1);

  expect(
    await uploadSourceMaps(options({ release: "x".repeat(65) }), deps()),
  ).toBe(1);

  const empty = await mkdtemp(join(tmpdir(), "observe-browser-cli-empty-"));

  expect(await uploadSourceMaps(options({ dir: empty }), deps())).toBe(1);

  for (let i = 0; i < 1001; i++)
    await writeFile(join(empty, `${i}.js.map`), "{}");

  expect(await uploadSourceMaps(options({ dir: empty }), deps())).toBe(1);
  await rm(empty, { recursive: true, force: true });
  expect(api.requests).toHaveLength(0);

  expect(lines.join("\n")).toMatch(
    /OBSERVE_UPLOAD_TOKEN[\s\S]*--release[\s\S]*No \.map files[\s\S]*1001 files/,
  );
});

describe("command line", () => {
  it("parses the command", () => {
    expect(
      parseArgs([
        "sourcemaps",
        "upload",
        "./dist",
        "--release",
        "abc",
        "--url-prefix=~/assets",
        "--delete-after",
      ]),
    ).toEqual({
      command: "upload",
      dir: "./dist",
      release: "abc",
      urlPrefix: "~/assets",
      deleteAfter: true,
    });

    expect(parseArgs(["sourcemaps", "inject", "./dist"])).toEqual({
      command: "inject",
      dir: "./dist",
      deleteAfter: false,
    });

    expect(
      parseArgs(["sourcemaps", "inject", "./dist", "--release", "abc"]),
    ).toMatch(/^Unknown option --release/);

    expect(parseArgs(["sourcemaps", "inject"])).toMatch(/^Missing <dir>/);

    expect(parseArgs(["sourcemaps", "upload", "./dist"])).toMatch(
      /^Missing --release/,
    );

    expect(parseArgs(["upload"])).toMatch(/^Usage:/);

    expect(
      parseArgs([
        "sourcemaps",
        "upload",
        "./dist",
        "--release",
        "a",
        "--bogus",
      ]),
    ).toMatch(/^Unknown option --bogus/);
  });

  it("runs with the token and endpoint from the environment", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const code = await main(["sourcemaps", "upload", dir, "--release", "r1"], {
      OBSERVE_UPLOAD_TOKEN: "ut_env",
      OBSERVE_ENDPOINT: `${api.endpoint}/`,
    });

    expect(code).toBe(0);
    expect(api.requests[0].headers["x-observe-upload-token"]).toBe("ut_env");

    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^Uploaded 2 source maps/),
    );
  });
});
