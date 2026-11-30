import { useRouter } from "next/router";

export default function Doc() {
  const { query, isReady } = useRouter();
  return isReady ? <h1 id="doc">Doc {([] as string[]).concat(query.path || []).join("/")}</h1> : <p id="loading">Loading</p>;
}
