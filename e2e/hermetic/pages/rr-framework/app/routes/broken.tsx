/** A route whose data fails to load: its error lands in the root ErrorBoundary. */
export async function clientLoader(): Promise<never> {
  throw new TypeError("inventory service down");
}

export default function Broken() {
  return <h1 id="broken">never</h1>;
}
