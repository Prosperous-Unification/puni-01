---
name: puni
description: Use for every request in a PUNI-governed repository; in Claude Code and Codex a hook asks for it before each prompt. Use when asked to create or revise a plan in a PUNI-governed repository and publish the plan. Use when asked to build, implement, add, make or ship something and carry it through plan, build and review to merged, deployed work. Also use to build an accepted plan, review or stress-test work, file a record, operate a node, or select or resume a workflow, and whenever the user invokes PUNI.
puni-doc-type: product
---

# PUNI

## Routing protocol

Use the host's tools for the current request. If it needs a capability the host lacks, name it.

1. Identify the outcome, target, and scope. A change to the repository, however small and whatever
   its verb, is a build unless a route below covers it; one to records or a
   node runs the route that fits, and one nothing fits waits for the owner to name a route. A
   ticket of a running workflow is no new request. Act directly only when nothing changes. Honor
   an explicit choice after checking the catalog. For help, describe the routes.
2. Discover matching active runs when relevant. Use the supplied run reference or ask for it if
   discovery is unavailable. Inspect the existing run and reuse its state unless the user asks for a
   new run. Unless the request runs away from keyboard, ask a focused question if the choice affects
   the outcome or a required input is missing.
3. Follow the run's instructions and keep its state across steps. Leave owner decisions and approvals
   to the owner, unless the run's settings delegate them. On failure, recover in the same run when possible. On a blocker, report it with
   the run reference. On completion, report the requested result. Chain another workflow only when
   the request calls for it and its prerequisites are met.

## PUNI CLI

Discover workflows and inputs with `puni workflow list --json` and `puni workflow describe NAME`.
Use the live catalog for repository-defined workflows as well as these built-in routes.

### Building something

For a request to build, implement, add, make or ship something, follow the plan and build
chain. Continue until an owner checkpoint or a required platform approval needs a response.

1. **Plan.** Reuse an accepted plan that covers the request. Otherwise pass the owner's goal
   and explicit settings to the plan workflow. Use the committed default policy for routine
   work. For an AFK build with unversioned planning presets, select
   `settings-preset=nav/settings/plan/afk.json`. Its `autonomy.accept.ownerAt` and
   `autonomy.accept.agentFrom` govern final review, and `stress.ownerAt` reserves high-impact
   points. Report an owner handoff with the points, evidence, impact and confidence the run supplies.
2. **Build.** Run `build` on that plan, as described below.
3. **Review.** The build runs the final review. If it ran none, run `review` on the merged result
   and fix what it finds in the same chain.
4. **Deliver.** For routine source work covered by the standing grant, finish at the checked
   merge to `Prosperous-Unification/puni-01` on `main`. Report the exact merged revision,
   review and gate outcomes, and decisions. Production deployment, image publication and
   live-node changes require their own accepted scope.

The build is done only when all of these hold:

- Every delivery PR is merged into `main`, or the plan's target branch, with its checks passing.
  Work that exists only in a local checkout or worktree is not delivered: commit it, push it, open
  the PR and follow the accepted merge choice. An open PR, a pushed branch or a passing local gate is not done.
- Each leaf's tests pass and the whole gate passes on the reviewed target revision. Verify that
  the build report and completed plan are committed on the records remote's default branch.
- For a plan that includes deployment, verify the production route: apply each
  changed node with `converge`, through its tests and approval step, and run any documented deploy.
- When the plan includes image delivery and deployment has no route or waits on the owner, its
  production image is built from `main` and its reference reported. A plan for image delivery
  with no image build gets a leaf that adds one.

Track confidence at every step and report it with the result, as numbers taken from the records,
never estimated: the plan's `confidence` and each point decided for the user with its impact and
confidence; each leaf's `scores` from the build report; the final review's findings and their
impact; the gate; and whether the deployed change or image was checked to work. Name the weakest
of these first.

Report what was merged, what was deployed or which image was built, the confidence, and the exact
step left to the user, if any. Until then the work is unfinished: resume it, don't summarise it.

### Planning

A plain request such as "create a plan for ..." runs `plan` with the request as its `goal`.
Follow its acceptance, filing, check and publication steps. Report the published plan's
records-relative path and stop there unless the user asks to build it.
For collaborative planning, such as "let's plan for ...", use
`settings-preset=nav/settings/plan/interactive.json` when the records repository holds that file,
and use the workflow defaults otherwise. Show each open question with its impact, options,
evidence and recommendation.

### Settings

When the owner uses a phrase to set strictness, pass the matching workflow input:

| Owner's selector | Workflow input        |
| ---------------- | --------------------- |
| light strict     | `strictness=light`    |
| standard strict  | `strictness=standard` |
| strict           | `strictness=strict`   |

Ignore quoted examples and incidental uses. If explicit selections conflict for one workflow,
ask the owner to choose one. With no selector, omit the input so the committed policy applies.
Use the same level for a plan and its build when the owner selects it for both.

For “let me approve the final plan”, pass `settings-override={"owner":{"finalAcceptance":"required"}}`.
For “leave the merge to me”, pass `settings-override={"owner":{"mergeReservation":"owner"}}`.
When the owner requests both, include both fields in the same override. Personal final plan
approval clears the review checkpoint. A merge reservation carries through revisions and
approval. Open the PR, wait for its required checks and report its URL for the owner to merge.
Resume the build after that merge.
For “ask me about substantive decisions too”, also set `points.settle` to `owner` and
`owner.decidePointsWhenAbsent` to `false`. For personal interview approval, set
`owner.requireInterviewApproval` to `true`. Use a compatible committed preset for the
requested review. A runtime request can strengthen committed policy. Required platform approvals
still apply at every level.

To adopt a queued source plan, take its confirmed path and `ref.digest` from
`puni burokrat record list --kind plan --current --json`. Start `plan` with that path in
`supersedes`, the digest in `adopt-digest`, and the accepted goal copied verbatim.
For the read ticket, serialize the body from the indicated records commit, including its
leading and trailing newlines. The successor keeps the accepted scope, work numbers and decisions.

A documented fallback allows the current scoped grant to apply. For a personal hold or an
unexplained historical false flag, the owner answers the personal ticket for the named work.
Their reply includes the predecessor's `digest`, `merges.by` (`puni` to release or `person`
to keep the hold), and their own instruction in `merges.words`.

Retry the same request to recover its linked successor. PUNI checks the accepted work, decision
rounds, goal, size, target and effective settings. If the records revision moved during filing,
check the confirmed path and digest again before restarting. To claim the plan, check out the
records default branch at the selected revision with its upstream configured. Keep both paths
of the status move clear of local changes so the checkout can fast-forward.

Group answerable owner decisions in the first applicable planning ticket. Include the goal and
scope for merge authority and the options, evidence and required-by stage for open choices.
To authorize this plan's merge before acceptance, the owner can reply to its planning ticket
with `merges` containing `by: "puni"` and their own `words`. A committed standing grant permits
checked PR leaves within the accepted goal, scope, repository, branch and paths. Otherwise merge
follows the filed personal decision or defaults to the owner. A pinned merge reservation takes
precedence. Obtain fresh authority for expanded work and bind it to the revised draft.
A risky design waits for the design digest, interview approval waits for the mockup or summary,
and final acceptance waits for the verified draft.
Build review and the gate wait for the exact revision. Discussion caps can end optional rounds
while missing proof or a required decision still needs attention.

Run `puni navigator settings explain plan` or supply `build` or the committed preset path.
Use `--ref REV` to select the records commit, `--size risky` to inspect the risk floor and
`--compare` to preview all three levels. Add `--json` for the member values and their sources.

### Routes

- **Plan a goal or revise a plan.** Follow the planning route above. Supply `supersedes` when revising a plan.
- **Build an accepted plan.** Run `build` with the plan and its journal. Use a
  different model for `score` than for writing the leaves. Follow through to passing checks and
  merged delivery PRs on the plan's target branch. Open and check the PRs, and merge when the
  accepted plan grants merge authority. When it reserves the merge for the owner, report the
  named PR and resume after it lands. Run the requested final review when the build asks for it,
  then resume until the whole gate passes on the reviewed target revision. Report the build
  report's `filed` path after verifying publication.
- **Review code, a record, or a goal.** Run `review`. Discover templates with
  `puni burokrat assess templates`. Stress-test a record with template `stress` and subject
  `records: PATH`. By default publish the checked review or stress record and report its path.
  For an explicit feedback-only request, set `save=off` and return the findings. For custom criteria supply a request JSON
  file with `subject`, `instruction`, and `criteria` containing `id`, `goal`, and optional `guidance`.
- **Preview or apply node changes.** `puni dash ops node list` names the nodes. For preview only
  use `puni dash ops node converge NODE` and return the preview. For apply use `converge` and follow its approval step. A real node's apply needs a passing
  `puni dash ops vm test TYPE` of its type at the commit applied; after it, run
  `puni dash ops node verify NODE`, which also checks a node at any time and only reads.
  Report the verified apply's receipt path after publication.
- **Change `infra/ansible`.** Give each new behaviour a case with a `break`, or a `no_break` saying
  why not. Commit, run `puni dash ops vm test TYPE...` for each type touched, and paste each summary
  into the pull request.
- **Export, file, or check.** Use `puni navigator plan export --format wbs-plan PATH`,
  `puni navigator idea add`, or `puni burokrat check` as appropriate. Use the repository's documented
  gate for a full gate request.

### Starting and resuming runs

Look for a matching state file in the records repository's ignored `dash/runs/` before starting
a run. For a new run, use a private directory there (owner access only) and absolute paths.
Use `dash/runs/<UTC date>-<workflow>-<UUID>/state.sqlite` for `STATE`. Keep SQLite companions
beside it. Pass `journal=<absolute run directory>/leaves` for a build and
`journal=<absolute run directory>/review.json` for a code review. Save the CLI source commit
in `cli-commit` beside the state file so the same definition can be loaded after an upgrade.
Keep these files out of Git.

Start with `puni workflow run NAME --state STATE --input KEY=VALUE`. Repeat the input option as
needed. Inspect and resume with `puni workflow status --state STATE` and
`puni workflow next --state STATE`. If publication fails, keep the state, journal and checked
result. Retry publication in the same run and verify the record on the remote before reporting
its records-relative path.

On `needs_agent`, use the ticket's workspace and follow its instructions, including any request
for a fresh agent. Show tickets for the `person` performer to the user for their reply.
Use `puni workflow submit` for a task reply and `puni workflow sync` after each step linked to a
work item. On `failed`, fix the named issue when possible and continue the same run. On `blocked`,
clear it when the current request and plan authorize the action, then resume. For blockers that
need the owner, report the exact action and preserve the run. Use `puni workflow cancel` only on request. Keep the
state file and its companion files until the result is reported or the owner agrees to drop the run.

### Finishing a run across a workflow upgrade

If the CLI says the workflow changed, keep the original state file, journals and workspace in
place. Use the CLI built from the source revision that created the run. For a source checkout,
open a separate worktree at that commit and invoke its `apps/puni/cli/src/entrypoint.ts` with
Bun from the original workspace. For an older run without a recorded CLI version, the journal's
`startCommit` identifies the starting workspace revision when the CLI came from that checkout.
Confirm the earlier CLI accepts the definition with `puni workflow status --state STATE`.
Continue pending tickets with that CLI and the same absolute state path through the checked
result. Use the terminal outputs from that run. Feedback-only reviews and previews end here.

- For a saved review or stress result, take the existing record from `outputs.filed.path`.
  Preserve its contents and run reference.
- For an apply, use the original run ID and `outputs.commit` for the state revision. Require
  the successful converge check before filing an apply receipt. Confirm the terminal outputs
  include approval, application and verification with zero changes. Project those results into
  the current receipt schema and keep private runtime data in the journal.

Check the records remote for that run's record first. File, check and publish the existing result
with the current tools. Base the candidate on the records default branch and include only the
result. Run `puni burokrat check` in the candidate records checkout. Verify the published record
on the remote default branch before reporting its path. Retry only the filing or publication step
if needed. Never start a fresh review or replay an apply to recover a record.

### Installing this router after delivery

From the delivered revision run `puni burokrat skills install` in the governed workspace.
Compare both `.agents/skills/puni/SKILL.md` and `.claude/skills/puni/SKILL.md` with the shipped
router and rerun the installer to verify it reports current. Reload the agent session to use it.

### Ideas

File an idea with
`puni navigator idea add --title TITLE --topics TOPICS --summary SUMMARY --body-file FILE --asked TEXT --due DATE --condition TEXT`.
Give `--asked` the author's own words, unchanged, so the idea keeps what they meant.
Repeat `--condition` for each checkable go condition. Give the body the sections `## Idea`,
`## Why not now`, and `## When it is a go`.

A plan already fetches due ideas. When a plan reports `ideasDue` or the user asks, run
`puni navigator idea due` for due drafts in `nav/ideas/010-draft/`. Report which conditions hold.
For an idea the owner takes up, use `puni burokrat record status PATH 020-confirmed` and pass PATH as
the plan's `idea` input so filing the accepted plan completes it. For an idea the owner drops, use
`puni burokrat record status PATH 040-completed`. To defer, file it again with a later `--due` and
`--supersedes PATH`.
