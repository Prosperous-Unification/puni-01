/** What a session made through an SSO connection may reach. */
export interface PuniSsoConfinement {
  /** Of the connection, or nothing where the connection is gone. */
  readonly organization: string | undefined;
}

/**
 * Whether a session may act where `organization` decides, or nobody does. Whoever runs an identity
 * provider can make a session of any person linked to it, so such a session reaches no further than
 * the provider's own organization.
 */
export function isWithinConfinement(
  confinement: PuniSsoConfinement | undefined,
  organization: string | undefined,
): boolean {
  if (confinement === undefined) return true;
  return organization !== undefined && confinement.organization === organization;
}
