import { refuseCall, type Services } from '@puni-monorepo/shared-service';
import { advance } from './advance';
import type { IntentLeaves } from './contract';

/**
 * The service of the intent group. `navigator intent advance` takes one reply and reads nothing; an
 * intent, a stamp or a time it cannot use is refused.
 */
export function createIntentServices(): Services<IntentLeaves> {
  return {
    'navigator intent advance': {
      name: 'navigator intent advance',
      run: ({ input }) =>
        Promise.resolve().then(() => {
          const answer = advance(input);
          return answer.kind === 'fault' ? refuseCall(answer.reason) : { output: answer };
        }),
    },
  };
}
