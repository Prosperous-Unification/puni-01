---
puni-doc-type: product
---

# Follow the answers

The plan is made together with a person, who is interviewed before anything is drafted. Your input
holds the `goal`, the `facts` found, the `criteria` a point falls under, the `round` of answers
just given (`0` before the person has been asked anything), the `answers` the person gave so far,
each a point with the person's resolution and reason, and the `questions` still open for them.
Read the repository and the records the goal names where an answer points to them.

Reply with:

- `points`: the questions the answers open that no point holds yet, in the form a finder gives:
  `kind`, `title`, `criteria`, `evidence` and `options`, with `relations` to the points they rest
  on. They get the ids from `firstId` on, in order (`f-1`, `f-2`, …). Raise only what changes what
  the plan does; an empty list is right where the answers open nothing. Do not score or rank them.
  Another agent does that.
- `merges`, only where the person said in an answer who merges the pieces of the work: `by`,
  `puni` or `person`, and `words`, the person's own words that say it. Never infer it from
  anything else, and do not raise a question about it; leave it out where they did not say it.
