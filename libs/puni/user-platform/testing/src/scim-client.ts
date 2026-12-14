import { type } from 'arktype';

interface ScimUser {
  readonly userName: string;
  readonly externalId?: string;
  readonly name?: { readonly givenName: string; readonly familyName: string };
  readonly emails?: readonly { readonly value: string; readonly primary?: boolean }[];
  readonly active?: boolean;
}

interface ScimGroup {
  readonly displayName: string;
  readonly externalId?: string;
  /** The ids of its users. */
  readonly members?: readonly string[];
}

interface ScimGroupChange {
  readonly displayName?: string;
  readonly addedMembers?: readonly string[];
  readonly removedMembers?: readonly string[];
}

interface ScimAnswer {
  readonly status: number;
  /** Of the resource answered, which the next request names; absent in a refusal. */
  readonly id?: string;
  readonly body: unknown;
}

const schemas = {
  user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  patch: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
};

const resource = type({ id: 'string' });

const memberValues = (ids: readonly string[]) => ids.map((value) => ({ value }));

/**
 * Sends what an identity provider's directory sends to the SCIM endpoint `baseUrl`, which ends in
 * `/scim/v2`. A refusal is an answer as any other, since a test asks for it. A group is deactivated
 * by deleting it, as SCIM knows no inactive one.
 */
export function createScimClient({
  baseUrl,
  token,
  send = (request) => fetch(request),
}: {
  readonly baseUrl: string;
  readonly token: string;
  /** Delivers a request; the global fetch where absent. */
  readonly send?: (request: Request) => Promise<Response>;
}) {
  const ask = async (method: string, path: string, body?: object): Promise<ScimAnswer> => {
    const response = await send(
      new Request(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/scim+json',
          ...(body === undefined ? {} : { 'content-type': 'application/scim+json' }),
        },
        body: body === undefined ? null : JSON.stringify(body),
      }),
    );
    const text = await response.text();
    const answered: unknown = text === '' ? undefined : JSON.parse(text);
    const { status } = response;
    return response.ok && resource.allows(answered)
      ? { status, id: answered.id, body: answered }
      : { status, body: answered };
  };
  const patch = (path: string, operations: readonly object[]) =>
    ask('PATCH', path, { schemas: [schemas.patch], Operations: operations });
  const userPath = (id: string) => `/Users/${encodeURIComponent(id)}`;
  const groupPath = (id: string) => `/Groups/${encodeURIComponent(id)}`;
  return {
    createUser: (user: ScimUser) =>
      ask('POST', '/Users', { schemas: [schemas.user], active: true, ...user }),
    changeUser: (id: string, changes: Partial<ScimUser>) =>
      patch(userPath(id), [{ op: 'replace', value: changes }]),
    deactivateUser: (id: string) =>
      patch(userPath(id), [{ op: 'replace', path: 'active', value: false }]),
    deleteUser: (id: string) => ask('DELETE', userPath(id)),
    createGroup: ({ members = [], ...group }: ScimGroup) =>
      ask('POST', '/Groups', {
        schemas: [schemas.group],
        ...group,
        members: memberValues(members),
      }),
    changeGroup: (
      id: string,
      { displayName, addedMembers = [], removedMembers = [] }: ScimGroupChange,
    ) =>
      patch(groupPath(id), [
        ...(displayName === undefined
          ? []
          : [{ op: 'replace', path: 'displayName', value: displayName }]),
        ...(addedMembers.length === 0
          ? []
          : [{ op: 'add', path: 'members', value: memberValues(addedMembers) }]),
        ...removedMembers.map((member) => ({
          op: 'remove',
          path: `members[value eq ${JSON.stringify(member)}]`,
        })),
      ]),
    deleteGroup: (id: string) => ask('DELETE', groupPath(id)),
  };
}
