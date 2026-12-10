#!/usr/bin/env bun
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const play = `- hosts: all
  connection: local
  gather_facts: false
  tasks:
    - ansible.builtin.include_role:
        name: '{{ role }}'
        tasks_from: inputs
`;

interface Collector {
  readonly name: string;
  readonly port: number;
  readonly local_port: number | string;
}

/** Check the proxy inputs in the controller image without connecting to a node. */
function verifyInputs(image: string): number {
  if (!Bun.which('docker')) throw new Error('Docker is required to run the controller image');
  const ansible = resolve(import.meta.dirname, '../..');
  const directory = mkdtempSync(join(tmpdir(), 'puni-proxy-inputs-'));
  let failures = 0;
  try {
    chmodSync(directory, 0o755);
    writeFileSync(join(directory, 'play.yml'), play, { mode: 0o644 });

    function expectRun(
      label: string,
      expected: 'passes' | 'refused',
      role: string,
      machine: 'test' | 'production',
      variables: Record<string, unknown>,
    ): void {
      writeFileSync(
        join(directory, 'inventory.yml'),
        `all:\n  hosts:\n    m9agentproxy1:\n      puni_test_machine: ${String(machine === 'test')}\n`,
        { mode: 0o644 },
      );
      writeFileSync(join(directory, 'vars.json'), JSON.stringify(variables), { mode: 0o644 });
      const child = Bun.spawnSync([
        'docker',
        'run',
        '--rm',
        '--workdir',
        '/work',
        '-v',
        `${ansible}:/work:ro`,
        '-v',
        `${directory}:/puni:ro`,
        '-e',
        'ANSIBLE_CONFIG=/work/ansible.cfg',
        image,
        'ansible-playbook',
        '--inventory',
        '/puni/inventory.yml',
        '/puni/play.yml',
        '--extra-vars',
        `role=${role}`,
        '--extra-vars',
        '@/puni/vars.json',
      ]);
      const output = child.stdout.toString() + child.stderr.toString();
      const refused = child.exitCode === 2 && /(?:^fatal:|^\[ERROR\]: Task failed)/mu.test(output);
      if (expected === 'passes' ? child.exitCode === 0 : refused) {
        console.log(`  ok: ${label}`);
        return;
      }
      console.log(`  FAILED: ${label} (exit ${String(child.exitCode)})`);
      console.log(output.trimEnd().split('\n').slice(-8).join('\n'));
      failures += 1;
    }

    console.log("agentgateway's OpenRouter key");
    for (const key of ['puni-test-stand-in-not-a-key', 'test-vm-stand-in-not-a-key']) {
      const variables = { agentgateway_openrouter_key: key };
      expectRun(
        `a real node refuses the stand-in ${key}`,
        'refused',
        'agentgateway',
        'production',
        variables,
      );
      expectRun(`a test VM takes the stand-in ${key}`, 'passes', 'agentgateway', 'test', variables);
    }
    expectRun('a real node takes a non-placeholder key', 'passes', 'agentgateway', 'production', {
      agentgateway_openrouter_key: ['sk', 'or', 'v1', '0123'].join('-'),
    });

    console.log('the gateway collectors');
    const first = { name: 'first', port: 4338, local_port: 4319 };
    const platform = { name: 'platform', port: 4328, local_port: '' };
    function rejectCollectors(label: string, collectors: readonly Collector[]) {
      expectRun(label, 'refused', 'gateway_collectors', 'production', {
        gateway_collectors_list: collectors,
      });
    }
    expectRun(
      'first on 4338 and platform on 4328 pass',
      'passes',
      'gateway_collectors',
      'production',
      {},
    );
    rejectCollectors('a third collector is refused', [
      first,
      platform,
      { name: 'extra', port: 4348, local_port: '' },
    ]);
    rejectCollectors('a renamed collector is refused', [first, { ...platform, name: 'other' }]);
    rejectCollectors('a collector on another port is refused', [
      { ...first, port: 4339 },
      platform,
    ]);
    console.log(`${String(failures)} failed`);
    return failures === 0 ? 0 : 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

try {
  const image = Bun.argv[2];
  if (!image || image.startsWith('-'))
    throw new Error('usage: bun infra/ansible/tests/agentproxy/inputs.ts IMAGE');
  process.exitCode = verifyInputs(image);
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
