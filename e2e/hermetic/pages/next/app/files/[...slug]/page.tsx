export default async function Files({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  return <h1 id="files">File {slug.join("/")}</h1>;
}
