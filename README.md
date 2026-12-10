# issue-triage

Semantic search and automatic triage for GitHub issues: RAG with embeddings and pgvector, structured LLM output,
and an eval harness that tracks accuracy, latency and cost. No chat anywhere.

Companion to [tiny-agent](https://github.com/t-i-m-i/tiny-agent), which covers the bare agent loop. This one covers the pieces around it.

## What it does

```
GitHub issues ──ingest──▶ Postgres ──embed (local model)──▶ vectors (pgvector)
                                                  │
new issue ──embed──▶ nearest 5 issues ──▶ LLM ──▶ {label, confidence, duplicate_of, summary}
                                                  │
                                         validated with zod, retried on bad output
```

### **search** 
Finds issues by meaning ("my service slowly eats RAM" finds the memory-leak issue).
It uses embeddings to compare the query with the stored issues. The issues are embedded in the `embed` step after ingest, and the query is turned into a vector by a small model running locally in-process. No network is needed in this example, unless you switch to a remote model in the settings.

Example result:
```sh
bun run search "my service slowly eats RAM"
0.649  #21 [bug] RAM usage keeps increasing with scheduled recurring jobs
0.548  #5 [bug] Memory leak when scheduling repeatable jobs
0.546  #17 [bug] Same job processed twice after a crash
0.521  #22 [feature] Add a timeout so stuck jobs get killed
0.507  #16 [feature] Allow job timeouts
```
other example queries to test: "stop accepting new jobs temporarily", "installing the package fails".

### **triage** 
Labels a new issue and flags a likely duplicate, using the similar issues as context.
It finds the 5 most similar stored issues (the same vector search as above), shows them to a chat model, and asks for a
JSON verdict. The verdict is validated, and the call is retried if the model answers badly.

Example result:
```sh
bun run triage "Scheduler task processed again after deploy" "During our deploy the worker was killed halfway through a task. When the new version started, that same task ran again and the customer got a second invoice."

Similar issues:
  0.756  #1 [bug] Jobs run twice when a worker restarts mid-job
  0.686  #17 [bug] Same job processed twice after a crash
  0.662  #21 [bug] RAM usage keeps increasing with scheduled recurring jobs
  0.651  #10 [bug] `queue.close()` hangs when a job is still running
  0.632  #22 [feature] Add a timeout so stuck jobs get killed

Verdict: {
  label: "bug",
  confidence: 0.95,
  duplicate_of: 1,
  summary: "A task partially processed before a deploy runs again after the new worker starts, causing a duplicate invoice.",
}

8245ms, 571+572 tokens, $0.000000, 1 attempt(s)
```

### **eval** 
Runs triage over a labelled set and reports label accuracy, duplicate accuracy, latency and cost per model.
Each case only sees the issues that existed when it was filed, and the ground truth is in `data/`.

Example result (all 30 mocked issues, free model, local embeddings):
```sh
bun run eval
30 cases, models: nvidia/nemotron-3.5-lightning:free

  #27 label: expected bug, got docs  (Date objects in the payload turn into strings)

nvidia/nemotron-3.5-lightning:free
  label accuracy:     29/30
  duplicate accuracy: 30/30
  failed calls:       0 (not scored)
  avg latency:        9696ms
  total tokens/cost:  45881 / $0.00000
```
The one miss is a fair disagreement: the issue asks to "either revive dates or warn about it", so `docs` is defensible.
Use `--models a,b` to compare models and `--limit N` to run fewer cases.

## Setup

```sh
bun install
cp .env.example .env          # add OPENROUTER_API_KEY (only the triage step needs it)
bun run db:up                 # Postgres + pgvector in Docker (needs Docker running), port 5433
```

### Fill a GitHub repo with the mocked issues (once)

```sh
gh repo create issue-triage --public     # or create it on github.com
bun run seed <owner>/issue-triage        # 30 issues, ~1.5 s apart
```

`data/issues.json` is a fictional job-queue library with 30 issues, including 6 planted duplicates
(`data/duplicates.json` is the ground truth for the eval).

### Run the pipeline

```sh
bun run ingest <owner>/issue-triage      # GitHub -> Postgres. No model calls.
bun run embed                                 # local model; first run downloads ~35 MB, then offline
bun run search "my service slowly eats RAM"
bun run triage "Jobs processed twice after deploy" "Worker was killed during a deploy and..."
bun run eval --limit 10                       # 1 chat request per case; free models are capped per day (50, or 1000 with $10 credit)
bun run serve                                 # search page at http://localhost:3000
```

### When to run embedding

- `ingest` and `embed` are separate on purpose. Ingest is cheap and repeatable; embedding spends model quota.
- `embed` only touches issues without a vector, or embedded with a different `EMBED_MODEL`. Re-running is free.
- `ingest` clears an issue's vector only if its title or body changed (labels and state changes keep it).
- Embed after every ingest. In production that would be a webhook or a cron, not something you remember to run.
- Changing the embedding model means re-embedding everything: vectors from different models are not comparable.
  `bun run embed` detects this, resizes the vector column if needed, and refills it.

## Design notes

- **Local embeddings.** `Xenova/bge-small-en-v1.5` (33M parameters, 8-bit, 384 dims) runs inside the process via
  transformers.js, so search and embedding need no API key and no quota. Searches add bge's recommended query
  prefix; stored issues do not. Set `EMBED_PROVIDER=openrouter` to use a hosted model instead (2048 dims, and
  hosted free models count against OpenRouter's daily request cap even though they cost $0).
- **HNSW index** on the 384-dim column. pgvector's indexes stop at 2000 dims, so with the 2048-dim hosted model it
  falls back to an exact scan, which is fine for thousands of rows. Beyond that, use `halfvec`.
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
