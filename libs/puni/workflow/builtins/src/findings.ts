import { CallRefused, type ServiceCall } from '@puni-monorepo/shared-service';
import { blockTask, type WorkflowDefinition } from '@puni-monorepo/shared-workflow';
import reviewStep from './findings-review.md' with { type: 'text' };

/** The review step's instructions as an agent reads them: the file without its front matter. */
const instructions = reviewStep.replace(/^---\n[\s\S]*?\n---\n+/u, '');

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** A review task as the review answers it: its step, and what the step needs. */
interface ReviewTask {
  readonly kind: string;
}

/**
 * The part of the `puni.*` SDK `findings` calls, by the shape it relies on. The app binds the
 * workflow to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface FindingsSdk {
  readonly burokrat: {
    readonly review: {
      readonly start: Call<
        | { readonly request: string; readonly state: string }
        | { readonly requested: unknown; readonly state: string },
        ReviewTask
      >;
      readonly submit: Call<{ readonly state: string; readonly response: unknown }, ReviewTask>;
      readonly file: Call<
        {
          readonly state: string;
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
        },
        { readonly path: string; readonly findings: readonly unknown[] }
      >;
    };
    readonly check: Call<
      { readonly repo: 'system-records' },
      { readonly summary: string; readonly findings: readonly unknown[] }
    >;
  };
}

/** The inputs every review workflow takes, beside those that make its request. */
const recordInputs = {
  journal: { description: 'Where the review keeps its journal, outside the checkout.' },
  title: { description: 'The title of the findings record.' },
  topics: { description: 'The comma-separated topics of the findings record.' },
  summary: { description: 'The one-line summary of the findings record.' },
};

/**
 * A workflow running a findings review as `puni burokrat review` runs one, with the review's
 * steps handed to an agent one at a time. It starts the review from the request `requestOf`
 * makes of the run's inputs, its journal at `journal`; then the `review` agent task is handed
 * each discovery, compare and score task in turn, its replies submitted to the review, a refused
 * one naming why; then it files the scored findings in the records repository and checks that
 * repository, a check with findings blocking the run until they are fixed.
 */
function reviewWorkflow(options: {
  readonly name: string;
  readonly description: string;
  readonly inputs: WorkflowDefinition<FindingsSdk>['inputs'];
  readonly requestOf: (
    inputs: Readonly<Record<string, string>>,
  ) => { readonly request: string } | { readonly requested: unknown };
}): WorkflowDefinition<FindingsSdk> {
  return {
    name: options.name,
    description: options.description,
    inputs: { ...options.inputs, ...recordInputs },
    tasks: {
      start: {
        run: async ({ puni, inputs, env }) =>
          (
            await puni.burokrat.review.start({
              input: { ...options.requestOf(inputs), state: inputs['journal'] ?? '' },
              env,
            })
          ).output,
      },
      review: {
        needs: ['start'],
        agent: {
          instructions,
          input: ({ outputs }) => outputs['start'],
          reply: {
            schema: {
              type: 'object',
              properties: { kind: { enum: ['discover', 'compare', 'score'] } },
              required: ['kind'],
            },
            judge: async (reply, { puni, inputs, env }) => {
              try {
                const { output: next } = await puni.burokrat.review.submit({
                  input: { state: inputs['journal'] ?? '', response: reply },
                  env,
                });
                return next.kind === 'complete'
                  ? { kind: 'accepted', value: { complete: true } }
                  : { kind: 'again', input: next };
              } catch (cause) {
                if (cause instanceof CallRefused) return { kind: 'refused', reason: cause.message };
                throw cause;
              }
            },
          },
        },
      },
      file: {
        needs: ['review'],
        run: async ({ puni, inputs, env }) =>
          (
            await puni.burokrat.review.file({
              input: {
                state: inputs['journal'] ?? '',
                title: inputs['title'] ?? '',
                topics: inputs['topics'] ?? '',
                summary: inputs['summary'] ?? '',
              },
              env,
            })
          ).output,
      },
      check: {
        needs: ['file'],
        run: async ({ puni, env }) => {
          const { output } = await puni.burokrat.check({ input: { repo: 'system-records' }, env });
          if (output.findings.length > 0) {
            blockTask(
              `the records check found findings: ${output.summary}, ${String(output.findings.length)} findings`,
            );
          }
          return { summary: output.summary };
        },
      },
    },
  };
}

/** `findings`: a findings review against the criteria of a review request file. */
export const findings = reviewWorkflow({
  name: 'findings',
  description:
    'Review the repository against criteria with fresh agents, and file the scored findings.',
  inputs: { request: { description: 'The review request JSON file, as review start reads it.' } },
  requestOf: (inputs) => ({ request: inputs['request'] ?? '' }),
});

/**
 * `assessment`: a findings review against a versioned assessment template, as
 * `puni burokrat assess templates` lists them, `id@version` or the `id` alone for its latest.
 */
export const assessment = reviewWorkflow({
  name: 'assessment',
  description:
    'Assess the repository against a versioned template with fresh agents, and file the findings.',
  inputs: {
    template: { description: 'The template, as id@version or id for its latest version.' },
    subject: { description: 'What the assessment covers.' },
    instruction: { description: 'What the reviewers are asked to do.' },
  },
  requestOf: (inputs) => {
    const [id = '', version] = (inputs['template'] ?? '').split('@');
    return {
      requested: {
        subject: inputs['subject'] ?? '',
        instruction: inputs['instruction'] ?? '',
        template: version === undefined ? { id } : { id, version },
      },
    };
  },
});
