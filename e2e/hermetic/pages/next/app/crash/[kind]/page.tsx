"use client";

/** A page that throws as it renders in the browser: `app/error.tsx` receives the error. */
export default function Crash() {
  if (typeof window !== "undefined") throw new TypeError("price unavailable");
  return <h1 id="crash">never</h1>;
}
