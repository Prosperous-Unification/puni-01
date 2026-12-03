import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import { agentTask, type GraphWorkflow, puniChannels } from '@puni-monorepo/shared-workflow';
import planInspect from './plan-inspect.md' with { type: 'text' };
import planStressTestStep from './plan-stress-test.md' with { type: 'text' };
import { stepText } from './step-text';

const stressReply = type({ '+': 'reject', report: 'string > 0' });

/** `plan-stress-test`'s state: puni's channels and the report. */
const StressState = Annotation.Root({
  ...puniChannels,
  report: Annotation<string | undefined>({ reducer: (_, next) => next, default: () => undefined }),
});

/** `plan-stress-test`: an agent's report on a goal or draft plan against the repository; it files nothing. */
export const planStressTest: GraphWorkflow<object> = {
  name: 'plan-stress-test',
  description: 'Stress-test a goal or draft plan against the repository, filing nothing.',
  inputs: { subject: { description: 'The goal or draft plan, or the path of one.' } },
  build: () =>
    new StateGraph(StressState)
      .addNode(
        ...agentTask<typeof StressState.State, typeof StressState.Update, typeof stressReply>(
          'inspect',
          {
            instructions: `${stepText(planInspect)}\n${stepText(planStressTestStep)}`,
            input: ({ puniInputs }) => ({ subject: puniInputs['subject'] }),
            reply: {
              schema: stressReply,
              judge: ({ report }) => Promise.resolve({ kind: 'accepted', update: { report } }),
            },
            then: END,
          },
        ),
      )
      .addEdge(START, 'inspect'),
};
