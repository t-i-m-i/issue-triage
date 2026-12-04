// Triage a brand-new issue that is not in the database yet.
// Usage: bun run triage "Title" "Body text"
import { sql } from "./db";
import { triage } from "./triage";

const [title, body = ""] = process.argv.slice(2);
if (!title) {
  console.error('Usage: bun run triage "Title" "Body"');
  process.exit(1);
}

const { verdict, neighbors, stats, attempts } = await triage({ title, body });

console.log("\nSimilar issues:");
for (const n of neighbors) console.log(`  ${n.similarity.toFixed(3)}  #${n.number} [${n.labels.join(",")}] ${n.title}`);
console.log("\nVerdict:", verdict);
console.log(`\n${stats.ms}ms, ${stats.promptTokens}+${stats.completionTokens} tokens, $${stats.cost.toFixed(6)}, ${attempts} attempt(s)`);
await sql.close();
