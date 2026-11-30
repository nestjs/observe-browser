/** What a page may record: the caps that keep a broken page from flooding a project. */
import { log } from "./context";
import { perfNow } from "./util/time";

export const HOUR = 36e5;

/** Views and errors held while consent is pending or sending is paused. */
export const MAX_QUEUED = 100;

/** Errors and custom spans recorded in the hour that began at `hourStart`. */
export let errorsThisHour = 0;
export let spansThisHour = 0;
let hourStart = 0;

/** Which of the hour's caps has been logged: 1 errors, 2 custom spans. */
let capsLogged = 0;

/** Starts a new hour of the page's error and custom-span caps once the last has passed. */
export function rollHour(): void {
  const time = perfNow();

  if (time - hourStart >= HOUR) {
    hourStart = time;
    errorsThisHour = spansThisHour = capsLogged = 0;
  }
}

/** Says, once an hour and under `debug`, that a cap was reached. */
export function logCap(bit: number, what: string): void {
  if (!(capsLogged & bit)) {
    capsLogged |= bit;
    log(`${what} this hour: no more are recorded until it has passed`);
  }
}

/** One more error recorded this hour; the hour's total with it. */
export function countError(): number {
  return ++errorsThisHour;
}

/** One more custom span recorded this hour. */
export function countSpan(): void {
  spansThisHour++;
}

export function resetLimits(): void {
  hourStart = capsLogged = 0;
  errorsThisHour = spansThisHour = 0;
}
