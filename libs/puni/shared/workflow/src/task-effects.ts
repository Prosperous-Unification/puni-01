import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import { executionKeyOf, roundContextOf } from './agent-rounds';
import { refuseOutsideEngine, refuseWorkflow } from './failures';

/** Provider observation for an action that may already have reached its destination. */
export type PuniEffectObservation<Result> =
  | { readonly kind: 'found'; readonly value: Result }
  | { readonly kind: 'retry_safe' }
  | { readonly kind: 'uncertain'; readonly reason: string };

/** A workflow-supplied external action with an independently verifiable identity. */
export interface PuniTaskEffect<Result> {
  readonly name: string;
  /** Include the provider and every parameter that identifies the intended effect. */
  readonly identity: string;
  readonly decode: (value: unknown) => Result;
  readonly observe: (key: string) => Promise<PuniEffectObservation<Result>>;
  /** Use the same key on every dispatch. Only retry when the provider can make that safe. */
  readonly apply: (key: string) => Promise<Result>;
}

/** Effects reuse the run store's lease-fenced intent and result writes. */
export interface PuniTaskEffects {
  perform<Result>(effect: PuniTaskEffect<Result>): Promise<Result>;
}

export function taskEffectsOf(config: LangGraphRunnableConfig): PuniTaskEffects {
  return {
    async perform<Result>(effect: PuniTaskEffect<Result>): Promise<Result> {
      const context = roundContextOf(config);
      if (context === undefined)
        return refuseOutsideEngine('a recoverable action must run through the workflow engine');
      const { runId, holder, journal } = context;
      const executionKey = `effect:${executionKeyOf(config)}:${encodeURIComponent(effect.name)}`;
      const pins = { executionKey, tryNumber: 1, holder };
      const retained = (await journal.tries(runId, executionKey)).at(0);
      const intent = { effect: effect.identity };
      if (retained === undefined) {
        if (!(await journal.begin(runId, { ...pins, entry: intent })))
          return refuseWorkflow('the run lost its lease while reserving the external action');
      } else {
        const { entry } = retained;
        if (
          entry === null ||
          typeof entry !== 'object' ||
          !('effect' in entry) ||
          entry.effect !== effect.identity
        )
          return refuseWorkflow('the external action identity changed on resume');
        if (retained.finished) {
          if (!('value' in entry)) return refuseWorkflow('the external action result is missing');
          return effect.decode(entry.value);
        }
      }

      const key = `${runId}/${executionKey}`;
      const observed = await effect.observe(key);
      if (observed.kind === 'uncertain') return refuseWorkflow(observed.reason);
      config.signal?.throwIfAborted();
      if (
        observed.kind === 'retry_safe' &&
        !(await journal.write(runId, { ...pins, entry: intent }))
      )
        return refuseWorkflow('the run lost its lease before dispatching the external action');
      config.signal?.throwIfAborted();
      const value = effect.decode(
        observed.kind === 'found' ? observed.value : await effect.apply(key),
      );
      if (!(await journal.write(runId, { ...pins, entry: { ...intent, value }, finished: true })))
        return refuseWorkflow('the run lost its lease while recording the external action');
      return value;
    },
  };
}
