import OpenAI from "openai";

export const CHAT_MODEL = process.env.CHAT_MODEL ?? "poolside/laguna-s-2.1:free";
export const EMBED_MODEL = process.env.EMBED_MODEL ?? "nvidia/nemotron-3.5-embed-1b:free";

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
      const retryable = status === 429 || status >= 500;
      if (!retryable || attempt >= tries) throw err;
      const wait = 1000 * 2 ** attempt;
      console.warn(`  ${status}, retrying in ${wait}ms (attempt ${attempt}/${tries - 1})`);
      await Bun.sleep(wait);
    }
  }
}

// Turns texts into vectors. Order of the output matches the input.
export async function embed(texts: string[]): Promise<number[][]> {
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
