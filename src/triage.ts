import { z } from "zod";
import { CHAT_MODEL, chat, type CallStats } from "./llm";
import { searchSimilar, type Hit } from "./search";

// The only labels the model may choose from.
export const LABELS = ["bug", "feature", "question", "docs"] as const;

// The contract for the model's answer. The model returns ONE verdict about the
// NEW issue (not one per similar issue). We never trust model output: it is parsed
// and validated against this shape, and a bad answer is retried instead of
// flowing into the app.
const Verdict = z.object({
  // Which kind of issue this is: one of LABELS.
  label: z.enum(LABELS),
  // How sure the model says it is, from 0 to 1. This is the model's own guess,
  // not a measured probability: treat it as a rough hint.
  confidence: z.number().min(0).max(1),
  // The number of an EXISTING issue that describes the same problem or request
  // (so the new issue is a duplicate of it), or null when there is none.
  duplicate_of: z.number().int().nullable(),
  // One sentence saying what the issue is about, handy for skimming a long list.
  summary: z.string(),
});
export type Verdict = z.infer<typeof Verdict>;

// The instructions every request starts with. It defines the job, the exact
// JSON shape we want back, what each label means, and when a duplicate counts.
// A strict definition of "duplicate" matters: without it, models call anything
// that is merely on the same topic a duplicate.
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

// Models love to wrap JSON in prose or code fences ("Sure! Here is the JSON: ...").
// Take everything from the first "{" to the last "}" and parse just that.
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("no JSON object in reply");
  return JSON.parse(text.slice(start, end + 1));
}

// What triage() hands back:
//   verdict   the validated answer about the new issue
//   neighbors the similar issues we showed the model (useful to display)
//   stats     time, tokens and cost, summed over all attempts
//   attempts  how many model calls it took to get a valid answer (1 = first try)
export type TriageResult = { verdict: Verdict; neighbors: Hit[]; stats: CallStats; attempts: number };

// The whole pipeline for one issue: retrieve similar issues (the "R" in RAG),
// put them in the prompt (the "A"), ask the model to decide (the "G"), validate.
//
// `issue` is the new issue we want a verdict for. `opts`:
//   model    which chat model to ask (defaults to CHAT_MODEL)
//   exclude  hide one stored issue from the similar-issues search
//   before   only search issues with a lower number (used by eval, see eval.ts)
// A brand-new issue that is not in the database yet needs neither exclude nor before.
export async function triage(
  issue: { title: string; body: string },
  opts: { model?: string; exclude?: number; before?: number } = {},
): Promise<TriageResult> {
  const model = opts.model ?? CHAT_MODEL;

  // Step 1, retrieval: embed the issue (title + body) and fetch the 5 most similar
  // stored issues. Same search as `bun run search`, but the "query" is a whole issue,
  // so it is embedded like a stored document (no query prefix). The slice(0, 4000)
  // matches how stored issues were embedded.
  const neighbors = await searchSimilar(`${issue.title}\n\n${issue.body}`.slice(0, 4000), {
    k: 5,
    exclude: opts.exclude,
    before: opts.before,
  });

  // Step 2, augmentation: turn the neighbours into plain text for the prompt, one
  // block per issue, e.g.
  //   #1 [bug] (similarity 0.76) Jobs run twice when a worker restarts mid-job
  //   If I kill a worker with SIGTERM while a job is running ...
  // Their labels are included on purpose: they show the model how this project
  // labels things. The model needs the issue NUMBER here so it can name a duplicate.
  const context = neighbors
    .map((n) => `#${n.number} [${n.labels.join(",")}] (similarity ${n.similarity.toFixed(2)}) ${n.title}\n${n.snippet}`)
    .join("\n\n");
  const user = `NEW ISSUE\nTitle: ${issue.title}\n${issue.body}\n\nSIMILAR EXISTING ISSUES\n${context || "(none)"}`;

  // Step 3, generation + validation. Running totals across attempts, so a retry's
  // cost and time are not hidden from the stats.
  const total: CallStats = { ms: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
  let lastError = "";
  // Up to 3 tries: models occasionally answer with broken JSON or a made-up label.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const messages = [
      { role: "system" as const, content: SYSTEM },
      { role: "user" as const, content: user },
      // On a retry, tell the model what was wrong with its previous answer.
      ...(lastError ? [{ role: "user" as const, content: `Your previous reply was invalid (${lastError}). Reply with the JSON object only.` }] : []),
    ];
    // The actual model call (retries on 429/5xx are handled inside chat()).
    const { text, stats } = await chat(model, messages);
    total.ms += stats.ms;
    total.promptTokens += stats.promptTokens;
    total.completionTokens += stats.completionTokens;
    total.cost += stats.cost;
    try {
      // Pull the JSON out of the text, then check it against the Verdict shape.
      // Either step throws on a bad answer, which sends us to the catch below.
      const verdict = Verdict.parse(extractJson(text));
      // Guard against hallucinated references: a duplicate must be one we actually showed the model.
      if (verdict.duplicate_of !== null && !neighbors.some((n) => n.number === verdict.duplicate_of)) {
        verdict.duplicate_of = null;
      }
      return { verdict, neighbors, stats: total, attempts: attempt };
    } catch (err) {
      // Remember what was wrong so the next attempt can tell the model.
      lastError = err instanceof Error ? err.message.slice(0, 200) : String(err);
    }
  }
  // Three bad answers in a row: give up loudly. The caller decides what to do
  // (eval counts it as a failed call).
  throw new Error(`Model ${model} never produced valid output: ${lastError}`);
}
