import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { driftOf, upkeepTasks } from './verify-upkeep';

const roles = join(import.meta.dir, '..', '..', '..', '..', '..', 'infra', 'ansible', 'roles');

describe('[p10] what of a preview counts as drift', () => {
  test('every change but upkeep, which is kept apart', () => {
    const upkeep = upkeepTasks[0] ?? '';
    expect(driftOf(['base : Write the firewall', upkeep])).toEqual({
      drift: ['base : Write the firewall'],
      upkeep: [upkeep],
    });
    expect(driftOf([])).toEqual({ drift: [], upkeep: [] });
  });

  test.each([...upkeepTasks])('the upkeep task %j is a task of its role', (task) => {
    const [role, name] = task.split(' : ');
    const text = readFileSync(join(roles, role ?? '', 'tasks', 'main.yml'), 'utf8');
    expect(text).toContain(`- name: ${name ?? ''}\n`);
  });
});
