---
puni-doc-type: wiki-page
title: Skills and workflows
read-when: deciding whether a procedure belongs in a skill or a workflow, or writing either
---

# Skills and workflows

A **workflow** holds control: which steps run, in what order, which an agent does, and each agent
step's instructions, input and reply schema. Each task it hands an agent has its own session; the
session driving the run is outside it. How one is written is
[adding a workflow](../how-to/add-a-workflow.md).

A **skill** helps a person's session use puni: when to reach for a workflow, what to gather from
the user before starting it, and how to report what it answers. It holds no step prompt; the
skills test holds the rest.
