import { onTestFinished } from 'bun:test';
import type {
  PuniIntrospection,
  PuniIntrospectionClient,
  PuniJwksSource,
  PuniPublicJwk,
} from '@puni-monorepo/user-platform-ports';
import { createSigningKey } from './tokens.test-host';

/** Auth's introspection answer for a live grant, in the shape its endpoint writes. */
interface PuniActiveBody {
  readonly sub: string;
  readonly sub_profile: 'user' | 'ai_agent';
  readonly grant: { readonly expiresAt: string } & Record<string, unknown>;
  readonly family?: { readonly state: 'active' | 'revoked' };
  readonly effective: {
    readonly permissions: readonly string[];
    readonly targets: readonly string[];
  };
}

type PuniKeyOfSet = PuniPublicJwk & { readonly kid: string };

/**
 * Clients of the stand-in over loopback, as plain as can be: the layer rule keeps a test of this
 * library from the outbound adapter, whose clients its own tests prove.
 */
function createClients(issuer: string): {
  readonly introspectionClient: PuniIntrospectionClient;
  readonly jwksSource: PuniJwksSource;
} {
  let keys: Promise<readonly PuniKeyOfSet[]> | undefined;
  return {
    introspectionClient: {
      async introspect(token) {
        const answer = await fetch(`${issuer}/introspect`, {
          method: 'POST',
          body: new URLSearchParams({ token }),
        });
        const body = (await answer.json()) as PuniActiveBody | { readonly active: false };
        if (!('sub' in body)) return { active: false };
        const { sub, sub_profile: subProfile, grant, family, effective } = body;
        const introspection = {
          active: true,
          sub,
          subProfile,
          grant: { ...grant, expiresAt: new Date(grant.expiresAt) },
          family,
          effective,
        };
        // The stand-in writes the contract's shape, which auth's own tests pin.
        return introspection as PuniIntrospection;
      },
    },
    jwksSource: {
      // Read once and kept, as auth's keys are by the outbound source.
      async keyOf(keyId) {
        keys ??= fetch(`${issuer}/jwks`).then(async (answer) => {
          const set = (await answer.json()) as { readonly keys: readonly PuniKeyOfSet[] };
          return set.keys;
        });
        return (await keys).find(({ kid }) => kid === keyId);
      },
    },
  };
}

/**
 * Auth as a resource server meets it over HTTP on loopback: its key set and an introspection
 * endpoint answering `answer` for every token. Stopped when the test ends, or before by `stop`.
 */
export async function openAuthStandIn(answer: PuniActiveBody) {
  const signing = await createSigningKey();
  const introspected: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/jwks': () => Response.json({ keys: [{ ...signing.publicJwk, kid: 'auth-key-1' }] }),
      '/introspect': {
        POST: async (request) => {
          introspected.push(new URLSearchParams(await request.text()).get('token') ?? '');
          return Response.json({ active: true, ...answer });
        },
      },
    },
  });
  onTestFinished(() => server.stop(true));
  const issuer = server.url.origin;
  return {
    issuer,
    signing,
    introspected,
    ...createClients(issuer),
    stop: () => server.stop(true),
  };
}
