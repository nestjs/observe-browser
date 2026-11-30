import { useRouter } from "next/router";

/** No data function: Next prerenders it without its param, and fills the query in once it has hydrated. */
export default function Item() {
  const { query, isReady } = useRouter();
  return isReady ? <h1 id="item">Item {query.itemId}</h1> : <p id="loading">Loading</p>;
}
