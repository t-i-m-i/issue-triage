# issue-triage

Semantic search and automatic triage for GitHub issues: RAG with embeddings and pgvector, structured LLM output,
and an eval harness that tracks accuracy, latency and cost. No chat anywhere.

Companion to [tiny-agent](../tiny-agent), which covers the bare agent loop. This one covers the pieces around it.

## What it does

```
GitHub issues ──ingest──▶ Postgres ──embed──▶ vectors (pgvector)
                                                  │
new issue ──embed──▶ nearest 5 issues ──▶ LLM ──▶ {label, confidence, duplicate_of, summary}
                                                  │
                                         validated with zod, retried on bad output
```

- **search**: finds issues by meaning ("my service slowly eats RAM" finds the memory-leak issue).
- **triage**: labels a new issue and flags a likely duplicate, using the similar issues as context.
- **eval**: runs triage over a labelled set and reports label accuracy, duplicate accuracy, latency and cost per model.

## Setup

```sh
bun install
cp .env.example .env          # add OPENROUTER_API_KEY
bun run db:up                 # Postgres + pgvector in Docker (needs Docker running), port 5433
```

### Fill a GitHub repo with the mocked issues (once)

```sh
gh repo create issue-triage-demo --public     # or create it on github.com
bun run seed <owner>/issue-triage-demo        # 30 issues, ~1.5 s apart
```

`data/issues.json` is a fictional job-queue library with 30 issues, including 6 planted duplicates
(`data/duplicates.json` is the ground truth for the eval).

### Run the pipeline

```sh
bun run ingest <owner>/issue-triage-demo      # GitHub -> Postgres. No model calls.
bun run embed                                 # one embedding call per 16 issues (2 calls for 30)
bun run search "my service slowly eats RAM"
bun run triage "Jobs processed twice after deploy" "Worker was killed during a deploy and..."
bun run eval --limit 10                       # start small: free models allow ~50 requests/day
bun run serve                                 # search page at http://localhost:3000
```

### When to run embedding

- `ingest` and `embed` are separate on purpose. Ingest is cheap and repeatable; embedding spends model quota.
- `embed` only touches issues without a vector, or embedded with a different `EMBED_MODEL`. Re-running is free.
- `ingest` clears an issue's vector only if its title or body changed (labels and state changes keep it).
- Embed after every ingest. In production that would be a webhook or a cron, not something you remember to run.
- Changing `EMBED_MODEL` means re-embedding everything: vectors from different models are not comparable.

## Design notes

- **No vector index.** The free embedding model returns 2048 dimensions and pgvector's HNSW/IVFFlat indexes on
  `vector` stop at 2000. An exact scan over thousands of rows takes milliseconds. To scale, use `halfvec`
  (HNSW up to 4000 dims) or a model with fewer dimensions (Matryoshka truncation).
- **One vector per issue**, title plus body, capped at 4000 chars. Issues are short, so chunking would add
  complexity for nothing. Long documents would need it.
- **Never trust model output.** JSON is extracted, validated with zod, retried with the error fed back, and
  `duplicate_of` must be a number we actually showed the model.
- **Eval is time-aware.** When scoring issue #17, only issues #1-16 are searchable, as when it was filed.

## When not to use an LLM here

Labels already present in the title (`[bug]`), exact-duplicate detection (hash of the body), and stack-trace
matching are cheaper and more reliable with rules. The LLM earns its cost on paraphrased duplicates and
ambiguous wording. A real deployment would run rules first and call the model only for what is left.

## Roadmap

- [x] Ingest, embed, search
- [x] Structured triage with validation and retries
- [x] Eval harness with cost and latency
- [ ] GitHub webhook: triage new issues on arrival and comment/label automatically
- [ ] Rules-first routing (skip the LLM when a rule is enough)
- [ ] Compare a paid model against the free one on the full eval set
