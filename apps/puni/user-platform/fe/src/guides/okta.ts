import type { PuniGuide } from './guide';

export const oktaGuide: PuniGuide = {
  id: 'okta',
  name: 'Okta',
  protocol: 'oidc',
  version: 1,
  revised: '2026-12-16',
  atProvider: [
    'In the Okta Admin Console, open Applications, then Create App Integration.',
    'Choose OIDC - OpenID Connect and the application type Web Application.',
    'Keep the grant type Authorization Code. Leave the sign-in redirect URI for now: auth shows it once the connection is registered.',
    'Save, and copy the client ID and a client secret from the General tab.',
  ],
  hints: {
    discoveryUrl:
      'https://YOUR-OKTA-DOMAIN/.well-known/openid-configuration, or with /oauth2/default before /.well-known for its default authorization server.',
    clientId: 'From the General tab of the application.',
    clientSecret: 'From the General tab of the application.',
  },
  afterRegistration: [
    'Add the redirect URI shown below as a Sign-in redirect URI of the application.',
    'Assign the application to yourself and to the people who sign in through it.',
    'Run the test sign-in.',
  ],
  scim: "Okta's SCIM sends the Okta username as userName and externalId: pair the SCIM connection by the claim preferred_username.",
};
