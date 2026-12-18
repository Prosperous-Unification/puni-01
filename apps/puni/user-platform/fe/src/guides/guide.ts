export const guideValues = [
  'discoveryUrl',
  'clientId',
  'clientSecret',
  'metadataUrl',
  'metadataXml',
] as const;

export type PuniGuideValue = (typeof guideValues)[number];

/** A change of its steps raises `version` and moves `revised`; the wizard asks for `hints`. */
export interface PuniGuide {
  readonly id: string;
  readonly name: string;
  readonly protocol: 'oidc' | 'saml';
  readonly version: number;
  readonly revised: string;
  readonly atProvider: readonly string[];
  readonly hints: Readonly<Partial<Record<PuniGuideValue, string>>>;
  readonly afterRegistration: readonly string[];
  readonly scim?: string;
}
