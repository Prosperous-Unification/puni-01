import { type } from 'arktype';
import type { PuniJwksSource, PuniPublicJwk } from '@puni-monorepo/user-platform-ports';
import { PuniAuthAnswerUnusable } from './failures';
import type { PuniAuthServer } from './introspection-client.repository';

const signingKey = type({
  '+': 'delete',
  kid: 'string > 0',
  'use?': "'sig'",
  kty: "'OKP'",
  crv: "'Ed25519'",
  x: 'string',
}).or({
  '+': 'delete',
  kid: 'string > 0',
  'use?': "'sig'",
  kty: "'EC'",
  crv: "'P-256'",
  x: 'string',
  y: 'string',
});

const keySet = type({ keys: 'object[]' });

/** By key id; a key of a type no token is signed with is left out. */
async function readKeys(authServer: PuniAuthServer): Promise<ReadonlyMap<string, PuniPublicJwk>> {
  const address = await authServer.endpointOf('jwks_uri');
  const answer = await authServer.send(address, { headers: { accept: 'application/json' } });
  const reason = `it has the status ${String(answer.status)}`;
  if (!answer.ok) throw new PuniAuthAnswerUnusable({ details: { endpoint: 'key set', reason } });
  const set = keySet(await answer.json());
  if (set instanceof type.errors) {
    throw new PuniAuthAnswerUnusable({ details: { endpoint: 'key set', reason: set.summary } });
  }
  const keys = new Map<string, PuniPublicJwk>();
  for (const given of set.keys) {
    const key = signingKey(given);
    if (key instanceof type.errors) continue;
    const { kid, x } = key;
    keys.set(
      kid,
      key.kty === 'EC'
        ? { kty: 'EC', crv: 'P-256', x, y: key.y }
        : { kty: 'OKP', crv: 'Ed25519', x },
    );
  }
  return keys;
}

/** Auth's signing keys; requests for unknown ids at once share one read. */
export function createJwksSource({
  authServer,
}: {
  readonly authServer: PuniAuthServer;
}): PuniJwksSource {
  let keys: ReadonlyMap<string, PuniPublicJwk> = new Map();
  let reading: Promise<ReadonlyMap<string, PuniPublicJwk>> | undefined;
  return {
    async keyOf(keyId) {
      const known = keys.get(keyId);
      if (known !== undefined) return known;
      reading ??= readKeys(authServer).finally(() => {
        reading = undefined;
      });
      keys = await reading;
      return keys.get(keyId);
    },
  };
}
