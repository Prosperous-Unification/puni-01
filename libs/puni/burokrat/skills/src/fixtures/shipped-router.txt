---
name: puni
description: Use for every request in a PUNI-governed repository; a hook there loads it before each prompt. Use when asked to create or revise a plan in a PUNI-governed repository and publish the plan. Use when asked to build, implement, add, make or ship something and carry it through plan, build and review to merged, deployed work. Also use to build an accepted plan, review or stress-test work, file a record, operate a node, or select or resume a workflow, and whenever the user invokes PUNI.
puni-doc-type: product
---

# PUNI

## Routing protocol

Use the host's tools for the current request. If it needs a capability the host lacks, name it.

1. Identify the outcome, target, and scope. Any request that changes the repository, records or a
   node runs a workflow, however small. Act directly only on a question that changes nothing,
   saying none fits. For a workflow, honor an explicit choice after checking it against the
   current catalog.
   Otherwise choose the workflow whose described outcome fits the request. If only help is requested,
   describe the available routes without starting a run.
2. Discover matching active runs when relevant. Use the supplied run reference or ask for it if
   discovery is unavailable. Inspect the existing run and reuse its state unless the user asks for a
   new run. Unless the request runs away from keyboard, ask a focused question if the choice affects
   the outcome or a required input is missing.
   If there is no matching workflow, say so.
3. Follow the run's instructions and keep its state across steps. Leave owner decisions and approvals
   to the owner, unless the run's settings delegate them. On failure, recover in the same run when possible. On a blocker, report it with
   the run reference. On completion, report the requested result. Chain another workflow only when
   the request calls for it and its prerequisites are met.

## PUNI CLI

Discover workflows and inputs with `puni workflow list --json` and `puni workflow describe NAME`.
Use the live catalog for repository-defined workflows as well as these built-in routes.

### Building something

A request to build, implement, add, make or ship something is a build, not a code edit. It runs
away from keyboard (AFK) by default: one chain, start to finish, with no question to the user.

1. **Plan.** Without an accepted plan for it, run `plan` with
   `settings-preset=nav/settings/plan/afk.json` and the request as the goal, saying in the goal
   that its build may merge. The run decides the user's points for them and waives their
   acceptance, unless a point it decided has impact `autonomy.accept.ownerAt` or more with
   confidence below `autonomy.accept.agentFrom`, it left a point open for them (irreversible, or
   with no recommendation), the plan is risky, or its budget is spent. Then the plan waits for the
   user: stop the chain there and report those points with their impact and confidence. If the
   filed plan says "Its owner merges", report the PRs for the user to merge. An accepted plan that
   already covers the request is reused.
2. **Build.** Run `build` on that plan, as described below.
3. **Review.** The build runs the final review. If it ran none, run `review` on the merged result
   and fix what it finds in the same chain.
4. **Deliver.** Carry the work to production, below.

The build is done only when all of these hold:

- Every delivery PR is merged into `main`, or the plan's target branch, with its checks passing.
  Work that exists only in a local checkout or worktree is not delivered: commit it, push it, open
  the PR and merge it. An open PR, a pushed branch or a passing local gate is not done.
- Each leaf's tests pass and the whole gate passes on the reviewed target revision. Verify that
  the build report and completed plan are committed on the records remote's default branch.
- What the change ships runs in production where the repository has a route there: apply each
  changed node with `converge`, through its tests and approval step, and run any documented deploy.
- Where it ships as a service or app with no deploy route, or the deploy waits on the owner, its
  production image is built from `main` and its reference reported. A plan for a deployable change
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
and use the workflow defaults otherwise. The
user is asked only about points the run cannot settle: an agent settles a point whose recommended
option is reversible, at impact below `stress.ownerAt` and confidence `stress.agentFrom` or more; a
point below `stress.minImpact`, or below `stress.minConfidence` and `stress.ownerAt`, is only
noted. Show each question with its impact, options and recommendation.

### Settings

The cut-offs live in the records repository's `nav/settings/plan/`: `afk.json`, which must be
committed on its default branch since it hands the user's decisions away, and `interactive.json`.
The user tunes them there. Without `afk.json` a build cannot run away from keyboard: report that,
and plan with the user instead.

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
