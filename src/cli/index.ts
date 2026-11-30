import { resolve } from "node:path";
import { injectCommand } from "./inject";
import { uploadSourceMaps } from "./sourcemaps";

declare const __SDK_VERSION__: string;

const HOSTED_ENDPOINT = "https://observe-api.nestjs.com";

const USAGE = `Usage: npx @nestjs/observe-browser sourcemaps inject <dir>
       npx @nestjs/observe-browser sourcemaps upload <dir> --release <release> [--url-prefix <prefix>] [--delete-after]

  inject: writes a debug id into each .js, .mjs and .cjs file under <dir>
  that has a source map, and into that map, so an error's frames find their
  map by id. Run it after the build, before deploying and uploading. It is
  appended after the code: no line or column a map points at moves.

  upload: uploads the .map files under <dir> for <release> - the same value
  the app passes to observe.init({ release }) - so its errors show original
  sources, with each map's debug id.

Upload options:
  --release <release>    Required, at most 64 characters (a git SHA works).
  --url-prefix <prefix>  Where <dir> is served from, e.g. ~/assets when the
                         files under it load from https://app.example.com/assets/.
  --delete-after         Delete the .map files once all are uploaded.

Environment:
  OBSERVE_UPLOAD_TOKEN   The browser app's upload token (ut_…). Required.
  OBSERVE_ENDPOINT       The API, default ${HOSTED_ENDPOINT}.`;

export interface CliArgs {
  command: "inject" | "upload";
  dir?: string;
  release?: string;
  urlPrefix?: string;
  deleteAfter: boolean;
}

export function parseArgs(argv: string[]): CliArgs | string {
  const [group, command, ...rest] = argv;

  if (group !== "sourcemaps" || (command !== "upload" && command !== "inject"))
    return USAGE;

  const args: CliArgs = { command, deleteAfter: false };
  const upload = command === "upload";

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    const [flag, inline] = arg.split(/=(.*)/s, 2);
    const value = () => inline ?? rest[++i];

    if (upload && flag === "--release") args.release = value();
    else if (upload && flag === "--url-prefix") args.urlPrefix = value();
    else if (upload && flag === "--delete-after") args.deleteAfter = true;
    else if (arg.startsWith("--")) return `Unknown option ${arg}\n\n${USAGE}`;
    else if (args.dir === undefined) args.dir = arg;
    else return `Unexpected argument ${arg}\n\n${USAGE}`;
  }

  if (!args.dir) return `Missing <dir>\n\n${USAGE}`;
  if (upload && !args.release) return `Missing --release\n\n${USAGE}`;

  return args;
}

export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (argv[0] === "--version" || argv[0] === "-v") {
    console.log(__SDK_VERSION__);
    return 0;
  }

  const args = parseArgs(argv);

  if (typeof args === "string") {
    const help =
      argv.length === 0 || argv.includes("--help") || argv.includes("-h");

    (help ? console.log : console.error)(args);

    return help ? 0 : 1;
  }

  if (args.command === "inject")
    return injectCommand(resolve(args.dir!), (line) => console.log(line));

  return uploadSourceMaps(
    {
      dir: resolve(args.dir!),
      release: args.release!,
      urlPrefix: args.urlPrefix,
      deleteAfter: args.deleteAfter,
      token: env.OBSERVE_UPLOAD_TOKEN ?? "",
      endpoint: env.OBSERVE_ENDPOINT || HOSTED_ENDPOINT,
    },
    { fetch, log: (line) => console.log(line) },
  );
}

// Run when executed (the bin), not when imported by the tests.
if (typeof require !== "undefined" && require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
