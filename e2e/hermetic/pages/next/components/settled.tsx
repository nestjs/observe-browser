"use client";

import { useEffect } from "react";

/** Tells the test the app has hydrated: its effects have run. */
export function Settled() {
  useEffect(() => {
    (window as any).__e2eSettled = true;
  }, []);
  return null;
}
