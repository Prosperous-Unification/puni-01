import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeTypes } from './nodes';

/** The playbooks of `infra/ansible`, one for each node type, named for it. */
const playbooks = join(
  import.meta.dir,
  '..',
  '..',
  '..',
  '..',
  '..',
  'infra',
  'ansible',
  'playbooks',
);

describe('the playbooks', () => {
  test('every node type has a playbook for its hosts, and every playbook is a type', () => {
    const files = readdirSync(playbooks).filter((file) => file.endsWith('.yml'));
    expect(files.map((file) => file.replace(/\.yml$/u, '')).toSorted()).toEqual(
      [...nodeTypes].toSorted(),
    );
    for (const type of nodeTypes) {
      expect(readFileSync(join(playbooks, `${type}.yml`), 'utf8')).toContain(`hosts: ${type}\n`);
    }
  });
});
