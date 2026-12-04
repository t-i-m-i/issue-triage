import OpenAI from "openai";
import { EMBED_MODEL, EMBED_PROVIDER } from "./config";

export const CHAT_MODEL = process.env.CHAT_MODEL ?? "nvidia/nemotron-3.5-lightning:free";

// Same setup as tiny-agent: OpenAI SDK pointed at OpenRouter.
export const client = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

// Free tiers rate-limit (429) and providers hiccup (5xx). Retry those with
// exponential backoff; anything else (bad request, bad key) fails immediately.
export async function withRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status ?? 0;
      // A daily quota will not recover in seconds, so do not burn retries on it.
      const dailyQuota = err instanceof Error && err.message.includes("per-day");
      const retryable = (status === 429 && !dailyQuota) || status >= 500;
      if (!retryable || attempt >= tries) throw err;
      const wait = 1000 * 2 ** attempt;
      console.warn(`  ${status}, retrying in ${wait}ms (attempt ${attempt}/${tries - 1})`);
      await Bun.sleep(wait);
    }
  }
}

// bge models are trained so that a short search query matches longer passages
// better with this prefix in front. Documents (and issue-vs-issue comparisons)
// get no prefix.
const BGE_QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

// The local model is loaded once, on first use. The first ever run downloads
// ~35 MB of weights into a cache folder; after that it works offline.
let localPipeline: Promise<(t: string[], o: object) => Promise<{ tolist(): number[][] }>> | undefined;
function getLocal() {
  localPipeline ??= import("@huggingface/transformers").then(
    ({ pipeline }) => pipeline("feature-extraction", EMBED_MODEL, { dtype: "q8" }) as never,
  );
  return localPipeline;
}

// Turns texts into vectors. Order of the output matches the input.
// kind "query" = a short human search phrase; "document" = anything stored or compared like a document.
export async function embed(texts: string[], kind: "query" | "document" = "document"): Promise<number[][]> {
  if (EMBED_PROVIDER === "local") {
    const input = kind === "query" ? texts.map((t) => BGE_QUERY_PREFIX + t) : texts;
    const extractor = await getLocal();
    // mean pooling = average the token vectors; normalize = scale to length 1 (cosine-ready)
    return (await extractor(input, { pooling: "mean", normalize: true })).tolist();
  }
  const res = await withRetry(() =>
    client.embeddings.create({ model: EMBED_MODEL, input: texts, encoding_format: "float" }),
  );
  return res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

// What one chat call cost us. This is the raw material for the cost/latency story.
export type CallStats = { ms: number; promptTokens: number; completionTokens: number; cost: number };

export async function chat(model: string, messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]) {
  const start = performance.now();
  const res = await withRetry(() => client.chat.completions.create({ model, messages, temperature: 0 }));
  const usage = res.usage as (OpenAI.CompletionUsage & { cost?: number }) | undefined;
  const stats: CallStats = {
    ms: Math.round(performance.now() - start),
    promptTokens: usage?.prompt_tokens ?? 0,
    completionTokens: usage?.completion_tokens ?? 0,
    cost: usage?.cost ?? 0, // OpenRouter reports the price in USD
  };
  return { text: res.choices[0]?.message.content ?? "", stats };
}
