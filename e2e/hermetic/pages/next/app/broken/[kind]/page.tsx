/**
 * A page that fails on the server, at request time: the browser gets an
 * error without its message, and a `digest` that names it in the server's log.
 */
export default async function Broken({ params }: { params: Promise<{ kind: string }> }): Promise<never> {
  const { kind } = await params;
  throw new Error(`inventory service down (${kind})`);
}
