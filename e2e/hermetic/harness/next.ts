/**
 * A Next.js app of the e2e, served as an app serves one: `next start` over
 * what `next build` wrote (build.mjs), one server per run on a free port of
 * 127.0.0.1. No test talks to it directly: each test's page server passes
 * the app's base path on to it (servers.ts), so the page keeps the test's
 * own origin, collector and guard.
 */
import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";

/** What build.mjs keeps of a built Next.js app: how to start it. */
export interface NextApp {
  /** Next's CLI, from the repo's node_modules. */
  bin: string;
  /** The built copy of the app. */
  cwd: string;
  env: Record<string, string>;
}

export interface Upstream {
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  /** Stops the server this started, and resolves once it has exited. */
  close(): Promise<void>;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** Starts the app whose base path is `/<name>`, and resolves once it answers there. */
export async function startNext(name: string, app: NextApp): Promise<Upstream> {
  const port = await freePort();
  const child = spawn(process.execPath, [app.bin, "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: app.cwd,
    env: { ...process.env, ...app.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  let exited: number | undefined;
  const gone = new Promise<void>((resolve) =>
    child.once("exit", (code) => {
      exited = code ?? -1;
      resolve();
    }),
  );
  // Only the process started here, and never left behind: not when the run is cut short either.
  const stop = () => void (exited === undefined && child.kill());
  process.once("exit", stop);
  const close = async () => {
    process.off("exit", stop);
    stop();
    await gone;
  };
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (exited !== undefined) throw new Error(`${name}: next start exited (${exited}) before it answered\n${output}`);
    try {
      const res = await fetch(`${origin}/${name}`);
      await res.arrayBuffer();
      if (res.status === 200) return { origin, close };
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      await close();
      throw new Error(`${name}: next start did not answer on ${origin}/${name} within 60 s\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
