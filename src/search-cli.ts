// Usage: bun run search "worker keeps eating memory"
import { sql } from "./db";
import { searchSimilar } from "./search";

const query = process.argv.slice(2).join(" ");
if (!query) {
  console.error('Usage: bun run search "your query"');
  process.exit(1);
}

for (const h of await searchSimilar(query, { k: 5, asQuery: true })) {
  console.log(`${h.similarity.toFixed(3)}  #${h.number} [${h.labels.join(",")}] ${h.title}`);
}
await sql.close();
