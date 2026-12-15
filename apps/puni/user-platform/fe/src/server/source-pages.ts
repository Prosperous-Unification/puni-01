import { watch } from 'node:fs';
import { describeCause } from '@puni-monorepo/shared-failures';
import { bundlePages, sourceDirectory } from '../build/bundle';
import type { PuniFePages } from './server';

const settleMs = 100;

/** The pages bundled from source, bundled again on each change, after which every page reloads. */
export async function watchSourcePages(): Promise<PuniFePages> {
  let bundle = await bundlePages('development');
  const listeners = new Set<() => void>();
  let pending: ReturnType<typeof setTimeout> | undefined;
  const rebundle = async () => {
    try {
      bundle = await bundlePages('development');
      for (const listener of listeners) listener();
    } catch (cause) {
      console.error(`fe: the pages were not bundled again: ${describeCause(cause)}`);
    }
  };
  watch(sourceDirectory, { recursive: true }, () => {
    clearTimeout(pending);
    pending = setTimeout(() => void rebundle(), settleMs);
  });
  return {
    current: () => bundle,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
