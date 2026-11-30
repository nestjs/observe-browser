export interface StackFrame {
  /** Function name, `?` when anonymous. */
  fn: string;
  /** Script URL. */
  u: string;
  /** Line, 1-based. */
  l: number;
  /** Column, 1-based. */
  c: number;
  /** The debug id the script registered (`observe-browser sourcemaps inject`), when it did. */
  di?: string;
}

/** `url:line:col` at the end of a location. */
const LOCATION = /^(.*?):(\d+):(\d+)$/;

/**
 * The frames of an `Error.stack`, top first, at most 30.
 *
 * - V8 (Chrome, Edge, Opera, Samsung): `    at fn (url:l:c)`, `    at url:l:c`,
 *   `at async fn (…)`, `at new Foo (…)`, and for eval'd code the location of
 *   the `eval` call: `at eval (eval at fn (url:l:c), <anonymous>:1:1)`.
 * - SpiderMonkey (Firefox) and JavaScriptCore (Safari): `fn@url:l:c`,
 *   `@url:l:c`, `async*fn@…`, Safari's `global code@…`; Firefox's eval
 *   frames (`url line 2 > eval:1:1`) point at the line of the `eval`.
 *   Firefox names a function that has no name after the one around it
 *   (`handler/<`): it is read as unnamed, as V8 and JavaScriptCore have it.
 *
 * Frames with no script URL (`[native code]`, `at Array.map (<anonymous>)`,
 * `at <anonymous>:1:5`, code a debugger evaluated) are skipped: there is
 * nothing to symbolicate.
 */
export function parseStack(stack: string | undefined): StackFrame[] {
  const frames: StackFrame[] = [];

  if (!stack) return frames;

  for (const raw of stack.split("\n")) {
    if (frames.length >= 30) break;

    const line = raw.trim();
    let fn = "";
    let location: string;

    if (line.startsWith("at ")) {
      const body = line.slice(3);
      const open = body.indexOf(" (");

      if (body.endsWith(")") && open >= 0) {
        fn = body.slice(0, open);
        location = body.slice(open + 2, -1);

        const evalAt = /^eval at .*?\((.+?:\d+:\d+)\)/.exec(location);

        if (evalAt) location = evalAt[1];
      } else {
        location = body;
      }

      fn = fn.replace(/^async /, "");
    } else {
      const at = line.indexOf("@");

      if (at < 0) continue;
      fn = line.slice(0, at);
      location = line.slice(at + 1);

      const evalLine = /^(.*?) line (\d+) > (?:eval|Function)/.exec(location);

      if (evalLine) location = `${evalLine[1]}:${evalLine[2]}:1`;

      fn = fn.replace(/^async\*/, "").replace(/\*+$/, "");

      // `handler/<` and `total<` are functions with no name of their own,
      // inside `handler` or making `total`: no other engine names them.
      fn = fn.endsWith("<") ? "" : fn.split("/").filter(Boolean).pop() || "";
    }

    const match = LOCATION.exec(location);

    // Only a URL (or a path, as JavaScriptCore's shell gives) is a script
    // anything can be looked up in: not what a debugger or an extension
    // evaluated - `<anonymous>:1:5`, V8's `eval at evaluate (:290:30),
    // <anonymous>:4:32`, Firefox's `debugger eval code`.
    if (!match || !/^([a-z][\w+.-]*:|\/)/i.test(match[1])) continue;
    frames.push({ fn: fn || "?", u: match[1], l: +match[2], c: +match[3] });
  }

  return frames;
}

/**
 * `frames` without the constructors of the error's own classes at the top.
 *
 * SpiderMonkey (Firefox) starts a stack inside the constructor of a class
 * that extends `Error`, one frame for each class of the chain; V8 and
 * JavaScriptCore start it at the `new`. Left in, one throw has a top frame
 * in Firefox that it has nowhere else, and whoever groups errors by their
 * frames files it apart.
 *
 * Only for an error Firefox made (it alone gives one a `fileName`), and
 * only frames named as a class of the error is: in a minified bundle a class
 * and the function that throws may share a one-letter name, and elsewhere
 * that function is the top frame. The last frame always stays.
 */
export function withoutConstructors(
  frames: StackFrame[],
  error: unknown,
): StackFrame[] {
  const classes: unknown[] = [];
  let top = 0;

  try {
    if ("fileName" in (error as object)) {
      for (
        let proto = Object.getPrototypeOf(error);
        proto;
        proto = Object.getPrototypeOf(proto)
      ) {
        classes.push(proto.constructor.name);
      }
    }
  } catch {
    // Not an object, or one whose prototypes throw: nothing to skip.
  }

  while (top < frames.length - 1 && classes.includes(frames[top].fn)) top++;

  return frames.slice(top);
}
