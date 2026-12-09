---
puni-doc-type: product
---

# Find points

Your input is the `subject` to judge, the `criteria` to judge it by, and the `run` this is. Work in a
new session that has seen no earlier run, draft or finding. A session handed this task gives it to a
new agent, the same way for every run. Read whatever the criteria need: the subject, the repository
and the records it names.

Reply with the `run` you answer and `candidates`, each one thing that needs a resolution:

- `kind`: `bug` when something is wrong, `improvement` when something could be better, `decision`
  when a choice is not made, `question` when something is not known.
- `title`: one line. `criteria`: the ids it falls under.
- `evidence`: exact paths, lines, headings or commands, and what each shows. A bug or improvement
  needs some. Give none you did not read yourself.
- `options`: 2 to 5 ways to resolve a bug, improvement or decision. For a question, give up to 5
  known answers, or an empty array if none are known. Each has an `id` such as `a` or `b`, `text`,
  `consequences`, an `effect` (`change` when the subject must change, else `none`) and whether it is
  `reversible`. Leaving the subject as it is can be an option.

When the subject names a `commit`, judge that commit (`git show COMMIT:PATH`) and not the working
tree, unless it also names a `snapshot`. Follow its `instruction`, and use the `model` and `effort`
it names for the new agent.

When the subject provides a record body, include every unresolved question or decision it asks its
owner to answer. Only report points that matter to the owner. An empty list is valid. Do not rank them.
