import type { ServiceCall } from '@puni-monorepo/shared-service';
import { blockTask, type WorkflowDefinition } from '@puni-monorepo/shared-workflow';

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

/**
 * `init-repo`: creates a governed repository pair in the workspace, installs the PUNI skills in
 * it, and checks it. Run it from the empty directory the system-state repository goes in, with
 * a state file outside it, such as `--state ../init.json`. A check with findings blocks its task,
 * naming the summary; fix what it names and run `next` to check again.
 */
export const initRepo: WorkflowDefinition<InitRepoSdk> = {
  name: 'init-repo',
  description: 'Create a governed repository pair here, install the PUNI skills, and check it.',
  inputs: {
    name: { description: "The system's name: its repository, and beside it NAME-records." },
    owner: { description: "The GitHub owner of both (default: puni's own).", optional: true },
  },
  tasks: {
    init: {
      run: async ({ puni, inputs, env }) => {
        const { output } = await puni.burokrat.repo.init({
          input: { name: inputs['name'] ?? '', owner: inputs['owner'] },
          env,
        });
        return { state: output.state.url, records: output.records.url };
      },
    },
    skills: {
      needs: ['init'],
      run: async ({ puni, env }) => {
        const { output } = await puni.burokrat.skills.install({ input: {}, env });
        return { installed: output.created };
      },
    },
    check: {
      needs: ['skills'],
      run: async ({ puni, env }) => {
        const { output } = await puni.burokrat.check({ input: {}, env });
        if (output.findings.length > 0) {
          blockTask(
            `the check found findings: ${output.summary}, ${String(output.findings.length)} findings`,
          );
        }
        return { summary: output.summary };
      },
    },
  },
};
