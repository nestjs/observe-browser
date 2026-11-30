import { useParams } from "react-router";

export default function Files() {
  const { "*": path } = useParams();
  return <h1 id="files">File {path}</h1>;
}
