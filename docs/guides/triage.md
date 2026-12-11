# How triage works

**Triage** means sorting incoming work. When a new issue arrives in a project, a maintainer asks three questions:

1. What kind of issue is this?
2. Have we seen this before?
3. What is it about, in one line?

`bun run triage "<title>" "<body>"` answers those three questions with a chat model, using
[search](search.md) to give the model some context.

```sh
bun run triage "Scheduler task processed again after deploy" "During our deploy the worker was killed halfway through a task. ..."
```

## The words you need

- **Label:** the kind of issue. Here, exactly one of `bug` (something behaves wrongly), `feature` (a request for new
  behaviour), `question` (someone asks how something works) or `docs` (the documentation is wrong or missing).
- **Duplicate:** a new issue that describes the same problem or request as an existing one, usually in different
  words. Maintainers close duplicates with "duplicate of #1" so that the discussion stays in one place.
- **Confidence:** how sure the model says it is, from 0 to 1.
- **Summary:** one sentence describing the issue.
- **RAG** (retrieval-augmented generation): before asking the model, look up relevant information and put it in the
  prompt. The model answers using what we found, not only what it learned in training.

## What comes back: one verdict for the new issue

The model returns a single answer about the **new** issue. It does not label the 5 similar issues. They are only shown
to it as context.

```
label:        "bug"
confidence:   0.95
duplicate_of: 1
summary:      "A task partially processed before a deploy runs again after the new worker starts, causing a duplicate invoice."
```

- `label`: the model's pick from the four labels.
- `confidence`: the model's own estimate. It is **not** a sum or an average of anything, and it is not a measured
  probability. Models say 0.95 quite easily, so treat it as a rough hint. The [eval](eval.md) is how we find out how
  good the answers really are.
- `duplicate_of`: `1` means "the model thinks this new issue is a duplicate of existing issue **#1**". It is `null` when
  the model sees no duplicate, which is the normal case.
- `summary`: one sentence, nothing more.

## The flow, step by step (`triage()` in `src/triage.ts`)

### 1. Retrieval: find similar stored issues

The title and body of the new issue are joined into one text, embedded, and compared with the stored issues. This is
exactly the search from [search.md](search.md), with two differences: the query is a whole issue (so it is embedded
the same way stored issues are, without the search-phrase prefix), and **k is fixed at 5**.

For our example, these came back:

```
0.756  #1  [bug]     Jobs run twice when a worker restarts mid-job
0.686  #17 [bug]     Same job processed twice after a crash
0.662  #21 [bug]     RAM usage keeps increasing with scheduled recurring jobs
0.651  #10 [bug]     `queue.close()` hangs when a job is still running
0.632  #22 [feature] Add a timeout so stuck jobs get killed
```

### 2. Augmentation: build the prompt

We put the new issue and the 5 similar ones into one text message. The model sees roughly this (shortened):

```
NEW ISSUE
Title: Scheduler task processed again after deploy
During our deploy the worker was killed halfway through a task. ...

SIMILAR EXISTING ISSUES
#1 [bug] (similarity 0.76) Jobs run twice when a worker restarts mid-job
If I kill a worker with SIGTERM while a job is running and start it again, the same job is picked up again ...

#17 [bug] (similarity 0.69) Same job processed twice after a crash
...
```

Two details matter here:

- Each similar issue starts with its **number** (`#1`). That is how the model can say "duplicate of 1".
- Each also shows its **labels**. They show the model how this project labels things.

Before that message goes a fixed set of instructions (`SYSTEM` in the code): you are triaging issues, reply with only
this JSON shape, here is what each label means, and only call something a duplicate if it is the same underlying problem,
not just the same topic. Without that last rule, models tend to call everything on the same topic a duplicate.

### 3. Generation: ask the model

`chat()` in `src/llm.ts` sends the instructions and the message to the chat model and returns the model's reply as
text, plus how long it took and how many tokens it used. The temperature is 0, so the model picks its most likely words
instead of adding randomness.

### 4. Validation: don't trust the reply

The reply is just text, and a model can answer badly. Four safeguards run before anything uses it:

1. **Find the JSON.** Models sometimes add "Sure! Here is the JSON:" around it. `extractJson` takes everything from the
   first `{` to the last `}`.
2. **Check the shape.** `Verdict.parse` (a zod schema) confirms the label is one of the four, confidence is a number from
   0 to 1, and so on.
3. **Retry with feedback.** If either step fails, we ask again (up to 3 attempts) and tell the model what was wrong with
   its previous reply.
4. **Check the duplicate.** If `duplicate_of` names an issue that was not in the 5 we showed, the model made it up, so we
   change it to `null`.

After 3 bad replies, `triage()` throws an error.

### 5. Return the result

`triage()` returns the verdict, the 5 neighbours, the total time, tokens and cost **over all attempts**, and the number
of attempts. The last line of the command's output is that summary:

```
8245ms, 571+572 tokens, $0.000000, 1 attempt(s)
```

That means 8.2 seconds, 571 tokens sent to the model plus 572 tokens in its reply, no cost (free model), and the first
reply was valid.

## Why look up similar issues at all?

- A real project can have thousands of issues. Sending all of them with every request would be slow, expensive, and
  would exceed the model's input limit.
- The model does not know this project's issues. Without the lookup it could not say "duplicate of #1" at all.
- Search finds the handful that are actually relevant, so the prompt stays small.

## Limits

- The model only sees the 5 most similar issues. If the real original is not among them, it cannot be found.
- The model can be wrong, and its confidence will not tell you when. That is why there is an [eval](eval.md).
- The command takes several seconds because the chat model call is slow. The search part takes a moment at most.
