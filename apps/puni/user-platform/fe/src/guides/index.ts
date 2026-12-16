import { entraIdGuide } from './entra-id';
import { genericOidcGuide } from './generic-oidc';
import { genericSamlGuide } from './generic-saml';
import { googleWorkspaceGuide } from './google-workspace';
import type { PuniGuide } from './guide';
import { oktaGuide } from './okta';

export { guideValues, type PuniGuide, type PuniGuideValue } from './guide';

export const guides: readonly PuniGuide[] = [
  genericOidcGuide,
  genericSamlGuide,
  oktaGuide,
  entraIdGuide,
  googleWorkspaceGuide,
];

export function findGuide(id: string): PuniGuide | undefined {
  return guides.find((guide) => guide.id === id);
}
