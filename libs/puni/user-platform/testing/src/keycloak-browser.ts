import type { PuniOutboundFetch } from '@puni-monorepo/user-platform-ports';
import { PuniTestKeycloakRefused } from './failures';

export interface PuniKeycloakPerson {
  /** The `sub` of their tokens. */
  readonly subject: string;
  readonly username: string;
  readonly email: string;
  readonly password: string;
}

interface Page {
  readonly forms: readonly { readonly action: string; readonly fields: URLSearchParams }[];
  readonly message: string;
}

const entities: Readonly<Record<string, string>> = { amp: '&', quot: '"', lt: '<', gt: '>' };

function decodedText(text: string): string {
  return text
    .replace(/&#(x?)([\da-f]+);/giu, (_all, hex: string, code: string) =>
      String.fromCodePoint(Number.parseInt(code, hex === '' ? 10 : 16)),
    )
    .replace(/&(amp|quot|lt|gt);/gu, (_all, name: string) => entities[name] ?? '');
}

function pageOf(html: string): Page {
  const forms: { action: string; fields: URLSearchParams }[] = [];
  const messages: string[] = [];
  new HTMLRewriter()
    .on('form', {
      element(form) {
        const action = decodedText(form.getAttribute('action') ?? '');
        forms.push({ action, fields: new URLSearchParams() });
      },
    })
    .on('input[name]', {
      element(input) {
        const name = input.getAttribute('name') ?? '';
        const value = decodedText(input.getAttribute('value') ?? '');
        forms.at(-1)?.fields.set(name, value);
      },
    })
    .on('.kc-feedback-text, #kc-error-message .instruction, #input-error', {
      text: ({ text }) => void messages.push(text),
    })
    .transform(html);
  return { forms, message: messages.join('').replace(/\s+/gu, ' ').trim() };
}

/** A browser at Keycloak's pages, without the cookies of any other. */
function openBrowser(outbound: PuniOutboundFetch) {
  const cookies = new Map<string, string>();
  return async (url: URL, form?: URLSearchParams): Promise<Response> => {
    const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await outbound.fetch(url, {
      method: form === undefined ? 'GET' : 'POST',
      body: form ?? null,
      headers: { cookie },
      redirect: 'manual',
    });
    for (const text of response.headers.getSetCookie()) {
      const { name, value } = Bun.Cookie.parse(text);
      cookies.set(name, value);
    }
    return response;
  };
}

/**
 * Signs `person` in at the Keycloak page `url`, where an app sent their browser, and returns the
 * request by which the browser then comes back to the app: a redirect with a code for OIDC, a
 * posted form with the response for SAML. Each call is a browser of its own.
 */
export async function signInAtKeycloak(
  outbound: PuniOutboundFetch,
  url: URL,
  { username, password }: Pick<PuniKeycloakPerson, 'username' | 'password'>,
): Promise<Request> {
  const browse = openBrowser(outbound);
  let response = await browse(url);
  let hasSignedIn = false;
  // Keycloak's own redirects, the sign-in page and the way back.
  for (let step = 0; step < 10; step += 1) {
    const location = response.headers.get('location');
    if (location !== null) {
      const target = new URL(location, url);
      if (target.origin !== url.origin) return new Request(target.href);
      response = await browse(target);
      continue;
    }
    const { forms, message } = pageOf(await response.text());
    const [form] = forms;
    if (form?.fields.has('SAMLResponse') === true) {
      return new Request(form.action, { method: 'POST', body: form.fields });
    }
    if (hasSignedIn || form?.fields.has('password') !== true) {
      const reason = `its page of status ${String(response.status)} says: ${message}`;
      throw new PuniTestKeycloakRefused({ details: { asked: `sign ${username} in`, reason } });
    }
    form.fields.set('username', username);
    form.fields.set('password', password);
    hasSignedIn = true;
    response = await browse(new URL(form.action), form.fields);
  }
  const reason = 'its pages lead nowhere';
  throw new PuniTestKeycloakRefused({ details: { asked: `sign ${username} in`, reason } });
}
