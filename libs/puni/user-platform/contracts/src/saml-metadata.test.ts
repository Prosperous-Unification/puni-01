import { describe, expect, test } from 'bun:test';

const redirect = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const post = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';

const keyOf = (certificate: string, use = '') =>
  `<md:KeyDescriptor${use}><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`;
const signInAt = (location: string, binding = redirect) =>
  `<md:SingleSignOnService Binding="${binding}" Location="${location}"/>`;
const providerOf = (...parts: readonly string[]) =>
  `<md:IDPSSODescriptor>${parts.join('')}</md:IDPSSODescriptor>`;
const entityOf = (...parts: readonly string[]) =>
  `<?xml version="1.0"?><md:EntityDescriptor entityID="https://idp.example.test/a&amp;b">${parts.join('')}</md:EntityDescriptor>`;

const signing = keyOf('AAAA', ' use="signing"');
const signIn = signInAt('https://idp.example.test/sso?x=1&#38;y=2');

async function read(xml: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readSamlProviderMetadata } = await import('./index');
  return readSamlProviderMetadata(xml);
}

describe("[p10] an identity provider's SAML metadata", () => {
  test('gives its entity id, its sign-in URL by redirect and each certificate it may sign with', async () => {
    const xml = entityOf(
      `<md:SPSSODescriptor>${keyOf('SPKY')}${signInAt('https://sp.example.test/')}</md:SPSSODescriptor>`,
      providerOf(
        keyOf('EEEE', ' use="encryption"'),
        keyOf('\n  AA\n  AA\n', ' use="signing"'),
        signing,
        keyOf('BBB='),
        signInAt('https://idp.example.test/post', post),
        signIn,
      ),
    );
    const value = {
      entityId: 'https://idp.example.test/a&b',
      signInUrl: 'https://idp.example.test/sso?x=1&y=2',
      signingCertificates: ['AAAA', 'BBB='],
    };
    expect(await read(xml)).toEqual({ value });
    expect(await read(xml.replaceAll(/(<\/?)(?:md|ds):/gu, '$1'))).toEqual({ value });
  });

  test.each([
    ['is no metadata', '<html><p>gone</p></html>', 'entityID'],
    ['describes two entities', entityOf(providerOf(signing, signIn)).repeat(2), 'entityID'],
    ['has no sign-in URL', entityOf(providerOf(signing)), 'SingleSignOnService'],
    [
      'takes no redirect',
      entityOf(providerOf(signing, signInAt('https://idp.example.test/', post))),
      'SingleSignOnService',
    ],
    ['has no certificate', entityOf(providerOf(signIn)), 'X509Certificate'],
    ['only encrypts', entityOf(providerOf(keyOf('AAAA', ' use="encryption"'), signIn)), 'X509'],
    ['has a certificate that is none', entityOf(providerOf(keyOf('<b>'), signIn)), 'X509'],
  ])('is refused by name where it %s', async (_name, xml, missing) => {
    const { problem } = await read(xml);
    expect(problem).toStartWith('the SAML metadata must have ');
    expect(problem).toContain(missing);
  });
});
