# How eval works

[Triage](triage.md) gives a verdict on one issue, but how do we know the verdicts are any good? The **eval** is a test
for that. It runs triage on 30 issues for which we already know the correct answer, compares, and reports how often
the model agreed with us.

`bun run eval` does not report the triage results themselves. Triage is only the thing being tested. The eval reports
the **score** of the test.

## The data going in

Two files hold the answers we wrote down in advance. We call them the **ground truth** (or answer key):

- `data/issues.json`: the 30 mocked issues, each with the label we consider correct (12 bug, 9 feature, 5 question,
  4 docs).
- `data/duplicates.json`: six issues that we deliberately wrote as duplicates of earlier ones, in different words,
  and which original each one repeats. The other 24 issues are not duplicates.

The files are keyed by issue title, not by number. GitHub assigns the numbers when the issues are created, so the eval
reads the numbers from the database (which is why `ingest` and `embed` must have run first).

Each of the 30 issues becomes one **case**: the issue itself, its correct label, and its correct `duplicate_of`. That is
either the number of the original issue (6 cases) or `null` (24 cases), because "not a duplicate" is also a correct answer.

## The flow, step by step (`src/eval.ts`)

1. **Load the cases** from the two files and the database, as above.
2. **For each model** (`--models a,b` compares several, otherwise the default chat model), **for each case**:
   1. Run the normal `triage()` on the stored issue as if it had just arrived.
   2. **Hide what would not exist yet.** `before: <this issue's number>` allows only issues with a lower number to be
      found as similar. Issue #1 must not be shown its own later duplicate #17, because in real life #17 did not exist when #1
      arrived. `exclude` also keeps an issue from matching itself.
   3. **Compare the label** with the correct one: a point if they are equal.
   4. **Compare `duplicate_of`** with the correct one: a point if they are equal (`null` equals `null`).
   5. **Add up** the time, tokens and cost from the model API's response.
   6. If triage throws (three bad replies in a row, or the API refuses), count a failed call and move on.
3. **Print a summary** per model.

## Reading the output

```
30 cases, models: nvidia/nemotron-3.5-lightning:free

  #27 label: expected bug, got docs  (Date objects in the payload turn into strings)

nvidia/nemotron-3.5-lightning:free
  label accuracy:     29/30
  duplicate accuracy: 30/30
  failed calls:       0 (not scored)
  avg latency:        9696ms
  total tokens/cost:  45881 / $0.00000
```

**The mistake line.** `#27 label: expected bug, got docs (Date objects...)` means: for issue #27, our answer key says
the label is `bug`, but the model answered `docs`. Mistakes are the only per-case lines printed. A perfect run prints no
case lines at all, just the summary. There is a similar `duplicate: expected 8, got null` line for wrong duplicate
answers. The model is not necessarily wrong, because the answer key is also written by a person: for #27 the issue says
"either revive dates or warn about it", so `docs` is defensible.

**label accuracy: 29/30.** The model's label equalled our correct label on 29 of 30 cases. This is not a check on
whether the labels in the data are right. We trust the answer key and measure the model against it.

**duplicate accuracy: 30/30.** This does not mean all 30 have duplicates. Only 6 do. It means the model got `duplicate_of`
right in all 30 cases: it named the right original in the 6 duplicates, and it correctly said `null` in the other 24.
This is why we planted duplicates and also included many non-duplicates: a model that always answered `null` would score
24/30 without being any use. Likewise, always answering `bug` would score 12/30 on labels. Those are the scores to beat.

**failed calls: 0.** Cases where there was no answer to score: the model produced invalid output three times, or the
API refused the request (for example the free daily limit). A failed call is not counted as a wrong answer. It is left
out of the scoring instead: if 2 of the 30 cases failed, the accuracies would read "out of 28".

**avg latency: 9696ms.** The average time per case, in milliseconds, so about 9.7 seconds per issue. It counts the chat model call(s)
only (a retry adds to it), not the database search or embedding.

**total tokens/cost: 45881 / $0.00000.** Tokens are the pieces of text the model reads and writes. The total is every
prompt and reply token over all cases. The cost is what OpenRouter charged. Both come from the `usage` data in the
model API's response to each call, and the cost is zero because the model is free.

## What the eval can and cannot tell us

- It is a **small** test: 30 cases, and one case is 3.3 percentage points. Do not read much into 29/30 versus 28/30.
- The answer key was written by the same people who built the system, and some cases are open to argument (like #27).
- It tests one thing: agreement with our answers on made-up issues. It says nothing about speed under load, or about
  issues unlike these.
- Its real value is **comparison**. Change something (the model, the prompt, the embedding model, k) and run it again to
  see whether the score went up or down. `--models a,b` does that for two models in a single run.

## Running it

```sh
bun run eval --limit 10                                  # first 10 cases only, uses 10 chat requests
bun run eval                                             # all 30 cases
bun run eval --models "model-a,model-b"                  # compare models on the same cases
```

Free models allow only a limited number of requests per day, and each case uses one.
