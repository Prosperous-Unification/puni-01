import type { PuniGuide } from './guide';

export const entraIdGuide: PuniGuide = {
  id: 'entra-id',
  name: 'Microsoft Entra ID',
  protocol: 'oidc',
  version: 1,
  revised: '2026-12-16',
  atProvider: [
    'In the Microsoft Entra admin center, open App registrations, then New registration.',
    'Choose Accounts in this organizational directory only, so that only your tenant signs in.',
    'Leave the redirect URI for now: auth shows it once the connection is registered.',
    'Under Certificates & secrets, add a client secret and copy its value.',
    'Under Token configuration, add the optional claim email to the ID token.',
  ],
  hints: {
    discoveryUrl:
      'https://login.microsoftonline.com/YOUR-TENANT-ID/v2.0/.well-known/openid-configuration, with your tenant ID and not common.',
    clientId: 'The Application (client) ID on the Overview page.',
    clientSecret: 'The value of the secret, shown once by Entra.',
  },
  afterRegistration: [
    'Under Authentication, add a Web platform with the redirect URI shown below.',
    'Run the test sign-in.',
  ],
  scim: "Entra's SCIM sends mailNickname as externalId, and its sub is different for each application: pair the SCIM connection by a claim that carries mailNickname.",
};
