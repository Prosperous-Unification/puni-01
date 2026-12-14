import { createHash } from 'node:crypto';
import { type } from 'arktype';
import { createAuthMiddleware } from 'better-auth/api';
import { PuniTrustedOriginUnworded } from './failures';
import { requestAnswered } from './sso-round-trip';

export const samlCallbackPath = '/sso/saml2/sp/acs/:providerId';

const script = 'document.forms[0].submit();';
const scriptHash = createHash('sha256').update(script).digest('base64');

const routeParameters = type({ providerId: 'string' });
const providerForm = type({ '+': 'delete', 'SAMLResponse?': 'string', 'RelayState?': 'string' });

/** A line break too, which a parser would else give back as another one. */
function escaped(text: string): string {
  return text.replace(/[&<>"'\r\n]/gu, (character) => `&#${String(character.charCodeAt(0))};`);
}

/**
 * The narrowest host a policy can name that covers `authority`, in which better-auth's wildcards
 * stand anywhere and for dots too. A policy has one only for whole labels at the front, or for a
 * port. Widened to a single label it would cover all of a top-level domain, so that is none.
 */
function policyHostOf(authority: string): string | undefined {
  const [, host = '', port = ''] = /^([^:]*)(:[\d*?]+)?$/u.exec(authority) ?? [];
  const policyPort = /[*?]/u.test(port) ? ':*' : port;
  const labels = host.split('.');
  const unnamed = labels.findLastIndex((label) => !/^[a-z\d-]+$/iu.test(label));
  if (unnamed === -1) return `${host}${policyPort}`;
  const named = labels.slice(unnamed + 1);
  const isWidened = unnamed > 0 || labels[0] !== '*';
  // A last label that begins with a digit is an IPv4 address's, of which a policy names no range.
  if (named.length < (isWidened ? 2 : 1) || !/^[a-z]/iu.test(named.at(-1) ?? '')) return undefined;
  return `*.${named.join('.')}${policyPort}`;
}

/**
 * A trusted origin of better-auth, or a pattern of them, as the narrowest source of a content
 * security policy that covers it. An app's own scheme may stand whole; http and https would let the
 * form go anywhere, so a pattern that nothing less covers is refused.
 */
export function formActionSourceOf(origin: string): string {
  const [, scheme, authority = ''] = /^([a-z][a-z\d+.-]*):(?:\/\/([^/#]*)|(?![\d*?]))/iu.exec(
    origin,
  ) ?? [undefined, undefined, origin.split('/', 1)[0]];
  const host = policyHostOf(authority);
  if (host !== undefined) return scheme === undefined ? host : `${scheme}://${host}`;
  if (scheme === undefined || /^https?$/iu.test(scheme)) {
    throw new PuniTrustedOriginUnworded({ details: { origin } });
  }
  return `${scheme}:`;
}

/** Fails the start-up of an auth that trusts an origin its form page could not name. */
export function assertTrustedOriginsWorded(trustedOrigins: readonly string[]): void {
  trustedOrigins.forEach(formActionSourceOf);
}

/**
 * Posts the provider's form once more, now from auth's own page, since a browser leaves out a
 * SameSite=Lax cookie where another site posts. Any site can have it made of any values, and before
 * anything of them is checked, so it holds them escaped and lets nothing but its own script run.
 * A browser holds the redirect that answers a form to form-action too.
 */
function samlFormPage({
  action,
  fields,
  trustedOrigins,
}: {
  readonly action: string;
  readonly fields: typeof providerForm.infer;
  readonly trustedOrigins: readonly string[];
}): Response {
  const inputs = Object.entries(fields).map(
    ([name, value]) => `<input type="hidden" name="${name}" value="${escaped(value)}">`,
  );
  const sources = new Set([new URL(action).origin, ...trustedOrigins.map(formActionSourceOf)]);
  const policy = [
    "default-src 'none'",
    `script-src 'sha256-${scriptHash}'`,
    `form-action ${[...sources].join(' ')}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ];
  const form = `<form method="post" action="${escaped(action)}">${inputs.join('')}<button>Continue</button></form>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Signing in</title></head><body>${form}<script>${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': policy.join('; '),
      'cache-control': 'no-store',
    },
  });
}

/** Answers a provider's post with the page above, and keeps of the page's own what the plugin skips. */
export const samlReturnHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) => path === samlCallbackPath,
  handler: createAuthMiddleware(async (context) => {
    const { context: auth, headers, request } = context;
    if (request?.method === 'GET') return undefined;
    const { providerId } = routeParameters.assert(context.params);
    const action = `${auth.baseURL}${samlCallbackPath.replace(':providerId', encodeURIComponent(providerId))}`;
    if (headers?.get('origin') !== new URL(action).origin) {
      const posted = providerForm(context.body);
      const fields = posted instanceof type.errors ? {} : posted;
      return samlFormPage({ action, fields, trustedOrigins: auth.trustedOrigins });
    }
    const answered = requestAnswered();
    const { name } = auth.createAuthCookie('relay_state');
    const ownRelayState = await context.getSignedCookie(name, auth.secret);
    if (answered !== undefined && typeof ownRelayState === 'string') {
      answered.ownRelayState = ownRelayState;
    }
    return undefined;
  }),
};
