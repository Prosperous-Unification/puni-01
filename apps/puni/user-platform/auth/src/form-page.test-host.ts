import { createHash } from 'node:crypto';
import type { PuniTestBrowser } from './auth.test-host';

const entities: Readonly<Record<string, string>> = { amp: '&', quot: '"', lt: '<', gt: '>' };

function decoded(text: string): string {
  return text.replace(/&(?:#(\d+)|(amp|quot|lt|gt));/gu, (_all, code?: string, name = '') =>
    code === undefined ? (entities[String(name)] ?? '') : String.fromCodePoint(Number(code)),
  );
}

/** What a browser makes of an answer with a form: each element by its name, and what the policy says. */
export async function readFormPage(answer: Response) {
  const elements: string[] = [];
  const fields = new URLSearchParams();
  const inputs: Record<string, string>[] = [];
  let action = '';
  let script = '';
  const html = await answer.text();
  new HTMLRewriter()
    .on('*', { element: ({ tagName }) => void elements.push(tagName) })
    .on('form', {
      element: (form) => {
        action = decoded(form.getAttribute('action') ?? '');
      },
    })
    .on('form input', {
      element: (input) => {
        inputs.push(Object.fromEntries(input.attributes));
        const name = input.getAttribute('name') ?? '';
        fields.append(name, decoded(input.getAttribute('value') ?? ''));
      },
    })
    .on('script', {
      text: ({ text }) => {
        script += text;
      },
    })
    .transform(html);
  const policy = new Map(
    (answer.headers.get('content-security-policy') ?? '').split('; ').map((directive) => {
      const [name = '', ...sources] = directive.split(' ');
      return [name, sources];
    }),
  );
  return { html, elements, inputs, fields, action, script, policy };
}

/**
 * Goes on from an answer with a form as a browser with scripts does: it runs the page's script only
 * where the policy names its hash, and holds the post and the redirect after it to form-action.
 */
export async function followFormPage(
  browser: PuniTestBrowser,
  answer: Response,
): Promise<Response> {
  const { html, action, fields, script, policy } = await readFormPage(answer);
  if (action === '') throw new Error(`no form: ${String(answer.status)} ${html}`);
  const hash = createHash('sha256').update(script).digest('base64');
  if (
    policy.get('script-src')?.includes(`'sha256-${hash}'`) !== true ||
    !script.includes('submit')
  ) {
    throw new Error('the policy lets no script send the form');
  }
  const { origin } = new URL(answer.url === '' ? action : answer.url);
  const go = (address: string) => {
    const target = new URL(address, origin);
    if (policy.get('form-action')?.includes(target.origin) === true) return target.href;
    throw new Error(`the policy blocks the way to ${target.origin}`);
  };
  const next = await browser.post(go(action), fields, { from: origin });
  const location = next.headers.get('location');
  if (location !== null) go(location);
  return next;
}
