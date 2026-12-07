---
puni-doc-type: wiki-page
title: Decision graphs of a plan's points
read-when: relating a plan's points to one another, or finding what changing one decision reaches
---

# Decision graphs of a plan's points

A point may hold [relations](../../libs/puni/shared/points/src/relations.ts#relationKinds) to
other points of the same plan, each with a `why`. They are kept on the point, so the digests that
accept a plan cover them, and a plan holds them from data version 3.

| Kind        | The point                                       | When the other changes |
| ----------- | ----------------------------------------------- | ---------------------- |
| `assumes`   | holds only while the other's `option` is chosen | reopened, scored again |
| `refines`   | narrows what the other decided                  | flagged for review     |
| `conflicts` | its `option` and the other's `toOption` exclude | flagged for review     |
| `informs`   | takes the other as evidence                     | flagged for review     |
| `precedes`  | is asked after the other                        | nothing                |

[`affectedBy`](../../libs/puni/shared/points/src/relations.ts#affectedBy) walks a change: a
reopened point's own change goes on, a flagged one stops there, and a relation that names an
option is touched only when that option stops or starts being chosen. A plan's requirements and
components name the points they rest on, and
[`reachOf`](../../libs/puni/shared/plan/src/decision-reach.ts#reachOf) goes from the points reached
to those parts and to the leaves that trace them, with their days. For a filed plan,
`puni navigator plan impact --point f-2 [--option b] PATH` prints it, and the plan's body shows its
decision graph.

In a run of `plan`, the `explore` agent may give a point its relations, and a reply whose relation
names a missing point or option is refused. When the owner decides a point anew at `ask` or
`review`, [`followChanges`](../../libs/puni/shared/points/src/relations.ts#followChanges) reopens
the points that assume it, which the owner is then shown under `needsYou`, and lists the points it
reaches otherwise under `toLookAtAgain` at `review`. At `review` the owner may add relations (`relate`) or take them away (`unrelate`) when sending the draft back; [`editRelations`](../../libs/puni/shared/points/src/relations.ts#editRelations) checks them.

Each point of a run keeps its [`statusOf`](../../libs/puni/shared/points/src/point.ts#statusOf), the
round of the run that added it (`addedIn`) and the round whose reply resolved it
(`resolution.round`). A filed plan names its run, so plan, run, rounds and points link up. From data
version 5 [`judgeForm2`](../../libs/puni/shared/plan/src/form-2-checks.ts#judgeForm2) refuses a
status the point's other fields do not make, and a round the plan does not hold.
