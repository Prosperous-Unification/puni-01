import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createRoundSlots } from '@puni-monorepo/shared-adapters';
import type { PuniRoundSlots } from '@puni-monorepo/shared-ports';
import { createMemorySlots } from './performing-host';
import { removeScratchDirectoriesAfterEach } from './scratch-directories';

const scratchDirectories = removeScratchDirectoriesAfterEach();

/** The host's slots keep their file in `PUNI_STATE_HOME`, here a directory of each test's own. */
let stateHome: string | undefined;
beforeEach(() => {
  stateHome = process.env['PUNI_STATE_HOME'];
  process.env['PUNI_STATE_HOME'] = scratchDirectories.createDirectory('puni-round-slots-');
});
afterEach(() => {
  if (stateHome === undefined) delete process.env['PUNI_STATE_HOME'];
  else process.env['PUNI_STATE_HOME'] = stateHome;
});

describe.each([
  ['the host adapter', createRoundSlots],
  ['the memory fake', createMemorySlots],
] as const)('[p10] the round slots contract: %s', (_name, open) => {
  let slots: PuniRoundSlots;
  beforeEach(() => {
    slots = open();
  });

  test('a login lends up to its limit of slots, and one released is lent again', async () => {
    expect(await slots.acquire('me', { limit: 2, holder: 'a', now: 0, until: 100 })).toBe(true);
    expect(await slots.acquire('me', { limit: 2, holder: 'b', now: 0, until: 100 })).toBe(true);
    expect(await slots.acquire('me', { limit: 2, holder: 'c', now: 0, until: 100 })).toBe(false);
    expect(await slots.acquire('you', { limit: 2, holder: 'c', now: 0, until: 100 })).toBe(true);
    await slots.release('me', 'a');
    expect(await slots.acquire('me', { limit: 2, holder: 'c', now: 0, until: 100 })).toBe(true);
  });

  test('a holder takes its own slot again, and a slot past its time is lent to another', async () => {
    expect(await slots.acquire('me', { limit: 1, holder: 'a', now: 0, until: 100 })).toBe(true);
    expect(await slots.acquire('me', { limit: 1, holder: 'a', now: 50, until: 200 })).toBe(true);
    expect(await slots.acquire('me', { limit: 1, holder: 'b', now: 150, until: 300 })).toBe(false);
    expect(await slots.acquire('me', { limit: 1, holder: 'b', now: 200, until: 300 })).toBe(true);
  });

  test('only a holder of a slot renews it, which keeps it from another', async () => {
    expect(await slots.renew('me', { holder: 'a', until: 100 })).toBe(false);
    await slots.acquire('me', { limit: 1, holder: 'a', now: 0, until: 100 });
    expect(await slots.renew('me', { holder: 'a', until: 300 })).toBe(true);
    expect(await slots.acquire('me', { limit: 1, holder: 'b', now: 200, until: 400 })).toBe(false);
    await slots.release('me', 'a');
    expect(await slots.renew('me', { holder: 'a', until: 500 })).toBe(false);
    await slots.release('me', 'nobody');
  });
});
