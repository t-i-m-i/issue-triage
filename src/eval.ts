// Runs the triage pipeline over the mocked issues and scores it against ground truth.
// Usage: bun run eval [--models a,b] [--limit N]
// Free models allow only ~50 requests/day, so start with --limit 10.
import { parseArgs } from "node:util";
import { sql } from "./db";
import { CHAT_MODEL } from "./llm";
import { triage } from "./triage";

const { values } = parseArgs({ options: { models: { type: "string" }, limit: { type: "string" } } });
const models = (values.models ?? CHAT_MODEL).split(",");
const limit = Number(values.limit ?? Infinity);

type Mock = { title: string; label: string };
const mocks: Mock[] = await Bun.file("data/issues.json").json();
const dupTruth: Record<string, string> = await Bun.file("data/duplicates.json").json();
delete dupTruth._comment;

// Resolve titles to the issue numbers GitHub actually assigned.
type Row = { number: number; title: string; body: string };
const rows: Row[] = await sql`SELECT number, title, body FROM issues WHERE embedding IS NOT NULL`;
const byTitle = new Map(rows.map((r) => [r.title, r]));
const cases = mocks.flatMap((m) => {
  const row = byTitle.get(m.title);
  if (!row) return [];
  const original = dupTruth[m.title] ? byTitle.get(dupTruth[m.title]!)?.number ?? null : null;
  return [{ row, label: m.label, duplicateOf: original }];
}).slice(0, limit);

console.log(`${cases.length} cases, models: ${models.join(", ")}\n`);

for (const model of models) {
  let labelOk = 0, dupOk = 0, failed = 0, ms = 0, cost = 0, tokens = 0;
  for (const c of cases) {
    try {
      // `before` = only issues that already existed when this one was filed.
      const r = await triage(c.row, { model, exclude: c.row.number, before: c.row.number });
      if (r.verdict.label === c.label) labelOk++;
      else console.log(`  #${c.row.number} label: expected ${c.label}, got ${r.verdict.label}  (${c.row.title})`);
      if (r.verdict.duplicate_of === c.duplicateOf) dupOk++;
      else console.log(`  #${c.row.number} duplicate: expected ${c.duplicateOf}, got ${r.verdict.duplicate_of}`);
      ms += r.stats.ms; cost += r.stats.cost; tokens += r.stats.promptTokens + r.stats.completionTokens;
    } catch (err) {
      failed++;
      console.log(`  #${c.row.number} FAILED: ${err instanceof Error ? err.message : err}`);
    }
  }
  const n = cases.length - failed || 1; // score only what actually ran
  console.log(`\n${model}`);
  console.log(`  label accuracy:     ${labelOk}/${n}`);
  console.log(`  duplicate accuracy: ${dupOk}/${n}`);
  console.log(`  failed calls:       ${failed} (not scored)`);
  console.log(`  avg latency:        ${Math.round(ms / n)}ms`);
  console.log(`  total tokens/cost:  ${tokens} / $${cost.toFixed(5)}\n`);
}
await sql.close();
