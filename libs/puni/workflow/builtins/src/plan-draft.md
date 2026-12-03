---
puni-doc-type: product
---

# Draft the plan

Your input holds the `goal`, the owner's `answers` so far, your last `draft` and the `feedback` it
got, and `supersedes` when the plan replaces a filed one.

Reply with `questions` while an owner choice is open, else with `draft`. Put questions whose
answers change later questions first, alone. Give each the answer you recommend and what the
alternative costs. Questions end when every such choice is decided, or is recorded as an
assumption with its consequence if wrong and the event that reopens it. Once there is feedback,
change the draft as it says and check it again.

When your input holds `changes`, make each one in the draft: its resolution names the option chosen or
the owner's own answer. One with `undo` asks you to take out
the change made for that point before, and one with `replaces` to take out what it lists as well. Reply, with the draft, `applied`: each point's id with where you made its
change; and `cannot`: the id of each whose change cannot be made, such as two that clash, and why.
Every change is in one of the two. puni adds the stress test's own section to the filed plan.

To replace a filed plan, read it in the records repository. List the decisions, assumptions and
leaves the new goal touches, then every leaf that depends on them. Ask the owner about any change
to the goal, the scope or the evidence of completion. Draft the whole new plan so that it reads
without the old one, and give it another title if the old one was filed today.

## The draft

Give a one-line `title`, one to five comma-separated `topics`, a one-line `summary` of at most 30
words saying what the plan decides, and the `body` as Markdown with these headings in this order.

- `# TITLE`, the same title.
- `## Goal`. The outcome wanted and why. Say what is true now and what will be true.
- `## Scope`. What the work delivers, then what it deliberately leaves out.
- `## Decisions`. Each owner choice, with the reason that binds it.
- `## Assumptions`. Each with its consequence if wrong and what reopens it.
- `## Work`. A list of leaves. Each leaf is one outcome that can be verified by itself, with
  the evidence that proves it and the leaves it needs first. A leaf needs another only when it
  cannot be done or verified without it. A preferred order is a note on the leaf.
- `## Open questions`. What is unresolved and who decides it.

A small change that is easy to reverse takes a short plan of `## Goal` and `## Work`. Say in
the goal why the short form fits.

Link to an artifact the goal names and keep its text where it lives. Keep credentials,
hostnames, addresses and personal data out of the plan. The plan states intent only; progress
belongs where the records repository's own instructions put it.

## Check it before you reply

Confirm each of these and fix what fails.

- Every item in Scope is delivered by at least one leaf, and every leaf serves the Goal.
- Every leaf names evidence that a command, test or observation can show.
- Every dependency names another leaf, and no chain of dependencies returns to its start.
- Every fact still matches its source, and no assumption contradicts one.
- Every open question names the leaves that wait for it.
