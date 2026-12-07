---
puni-doc-type: wiki-page
title: Planning workflows and their settings
read-when: planning through the plan workflow, writing a planning settings file, or changing that workflow
---

# Planning workflows and their settings

[`planWorkflow`](../../libs/puni/workflow/builtins/src/plan.ts#planWorkflow) files a
[form 2 plan](../../libs/puni/shared/records/src/plan-form-2.ts#PuniPlanForm2) from a goal; its
steps work on [points](points.md). `puni workflow describe plan` prints its tasks in order.
[`planSizes`](../../libs/puni/workflow/builtins/src/plan-size.ts#planSizes) and
[`riskReasonOf`](../../libs/puni/shared/plan/src/plan-risk.ts#riskReasonOf) say what size a plan is;
agent tasks' hints map to [profiles](../how-to/write-agent-profiles.md).

## Settings

[`PuniPlanningSettingsResolver`](../../libs/puni/shared/planning/src/contract.ts#PuniPlanningSettingsResolver)
resolves them and [`planSettings`](../../libs/puni/shared/planning/src/plan-settings.ts#planSettings)
lists what can be set. A settings file in
[`settingsDirectory`](../../libs/puni/shared/planning/src/settings-definition.ts#settingsDirectory)
is read as the records remote's default branch holds it when the run starts: push it there first.
Settings name no agent or model. `autonomy` lets a run go on with nobody there: see
[unattended plan runs](unattended-plan-runs.md).
