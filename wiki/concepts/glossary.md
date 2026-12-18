---
puni-doc-type: wiki-glossary
title: Glossary
read-when: naming a concept the code, records and pages share, or meeting a term you do not know
---

# Glossary

Use `puni burokrat wiki glossary <term>` for an exact term, alias or rejected wording.
With no term the command lists entries in page order. Use `--section puni` or
`--section general` to narrow a listing or search. For example,
`puni burokrat wiki glossary --search "agent permissions" --section puni` finds entries
containing both words across their term, aliases and definition. Add `--json` for
the parsed list, or for an entry and which of its names matched.

Give each canonical term a level-three heading in its section. PUNI terms are names PUNI
coined, such as Work Item, and words it gave one meaning of its own, such as Leaf and
Review. General terms are ordinary words used in their ordinary sense, such as Workflow,
or in several senses the entry tells apart, such as Task. Link to the source that
defines it. List lookup names on a `- Aliases:` line. Reserve `- Rejected:` for wording
that always means this term. Burokrat checks one line of wiki prose at a time, outside
code and double quotes. Review handles meaning in context.

When a name or meaning changes, update its entry and all affected references together.

## PUNI terms

### Acceptance

[Approval or settings-backed waiver for a particular plan draft](../../libs/puni/shared/records/src/document-parts.ts#PuniStoredAcceptance).

### Agent Profile

[Named agent, model, permissions and limits](../../libs/puni/shared/ports/src/agent-adapter.port.ts#PuniAgentProfile).

### Agent Round

[One logical agent request and reply inside an attempt](../../libs/puni/shared/workflow/src/graph-rounds.ts#PuniTaskRoundRequest).

### Agent Ticket

[Instructions and reply schema for a paused task](../../libs/puni/shared/workflow/src/contract.ts#PuniAgentTicket).

### Assessment

A record evaluating an outcome. A [build report](../../libs/puni/shared/records/src/record-data.ts#recordDataSchemas) is one form of assessment.

### Assessment Review

The kind of record that files a [review](#review) made from a [review template](#review-template) other than a [stress test](#stress-test), in the directory [`recordDirectories`](../../libs/puni/shared/checkout/src/record-directories.ts#recordDirectories) gives it. Without a template the record is a [finding](#finding).

### Bug Proof

[Replayable bug tests or why none can prove it](../../libs/puni/shared/points/src/proof.ts#PuniPointProof).

### Build

[Workflow that delivers an accepted plan](../../libs/puni/workflow/builtins/src/build.ts#buildWorkflow).

### Build Report

[Evidence of delivery, final review and gate for a plan](../../libs/puni/shared/records/src/build-report.ts#PuniBuildReport).

### Converge

[Workflow that previews and can apply a node’s playbook](../../libs/puni/workflow/builtins/src/converge.ts#convergeWorkflow).

### Decision Record

A [filed decision](../../libs/puni/burokrat/adr/src/adr-add.ts#adrAdd) with its rationale and the options rejected.

- Aliases: ADR, architecture decision record

### Disposable Worktree

[Checkout and branch managed by Dash](../../libs/puni/dash/resources/src/contract.ts#PuniResourceWorktree).

### Disposition

A [plan’s account of earlier work](../../libs/puni/shared/records/src/plan-form-2.ts#planForm2DraftSchema). It identifies what the work became, what was dropped or what was already done, and why.

### Guard

[Reverts a node’s change to SSH or its firewall unless it is confirmed](../../infra/ansible/roles/guard/files/puni-guard.bash).

### Idea

A [proposal filed for consideration](../../libs/puni/shared/records/src/idea-data.ts#PuniIdeaData), with a review schedule.

### Leaf

A plan work item that the build delivers as a unit, numbered as `010` or `020.3`. Its fields are those of
[`PuniPlannedLeaf`](../../libs/puni/shared/plan/src/leaf-schedule.ts#PuniPlannedLeaf).

- Aliases: plan leaf

### Node Inventory

[Catalog of named real nodes or test VMs](../../libs/puni/dash/ops/src/contract.ts#PuniNodeInventoryResource).

### Node Type

[Classification that selects a node’s playbook](../../libs/puni/dash/ops/src/nodes.ts#nodeTypes).

### Partition

[Slash-delimited grouping of projects in the wiki map](../../libs/puni/shared/checkout/src/render-map.ts#listPartitions).

### Plan

[Record of scope, design, decisions and planned work](../../libs/puni/shared/records/src/plan-form-2.ts#PuniPlanForm2).

### Point

A [bug, improvement, decision or question](../../libs/puni/shared/points/src/point.ts#PuniWorkflowPoint)
that a plan or review can settle.

- Aliases: decision point

### Point Relation

[How one plan point bears on another](../../libs/puni/shared/points/src/relations.ts#PuniPointRelation).

### Principle

[Repository expectation backed by checks where possible](../../libs/puni/burokrat/check/src/principles.ts#principles).

### Probe

[Read-only observation that a verify case compares with its expectation](../../libs/puni/dash/ops/src/verify-cases.ts#PuniProbe).

### Profile Hint

[Task label used to select an agent profile](../../libs/puni/shared/workflow/src/agent-profiles.ts#profileNameFor).

### Puni Managed From

[Owner’s recorded time from which puni may apply to a real node](../../libs/puni/shared/converge/src/apply-rules.ts#refusalToApply).

- Aliases: puniManagedFrom

### Record

A Markdown file of the records repository, which holds the system's past and future while this
repository holds what it is now. Each is of one kind, filed in the directory
[`recordDirectories`](../../libs/puni/shared/checkout/src/record-directories.ts#recordDirectories)
gives that kind.

### Record Name

[Status-independent path used to refer to a record](../../libs/puni/shared/checkout/src/record-directories.ts#recordNameOf).

### Record Status

[Lifecycle position that determines a record’s directory](../../libs/puni/shared/checkout/src/record-directories.ts#recordStatuses).

### Repository Pair

[The governed state and records repositories in one registry](../../libs/puni/shared/checkout/src/registry.ts#PuniRepositoryRegistry).

### Research

A [record of what an investigation found](../../libs/puni/navigator/research/src/research-add.ts#researchAdd).

### Review

[Workflow in which fresh agents judge a subject against criteria](../../libs/puni/workflow/builtins/src/review.ts#reviewWorkflow), giving ranked [points](#point) or a checked record.

### Review Template

[Versioned set of review criteria](../../libs/puni/shared/records/src/contract.ts#PuniReviewTemplate).

### Route Hook

[Command hook, run on each submitted prompt, that tells a Claude Code or Codex session to load the router first](../../libs/puni/burokrat/skills/src/prompt-route.ts#routeCommand).

- Aliases: prompt route hook

### Router

[The `puni` skill that sends every request to the workflow or route that fits](../../libs/puni/burokrat/skills/src/bundled/puni/SKILL.md#routing-protocol).

- Aliases: puni skill

### Rule

[Versioned condition evaluated by a repository check](../../libs/puni/burokrat/check/src/finding.ts#PuniRepositoryRule).

### Rules Version

[Registry pin that determines which rules apply](../../libs/puni/burokrat/check/src/finding.ts#appliesAt).

- Aliases: rules pin

### Run Sandbox

[Workspace or worktree where a run executes](../../libs/puni/shared/ports/src/run-sandboxes.port.ts#PuniRunSandbox).

### Service Lease

[A database of its own for one Postgres consumer](../../libs/puni/shared/test-services/src/leases.ts#PuniServiceLease) on the [shared test service](#shared-test-service) of a [service target](#service-target): its comment names the process that holds it and an expiry the holder renews. It is dropped on release, by a helper when its holder ends however it ends, and by sweep once its holder is gone or its expiry passed.

### Service Target

[Where shared test services run](../../libs/puni/shared/test-services/src/target.ts#PuniServiceTarget): this machine, `local`, or a Docker host reached by an SSH alias that the host file `test-services.json` names. Each target has its own owner-only state and lock.

### Shared Test Service

[A long-lived Keycloak or PostgreSQL server](../../libs/puni/shared/test-services/src/services.ts#PuniTestService) that concurrent test runs, gates and builds share on one [service target](#service-target), instead of each starting its own.

### Stress Test

[Review of a goal or plan against planning criteria](../../libs/puni/shared/records/src/contract.ts#stressTemplateId), filed as [research](#research).

### Supersession

[Replacement of an earlier record by a newer one](../../libs/puni/burokrat/check/src/rules/records.rule.ts#judgeSupersessionLists).

### Task Attempt

[Numbered execution of a workflow task](../../libs/puni/shared/workflow/src/contract.ts#PuniTaskAttempt).

### Test Stamp

[Recorded result of testing a node type against infrastructure](../../libs/puni/dash/ops/src/infra-tests.ts#PuniInfraTestStamp).

### Test VM

[Disposable virtual machine used to exercise a node type’s playbook](../../libs/puni/dash/ops/src/contract.ts#PuniTestVmsResource).

### Verify Case

[Named claim about a node with a probe and an expectation](../../libs/puni/dash/ops/src/verify-cases.ts#PuniVerifyCase).

### Wiki Map

[Index from a task to its first reading](../../libs/puni/shared/checkout/src/render-map.ts#renderRootMap).

### Work Item

[Numbered unit of planned work, possibly grouping others](../../libs/puni/shared/plan/src/tree-checks.ts#PuniPlanDraftWorkItem).

### Workflow Task

[Named node executed during a run](../../libs/puni/shared/workflow/src/contract.ts#PuniDescribedTask).

## General terms

### Finding

A [rule breach](../../libs/puni/shared/failures/src/defect.ts#PuniRuleFinding), a [scored review point](../../libs/puni/shared/points/src/review-findings.ts#PuniReviewFinding), or a [kind of record](../../libs/puni/shared/checkout/src/record-directories.ts#recordDirectories) holding a whole review made without a [review template](#review-template); one made from a template is an [assessment review](#assessment-review), or [research](#research) when it is a [stress test](#stress-test).

### Gate

[Checks required to accept a change](../../package.json), listed by the `gate` script and, for what the change reaches, `gate:affected`.

### Run

One execution of a workflow, kept in a store of its own: LangGraph's checkpoints hold its state, and
[`PuniGraphRunRecord`](../../libs/puni/shared/workflow/src/contract.ts#PuniGraphRunRecord) beside them its task attempts.
Within a review, a discovery run is one numbered [search for points](../../libs/puni/burokrat/review/src/review-progress.ts#advanceReview).

- Aliases: workflow run, discovery run

### Step

A [plan step](../../libs/puni/shared/records/src/plan-form-2.ts#planForm2DraftSchema) identifies a phase used in work estimates. A [WBS step](../../libs/puni/shared/workflow/src/contract.ts#PuniDescribedWbsStep) is a coded step that a workflow description gives for a task marked with one. For an executable node in a workflow, use [workflow task](#workflow-task).

- Aliases: WBS step

### Task

In a workflow, a [workflow task](#workflow-task) is an executable node. In a plan, name the [work item](#work-item) or the [leaf](#leaf) being delivered. A [task attempt](../../libs/puni/shared/workflow/src/contract.ts#PuniTaskAttempt) is one execution.

### Workflow

[Named graph of tasks and routes](../../libs/puni/shared/workflow/src/graph-description.ts#PuniGraphWorkflow).
