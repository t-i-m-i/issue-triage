import { z } from "zod";
import { CHAT_MODEL, chat, type CallStats } from "./llm";
import { searchSimilar, type Hit } from "./search";

export const LABELS = ["bug", "feature", "question", "docs"] as const;

// The contract for the model's answer. We never trust model output: it is parsed
// and validated, and a bad answer is retried instead of flowing into the app.
const Verdict = z.object({
  label: z.enum(LABELS),
  confidence: z.number().min(0).max(1),
  duplicate_of: z.number().int().nullable(),
  summary: z.string(),
});
export type Verdict = z.infer<typeof Verdict>;

const SYSTEM = `You triage GitHub issues for an open-source Node.js job queue library.
Reply with ONLY a JSON object, no prose and no markdown fences:
{"label": "bug" | "feature" | "question" | "docs",
 "confidence": number between 0 and 1,
 "duplicate_of": issue number or null,
 "summary": "one sentence"}

Labels: bug = something behaves wrongly or crashes; feature = a request for new behaviour;
question = the author asks how something works; docs = the documentation is wrong or missing.
duplicate_of: set it ONLY if the new issue describes the same underlying problem or request as one
of the similar issues listed, even if worded differently. A merely related topic is not a duplicate.
Use null when unsure.`;

// Models love to wrap JSON in prose or code fences. Take the outermost {...}.
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("no JSON object in reply");
  return JSON.parse(text.slice(start, end + 1));
}

export type TriageResult = { verdict: Verdict; neighbors: Hit[]; stats: CallStats; attempts: number };

// The whole pipeline for one issue: retrieve similar issues (the "R" in RAG),
// put them in the prompt (the "A"), ask the model to decide (the "G"), validate.
export async function triage(
  issue: { title: string; body: string },
  opts: { model?: string; exclude?: number; before?: number } = {},
): Promise<TriageResult> {
  const model = opts.model ?? CHAT_MODEL;
  const neighbors = await searchSimilar(`${issue.title}\n\n${issue.body}`.slice(0, 4000), {
    k: 5,
    exclude: opts.exclude,
    before: opts.before,
  });

  const context = neighbors
    .map((n) => `#${n.number} [${n.labels.join(",")}] (similarity ${n.similarity.toFixed(2)}) ${n.title}\n${n.snippet}`)
    .join("\n\n");
  const user = `NEW ISSUE\nTitle: ${issue.title}\n${issue.body}\n\nSIMILAR EXISTING ISSUES\n${context || "(none)"}`;

  const total: CallStats = { ms: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const messages = [
      { role: "system" as const, content: SYSTEM },
      { role: "user" as const, content: user },
      // On a retry, tell the model what was wrong with its previous answer.
      ...(lastError ? [{ role: "user" as const, content: `Your previous reply was invalid (${lastError}). Reply with the JSON object only.` }] : []),
    ];
    const { text, stats } = await chat(model, messages);
    total.ms += stats.ms;
    total.promptTokens += stats.promptTokens;
    total.completionTokens += stats.completionTokens;
    total.cost += stats.cost;
    try {
      const verdict = Verdict.parse(extractJson(text));
      // Guard against hallucinated references: a duplicate must be one we actually showed the model.
      if (verdict.duplicate_of !== null && !neighbors.some((n) => n.number === verdict.duplicate_of)) {
        verdict.duplicate_of = null;
      }
      return { verdict, neighbors, stats: total, attempts: attempt };
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 200) : String(err);
    }
  }
  throw new Error(`Model ${model} never produced valid output: ${lastError}`);
}
