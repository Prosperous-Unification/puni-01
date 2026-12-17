import { describe, expect, test } from 'bun:test';
import type { PuniConvergePlayReport } from '@puni-monorepo/shared-converge';
import type { PuniOpsVerifyOutcome } from './contract';
import { createOpsServices } from './ops-services.feature';
import { unusedTestServicesCommands } from './services-docker.test-host';

const machine = {
  ...{ address: '192.0.2.5', port: 22, user: 'ops' },
  ...{ knownHosts: ['ssh-ed25519 AAAA'], hostKey: 'k1' },
};

const preview: PuniConvergePlayReport = {
  changed: [],
  recapChanged: 0,
  digest: 'd',
  log: '/cache/preview.log',
  varsSha256: 'v1',
  isTestMachine: true,
  machine,
};

/** Verify's outcome when the probe play read the vars and machine given, every case passing. */
async function verifyWith(probed: { varsSha256: string; machine: typeof machine }) {
  const services = createOpsServices({
    infraTestRecords: {} as never,
    k9sSessions: {} as never,
    testServicesCommands: unusedTestServicesCommands,
    nodeShell: {} as never,
    nodeInventory: {} as never,
    dashOpsConvergeHost: {
      collector: () => Promise.resolve('http://127.0.0.1:4318'),
      node: () => Promise.resolve({ name: 't1bast1' }),
      pin: () => Promise.resolve('c1'),
      play: () => Promise.resolve(preview),
    } as never,
    convergeController: {
      verify: () =>
        Promise.resolve({
          readout: { cases: [], inventory: [] },
          scenarios: [],
          log: '/cache/verify.log',
          ...probed,
        }),
    } as never,
    testVms: {} as never,
    certificates: {} as never,
    workflowCatalog: {} as never,
    checkoutRegistry: {} as never,
    checkoutFiles: {} as never,
  });
  const answer = (await services['dash ops node verify'].run({
    input: { node: 't1bast1', inventory: 'test-vms' },
    env: { workspace: { root: '/repo' } } as never,
  })) as { output: PuniOpsVerifyOutcome };
  return answer.output;
}

describe('[p10] verify judges one node with one vars file', () => {
  test('is just right when the preview and the probes read the same vars and machine', async () => {
    expect((await verifyWith({ varsSha256: 'v1', machine })).justRight).toBe(true);
  });

  test('fails when the vars file changed between the preview and the probes', async () => {
    const outcome = await verifyWith({ varsSha256: 'v2', machine });
    expect(outcome.justRight).toBe(false);
    expect(outcome.failed).toBe('the vars file changed between the preview and the probes');
  });

  test('fails when the pinned machine changed between the preview and the probes', async () => {
    const outcome = await verifyWith({ varsSha256: 'v1', machine: { ...machine, hostKey: 'k2' } });
    expect(outcome.justRight).toBe(false);
    expect(outcome.failed).toBe('the pinned machine changed between the preview and the probes');
  });
});
