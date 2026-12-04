// Pulls issues from GitHub into Postgres. Does NOT call the model: embedding is a separate step.
// Usage: bun run ingest owner/repo   (or set GITHUB_REPO)
import { migrate, sql } from "./db";

const repo = process.argv[2] ?? process.env.GITHUB_REPO;
if (!repo?.includes("/")) {
  console.error("Usage: bun run ingest owner/repo");
  process.exit(1);
}

type GhIssue = {
  number: number;
  title: string;
  body: string | null;
  state: string;
  html_url: string;
  labels: ({ name: string } | string)[];
  pull_request?: unknown;
};

const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

await migrate();

let count = 0;
for (let page = 1; ; page++) {
  const res = await fetch(`https://api.github.com/repos/${repo}/issues?state=all&per_page=100&page=${page}`, { headers });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${await res.text()}`);
  const batch = (await res.json()) as GhIssue[];
  if (batch.length === 0) break;

  for (const i of batch) {
    if (i.pull_request) continue; // the issues endpoint also returns PRs
    const labels = i.labels.map((l) => (typeof l === "string" ? l : l.name));
    // Upsert. If title/body changed, drop the stale embedding so `bun run embed` redoes it;
    // if only labels/state changed, keep it (embeddings cost time and quota).
    await sql`
      INSERT INTO issues (number, title, body, state, labels, url)
      VALUES (${i.number}, ${i.title}, ${i.body ?? ""}, ${i.state}, ${JSON.stringify(labels)}::text::jsonb, ${i.html_url})
      ON CONFLICT (number) DO UPDATE SET
        state = EXCLUDED.state,
        labels = EXCLUDED.labels,
        url = EXCLUDED.url,
        embedding = CASE WHEN issues.title = EXCLUDED.title AND issues.body = EXCLUDED.body
                         THEN issues.embedding ELSE NULL END,
        title = EXCLUDED.title,
        body = EXCLUDED.body`;
    count++;
  }
}

console.log(`Ingested ${count} issues from ${repo}.`);
await sql.close();
