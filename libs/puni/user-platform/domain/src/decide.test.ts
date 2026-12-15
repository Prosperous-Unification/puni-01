import { describe, expect, test } from 'bun:test';
import type {
  PuniAccessContext,
  PuniDecision,
  PuniGrant,
  PuniPermission,
  PuniTarget,
} from './index';

async function readTarget(text: string): Promise<PuniTarget> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { targetOf } = await import('./index');
  const { value, problem } = targetOf(text);
  if (value === undefined) throw new Error(problem);
  return value;
}

/** A member's delegation to read and write the demo server, with `changes`. */
async function makeDelegation(changes: Partial<PuniGrant> = {}): Promise<PuniGrant> {
  return {
    id: 'grant_child',
    kind: 'delegation',
    organization: 'A',
    person: 'person-1',
    agent: 'agent-1',
    scopes: ['mcp:read', 'mcp:write'],
    targets: [await readTarget('org:A/mcp:demo')],
    audience: 'https://mcp.example.test',
    depth: 0,
    authorizedBy: 'consent',
    asThemself: false,
    version: 1,
    expiresAt: new Date('2030-01-02T00:00:00Z'),
    idleUntil: new Date('2030-01-01T00:00:00Z'),
    state: 'active',
    ...changes,
  };
}

async function makeContext(changes: Partial<PuniAccessContext> = {}): Promise<PuniAccessContext> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { permissionsOfRole } = await import('./index');
  return {
    grant: await makeDelegation(),
    ancestors: [],
    rolePermissions: permissionsOfRole('member'),
    ...changes,
  };
}

async function decideOn(
  context: PuniAccessContext,
  permission: PuniPermission,
  target: string,
): Promise<PuniDecision> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { decide } = await import('./index');
  return decide(context, permission, await readTarget(target));
}

describe('[p10] decide', () => {
  test('a delegation allows what its scopes and targets cover, via itself', async () => {
    expect(
      await decideOn(await makeContext(), 'mcp-tool.read', 'org:A/mcp:demo/tool:read'),
    ).toEqual({ outcome: 'allowed', via: ['grant_child'] });
  });

  test('a permission the person has and the delegation has not is refused by name', async () => {
    const grant = await makeDelegation({ scopes: ['mcp:read'] });
    expect(
      await decideOn(await makeContext({ grant }), 'mcp-tool.write', 'org:A/mcp:demo'),
    ).toEqual({ outcome: 'refused', reason: 'the grant lacks the permission mcp-tool.write' });
  });

  test('a target outside the delegation is refused by name', async () => {
    expect(await decideOn(await makeContext(), 'mcp-tool.read', 'org:A/mcp:notes')).toEqual({
      outcome: 'refused',
      reason: 'the grant does not cover the target org:A/mcp:notes',
    });
  });

  test("a target of another organization is not found, whatever the row's targets say", async () => {
    const grant = await makeDelegation({ targets: [await readTarget('org:B')] });
    expect(await decideOn(await makeContext({ grant }), 'mcp-tool.read', 'org:B/mcp:demo')).toEqual(
      { outcome: 'not_found' },
    );
  });

  test('a self grant allows what the role permits, anywhere in its organization', async () => {
    const grant = await makeDelegation({ kind: 'self', scopes: [], targets: [] });
    const context = await makeContext({ grant });
    expect(await decideOn(context, 'member.read', 'org:A')).toEqual({
      outcome: 'allowed',
      via: ['grant_child'],
    });
    expect(await decideOn(context, 'sso.manage', 'org:A')).toEqual({
      outcome: 'refused',
      reason: 'the grant lacks the permission sso.manage',
    });
  });

  test('a permission the role loses is lost by the delegation', async () => {
    const context = await makeContext({ rolePermissions: ['mcp-tool.write'] });
    expect(await decideOn(context, 'mcp-tool.read', 'org:A/mcp:demo')).toEqual({
      outcome: 'refused',
      reason: 'the grant lacks the permission mcp-tool.read',
    });
  });

  test('an unknown grant kind is refused by name, in the grant and in an ancestor', async () => {
    const reason = 'unknown grant kind "autonomous"; known: self, delegation';
    const grant = await makeDelegation({ kind: 'autonomous' });
    const child = await makeDelegation({ parent: 'grant_root' });
    const root = await makeDelegation({ id: 'grant_root', kind: 'autonomous' });
    for (const context of [{ grant }, { grant: child, ancestors: [root] }]) {
      expect(await decideOn(await makeContext(context), 'mcp-tool.read', 'org:A/mcp:demo')).toEqual(
        { outcome: 'refused', reason },
      );
    }
  });

  test('evidence changes nothing while approvals are reserved', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { decide } = await import('./index');
    const target = await readTarget('org:A/mcp:notes');
    const context = await makeContext();
    expect(decide(context, 'mcp-tool.read', target, { approval: 'approval-1' })).toEqual(
      decide(context, 'mcp-tool.read', target),
    );
  });
});

describe('[p10] the effective grant', () => {
  test('a child is cut by each ancestor, and an allowance names the chain', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { effectiveGrantOf } = await import('./index');
    const root = await makeDelegation({ id: 'grant_root', scopes: ['mcp:read'] });
    const middle = await makeDelegation({
      id: 'grant_middle',
      parent: 'grant_root',
      targets: [await readTarget('org:A/mcp:demo/tool:read')],
    });
    const context = await makeContext({
      grant: await makeDelegation({ parent: 'grant_middle' }),
      ancestors: [middle, root],
    });
    expect(effectiveGrantOf(context)).toEqual({
      value: {
        permissions: ['mcp-tool.read'],
        targets: [await readTarget('org:A/mcp:demo/tool:read')],
      },
    });
    expect(await decideOn(context, 'mcp-tool.read', 'org:A/mcp:demo/tool:read')).toEqual({
      outcome: 'allowed',
      via: ['grant_child', 'grant_middle', 'grant_root'],
    });
  });

  const broken: readonly (readonly [string, Partial<PuniGrant>, Partial<PuniGrant>[], string])[] = [
    ['no ancestor', { parent: 'grant_root' }, [], 'its parent is grant_root, but none follows'],
    [
      'an ancestor that is not its parent',
      {},
      [{ id: 'grant_other' }],
      'its parent is none, but grant_other follows',
    ],
    [
      'a chain that ends before the root',
      { parent: 'grant_middle' },
      [{ id: 'grant_middle', parent: 'grant_root' }],
      'breaks at grant_middle: its parent is grant_root, but none follows',
    ],
  ];

  test.each(broken)('%s is a problem, never a wider grant', async (_name, own, above, reason) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { effectiveGrantOf } = await import('./index');
    const context = await makeContext({
      grant: await makeDelegation(own),
      ancestors: await Promise.all(above.map(makeDelegation)),
    });
    expect(effectiveGrantOf(context).problem).toContain(reason);
  });

  test('a chain with a parent of another organization or another person is refused by name', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { effectiveGrantOf } = await import('./index');
    const child = await makeDelegation({ parent: 'grant_middle' });
    const middle = await makeDelegation({ id: 'grant_middle', parent: 'grant_root' });
    const root = await makeDelegation({ id: 'grant_root' });
    const foreign: readonly (readonly [Partial<PuniGrant>, string])[] = [
      [{ organization: 'B' }, 'is of the organization B, not A'],
      [{ person: 'person-2' }, 'is of another person, person-2, not person-1'],
    ];
    for (const [change, reason] of foreign) {
      const chains = [
        {
          ancestors: [
            { ...middle, ...change },
            { ...root, ...change },
          ],
          at: 'grant_child',
        },
        { ancestors: [middle, { ...root, ...change }], at: 'grant_middle' },
      ];
      for (const { ancestors, at } of chains) {
        const context = await makeContext({ grant: child, ancestors });
        const problem = effectiveGrantOf(context).problem;
        expect(problem).toStartWith(`the chain breaks at ${at}: its parent`);
        expect(problem).toContain(reason);
        const decision = await decideOn(context, 'mcp-tool.read', 'org:A/mcp:demo');
        expect(decision).toEqual({ outcome: 'refused', reason: problem ?? '' });
      }
    }
    const whole = await makeContext({ grant: child, ancestors: [middle, root] });
    expect(await decideOn(whole, 'mcp-tool.read', 'org:A/mcp:demo')).toEqual({
      outcome: 'allowed',
      via: ['grant_child', 'grant_middle', 'grant_root'],
    });
  });

  test('a scope the catalogue does not know, and an organization no target can name, are problems', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { effectiveGrantOf } = await import('./index');
    const unscoped = await makeContext({ grant: await makeDelegation({ scopes: ['openid'] }) });
    expect(effectiveGrantOf(unscoped).problem).toBe(
      'unknown scope "openid"; known: mcp:read, mcp:write',
    );
    const unnamed = await makeContext({ grant: await makeDelegation({ organization: 'A/B' }) });
    expect(effectiveGrantOf(unnamed).problem).toContain('"org:A/B" is no target');
  });
});
