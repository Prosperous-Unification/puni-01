import { testEnv } from '@puni-monorepo/shared-testing';
import { openPuniSdk } from './composition';

/**
 * A process that says something in each of the answers files `<root>/<prefix><n>` in turn: an answer,
 * or that the run took the finish, as its arguments say. It comes to each at a given time, so that
 * two of them meet, and prints the ids it was told were kept.
 */
const [root = '', prefix = '', count = '0', name = '', kind = '', start = '0'] =
  process.argv.slice(2);
const sdk = openPuniSdk();
const env = testEnv(root);
const kept: string[] = [];
const say = async (state: string, id: string) => {
  const { answer, close } = sdk.puni.navigator.inspection;
  const entry = { id, ticket: 1, kind: 'answer', question: 'Q1', version: 1, other: 'x' } as const;
  const said =
    kind === 'taken'
      ? close({ input: { state, ticket: 1, roots: [], reply: { answers: [], defer: [] } }, env })
      : answer({ input: { state, entry }, env });
  await said.then(
    () => kept.push(id),
    () => undefined,
  );
};
await say('warm-up', `${name}-warm`);
kept.pop();
for (let n = 0; n < Number(count); n += 1) {
  // Every file has an instant of its own, so the two processes meet at each.
  while (Date.now() < Number(start) + 20 * n);
  await say(`${prefix}${String(n)}`, `${name}-${String(n)}`);
}
process.stdout.write(JSON.stringify(kept));
await sdk.close();
