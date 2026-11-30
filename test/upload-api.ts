import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A fake of the API's source-map upload on 127.0.0.1: the
 * presign call, then the PUTs. `guard()` makes `fetch` refuse any URL not on
 * this machine, for code that reads its endpoint from options or the
 * environment and would otherwise reach the hosted API.
 */
export interface UploadApi {
  endpoint: string;
  presigns: {
    token?: string;
    body: {
      release: string;
      files: { name: string; size: number; debugId?: string }[];
    };
  }[];
  puts: Map<string, string>;
  status: number;
  close(): Promise<void>;
}

export async function startUploadApi(): Promise<UploadApi> {
  const api: Omit<UploadApi, "endpoint" | "close"> = {
    presigns: [],
    puts: new Map(),
    status: 200,
  };

  const server: Server = createServer((req, res) => {
    let body = "";

    req.on("data", (c) => (body += c));

    req.on("end", () => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      if (req.method === "POST" && req.url === "/browser/v1/source-maps") {
        if (api.status !== 200) {
          res.statusCode = api.status;
          return res.end("{}");
        }

        const parsed = JSON.parse(body);

        api.presigns.push({
          token: req.headers["x-observe-upload-token"] as string | undefined,
          body: parsed,
        });

        res.setHeader("content-type", "application/json");

        return res.end(
          JSON.stringify({
            uploads: parsed.files.map((f: { name: string }) => ({
              name: f.name,
              url: `${base}/s3/${encodeURIComponent(f.name)}`,
            })),
          }),
        );
      }

      if (req.method === "PUT" && req.url!.startsWith("/s3/")) {
        api.puts.set(decodeURIComponent(req.url!.slice(4)), body);
        return res.end();
      }

      res.statusCode = 404;
      res.end();
    });
  });

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  return Object.assign(api, {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  });
}

/** `fetch`, refusing every URL that would leave this machine. */
export function guard(): void {
  const real = globalThis.fetch;

  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname)) {
      return Promise.reject(
        new Error(`refused a request leaving this machine: ${url.href}`),
      );
    }

    return real(input, init);
  });
}
