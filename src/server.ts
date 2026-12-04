// A search page (not a chat) plus a JSON triage endpoint. Usage: bun run serve
import page from "./index.html";
import { searchSimilar } from "./search";
import { triage } from "./triage";

Bun.serve({
  port: 3000,
  routes: {
    "/": page,
    "/api/search": async (req) => {
      const q = new URL(req.url).searchParams.get("q")?.trim();
      if (!q) return Response.json({ error: "missing q" }, { status: 400 });
      return Response.json(await searchSimilar(q, { k: 8, asQuery: true }));
    },
    "/api/triage": {
      POST: async (req) => {
        const { title, body } = (await req.json()) as { title?: string; body?: string };
        if (!title) return Response.json({ error: "missing title" }, { status: 400 });
        try {
          const { verdict, neighbors, stats } = await triage({ title, body: body ?? "" });
          return Response.json({ verdict, neighbors, stats });
        } catch (err) {
          return Response.json({ error: String(err) }, { status: 502 });
        }
      },
    },
  },
  development: { hmr: true, console: true },
});
console.log("http://localhost:3000");
