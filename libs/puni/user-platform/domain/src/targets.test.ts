import { describe, expect, test } from 'bun:test';
import type { PuniTarget } from './index';

async function readTargets(...texts: readonly string[]): Promise<readonly PuniTarget[]> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { targetOf } = await import('./index');
  return texts.map((text) => {
    const { value, problem } = targetOf(text);
    if (value === undefined) throw new Error(problem);
    return value;
  });
}

describe('[p10] targets', () => {
  const pairs: readonly (readonly [string, string, boolean])[] = [
    ['org:A/mcp:demo/tool:read', 'org:A/mcp:demo', true],
    ['org:A/mcp:demo', 'org:A/mcp:demo', true],
    ['org:A/mcp:demo/tool:read', 'org:A', true],
    ['org:B/mcp:demo/tool:read', 'org:A/mcp:demo', false],
    ['org:AB/mcp:demo', 'org:A', false],
    ['org:A/mcp:demo-2/tool:read', 'org:A/mcp:demo', false],
    ['org:A/mcp:demo/tool:read-all', 'org:A/mcp:demo/tool:read', false],
    ['org:A', 'org:A/mcp:demo', false],
  ];

  test.each(pairs)('%s within %s is %p', async (inner, outer, expected) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isTargetWithin } = await import('./index');
    const [target, container] = await readTargets(inner, outer);
    if (target === undefined || container === undefined) throw new Error('both are targets');
    expect(isTargetWithin(target, container)).toBe(expected);
  });

  test('a target belongs to the organization it starts with, by its whole id', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isTargetOfOrganization } = await import('./index');
    const targets = await readTargets('org:A', 'org:A/mcp:demo', 'org:AB/mcp:demo', 'org:B');
    expect(targets.map((target) => isTargetOfOrganization(target, 'A'))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  test.each([
    '',
    'org:',
    'mcp:demo',
    'org:A/',
    'org:A/mcp',
    'org:A/mcp:',
    'org:A//mcp:demo',
    'org:A/mcp:../tool:read',
    'org:A/org:B',
    'org:A/mcp:demo\n',
    'org:*',
  ])('%p is refused, naming it', async (text) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { targetOf } = await import('./index');
    const { value, problem } = targetOf(text);
    expect(value).toBeUndefined();
    expect(problem).toContain(`${JSON.stringify(text)} is no target`);
  });

  test('what two lists have in common is the narrower of each overlapping pair, once', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { commonTargets } = await import('./index');
    const left = await readTargets('org:A/mcp:demo', 'org:A/mcp:notes/tool:read', 'org:B');
    const right = await readTargets('org:A/mcp:demo/tool:read', 'org:A/mcp:notes', 'org:C');
    const common = await readTargets('org:A/mcp:demo/tool:read', 'org:A/mcp:notes/tool:read');
    expect(new Set(commonTargets(left, right))).toEqual(new Set(common));
    expect(commonTargets(right, left)).toHaveLength(common.length);
    expect(commonTargets(left, left)).toEqual(left);
  });

  test('name their one organization, and none where they name none or two', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { organizationOfTargets } = await import('./index');
    const one = await readTargets('org:A/mcp:demo', 'org:A/mcp:notes/tool:read', 'org:A');
    expect(organizationOfTargets(one)).toBe('A');
    expect(organizationOfTargets([])).toBeUndefined();
    const two = await readTargets('org:A/mcp:demo', 'org:AB/mcp:demo');
    expect(organizationOfTargets(two)).toBeUndefined();
  });
});
