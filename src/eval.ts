// Runs the triage pipeline over the mocked issues and scores it against ground truth.
// "Ground truth" = the correct answers we wrote down ourselves in data/. The eval asks
// "if triage had to handle each of these issues, how often would it agree with us?"
// Usage: bun run eval [--models a,b] [--limit N]
// Free models have a daily request cap and each case costs one chat request, so
// start with --limit 10.
import { parseArgs } from "node:util";
import { sql } from "./db";
import { CHAT_MODEL } from "./llm";
import { triage } from "./triage";

// Command-line options. --models takes a comma-separated list, so one run can
// compare several models on the same cases. --limit runs only the first N cases.
const { values } = parseArgs({ options: { models: { type: "string" }, limit: { type: "string" } } });
const models = (values.models ?? CHAT_MODEL).split(",");
const limit = Number(values.limit ?? Infinity);

// Load the answer key.
//   data/issues.json      every mocked issue with the label WE consider correct
//   data/duplicates.json  which issues are duplicates, and of which original
// Both are keyed by title, because the issue NUMBERS are assigned by GitHub when
// the issues are created, so we only learn them from the database.
type Mock = { title: string; label: string };
const mocks: Mock[] = await Bun.file("data/issues.json").json();
const dupTruth: Record<string, string> = await Bun.file("data/duplicates.json").json();
delete dupTruth._comment;

// Resolve titles to the issue numbers GitHub actually assigned, using the copy in
// our database (which also tells us the issue has been embedded: run `embed` first).
type Row = { number: number; title: string; body: string };
const rows: Row[] = await sql`SELECT number, title, body FROM issues WHERE embedding IS NOT NULL`;
const byTitle = new Map(rows.map((r) => [r.title, r]));

// One "case" per issue:
//   row         the stored issue (number, title, body) that we feed to triage
//   label       the correct label, from our answer key
//   duplicateOf the correct answer for duplicate_of: the ORIGINAL issue's number
//               for the 6 planted duplicates, or null for the other 24
//               (null is also a correct answer: "this is not a duplicate")
const cases = mocks.flatMap((m) => {
  const row = byTitle.get(m.title);
  if (!row) return [];
  const original = dupTruth[m.title] ? byTitle.get(dupTruth[m.title]!)?.number ?? null : null;
  return [{ row, label: m.label, duplicateOf: original }];
}).slice(0, limit);

console.log(`${cases.length} cases, models: ${models.join(", ")}\n`);

// Each model gets its own full pass over all cases, with its own scoreboard.
for (const model of models) {
  // The scoreboard.
  //   labelOk / dupOk  cases where the model's answer matched the answer key
  //   failed           cases where triage() threw (bad output 3 times, API error, quota)
  //   ms / cost / tokens  running totals, to compute averages and totals at the end
  let labelOk = 0, dupOk = 0, failed = 0, ms = 0, cost = 0, tokens = 0;
  for (const c of cases) {
    try {
      // Run the normal triage pipeline on this stored issue, as if it had just arrived.
      //   exclude: the issue must not find ITSELF as its most similar neighbour
      //   before:  only issues with a lower number are searchable, i.e. what existed
      //            when this one was filed. Otherwise an original (say #1) could be
      //            shown its own later duplicate (#17), which would not happen in real life.
      const r = await triage(c.row, { model, exclude: c.row.number, before: c.row.number });

      // Compare the model's label with the answer key. Only MISTAKES are printed,
      // so a perfect run prints no per-case lines at all, just the summary.
      // Example: "#27 label: expected bug, got docs" = for issue #27 our key says
      // bug, the model said docs.
      if (r.verdict.label === c.label) labelOk++;
      else console.log(`  #${c.row.number} label: expected ${c.label}, got ${r.verdict.label}  (${c.row.title})`);

      // Same for duplicate_of. It is correct when it equals the key exactly, and
      // null === null counts: correctly saying "not a duplicate" is a right answer too.
      if (r.verdict.duplicate_of === c.duplicateOf) dupOk++;
      else console.log(`  #${c.row.number} duplicate: expected ${c.duplicateOf}, got ${r.verdict.duplicate_of}`);

      // Add this case's time (chat calls only, retries included), tokens and cost
      // to the totals. These numbers come from the model API's response.
      ms += r.stats.ms; cost += r.stats.cost; tokens += r.stats.promptTokens + r.stats.completionTokens;
    } catch (err) {
      // triage() gave up or the API refused. Count it and carry on with the next case.
      failed++;
      console.log(`  #${c.row.number} FAILED: ${err instanceof Error ? err.message : err}`);
    }
  }

  // Print the summary. n = cases that actually ran, so a failed call (nothing to
  // score) does not count as a wrong answer. The `|| 1` avoids dividing by zero.
  const n = cases.length - failed || 1; // score only what actually ran
  console.log(`\n${model}`);
  console.log(`  label accuracy:     ${labelOk}/${n}`);
  console.log(`  duplicate accuracy: ${dupOk}/${n}`);
  console.log(`  failed calls:       ${failed} (not scored)`);
  console.log(`  avg latency:        ${Math.round(ms / n)}ms`);
  console.log(`  total tokens/cost:  ${tokens} / $${cost.toFixed(5)}\n`);
}
await sql.close();
