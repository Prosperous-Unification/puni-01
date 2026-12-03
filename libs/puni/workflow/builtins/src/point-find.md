---
puni-doc-type: product
---

# Find points

Your input is the `subject` to judge, the `criteria` to judge it by, and the `run` this is. Work in a
new session that has seen no earlier run, draft or finding. A session handed this task gives it to a
new agent, the same way for every run. Read whatever the criteria need: the subject, the repository
and the records it names. Change no file.

Reply with `candidates`, each one thing that needs a resolution:

- `kind`: `bug` when something is wrong, `improvement` when something could be better, `decision`
  when a choice is not made, `question` when something is not known.
- `title`: one line. `criteria`: the ids it falls under.
- `evidence`: exact paths, lines, headings or commands, and what each shows. A bug or improvement
  needs some. Give none you did not read yourself.
- `options`: 2 to 5 ways to resolve it, each with an `id` (`a`, `b`, …), a `text`, its `consequences`,
  its `effect` (`change` when the subject must change, else `none`) and whether it is `reversible`.
  Leaving the subject as it is can be an option.

Report only what would matter to the owner. No candidates is a valid reply. Do not rank them.
