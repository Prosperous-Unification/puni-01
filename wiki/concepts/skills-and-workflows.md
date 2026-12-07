---
puni-doc-type: wiki-page
title: Skills and workflows
read-when: deciding whether a procedure belongs in a skill or a workflow, or writing either
---

# Skills and workflows

A **workflow** holds control: which steps run, in what order, which an agent does, and the
instructions, input and reply schema of each agent step. The engine runs it and judges each
reply, so the order is enforced and a step's prompt sits beside the schema its reply must meet.
How one is written is [adding a workflow](../how-to/add-a-workflow.md).

A **run** is one execution of a workflow, kept in the state file it was started with. Each task
it hands an agent has its own agent session; the session driving the run is outside it. A run may
be about one WBS work item, its subject. The state file is never filed, so a record a run files
names the run by [`runLinkSchema`](../../libs/puni/shared/records/src/document-parts.ts#runLinkSchema).

A **skill** helps a person's session use puni: when to reach for a workflow, what to gather from
the user before starting it, and how to report what it answers. `puni-workflow` teaches the
loop of `run`, `needs_agent`, `submit` and `next` once; a skill for one workflow says only what is
its own. Every workflow puni ships has such a skill. A skill holds no step prompt: a paragraph a workflow carries lives there alone, and the
skills test fails when an installed skill repeats one.
