// Serves dist/site at the root, as GitHub Pages does, then the pages of examples/host next to it and
// a fake OpenAI-compatible endpoint at /mock/v1 for tests. PORT=4173 by default.
import { mockLlm } from "./mock-llm";

const port = Number(process.env.PORT ?? 4173);

Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/mock/v1/")) return mockLlm(req, url.pathname);
    let path = `dist/site${decodeURIComponent(url.pathname)}`;
    if (path.endsWith("/")) path += "index.html";
    const file = Bun.file(path);
    if (await file.exists())
      return new Response(file, {
        headers: { "access-control-allow-origin": "*", "cache-control": "no-store" },
      });
    const host = Bun.file(`examples/host${url.pathname}`);
    if (await host.exists()) return new Response(host);
    return new Response("Not found", { status: 404 });
  },
});
console.log(`http://localhost:${port}/`);
