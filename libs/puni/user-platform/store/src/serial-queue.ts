import { settled } from '@puni-monorepo/shared-failures';

export interface PuniSerialQueue {
  /** Starts `work` once everything held before it has settled. */
  hold<T>(work: () => Promise<T>): Promise<T>;
}

export function createSerialQueue(): PuniSerialQueue {
  let last = Promise.resolve();
  return {
    hold(work) {
      const turn = last.then(work);
      last = settled(turn);
      return turn;
    },
  };
}
