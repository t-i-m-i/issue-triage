import { SQL } from "bun";

// Postgres with the pgvector extension (see docker-compose.yml).
export const sql = new SQL(process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/triage");

import { EMBED_DIMS } from "./config";

// The embedding model decides the vector size, so the column adapts to it.
export async function migrate() {
  await sql`CREATE EXTENSION IF NOT EXISTS vector`;
  await sql`
    CREATE TABLE IF NOT EXISTS issues (
      number         integer PRIMARY KEY,
      title          text NOT NULL,
      body           text NOT NULL,
      state          text NOT NULL,
      labels         jsonb NOT NULL DEFAULT '[]',
      url            text NOT NULL,
      embedding      vector(${sql.unsafe(String(EMBED_DIMS))}),
      embedded_model text
    )`;

  // Switching to a model with a different vector size: old vectors are useless,
  // so drop them (`bun run embed` refills) and resize the column.
  const [col] = await sql`
    SELECT atttypmod AS dims FROM pg_attribute
    WHERE attrelid = 'issues'::regclass AND attname = 'embedding'`;
  if (col && col.dims !== EMBED_DIMS) {
    console.log(`Resizing embedding column ${col.dims} -> ${EMBED_DIMS}; run \`bun run embed\` to refill.`);
    await sql`DROP INDEX IF EXISTS issues_embedding_idx`;
    await sql`UPDATE issues SET embedding = NULL, embedded_model = NULL`;
    await sql`ALTER TABLE issues ALTER COLUMN embedding TYPE ${sql.unsafe(`vector(${EMBED_DIMS})`)}`;
  }

  // pgvector's HNSW index handles up to 2000 dims. Above that we fall back to an exact scan.
  if (EMBED_DIMS <= 2000) {
    await sql`CREATE INDEX IF NOT EXISTS issues_embedding_idx ON issues USING hnsw (embedding vector_cosine_ops)`;
  }
}

// pgvector accepts vectors as the text '[0.1,0.2,...]'.
export const toVector = (v: number[]) => `[${v.join(",")}]`;
