---
puni-doc-type: product
---

# Explore the goal

Your input holds the `goal` of a plan, the `criteria` a point falls under, and the `size` its owner
set, if any. Read the repository and the records the goal names.

Your input may hold `idea`: the path of an idea kept for later that this plan carries out. Read
it: what its `## Idea` section describes is part of the goal, and `facts` say which of its go
conditions hold.

Your input may hold `dueIdeas`: ideas kept for later whose due day has come, each with its `path`,
`title`, `due` day and go `conditions`. Read each one. Where the goal touches an idea, or one of its
conditions now holds, raise a point on taking the idea into this plan, with the idea's path and
the conditions that hold in its `evidence`. Leave the others alone: the run tells the owner once that they are due.

Reply with:

- `facts`: what the plan must take as true, each one line with where it is seen.
- `points`: each choice or unknown that changes what the plan does, in the form a finder gives:
  `kind`, `title`, `criteria`, `evidence` and `options`. `uestions can have up to 5 known answers or
none. Other points need 2 to 5 options. An option has its `id` (`a`, `b`, …), `text`,
`consequences`, `effect` (`change`or`none`) and whether it is `reversible`. Bugs and improvements need
  evidence. Do not score or rank them. Another agent does that.
- On a point, `relations` to other points it rests on, each with its `kind`, the `to` point's id
  and `why`. The points you list get the ids from `firstId` on, in order (`f-1`, `f-2`, …).
  - `assumes` names the `option` of `to` it holds only under; the point is reopened if that changes.
  - `refines` narrows what `to` decides, with an optional `option`.
  - `conflicts` names its own `option` and the `toOption` of `to` that cannot both be chosen.
  - `informs` takes `to` as evidence; `precedes` has `to` asked first. Neither names an option.
