# How search works

`bun run search "my service slowly eats RAM"` finds the stored issues whose **meaning** is closest to a phrase you
type. It does not look for matching words. The top result for that phrase is "RAM usage keeps increasing with
scheduled recurring jobs", which shares almost no words with it.

No chat model is involved. The only model is a small one that turns text into numbers, and it runs on your machine.

## The words you need

- **Query:** the text you search with. In `search` it is a short phrase you type. (In [triage](triage.md) the query is a
  whole issue.)
- **Embedding:** a list of numbers (384 of them here) that represents the meaning of a text. Texts with similar meaning
  get lists that point in a similar direction.
- **k:** how many results to return. The default is 5.
- **Similarity:** a score for how close two embeddings are. Higher means closer in meaning.

## The flow, step by step

### 1. Read the query (`src/search-cli.ts`)

The script joins your command-line words into one string and calls `searchSimilar(query, { k: 5, asQuery: true })`.
`asQuery: true` means "this is a short phrase typed by a human", which matters in step 3.

### 2. Turn the query into an embedding (`searchSimilar` in `src/search.ts`, which calls `embed` in `src/llm.ts`)

`embed` sends the text to the embedding model and gets back 384 numbers, something like
`[0.021, -0.087, 0.134, ...]` (illustrative values). That list is the query's position in "meaning space".

### 3. What the local model does

The model is `Xenova/bge-small-en-v1.5`. It has about 33 million parameters, and its 8-bit version is about 35 MB. A chat
model has tens of billions of parameters. It is so small because it does not write anything. It reads text and
outputs one list of numbers, in a single pass that takes milliseconds.

Inside the model:

1. **Prefix.** For search phrases only, we add the sentence "Represent this sentence for searching relevant passages: "
   in front. The model was trained with it, and short questions match longer texts better that way. Stored issues are
   embedded without it.
2. **Tokenizer.** Splits the text into word pieces ("scheduling" might become "schedul" + "ing").
3. **Transformer.** A small neural network turns each piece into a list of numbers that depends on the words around it,
   so "leak" next to "memory" ends up different from "leak" next to "pipe".
4. **Mean pooling.** Averages all the pieces into one list for the whole text.
5. **Normalising.** Scales that list to length 1, so only its direction matters, not its size.

**Where the model lives.** The weights are files on disk, downloaded once on the first run (about 33 MB, kept in
`node_modules/@huggingface/transformers/.cache`). `getLocal()` in `src/llm.ts` loads them into memory the first time
`embed` is called and keeps that loaded model for the rest of that process. But every `bun run` starts a new process,
so each search reads the weights from disk into memory again. That is the short pause before the results appear, and it
needs no network.

### 4. Find the closest stored issues (the SQL in `searchSimilar`)

Every issue in the database already has an embedding, created earlier by `bun run embed` with the same model.
Postgres (with the pgvector extension) compares your query embedding with each one:

```sql
SELECT number, title, state, labels, url, left(body, 240) AS snippet,
       1 - (embedding <=> <query vector>) AS similarity
FROM issues
WHERE embedding IS NOT NULL            -- skip issues that were never embedded
  AND embedded_model = <current model> -- only compare vectors made by the same model
  AND number <> <exclude>              -- optionally hide one issue
  AND number < <before>                -- optionally hide newer issues
ORDER BY embedding <=> <query vector>  -- closest first
LIMIT 5                                -- k
```

- `<=>` is pgvector's **cosine distance**: 0 when two embeddings point the same way, bigger when they differ.
- `1 - distance` turns it into a **similarity** score, so higher is better.
- `ORDER BY ... LIMIT 5` keeps the 5 closest. An index (HNSW) lets Postgres find them without comparing against every
  row, which matters when there are thousands of issues.
- `exclude` and `before` are not used by `bun run search`. They exist for [triage](triage.md) and [eval](eval.md).

### 5. Print the results

Each row becomes one line: the score, the issue number, its labels and its title.

```
0.649  #21 [bug] RAM usage keeps increasing with scheduled recurring jobs
0.548  #5 [bug] Memory leak when scheduling repeatable jobs
0.546  #17 [bug] Same job processed twice after a crash
```

## Reading the score

Cosine similarity can range from **-1 to 1**: 1 means the same direction, 0 means unrelated, and -1 means opposite.
That range is correct, but with a text model like this you will almost never see negatives.

Do not read the score as a percentage. With this model, a nonsense query like "banana" still scores about 0.36 to 0.39
against our issues, loosely related results score around 0.45 to 0.55, and in our runs the best matches land around
0.65 to 0.75. So the score is only useful for **ranking** (which result is closer than which). Judge a result by
comparing it to the others, not by its absolute number. Search always returns k results, even when none is relevant.

## Where the stored embeddings come from

`bun run embed` (`src/embed.ts`) embeds each issue's title and body with the same model and saves the result in the
`embedding` column. It also records which model made it in `embedded_model`. If you switch models, the old embeddings
are not comparable with the new ones, so `embed` redoes them. That is also why the SQL above has the
`embedded_model = ...` condition.

## Things to try

```sh
bun run search "stop accepting new jobs temporarily"   # finds "Pause and resume a queue"
bun run search "installing the package fails"          # finds the wrong package name in the docs
bun run search "banana"                                # nothing relevant: scores are low (about 0.36-0.39) and close together
```
