import { sql, toVector } from "./db";
import { EMBED_MODEL } from "./config";
import { embed } from "./llm";

export type Hit = {
  number: number;
  title: string;
  state: string;
  labels: string[];
  url: string;
  snippet: string;
  similarity: number;
};

// Nearest issues to a piece of text. `<=>` is pgvector's cosine distance, so
// 1 - distance is the cosine similarity (1 = same direction, 0 = unrelated).
//   exclude: skip one issue (when the query IS that issue)
//   asQuery: text is a short human search phrase (gets the bge query prefix)
//   before:  only issues with a lower number, i.e. "what existed when this one arrived"
export async function searchSimilar(
  text: string,
  opts: { k?: number; exclude?: number; before?: number; asQuery?: boolean } = {},
): Promise<Hit[]> {
  const [vector] = await embed([text], opts.asQuery ? "query" : "document");
  const v = toVector(vector!);
  const rows = await sql`
    SELECT number, title, state, labels, url, left(body, 240) AS snippet,
           1 - (embedding <=> ${v}::vector) AS similarity
    FROM issues
    WHERE embedding IS NOT NULL
      AND embedded_model = ${EMBED_MODEL}
      AND number <> ${opts.exclude ?? -1}
      AND number < ${opts.before ?? 2147483647}
    ORDER BY embedding <=> ${v}::vector
    LIMIT ${opts.k ?? 5}`;
  return rows.map((r: any) => ({ ...r, similarity: Number(r.similarity) }));
}
