import type { PuniGuide } from './guide';

export const genericSamlGuide: PuniGuide = {
  id: 'generic-saml',
  name: 'Any SAML provider',
  protocol: 'saml',
  version: 1,
  revised: '2026-12-16',
  atProvider: [
    "Find the provider's SAML metadata: an https URL, or an XML document to download.",
    'It must name an https sign-in URL and at least one signing certificate.',
  ],
  hints: {
    metadataUrl: 'Auth fetches it once, now; give this or the XML, not both.',
    metadataXml: 'The whole metadata document, as the provider gives it.',
  },
  afterRegistration: [
    'Create an application at the provider with the entity ID and assertion consumer service URL shown below; the entity ID is also where auth serves its own metadata.',
    'Send the email address as the name ID, and sign the assertions.',
    'Assign the application to the people who sign in through it, yourself first.',
    'Run the test sign-in: it signs you in through the provider and links that identity to your account.',
  ],
};
