import type { PuniGuide } from './guide';

export const genericOidcGuide: PuniGuide = {
  id: 'generic-oidc',
  name: 'Any OIDC provider',
  protocol: 'oidc',
  version: 1,
  revised: '2026-12-16',
  atProvider: [
    'Create a confidential web application that signs people in by the authorization code flow.',
    'Let it ask for the scopes openid, email and profile, and have it send a verified email claim.',
    'Note its client ID and client secret.',
  ],
  hints: {
    discoveryUrl:
      'The issuer followed by /.well-known/openid-configuration, served over https; auth reads it and tries each endpoint it names.',
    clientId: "The application's client ID.",
    clientSecret: 'Auth stores it encrypted and never shows it again.',
  },
  afterRegistration: [
    "Add the redirect URI shown below to the application's allowed redirect URIs.",
    'Assign the application to the people who sign in through it, yourself first.',
    'Run the test sign-in: it signs you in through the provider and links that identity to your account.',
  ],
};
