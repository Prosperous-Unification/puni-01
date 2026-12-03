import {
  choice,
  constant,
  flag,
  integer,
  message,
  object,
  option,
  optional,
  string,
  withDefault,
} from '@optique/core';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { OwnerEntry } from './answer-entries';
import type { AnswerRequest, InspectionCommands } from './contract';

/**
 * `answer --state FILE --id ID --ticket N` with one of `--question Q --version N (--choice OPTION |
 * --other TEXT) [--note TEXT]`, `--question Q --version N --defer`, or `--finish VERDICT --reason
 * TEXT`: keep one thing the owner said.
 */
export const answerParser = object({
  kind: constant('navigator inspection answer'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`The state file of the run; the answers are kept beside it.`,
  }),
  id: option('--id', string({ metavar: 'ID' }), {
    description: message`A new id for this answer; the same thing under the same id changes nothing.`,
  }),
  ticket: option('--ticket', integer({ metavar: 'N', min: 1 }), {
    description: message`The ticket the owner answers from.`,
  }),
  question: optional(
    option('--question', string({ metavar: 'ID' }), {
      description: message`The question that is answered or deferred.`,
    }),
  ),
  version: optional(
    option('--version', integer({ metavar: 'N', min: 1 }), {
      description: message`The version of the question the ticket showed.`,
    }),
  ),
  choice: optional(
    option('--choice', string({ metavar: 'OPTION' }), {
      description: message`The option the owner chose.`,
    }),
  ),
  other: optional(
    option('--other', string({ metavar: 'TEXT' }), {
      description: message`The owner's own answer, instead of an option.`,
    }),
  ),
  note: optional(
    option('--note', string({ metavar: 'TEXT' }), {
      description: message`What the owner said beside the answer.`,
    }),
  ),
  defer: withDefault(
    flag('--defer', { description: message`The owner leaves the question open.` }),
    false,
  ),
  finish: optional(
    option('--finish', choice(['proceed', 'reject', 'abandon'] as const, { metavar: 'VERDICT' }), {
      description: message`The owner is done, with this verdict.`,
    }),
  ),
  reason: optional(
    option('--reason', string({ metavar: 'TEXT' }), {
      description: message`Why the owner finishes so.`,
    }),
  ),
});

/** The entry of a `request` that finishes the interview with `verdict`. */
function readFinish(request: AnswerRequest, verdict: 'proceed' | 'reject' | 'abandon'): OwnerEntry {
  const { id, ticket, reason, question, version, choice: chosen, other, note, defer } = request;
  const answered = [question, version, chosen, other, note].some((given) => given !== undefined);
  if (answered || defer) return refuseCall('--finish is given without an answer');
  if (reason === undefined) return refuseCall('--finish needs --reason');
  return { id, ticket, kind: 'finish', verdict, reason };
}

/** The entry `request` gives; options that do not go together are refused. */
function readEntry(request: AnswerRequest): OwnerEntry {
  const { id, ticket, question, version, choice: chosen, other, note, defer, finish } = request;
  if (finish !== undefined) return readFinish(request, finish);
  if (request.reason !== undefined) return refuseCall('--reason is given with --finish');
  if (question === undefined || version === undefined) {
    return refuseCall('give --question and --version, or --finish');
  }
  if ([chosen !== undefined, other !== undefined, defer].filter(Boolean).length !== 1) {
    return refuseCall('give exactly one of --choice, --other and --defer');
  }
  if (defer) {
    if (note !== undefined) return refuseCall('--note is given with --choice or --other');
    return { id, ticket, kind: 'defer', question, version };
  }
  return {
    id,
    ticket,
    kind: 'answer',
    question,
    version,
    ...(chosen === undefined ? {} : { choice: chosen }),
    ...(other === undefined ? {} : { other }),
    ...(note === undefined ? {} : { note }),
  };
}

/**
 * Keeps the answer, then prints as JSON whether it is new and the reply to submit, which holds every
 * answer kept. The owner may be told it was taken once this has printed.
 */
export const answerCommand: InspectionCommands['navigator inspection answer'] = {
  input: (request) => ({ state: request.state, entry: readEntry(request) }),
  print: (output, io) => {
    io.stdout(`${JSON.stringify(output, null, 2)}\n`);
    return 0;
  },
};
