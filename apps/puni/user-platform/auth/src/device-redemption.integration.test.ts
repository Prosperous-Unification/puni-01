import { expect, test } from 'bun:test';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./device-redemption.test-host');
  return { ...host, flow: await host.openDeviceFlow(dialect) };
}

/** What a client branches on, and the text beside it. */
async function refusalOf(answer: Response) {
  const { error, error_description: description } = (await answer.json()) as Record<
    string,
    unknown
  >;
  return { status: answer.status, error, description };
}

describeOnEachDialect('device redemption at auth’s token endpoint', (dialect) => {
  test('[p10] redeems a device code requested with dpop_jkt for an agent token bound to that key, with a proof by that key alone', async () => {
    const { flow, makeDeviceKey, makeProof, resource } = await openFlow(dialect);
    const [key, other] = [await makeDeviceKey(), await makeDeviceKey()];
    const deviceCode = await flow.requestDeviceCode(key);
    expect(await refusalOf(await flow.redeem(deviceCode, await makeProof(key)))).toMatchObject({
      status: 400,
      error: 'authorization_pending',
    });
    await flow.approve(deviceCode);

    const byOther = await flow.redeem(deviceCode, await makeProof(other));
    expect(await refusalOf(byOther)).toEqual({
      status: 400,
      error: 'invalid_dpop_proof',
      description: 'DPoP proof key does not match the bound token',
    });
    await flow.allowPoll(deviceCode);
    expect(await refusalOf(await flow.redeem(deviceCode))).toEqual({
      status: 400,
      error: 'invalid_dpop_proof',
      description: 'DPoP proof header is required',
    });
    expect(await flow.readDeviceGrants()).toEqual([]);

    // A refused proof leaves the code for a right retry.
    await flow.allowPoll(deviceCode);
    const answer = await flow.redeem(deviceCode, await makeProof(key));
    expect(answer.status).toBe(200);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    const issued = (await answer.json()) as Record<string, unknown>;
    expect(issued).toEqual({
      access_token: expect.any(String),
      token_type: 'DPoP',
      expires_in: 300,
      scope: 'mcp:read',
    });
    const { payload, header } = await flow.verify(String(issued['access_token']));
    expect(header).toMatchObject({ typ: 'at+jwt' });
    expect(payload).toMatchObject({
      aud: resource,
      sub: flow.agent,
      sub_profile: 'ai_agent',
      act: { sub: flow.ada.id },
      client_id: flow.client,
      org_id: 'org-a',
      scope: 'mcp:read',
      cnf: { jkt: key.thumbprint },
    });
    expect(await flow.readDeviceGrants()).toEqual(['device']);

    // The code is spent: it opens nothing more.
    await flow.allowPoll(deviceCode);
    expect(await refusalOf(await flow.redeem(deviceCode, await makeProof(key)))).toEqual({
      status: 400,
      error: 'invalid_grant',
      description: 'Invalid device code',
    });
  });

  test('[p10] refuses a device request without a DPoP key or naming no agent, and makes no code', async () => {
    const { flow, makeDeviceKey } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const cases = {
      'no dpop_jkt': { agent: flow.agent },
      'a dpop_jkt that is no thumbprint': { agent: flow.agent, dpop_jkt: 'not-a-thumbprint' },
      'no agent': { dpop_jkt: key.thumbprint },
    };
    for (const [name, fields] of Object.entries(cases)) {
      const answer = await flow.askDeviceCode(fields);
      expect([name, (await refusalOf(answer)).error]).toEqual([name, 'invalid_request']);
    }
    expect(await flow.readRaw('deviceCode', 'id')).toEqual([]);
    expect(await flow.readExtensions()).toEqual([]);
  });

  test('[p10] makes the new agent a device request names, owned by the person who approved it', async () => {
    const { flow, makeDeviceKey, makeProof } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const deviceCode = await flow.requestDeviceCode(key, { new_agent_name: 'Builder' });
    await flow.approve(deviceCode);
    const answer = await flow.redeem(deviceCode, await makeProof(key));
    expect(answer.status).toBe(200);
    const { access_token: token } = (await answer.json()) as Record<string, string>;
    const { payload } = await flow.verify(token ?? '');
    expect(payload.sub).not.toBe(flow.agent);
    expect(await flow.store.agents.byId(String(payload.sub))).toMatchObject({
      name: 'Builder',
      organization: 'org-a',
      owner: flow.ada.id,
    });
  });

  test('[p10] accepts one DPoP proof sent with two device codes at once once', async () => {
    const { flow, makeDeviceKey, makeProof } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const codes = [await flow.requestDeviceCode(key), await flow.requestDeviceCode(key)];
    for (const code of codes) await flow.approve(code);
    const proof = await makeProof(key);
    await flow.openConnections(2);
    const answers = await Promise.all(codes.map((code) => flow.redeem(code, proof)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 400]);
    const refused = answers.find(({ status }) => status === 400);
    expect(refused && (await refusalOf(refused))).toEqual({
      status: 400,
      error: 'invalid_dpop_proof',
      description: 'DPoP proof jti has already been used',
    });
    expect(await flow.readDeviceGrants()).toEqual(['device']);
  });

  test('[p10] finds no device code and no extension of one by a stored hash brought in place of the code, and opens nothing', async () => {
    const { flow, makeDeviceKey, makeProof, storedHashOf } = await openFlow(dialect);
    const [key, intruder] = [await makeDeviceKey(), await makeDeviceKey()];
    const deviceCode = await flow.requestDeviceCode(key);
    const stored = storedHashOf(deviceCode);
    expect(await flow.readExtensions()).toEqual([{ deviceCode: stored, dpopJkt: key.thumbprint }]);

    // A device request that brings the hash gets a code of its own, and leaves the other's request.
    const own = await flow.requestDeviceCode(intruder, { device_code: stored });
    expect(own).not.toBe(stored);
    const byCode = (rows: readonly { readonly deviceCode: string; readonly dpopJkt: string }[]) =>
      [...rows].sort((a, b) => a.deviceCode.localeCompare(b.deviceCode));
    expect(await flow.readExtensions()).toEqual(
      byCode([
        { deviceCode: stored, dpopJkt: key.thumbprint },
        { deviceCode: storedHashOf(own), dpopJkt: intruder.thumbprint },
      ]),
    );

    await flow.approve(deviceCode);
    for (const proof of [await makeProof(key), await makeProof(intruder)]) {
      expect(await refusalOf(await flow.redeem(stored, proof))).toEqual({
        status: 400,
        error: 'invalid_grant',
        description: 'Invalid device code',
      });
    }
    expect(await flow.readDeviceGrants()).toEqual([]);
    // The code itself is left as it was, for its device.
    expect((await flow.redeem(deviceCode, await makeProof(key))).status).toBe(200);
  });
});
