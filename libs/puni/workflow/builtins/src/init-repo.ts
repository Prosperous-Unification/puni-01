import type { ServiceCall } from '@puni-monorepo/shared-service';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  blockTask,
  type GraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/**
 * The part of the `puni.*` SDK `init-repo` calls, by the shape it relies on. The app binds the
 * workflow to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface InitRepoSdk {
  readonly burokrat: {
    readonly repo: {
      readonly init: Call<
        { readonly name: string; readonly owner?: string | undefined },
        {
          readonly state: { readonly root: string; readonly url: string };
          readonly records: { readonly root: string; readonly url: string };
        }
      >;
    };
    readonly skills: {
      readonly install: Call<
        Readonly<Record<string, never>>,
        { readonly created: readonly string[] }
      >;
    };
    readonly check: Call<
      Readonly<Record<string, never>>,
      { readonly summary: string; readonly findings: readonly unknown[] }
    >;
  };
}

/** A channel holding the last value written to it, `undefined` until then. */
const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** `init-repo`'s state: puni's channels, the repositories it made, the skills it installed and the check's summary. */
const InitRepoState = Annotation.Root({
  ...puniChannels,
  repositories: latest<{ readonly state: string; readonly records: string }>(),
  installedSkills: latest<readonly string[]>(),
  checkSummary: latest<string>(),
});
type Shape = typeof InitRepoState.State;
type Update = typeof InitRepoState.Update;

/**
 * `init-repo`: creates a governed repository pair in the workspace, installs the PUNI skills in
 * it, and checks it. Run it from the empty directory the system-state repository goes in, with
 * a state file outside it, such as `--state ../init.sqlite`. A check with findings blocks its
 * task, naming the summary; fix what it names and run `next` to check again.
 */
export const initRepo: GraphWorkflow<InitRepoSdk> = {
  name: 'init-repo',
  description: 'Create a governed repository pair here, install the PUNI skills, and check it.',
  inputs: {
    name: { description: "The system's name: its repository, and beside it NAME-records." },
    owner: { description: "The GitHub owner of both (default: puni's own).", optional: true },
  },
  build: (puni) =>
    new StateGraph(InitRepoState)
      .addNode(
        ...runTask<Shape, Update>('init', {
          run: async (state, env) => {
            const { output } = await puni.burokrat.repo.init({
              input: { name: state.puniInputs['name'] ?? '', owner: state.puniInputs['owner'] },
              env,
            });
            return { repositories: { state: output.state.url, records: output.records.url } };
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('skills', {
          run: async (_state, env) => {
            const { output } = await puni.burokrat.skills.install({ input: {}, env });
            return { installedSkills: output.created };
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('check', {
          run: async (_state, env) => {
            const { output } = await puni.burokrat.check({ input: {}, env });
            if (output.findings.length > 0) {
              blockTask(
                `the check found findings: ${output.summary}, ${String(output.findings.length)} findings`,
              );
            }
            return { checkSummary: output.summary };
          },
        }),
      )
      .addEdge(START, 'init')
      .addEdge('init', 'skills')
      .addEdge('skills', 'check')
      .addEdge('check', END),
};
