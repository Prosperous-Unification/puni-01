import { describe, expect, test } from 'bun:test';
import type { PuniConvergeNode } from './converge-host';
import { type PuniApplyAsk, refusalToApply } from './apply-rules';

const testVm: PuniConvergeNode = {
  name: 't1bast1',
  type: 'bast',
  isTestMachine: true,
  puniManaged: false,
  ssh: 't1bast1',
  address: '127.0.0.1',
};

const real = (type: string, managed: boolean): PuniConvergeNode => ({
  name: `m1${type}1`,
  type,
  isTestMachine: false,
  puniManaged: managed,
  ssh: `m1${type}1`,
  address: '192.0.2.1',
});

const person: PuniApplyAsk = { actor: 'person', given: false };

describe('[p10] what may be applied', () => {
  test.each(['bast', 'plat', 'agent', 'agentproxy'])(
    'a real %s node whose live apply is not managed is refused, whoever asks',
    (type) => {
      for (const ask of [person, { actor: 'agent', given: true }] as const) {
        expect(refusalToApply(real(type, false), ask)).toBe(
          `m1${type}1 is a real node puni does not manage yet (its inventory gives no puniManagedFrom, or one still to come); only the owner hands a node to puni, by committing puniManagedFrom to the records, and until then it is only previewed`,
        );
      }
    },
  );

  test.each(['bast', 'plat', 'agent'])(
    'a managed real %s node, and a test VM, are not refused, even given in advance by an agent',
    (type) => {
      const ask = { actor: 'agent', given: true } as const;
      expect(refusalToApply(real(type, true), ask)).toBeUndefined();
      expect(refusalToApply({ ...testVm, type }, ask)).toBeUndefined();
    },
  );

  test('a test VM whose alias is not straight at loopback is refused, whatever its puniManagedFrom says', () => {
    const refusal = 'the SSH alias t1bast1 goes through the jump host gate';
    expect(refusalToApply({ ...testVm, puniManaged: true, addressRefusal: refusal }, person)).toBe(
      refusal,
    );
  });

  test.each<[string, PuniConvergeNode]>([
    ['a managed real', real('agentproxy', true)],
    ['a test', { ...testVm, name: 't1agentproxy1', type: 'agentproxy' }],
  ])('%s agentproxy node is applied by a person only, never given in advance', (_, node) => {
    expect(refusalToApply(node, person)).toBeUndefined();
    expect(refusalToApply(node, { actor: 'person', given: true })).toBe(
      `${node.name} is an agentproxy node, which only the owner applies, after reading its preview; an approval given in advance (--yes) is refused`,
    );
    for (const actor of ['agent', 'worker'] as const) {
      expect(refusalToApply(node, { actor, given: false })).toBe(
        `${node.name} is an agentproxy node, which only the owner applies, and the caller is not a person (${actor})`,
      );
    }
  });
});

// Hosted qualification range fixture.
