import type { PuniGuide } from './guide';

export const googleWorkspaceGuide: PuniGuide = {
  id: 'google-workspace',
  name: 'Google Workspace',
  protocol: 'saml',
  version: 1,
  revised: '2026-12-16',
  atProvider: [
    'In the Google Admin console, open Apps, then Web and mobile apps, then Add app, then Add custom SAML app.',
    'Name the app, then on Google Identity Provider details download the metadata (option 1).',
  ],
  hints: {
    metadataXml: 'The contents of the file GoogleIDPMetadata.xml.',
  },
  afterRegistration: [
    'On Service provider details, enter the ACS URL and entity ID shown below, and check Signed response.',
    'Choose the name ID format EMAIL, and Basic Information > Primary email as the name ID.',
    'Turn the app on for the people who sign in through it, yourself first, and wait for Google to apply it.',
    'Run the test sign-in.',
  ],
};
