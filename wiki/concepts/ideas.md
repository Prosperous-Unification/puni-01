---
puni-doc-type: wiki-page
title: Ideas kept for later
read-when: setting an idea aside for later, deciding whether one is a go, or changing what an idea record must say
---

# Ideas kept for later

An idea is a record of kind `idea`, filed in the records repository from
[`ideaRulesVersion`](../../libs/puni/shared/checkout/src/record-directories.ts#ideaRulesVersion) on.
It holds the [`ideaSections`](../../libs/puni/shared/checkout/src/record-directories.ts#ideaSections):
what the idea is, why not now, and when it is a go. `puni navigator idea add` starts a body with
them, filing refuses a body that leaves one empty or out of order, and the records check
`records.idea` finds any that does, so an idea says what would make it worth doing.

From [`ideaDataRulesVersion`](../../libs/puni/shared/checkout/src/record-directories.ts#ideaDataRulesVersion)
a current idea also holds a data block, [`ideaDataSchema`](../../libs/puni/shared/records/src/idea-data.ts#ideaDataSchema):
the day it is due, when it is relevant again or is checked and maybe dropped, and each go condition
by an id. `puni navigator idea add --due --condition` writes it, `records.idea-due` finds a current
idea without one, and `puni navigator idea due` lists the waiting ideas whose day has come.

Ideas stay quiet until their day. Every run of the `plan` workflow fetches the ideas due that day
([`dueIdeasOf`](../../libs/puni/workflow/builtins/src/plan-ideas.ts#dueIdeasOf)): one that bears on
the plan's goal becomes a point, and the run's `ideasDue` output names the rest once
([`unraisedIdeasNote`](../../libs/puni/workflow/builtins/src/plan-ideas.ts#unraisedIdeasNote)).
Filing an idea again with a later `--due` puts it off until then.

An idea taken up moves to `020-confirmed`, and a plan run names it as its `idea` input. Filing the
accepted plan moves the idea to `040-completed` in the same commit
(the `completes` of [`PuniRunFiling`](../../libs/puni/shared/records/src/run-candidate.ts#PuniRunFiling)).

An idea starts as a draft and waits there for its conditions. The `puni-plan` skill
([SKILL.md](../../libs/puni/burokrat/skills/src/bundled/puni-plan/SKILL.md)) tells agents how to
file one, report which are a go, and move one through its [statuses](record-status.md) once the
owner takes it up or drops it. `records.agents-kinds` keeps the records AGENTS.md naming the ideas directory,
and `puni burokrat repo upgrade` names it there on reaching this rules version.
