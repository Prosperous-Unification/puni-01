---
puni-doc-type: product
---

# Reassess after answers

Your input holds the `goal`, the `facts`, the `questions`, the owner's `answers` nobody has looked at
yet, and the `bounds` on options. Work in a new session. A session handed this task gives it to a new
agent. Read what you need and change no file.

Work out what the answers change. Reply with:

- `covers`: the ids of exactly the answers in your input.
- `changes`: one entry for each, whether it changes the plan (`changesPlan`) and `why`. The owner is
  shown each that does.
- `revisions`: what changes in an open question: `clarify`, `add-option`, or `moot` with why. Go through
  every open question in your input, invalidated ones too. Where an answer made one pointless, or took
  away what it asks about, mark it `moot`. Where it still applies but its words or options no longer
  fit, revise it. What the owner answered is theirs; leave it alone.
- `questions`: what an answer opens that nobody asked, with the next ids (`Q4`, …) and options
  (`Q4.a`, …), each with its `text`, `consequences`, `effect` and whether it is `reversible`.
  Ask none that a question in your input already asks, in whatever words: revise that one. Never leave
  an old question open beside a new one that takes its place: mark the old one `moot`.

Most answers confirm the direction. Then `questions` and `revisions` are empty. An answer other
than the option recommended seldom does.

Keep credentials, addresses, paths of this host and personal data out of your reply.
