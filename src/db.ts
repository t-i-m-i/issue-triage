import { SQL } from "bun";

// Postgres with the pgvector extension (see docker-compose.yml).
export const sql = new SQL(process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/triage");

// The embedding model decides the vector size. nemotron-3.5-embed-1b gives 2048.
// pgvector cannot build an HNSW/IVFFlat index on `vector` above 2000 dims, so we
// do an exact scan instead. That is perfectly fast for thousands of rows.
export const EMBED_DIMS = 2048;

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
}

// pgvector accepts vectors as the text '[0.1,0.2,...]'.
export const toVector = (v: number[]) => `[${v.join(",")}]`;
