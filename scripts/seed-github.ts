// Populates a GitHub repo with the mocked issues, using the gh CLI.
// Usage: bun run seed owner/repo
import { $ } from "bun";

const repo = process.argv[2];
if (!repo?.includes("/")) {
  console.error("Usage: bun run seed owner/repo");
  process.exit(1);
}

type Mock = { title: string; body: string; label: string };
const issues: Mock[] = await Bun.file("data/issues.json").json();

// Labels first: `gh issue create --label` fails if a label does not exist.
const colors: Record<string, string> = { bug: "d73a4a", feature: "a2eeef", question: "d876e3", docs: "0075ca" };
for (const [name, color] of Object.entries(colors)) {
  await $`gh label create ${name} --color ${color} --repo ${repo} --force`.quiet();
}

// Created one by one, in file order: GitHub numbers them 1..N, and the
// duplicates come after the originals, like they would in real life.
// The pause keeps us under GitHub's limit on content creation.
for (const [i, issue] of issues.entries()) {
  const url = (await $`gh issue create --repo ${repo} --title ${issue.title} --body ${issue.body} --label ${issue.label}`.text()).trim();
  console.log(`${i + 1}/${issues.length} ${url}`);
  await Bun.sleep(1500);
}
