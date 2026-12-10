# 001: Switch embeddings from a hosted model to a local one

Date: 2026-12-04
Status: done

## Context

Embeddings were first generated with `nvidia/nemotron-3.5-embed-1b:free` through OpenRouter. It costs $0, but free
models share a daily request cap (50 requests per day, 1000 with $10 of credit). Every search embeds the query, so a
single eval run (2 requests per case: one embedding, one chat) used up the cap, and after that even `bun run search`
failed with `429 free-models-per-day`.

Search needs a model call, but not a big one, so it should not depend on a quota. This is a demo that anyone should be
able to clone and run.

## Decision

Embed locally with `Xenova/bge-small-en-v1.5` through `@huggingface/transformers` (transformers.js), running inside
the Bun process. The hosted model stays available behind `EMBED_PROVIDER=openrouter`.

## How a local embedding model works

An embedding model reads text and outputs a fixed-length list of numbers, a vector, where texts with similar meaning
end up close together. Inside, it does four things:

1. **Tokenizer:** splits the text into word pieces.
2. **Small transformer:** turns each piece into a vector that depends on its context.
3. **Mean pooling:** averages those into one vector for the whole text.
4. **Normalisation:** scales it to length 1, so cosine similarity is just a dot product.

Nothing is generated. It is one forward pass, a few milliseconds on a laptop CPU, with no GPU needed.

Embedding models are much smaller than chat models:

| | bge-small-en-v1.5 (local) | nemotron-3.5-embed-1b (hosted) |
|---|---|---|
| Parameters | about 33M | about 1B |
| Size on disk | about 35 MB (8-bit) | not downloaded |
| Vector size | 384 | 2048 |
| Quota / API key | none | counts against the daily cap |

The weights download once on first run and are cached on disk, after which it works offline. It runs through ONNX
Runtime, which ships a native binary. That worked under Bun without trusting the blocked postinstall scripts, so we
did not need to move to Node. The model reads at most 512 tokens, and the mocked issues are well under that. Longer
text is truncated, which fits the one-vector-per-issue design.

## Consequences

- **Schema:** the vector column went from `vector(2048)` to `vector(384)`. `bun run embed` detects the change, clears
  the old vectors, resizes the column and refills it. For 30 issues that takes seconds and needs no network.
- **Index:** pgvector's HNSW index supports up to 2000 dimensions, so the 384-dim column now has one. With the hosted
  2048-dim model it falls back to an exact scan, which is fine for thousands of rows.
- **Query prefix:** bge is trained so that short search queries match longer passages better with the instruction
  "Represent this sentence for searching relevant passages: " in front. Search queries get it, while stored issues and
  issue-versus-issue comparisons (used by triage) do not.
- **Provider switch:** `EMBED_PROVIDER=local|openrouter` (default `local`). The model name is stored per row
  (`embedded_model`), so vectors from different models are never compared and mismatched rows are re-embedded.
- **Quota:** search and embedding no longer use any. Triage still calls a chat model, but now needs 1 request per case
  instead of 2.
- **Quality:** a small model is somewhat worse at subtle matches than a 1B one. On the 30 mocked issues it ranked the
  right issue first for the three queries we tried:

  | Query | Top hit |
  |---|---|
  | my service slowly eats RAM | #21 RAM usage keeps increasing with scheduled recurring jobs (0.649) |
  | stop accepting new jobs temporarily | #28 Pause and resume a queue (0.660) |
  | installing the package fails | #29 Installation section has the wrong package name (0.660) |

## Verification (2026-12-10)

After the daily chat quota reset, triage and eval were run with the local embeddings
(`nvidia/nemotron-3.5-lightning:free` as the chat model, all 30 issues):

| | Hosted embeddings (earlier run, stopped by the quota after 23 cases) | Local embeddings |
|---|---|---|
| Label accuracy | 23/23 | 29/30 |
| Duplicate accuracy | 22/23 | 30/30 |
| Failed calls | 7 (quota) | 0 |
| Average latency | 9437 ms | 9696 ms |

The runs are not directly comparable: the earlier one covered 23 of the 30 cases, so the numbers show that the small
local model is good enough for this data set, not that it is better. The single label miss (#27, expected `bug`, got
`docs`) is an ambiguous issue. In the triage example, the local embeddings also ranked the original issue (#1) above its
duplicate (#17), so the model pointed at the original.
