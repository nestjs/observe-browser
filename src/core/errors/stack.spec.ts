import stacks from "./__fixtures__/stacks.json";
import { parseStack, withoutConstructors } from "./stack";

/**
 * Stacks captured from the engines themselves by scripts/capture-stacks.mjs
 * (headless Chrome, headless Firefox, and JavaScriptCore - Safari's engine -
 * through macOS's jsc shell), from scripts/stack-capture/app.js.
 */
type Engine = keyof typeof stacks;
type Case = "type-error" | "anonymous-callback" | "eval" | "arrow" | "async";

const expected: Record<Engine, Record<Case, [string, number, number][]>> = {
  chrome: {
    "type-error": [
      ["OrderView.render", 20, 27],
      ["renderOrder", 25, 26],
      ["loadOrder", 29, 10],
      ["?", 33, 3],
      ["run", 12, 5],
      ["?", 32, 1],
    ],
    // `at Array.map (<anonymous>)` has no location to symbolicate.
    "anonymous-callback": [
      ["?", 38, 17],
      ["?", 37, 7],
      ["run", 12, 5],
      ["?", 36, 1],
    ],
    // Eval'd frames point at the `eval` call.
    eval: [
      ["evaluated", 43, 3],
      ["eval", 43, 3],
      ["?", 43, 3],
      ["run", 12, 5],
      ["?", 42, 1],
    ],
    arrow: [
      ["fail", 48, 11],
      ["?", 50, 3],
      ["run", 12, 5],
      ["?", 46, 1],
    ],
    async: [["asyncFailure", 55, 9]],
  },
  firefox: {
    "type-error": [
      ["render", 20, 5],
      ["renderOrder", 25, 26],
      ["loadOrder", 29, 10],
      ["?", 33, 3],
      ["run", 12, 5],
      ["?", 32, 4],
    ],
    "anonymous-callback": [
      ["?", 38, 5],
      ["?", 37, 7],
      ["run", 12, 5],
      ["?", 36, 4],
    ],
    eval: [
      ["evaluated", 43, 1],
      ["?", 43, 1],
      ["?", 43, 3],
      ["run", 12, 5],
      ["?", 42, 4],
    ],
    arrow: [
      ["fail", 48, 11],
      ["?", 50, 3],
      ["run", 12, 5],
      ["?", 46, 4],
    ],
    async: [["asyncFailure", 55, 9]],
  },
  javascriptcore: {
    "type-error": [
      ["render", 20, 26],
      ["renderOrder", 25, 32],
      ["loadOrder", 29, 21],
      ["?", 33, 12],
      ["run", 12, 7],
      ["global code", 32, 4],
    ],
    // `map@[native code]` is skipped.
    "anonymous-callback": [
      ["?", 38, 16],
      ["?", 37, 10],
      ["run", 12, 7],
      ["global code", 36, 4],
    ],
    // JavaScriptCore gives eval'd frames no location at all.
    eval: [
      ["?", 43, 7],
      ["run", 12, 7],
      ["global code", 42, 4],
    ],
    arrow: [
      ["fail", 48, 25],
      ["?", 50, 7],
      ["run", 12, 7],
      ["global code", 46, 4],
    ],
    async: [["asyncFailure", 55, 18]],
  },
};

describe.each(Object.keys(expected) as Engine[])("%s", (engine) => {
  it.each(Object.keys(expected[engine]) as Case[])("%s", (name) => {
    const captured = (stacks[engine].cases as Record<Case, { stack: string }>)[
      name
    ];

    const frames = parseStack(captured.stack);

    expect(frames.map((f) => [f.fn, f.l, f.c])).toEqual(expected[engine][name]);
    for (const frame of frames) expect(frame.u).toMatch(/\/app\.js$/);
  });
});

it("keeps the URL whole, port included", () => {
  expect(
    parseStack(
      "Error: x\n    at f (http://localhost:5180/assets/main-AB12.js:1:18234)",
    ),
  ).toEqual([
    { fn: "f", u: "http://localhost:5180/assets/main-AB12.js", l: 1, c: 18234 },
  ]);
});

it("reads async and constructor frames, and Firefox's async markers", () => {
  expect(
    parseStack(
      [
        "Error: x",
        "    at async Promise.all (index 0)",
        "    at async load (https://a.test/x.js:1:2)",
        "    at new OrderStore (https://a.test/x.js:3:4)",
      ].join("\n"),
    ).map((f) => f.fn),
  ).toEqual(["load", "new OrderStore"]);

  expect(
    parseStack(
      [
        "handler/<@https://a.test/x.js:1:2",
        "async*run@https://a.test/x.js:3:4",
        "load/inner@https://a.test/x.js:5:6",
      ].join("\n"),
    ).map((f) => f.fn),
  ).toEqual(["?", "run", "inner"]);
});

it("reads the functions Firefox names after the one around them as unnamed, like the other engines", () => {
  // `a/<`: no name, inside `a`. `a/b/<`: inside `b` inside `a`. `total<`:
  // one that makes the value of `total`. `a/</<`: unnamed in unnamed.
  expect(
    parseStack(
      [
        "handler/<@https://a.test/x.js:1:2",
        "boot/listen/<@https://a.test/x.js:2:2",
        "total<@https://a.test/x.js:3:2",
        "handler/</<@https://a.test/x.js:4:2",
        "handler@https://a.test/x.js:5:2",
      ].join("\n"),
    ).map((f) => f.fn),
  ).toEqual(["?", "?", "?", "?", "handler"]);
});

it("skips frames in code that has no script URL", () => {
  // Captured from code Chrome DevTools evaluated (examples/plain via CDP).
  const stack = [
    "RangeError: order total out of range",
    "    at HTMLButtonElement.<anonymous> (http://localhost:5180/assets/main-KRDYE76E.js:3:963)",
    "    at <anonymous>:1:35",
  ].join("\n");

  expect(parseStack(stack)).toEqual([
    {
      fn: "HTMLButtonElement.<anonymous>",
      u: "http://localhost:5180/assets/main-KRDYE76E.js",
      l: 3,
      c: 963,
    },
  ]);
});

it("skips the frames of code a test driver or debugger evaluated, in each engine", () => {
  // Captured in the hermetic e2e: an error made in Playwright's page.evaluate.
  const v8 = [
    "Error: made in evaluate",
    "    at eval (eval at evaluate (:290:30), <anonymous>:4:32)",
    "    at eval (<anonymous>)",
    "    at UtilityScript.evaluate (<anonymous>:290:30)",
    "    at HTMLButtonElement.handler (http://127.0.0.1:5180/assets/app-H26TCRE3.js:12:9)",
  ].join("\n");

  const firefox = [
    "@debugger eval code line 290 > eval:7:29",
    "evaluate@debugger eval code:292:16",
    "evaluateFunction@chrome://juggler/content/content/Runtime.js:404:60",
    "handler@http://127.0.0.1:5180/assets/app-H26TCRE3.js:12:9",
  ].join("\n");

  expect(parseStack(v8)).toEqual([
    {
      fn: "HTMLButtonElement.handler",
      u: "http://127.0.0.1:5180/assets/app-H26TCRE3.js",
      l: 12,
      c: 9,
    },
  ]);

  // Firefox's own chrome:// code is a URL: kept, and left to ignoreUrls.
  expect(parseStack(firefox).map((f) => f.u)).toEqual([
    "chrome://juggler/content/content/Runtime.js",
    "http://127.0.0.1:5180/assets/app-H26TCRE3.js",
  ]);
});

it("stops at 30 frames and copes with no stack", () => {
  const deep =
    "Error: deep\n" + "    at f (https://a.test/x.js:1:1)\n".repeat(50);

  expect(parseStack(deep)).toHaveLength(30);
  expect(parseStack(undefined)).toEqual([]);
  expect(parseStack("")).toEqual([]);
});

describe("withoutConstructors", () => {
  class AppError extends Error {}
  class PaymentError extends AppError {}

  // As Firefox 142 writes the stack of `new PaymentError()` thrown in pay().
  const firefoxFrames = () =>
    parseStack(
      [
        "AppError@https://a.test/x.js:1:10",
        "PaymentError@https://a.test/x.js:2:20",
        "pay@https://a.test/x.js:3:30",
        "onClick@https://a.test/x.js:4:40",
      ].join("\n"),
    );
  const madeByFirefox = (error: Error) =>
    Object.assign(error, { fileName: "https://a.test/x.js" });

  it("drops the frames of the error's own classes from a Firefox stack", () => {
    const frames = withoutConstructors(
      firefoxFrames(),
      madeByFirefox(new PaymentError("declined")),
    );

    expect(frames.map((f) => f.fn)).toEqual(["pay", "onClick"]);
  });

  it("keeps a frame that only shares a class's name further down", () => {
    const frames = parseStack(
      "pay@https://a.test/x.js:3:30\nAppError@https://a.test/x.js:1:10",
    );

    expect(
      withoutConstructors(frames, madeByFirefox(new AppError("x"))),
    ).toEqual(frames);
  });

  it("leaves every other engine's stack alone: there the top frame is the thrower", () => {
    const frames = firefoxFrames();

    expect(withoutConstructors(frames, new PaymentError("declined"))).toEqual(
      frames,
    );
  });

  it("never drops the last frame, and takes what is no error", () => {
    const only = parseStack("AppError@https://a.test/x.js:1:10");

    expect(withoutConstructors(only, madeByFirefox(new AppError("x")))).toEqual(
      only,
    );
    expect(withoutConstructors(only, undefined)).toEqual(only);
    expect(withoutConstructors(only, "a string")).toEqual(only);
    expect(withoutConstructors([], null)).toEqual([]);
  });
});
