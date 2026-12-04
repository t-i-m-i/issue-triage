// Embeds every issue that has no vector yet. Safe to re-run: it only does missing work.
// Usage: bun run embed
import { sql, toVector } from "./db";
import { EMBED_MODEL } from "./config";
import { migrate } from "./db";
import { embed } from "./llm";

const BATCH = 16;

// What we embed: title + body. Issues are short, so one vector per issue is enough
// (no chunking). The cap keeps a pasted 50-page log from blowing the model's limit.
export const issueText = (i: { title: string; body: string }) => `${i.title}\n\n${i.body}`.slice(0, 4000);

// Rows embedded with a different model are stale too: vectors from two models
// live in different spaces and must never be compared.
// Also resizes the vector column if the model changed (see migrate).
await migrate();

const todo = await sql`
  SELECT number, title, body FROM issues
  WHERE embedding IS NULL OR embedded_model IS DISTINCT FROM ${EMBED_MODEL}
  ORDER BY number`;

console.log(`${todo.length} issues to embed with ${EMBED_MODEL}`);

for (let i = 0; i < todo.length; i += BATCH) {
  const rows = todo.slice(i, i + BATCH);
  const vectors = await embed(rows.map(issueText));
  for (const [j, row] of rows.entries()) {
    await sql`UPDATE issues SET embedding = ${toVector(vectors[j]!)}::vector, embedded_model = ${EMBED_MODEL}
              WHERE number = ${row.number}`;
  }
  console.log(`  embedded ${Math.min(i + BATCH, todo.length)}/${todo.length}`);
}

await sql.close();
