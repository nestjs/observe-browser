/** Errors captured before `init`, kept to report once it runs. */
const MAX_EARLY = 10;

type EarlyError = [
  value: unknown,
  handled: boolean,
  tags: Record<string, unknown> | undefined,
];

/**
 * Errors captured before `init`: the value, whether handled, its tags. Kept
 * only until the application has had its say: not once `init` was told
 * `enabled: false`, nor after `close()`.
 */
let earlyErrors: EarlyError[] = [];
let keeping = true;

/** Before `init` (an error boundary that fires first): kept, a few of them. Never on a server. */
export function keepForInit(...error: EarlyError): void {
  if (keeping && typeof window != "undefined" && earlyErrors.length < MAX_EARLY)
    earlyErrors.push(error);
}

/** What was kept, for `init` to report; none is kept twice. */
export function takeEarly(): EarlyError[] {
  return earlyErrors.splice(0);
}

/** Switched off, or closed: nothing is kept for a start that will not come, or for a later one. */
export function noEarly(): void {
  earlyErrors = [];
  keeping = false;
}

export function resetEarly(again: boolean): void {
  if (again) keeping = true;
  earlyErrors = [];
}
