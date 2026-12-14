import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

const redirectBinding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';

const providerMetadata = type({
  entityId: type('string > 0').describe('the entityID of its one EntityDescriptor'),
  signInUrl: type('string.url').describe(
    'the Location of a SingleSignOnService with the HTTP-Redirect binding',
  ),
  signingCertificates: type(/^[A-Za-z\d+/]+={0,2}$/u)
    .describe('each X509Certificate in base64')
    .array()
    .atLeastLength(1)
    .describe('the X509Certificate of a KeyDescriptor for signing, one or more'),
});

/** What auth takes from an identity provider's SAML metadata, and nothing else of it. */
export type PuniSamlProviderMetadata = typeof providerMetadata.infer;

const namedEntities: Readonly<Record<string, string>> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
};

function decoded(text: string): string {
  return text.replace(
    /&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/giu,
    (all: string, hex?: string, decimal?: string, name: string = '') => {
      if (name !== '') return namedEntities[name] ?? all;
      const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      return code <= 0x10_ff_ff ? String.fromCodePoint(code) : all;
    },
  );
}

/** Tags and attributes by their names in lower case, as the rewriter names them, without a prefix. */
function readElements(xml: string) {
  const inside: string[] = [];
  const entityIds: string[] = [];
  const signInUrls: string[] = [];
  const certificates: string[] = [];
  let isSigningKey = false;
  new HTMLRewriter()
    .on('*', {
      element(element) {
        const name = element.tagName.replace(/^.*:/u, '');
        const attribute = (asked: string) => decoded(element.getAttribute(asked) ?? '');
        const isOfProvider = inside.includes('idpssodescriptor');
        if (name === 'entitydescriptor') entityIds.push(attribute('entityID'));
        if (name === 'keydescriptor') {
          isSigningKey = isOfProvider && ['', 'signing'].includes(attribute('use'));
        }
        if (name === 'x509certificate' && isSigningKey) certificates.push('');
        if (
          name === 'singlesignonservice' &&
          isOfProvider &&
          attribute('Binding') === redirectBinding
        ) {
          signInUrls.push(attribute('Location'));
        }
        if (element.selfClosing) return;
        inside.push(name);
        element.onEndTag(() => {
          if (inside.includes(name)) inside.splice(inside.lastIndexOf(name));
        });
      },
      text({ text }) {
        if (inside.at(-1) !== 'x509certificate' || !isSigningKey) return;
        certificates.push(`${certificates.pop() ?? ''}${text.replace(/\s/gu, '')}`);
      },
    })
    .transform(xml);
  return {
    entityId: entityIds.length === 1 ? entityIds[0] : undefined,
    signInUrl: signInUrls[0],
    signingCertificates: [...new Set(certificates)],
  };
}

/**
 * Reads `xml` with an HTML parser: whoever registers a provider vouches for its metadata, so it
 * need not be judged as XML, and only the values read here are kept.
 */
export function readSamlProviderMetadata(
  xml: string,
): PuniValueOrProblem<PuniSamlProviderMetadata> {
  const metadata = providerMetadata(readElements(xml));
  if (!(metadata instanceof type.errors)) return { value: metadata };
  const missing = [...metadata].map(({ expected }) => expected);
  return { problem: `the SAML metadata must have ${missing.join('; ')}` };
}
