/** The session, the user's consent, and whether what happens now is recorded. */
import { disabled, config, started } from "../context";
import type { Observe } from "../types";
import { randomBase62, setClockOffset } from "../util/ids";
import { clampRate } from "../util/numbers";
import { parseUserAgent, type UserAgent } from "../util/ua";

export const STORAGE_KEY = "observe.session";

/**
 * The session as `sessionStorage` keeps it once consent is granted. `r` is
 * the session's random draw: it is sampled while `r < sr`, so a lower rate
 * from the API re-decides it the same way a fresh draw at that rate would.
 */
export interface Session {
  id: string;
  r: number;
  sr: number;
  /** Clock offset, ms. */
  off?: number;
  /** Paused until, epoch ms. */
  pu?: number;
}

export let consentState: "granted" | "pending" | "denied";
export let session: Session;
export let userAgent: UserAgent;
export let userId: string | undefined;

const newSession = (): Session => ({
  id: "s_" + randomBase62(16),
  r: Math.random(),
  sr: clampRate(config.sampleRate),
});

function loadSession(): Session | undefined {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null");

    if (
      typeof stored?.id == "string" &&
      typeof stored.r == "number" &&
      stored.sr >= 0
    ) {
      return stored;
    }
  } catch {
    // Storage blocked, or not ours: a new session.
  }
}

export function saveSession(): void {
  if (consentState === "granted") {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Storage blocked or full: the session lives as long as the page.
    }
  }
}

export const isSampled = (): boolean => session.r < session.sr;

/** Whether what happens now is recorded: started, not refused (by the user or the API), sampled. */
export const isRecording = (): boolean =>
  started && consentState !== "denied" && !disabled && isSampled();

/**
 * The API may lower the session's rate, never raise it. Whether that left
 * the session unsampled: what is held is then to be dropped.
 */
export function lowerSampleRate(value: unknown): boolean {
  if (typeof value == "number" && value >= 0 && value < session.sr) {
    session.sr = value;
    return !isSampled();
  }

  return false;
}

/**
 * `init`: the stored session when consent is given, a new one otherwise, at
 * the rate the options ask for. Whether it is unsampled from the start.
 */
export function startSession(): boolean {
  consentState = config.consent === "pending" ? "pending" : "granted";
  session = (consentState === "granted" && loadSession()) || newSession();

  const unsampled = lowerSampleRate(clampRate(config.sampleRate));

  setClockOffset(session.off || 0);
  saveSession();
  userAgent = parseUserAgent();

  return unsampled;
}

export const setUser: Observe["setUser"] = (user) => {
  userId = user?.id != null ? String(user.id).slice(0, 128) : undefined;
};

/** Consent refused: nothing is stored, and a session that is never sent stands in. */
export function refuseConsent(): void {
  consentState = "denied";

  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored, then.
  }

  session = newSession();
}

/**
 * Consent given: the stored session is taken up again, or this one stored.
 * Whether the session it leaves the page with is unsampled.
 */
export function grantConsent(): boolean {
  if (consentState === "granted") return false;
  consentState = "granted";

  const stored = loadSession();

  if (stored) {
    session = stored;
    setClockOffset(stored.off || 0);
  }

  saveSession();

  return !isSampled();
}

export function resetSession(): void {
  userId = undefined;
}
