import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import type { PuniTaskWbsStep } from './contract';
import { describeInside, type PuniWorkflowGraph } from './graph-description';
import type { PuniGraphChannelsState, PuniGraphTask } from './graph-tasks';
import { checkedRoutes } from './task-routes';
import { reportingFailures } from './task-failure';

/** Runs the subgraph inside a node rather than adding it as one, so the parent's appending channels are never appended twice. `input` must be pure. */
export function createSubgraphTask<
  State extends PuniGraphChannelsState,
  Update,
  ChildInput,
  ChildState,
>(
  id: string,
  spec: {
    readonly step?: PuniTaskWbsStep | undefined;
    readonly graph: Omit<PuniWorkflowGraph, 'compile'> & {
      compile(): {
        invoke(input: ChildInput, config: LangGraphRunnableConfig): Promise<ChildState>;
      };
    };
    readonly input: (state: State) => ChildInput;
    readonly output: (child: ChildState, state: State) => Update;
  },
): PuniGraphTask<State, Update> {
  const compiled = spec.graph.compile();
  return [
    id,
    reportingFailures(id, async (state: State, config) =>
      checkedRoutes(id, spec.output(await compiled.invoke(spec.input(state), config), state), []),
    ),
    {
      metadata: {
        puni: {
          kind: 'subgraph',
          ...(spec.step === undefined ? {} : { step: spec.step }),
          inside: describeInside(spec.graph),
        },
      },
    },
  ];
}
