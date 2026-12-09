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
them, and the records check `records.idea` names each one left empty, so an idea is filed only once
it can say what would make it worth doing.

An idea starts as a draft. Its [status](record-status.md) says where it stands: `010-draft` waits
for its conditions, `020-confirmed` means the owner takes it up, and `040-completed` that a plan
carries it or that it was dropped. The `puni-plan` skill tells agents how to file one and how to report
which ideas are a go.
