// Embeddings come from one of two places. "local" runs a small model inside this
// process (no API key, no quota). "openrouter" calls a hosted model.
// Vectors from different models live in different spaces, so the choice is
// recorded per row (`embedded_model`) and mismatched rows are re-embedded.
export const EMBED_PROVIDER = (process.env.EMBED_PROVIDER ?? "local") as "local" | "openrouter";

const DEFAULTS = {
  local: { model: "Xenova/bge-small-en-v1.5", dims: 384 },
  openrouter: { model: "nvidia/nemotron-3.5-embed-1b:free", dims: 2048 },
};

export const EMBED_MODEL = process.env.EMBED_MODEL ?? DEFAULTS[EMBED_PROVIDER].model;
// If you override EMBED_MODEL, set EMBED_DIMS to that model's vector size too.
export const EMBED_DIMS = Number(process.env.EMBED_DIMS ?? DEFAULTS[EMBED_PROVIDER].dims);
