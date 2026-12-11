---
name: puni
description: Use when asked to build, implement, add, make or ship something in a PUNI-governed repository, however small it sounds, and carry it through plan, build and review to merged, deployed work. Also use to plan work, build an accepted plan, review or stress-test work, file a record, operate a node, or select or resume a workflow, and whenever the user invokes PUNI.
puni-doc-type: product
---

# PUNI

## Routing protocol

Use the host's tools for the current request. If it needs a capability the host lacks, name it.

1. Identify the outcome, target, and scope. Use a direct action for a request that needs no workflow.
   For a workflow, honor an explicit choice after checking it against the current catalog.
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

### Planning with the user

A request to plan with the user, such as "let's plan for ...", runs `plan` with
`settings-preset=nav/settings/plan/interactive.json` when the records repository holds that file,
and with no preset otherwise, then stops at the filed plan unless the user asks to build it. The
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

- **Plan a goal or revise a plan.** Run `plan`. Inspect candidate runs in the records repository's
  `dash/runs/` and offer to resume or drop a matching run.
- **Build an accepted plan.** Run `build` with the plan and a journal outside the checkout. Use a
  different model for `score` than for writing the leaves. Follow through to passing checks and
  merged delivery PRs on the plan's target branch. Open and check the PRs, and merge when the
  accepted plan grants merge authority. When it reserves the merge for the owner, report the
  named PR and resume after it lands. Run the requested final review when the build asks for it,
  then resume until the whole gate passes on the reviewed target revision. Report the build
  report's `filed` path only when the workflow is done.
- **Review code, a record, or a goal.** Run `review`. Discover templates with
  `puni burokrat assess templates`. Stress-test a record with template `stress` and subject
  `records: PATH`. For feedback only, set `save=off`. For custom criteria supply a request JSON
  file with `subject`, `instruction`, and `criteria` containing `id`, `goal`, and optional `guidance`.
  Keep the journal outside the checkout.
- **Preview or apply node changes.** `puni dash ops node list` names the nodes. For preview only
  use `puni dash ops node converge NODE`. For apply use `converge` and follow its approval step. A real node's apply needs a passing
  `puni dash ops vm test TYPE` of its type at the commit applied; after it, run
  `puni dash ops node verify NODE`, which also checks a node at any time and only reads.
- **Change `infra/ansible`.** Give each new behaviour a case with a `break`, or a `no_break` saying
  why not. Commit, run `puni dash ops vm test TYPE...` for each type touched, and paste each summary
  into the pull request.
- **Export, file, or check.** Use `puni navigator plan export --format wbs-plan PATH`,
  `puni navigator idea add`, or `puni burokrat check` as appropriate. Use the repository's documented
  gate for a full gate request.

Start with `puni workflow run NAME --state STATE --input KEY=VALUE`. Repeat the input option as
needed. For planning, use `dash/runs/<UTC date>-plan-<UUID>.sqlite` in the records repository and
keep the run files ignored. For other workflows use a private temporary directory outside the
checkout. Resume with `puni workflow status --state STATE` and `puni workflow next --state STATE`.

On `needs_agent`, use the ticket's workspace and follow its instructions, including any request
for a fresh agent. Show tickets for the `person` performer to the user for their reply.
Use `puni workflow submit` for a task reply and `puni workflow sync` after each step linked to a
work item. On `failed`, fix the named issue when possible and continue the same run. On `blocked`,
clear it when the current request and plan authorize the action, then resume. For blockers that
need the owner, report the exact action and preserve the run. Use `puni workflow cancel` only on request. Keep the
state file and its companion files until the result is reported or the owner agrees to drop the run.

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
