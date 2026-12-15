import {
  mockupDigest,
  mockupProblem,
  mockupReplySchema,
  type PuniMockup,
  riskyBelow,
  riskyFrom,
} from '@puni-monorepo/shared-plan';
import {
  judgeCandidates,
  needsOwner,
  nextPointId,
  planCriteria,
  pointsWith,
  type PuniWorkflowPoint,
  rankedForOwner,
  rankedPoints,
  relatedCandidate,
  relationProblems,
} from '@puni-monorepo/shared-points';
import { createAgentTask } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { requireKept } from './closing';
import followStep from './plan-follow.md' with { type: 'text' };
import {
  acceptReply,
  idsOf,
  judgeAtRunPin,
  type PuniPlanRunState,
  type PuniPlanRunTask,
  type PuniPlanRunUpdate,
  type PuniPlanSdk,
  valuesOf,
} from './plan-run';
import { hostRoots, refusedReply } from './reply-round';
import { stepText } from './step-text';

/** The most questions a run made together shows the person in one round of its interview. */
const questionsPerRound = 4;

/** `ask`'s questions: owner-waiting points, blockers first; together: four weightiest unseen. */
export function questionsOf(state: PuniPlanRunState): readonly PuniWorkflowPoint[] {
  const ranked = rankedForOwner(state.points, { impact: riskyFrom, p: riskyBelow });
  if (valuesOf(state).together !== true) return ranked;
  const shown = new Set(state.shown ?? []);
  return ranked.filter(({ id }) => !shown.has(id)).slice(0, questionsPerRound);
}

const followReply = type({
  '+': 'reject',
  understanding: 'string > 0',
  assumed: 'string[]',
  shows: type({ '+': 'reject', kind: "'screen' | 'command'", name: 'string > 0' }).array(),
  points: relatedCandidate.array(),
  'merges?': { '+': 'reject', by: "'puni' | 'person'", words: 'string > 0' },
});

/** What follow says beside the questions, typed here as the summary and the mockup step read it. */
const understandingText =
  'Reply also with `understanding`, what PUNI now understands of the work, in a few sentences the person can read; `assumed`, each thing PUNI takes for granted that nobody said, one to an entry; and `shows`, each screen (`kind` `screen`) and each command (`kind` `command`) the work shows the person, by `name`, or an empty list where it shows nothing, as infrastructure and internals do: then the person reads a written summary in place of a mockup. Where `change` is in your input, the person read that summary and asked for it: take it into the understanding, the assumptions and the questions it opens, and name in `shows` what is to be shown after all where they asked to see something.';

/** After each round of answers, once before the first, and after a change asked of the summary: the questions they open. */
export function createFollowTask(puni: PuniPlanSdk): PuniPlanRunTask {
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof followReply>('follow', {
    profileHint: 'propose',
    instructions: stepText(`${followStep.trimEnd()}\n\n${understandingText}\n`, [
      'readOnly',
      'filePaths',
      'privateReply',
    ]),
    input: (state) => ({
      ...(state.change === undefined ? {} : { change: state.change }),
      goal: state.puniInputs['goal'],
      facts: state.facts ?? [],
      criteria: planCriteria,
      firstId: nextPointId(state.points),
      round: state.asked ?? 0,
      answers: rankedPoints(state.points.filter(({ resolution }) => resolution?.by === 'owner')),
      questions: rankedPoints(state.points.filter(needsOwner)),
    }),
    reply: {
      schema: followReply,
      judge: judgeAtRunPin(puni, 'follow', (reply, state, { made }) => {
        const { points, merges, understanding, assumed, shows } = reply;
        const judged = judgeCandidates(points, idsOf(planCriteria));
        if (judged.problem !== undefined) return refusedReply('candidates', judged.problem);
        const added = pointsWith(state.points, points);
        const unrelated = relationProblems(added);
        if (unrelated.length > 0) return refusedReply('relations', unrelated.join('; '));
        return acceptReply({
          points: added,
          followed: state.asked ?? 0,
          ...{ understanding, assumed, shows, change: undefined },
          authors: [made],
          ...(merges === undefined ? {} : { merges }),
        });
      }),
    },
    then: 'route',
  });
}

const mockupText = stepText(
  "You drive this run, and the person looks at what you make: make what is in `shows`. Put each screen on a Claude Design canvas of the person's own, and publish it there. Install the design system with puni dash ui design-system: it is the canvas's `ds/` folder, which you do not copy, and every artboard loads the system's react19.js before the canvas runtime support.js, so the canvas runs React 19. Name each artboard with plain letters, `NAME.dc.html`, and link the screens to one another so the person can click through them. Then read canvas.json and the artboards of the version you published back into files, each named by its path below the canvas's `project/`, and nothing under `ds/`. Write each command as a pretend session under `sessions/`: what is typed and exactly what is printed, with an error among them. Reply with `files`, each with its `name` and `text`; `canvas`, where there are screens: its `artifact`, the `version` you published and `kit`, the commit puni dash ui design-system wrote in `meta.ref` of the system's tokens.json; and `changed`, from the second round on, saying what this round changed. `last` is the round the person saw last, and `feedback` what they asked to change in it. Gather the person's comments on the canvas and what they say in chat into feedback, which you pass on at feel. Decide nothing for them: the choices and who merges are theirs, at feel.",
  ['privateReply'],
);

/**
 * Makes a round of the mockup: the first where follow named something to show, then one for each
 * change the person asks. Its files are judged by {@link mockupProblem} against what follow named,
 * before anything else; no choice and no decision of the person is in its input.
 */
export function createMockupTask(puni: PuniPlanSdk): PuniPlanRunTask {
  const judged = judgeAtRunPin(puni, 'mockup', (reply: PuniMockup, state) => {
    const last = state.mockupRound;
    if (last !== undefined && reply.changed === undefined) {
      return refusedReply('unchanged', 'a round after the first says in changed what it changed');
    }
    const digest = mockupDigest(reply);
    if (digest === last?.digest) {
      return refusedReply(
        'no-change',
        'the files and versions are those of the last round, whatever changed says; change what the feedback asks',
      );
    }
    return acceptReply({
      mockupRound: { ...reply, digest, round: (last?.round ?? 0) + 1 },
      change: undefined,
    });
  });
  return createAgentTask<PuniPlanRunState, PuniPlanRunUpdate, typeof mockupReplySchema>('mockup', {
    pin: 'handOut',
    instructions: mockupText,
    input: (state) => ({
      goal: state.puniInputs['goal'],
      understanding: state.understanding,
      assumed: state.assumed ?? [],
      shows: state.shows ?? [],
      round: (state.mockupRound?.round ?? 0) + 1,
      ...(state.mockupRound === undefined ? {} : { last: state.mockupRound }),
      ...(state.change === undefined ? {} : { feedback: state.change }),
    }),
    reply: {
      schema: mockupReplySchema,
      judge: (reply, state, env, made) => {
        const roots = hostRoots(requireKept(state.repositories, 'repositories'), env);
        const problem = mockupProblem(reply, roots, state.shows);
        return problem === undefined
          ? judged(reply, state, env, made)
          : Promise.resolve(refusedReply('mockup', problem));
      },
    },
    then: 'route',
  });
}
