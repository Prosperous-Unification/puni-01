interface PuniPresentConnection {
  readonly connection: string;
  readonly person: string;
}

/** By connection, not by person: a person's second tab is a second entry. */
export interface PuniPresence {
  readonly connectionsByOrganization: Map<string, Map<string, string>>;
  readonly organizationByConnection: Map<string, string>;
}

export function createPresence(): PuniPresence {
  return { connectionsByOrganization: new Map(), organizationByConnection: new Map() };
}

export function enterPresence(
  presence: PuniPresence,
  { organization, connection, person }: PuniPresentConnection & { readonly organization: string },
): void {
  const connections =
    presence.connectionsByOrganization.get(organization) ?? new Map<string, string>();
  connections.set(connection, person);
  presence.connectionsByOrganization.set(organization, connections);
  presence.organizationByConnection.set(connection, organization);
}

/** The organization the connection was present in; none where it was in none. */
export function leavePresence(presence: PuniPresence, connection: string): string | undefined {
  const organization = presence.organizationByConnection.get(connection);
  if (organization === undefined) return undefined;
  presence.organizationByConnection.delete(connection);
  const connections = presence.connectionsByOrganization.get(organization);
  connections?.delete(connection);
  if (connections?.size === 0) presence.connectionsByOrganization.delete(organization);
  return organization;
}

export function presentConnectionsOf(
  presence: PuniPresence,
  organization: string,
): readonly PuniPresentConnection[] {
  const connections =
    presence.connectionsByOrganization.get(organization) ?? new Map<string, string>();
  return [...connections].map(([connection, person]) => ({ connection, person }));
}
