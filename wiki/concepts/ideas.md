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

An idea starts as a draft and waits there for its conditions. The `puni-plan` skill
([SKILL.md](../../libs/puni/burokrat/skills/src/bundled/puni-plan/SKILL.md)) tells agents how to
file one, report which are a go, and move one through its [statuses](record-status.md) once the
owner takes it up or drops it. `records.agents-kinds` keeps the records AGENTS.md naming the ideas directory,
and `puni burokrat repo upgrade` names it there on reaching this rules version.
