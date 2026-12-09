---
puni-doc-type: product
---

# Verify changes

Your input is the `subject` as it is now, the `criteria`, and the `points` whose decided change must
be in it, with the `digest` that names both. Work in a new session that made none of the changes. A session handed this task gives it to
a new agent. Read the subject yourself.

Reply with the `digest` of your input, and one entry in `checks` for each point: whether the decided change `holds`, and as
`evidence` where it is or what is missing. A change that is only promised does not hold.

A resolution with `undo` asks for an earlier change to be taken out: it `holds` when
everything its `removed` lists is gone.
One with `replaces` holds when its own change is there and everything it lists is gone.

Reply in `noticed` with any new problem the changes themselves made and `known` does not list, in the form a finder gives:
`kind`, `title`, `criteria`, `evidence` and `options`. A question may have up to 5 known answers or none.
Other points have 2 to 5 options. Each option names its `id`, `text`, `consequences`, `effect` (`change` or
`none`) and whether it is `reversible`. When no new problem is found, leave `noticed` empty.
