import { constant, message, object, option, string } from '@optique/core';
import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { IntentCommands } from './contract';

/** `advance --input JSON`: take one reply of an intent. */
export const advanceParser = object({
  kind: constant('navigator intent advance'),
  input: option('--input', string({ metavar: 'JSON' }), {
    description: message`The intent, the reply, its stamp and the time, as one JSON object.`,
  }),
});

/**
 * Prints the next intent and where it leads as JSON, or what the reply must change, then exit
 * code 1. A workflow calls the service instead; the command line is for looking at one step.
 */
export const advanceCommand: IntentCommands['navigator intent advance'] = {
  input: ({ input }) => {
    const parsed = parseJson(input);
    if ('problem' in parsed) return refuseCall(`--input ${parsed.problem}`);
    const { value } = parsed;
    if (!isRecord(value)) return refuseCall('--input is not a JSON object');
    const { intent, reply, stamp, at } = value;
    return { intent, reply, stamp, at };
  },
  print: (output, io) => {
    io.stdout(`${JSON.stringify(output, null, 2)}\n`);
    return output.kind === 'advanced' ? 0 : 1;
  },
};
