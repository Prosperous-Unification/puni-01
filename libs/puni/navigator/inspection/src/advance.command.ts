import { constant, message, object, option, string } from '@optique/core';
import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { InspectionCommands } from './contract';

/** `advance --input JSON`: take one reply of an inspection. */
export const advanceParser = object({
  kind: constant('navigator inspection advance'),
  input: option('--input', string({ metavar: 'JSON' }), {
    description: message`The inspection, the reply, its stamp and the time, as one JSON object.`,
  }),
});

/**
 * Prints the next inspection and where it leads as JSON, or what the reply must change, then exit
 * code 1. A workflow calls the service instead; the command line is for looking at one step.
 */
export const advanceCommand: InspectionCommands['navigator inspection advance'] = {
  input: ({ input }) => {
    const parsed = parseJson(input);
    if ('problem' in parsed) return refuseCall(`--input ${parsed.problem}`);
    const { value } = parsed;
    if (!isRecord(value)) return refuseCall('--input is not a JSON object');
    const { inspection, reply, stamp, at } = value;
    return { inspection, reply, stamp, at };
  },
  print: (output, io) => {
    io.stdout(`${JSON.stringify(output, null, 2)}\n`);
    return output.kind === 'advanced' ? 0 : 1;
  },
};
