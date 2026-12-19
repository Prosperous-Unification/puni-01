---
puni-doc-type: product
---

# Draft the plan

Your input holds the `goal`, the `facts` found, the `points` with how each was resolved, the plan's
`size` and `leaf.maxDays`, the most days of work a leaf may be. Read the repository and the records
it names. Follow every resolved point; do not decide one again.

Reply with the whole `draft`:

- `record`: a one-line `title`, one to five comma-separated `topics` (lower-case words joined by
  hyphens) and a one-line `summary` of at most 30 words.
- `goal`, and the `scope` it `includes` and `leavesOut`.
- `design`: an `overview`, then `requirements` (an `id`, its `text` and the `scenarios` that show
  it), `components` (an `id`, its `purpose` and its `paths`), `interfaces`, `risks` and what is
  `leftOut`. A `small` plan may give the overview alone; any other needs a requirement and a
  component.
- `steps`, each a `code` and a `title`, in the order work goes through them; `estimating`, the
  `method` (`pert`, `optimistic`, `realistic` or `pessimistic`), its `pertWeights`, the `rounding`
  and the `depReach`; and `dispositions`. Each plan in `replaces` gets a disposition whose `from.ref` is that plan's `path` and `digest`, saying what became of its
  work; with no `replaces`, `dispositions` is empty.
- `workItems`, each parent before what is under it, numbered `010`, then `010.1` under it. A leaf
  has `evidence`, one estimate in days for every step, `traces` naming the `goal`, a `point`, a
  `requirement` or a `component` by its id, the paths it `touches`, the `tests` it adds as a `list`
  of each with what it proves (or an empty `list` and `none` with why), the `docs` it changes as a
  `list` of `path` or `path#symbol` (or an empty `list` and `none` with why), and, for a `record` or
  an `operation`, its `result`. Every requirement and component is
  traced by a leaf. Give repository-relative paths in `touches` and put each documentation home
  within those paths. A test's `name` is a supported test path (such as `src/pour.test.ts`)
  to run the whole file, or `PATH > TITLE` to select an exact case. A planned file may be new.
  Use `proves` to describe the behavior. To require a particular base failure, give `expect`
  as literal text from the failing assertion or diagnostic. For a whole file also give
  `expectedCase`, the unique exact title that produces it. Every selected case must pass on
  the candidate. Filing stores a test with an expectation in its existing `name` field as
  `expect> ` followed by a JSON object containing `name`, `expect`, and any `expectedCase`.
  `type` and `priority` are `null` where there are none.
- `finalReview`: the template of the final review, such as `code-quality` at version `2`, and
  `mayMerge`: whether its build may merge.

When `designOnly` is true, give the design with no `workItems`: the owner approves it first. Otherwise
`workItems` holds the plan's work items, and a draft without them is refused. When
your input holds a `draft`, change that one and keep each item's number. `feedback` says what the
owner wants changed. Make every change in `changes`, and reply `applied` (each point's id with where
you made its change) and `cannot` (the id of each whose change cannot be made, and why).

A choice you make that the points do not settle is a point too: reply it in `choices`, in the form a
finder gives. Give 2 to 5 options unless the point is a question, which can have up to 5 known
answers or none. It is scored and settled like the others, and may come back to you.
