import { useEffect, useState } from 'react';
import type {
  PuniScimConnectionBody,
  PuniScimTokenBody,
} from '@puni-monorepo/user-platform-contracts';
import { PuniAlert, PuniButton, PuniCard } from '../../kit';
import {
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from '../organization/organization-frame';
import { PuniSelection, PuniSsoLinks } from './sso-frame';
import {
  createScimConnection,
  decommissionScimConnection,
  rotateScimCredential,
  scimConnectionsOf,
} from './sso-routes';

/** Where a directory sends its requests: better-auth's SCIM routes, under auth's base path. */
const scimBasePath = '/api/auth/scim/v2';

function PuniIssuedToken({ issued }: { readonly issued: PuniScimTokenBody }) {
  return (
    <PuniAlert
      title={`The token of ${issued.connection}, shown once: auth keeps only its digest. It ends ${new Date(issued.expiresAt).toLocaleString()}.`}
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt>SCIM base URL</dt>
        <dd className="font-mono break-all">
          {new URL(scimBasePath, window.location.origin).href}
        </dd>
        <dt>Token</dt>
        <dd className="font-mono break-all" aria-label="SCIM token">
          {issued.token}
        </dd>
      </dl>
    </PuniAlert>
  );
}

function PuniScimConnection({
  connection,
  rotate,
  decommission,
}: {
  readonly connection: PuniScimConnectionBody;
  readonly rotate: () => Promise<void>;
  readonly decommission: () => Promise<void>;
}) {
  const { id, state, credentials } = connection;
  const live = credentials.filter((credential) => credential.state === 'active');
  return (
    <li className="flex flex-col gap-2" aria-label={id}>
      <p className="font-medium">
        {id}: {state}
      </p>
      <ul className="text-sm" aria-label={`Tokens of ${id}`}>
        {live.map((credential) => (
          <li key={credential.id}>
            Token {credential.id}, until {new Date(credential.expiresAt).toLocaleString()}
          </li>
        ))}
      </ul>
      {state === 'active' && (
        <div className="flex flex-wrap gap-2">
          <PuniButton variant="outline" size="sm" onClick={() => void rotate()}>
            Rotate the token of {id}
          </PuniButton>
          <PuniButton variant="destructive" size="sm" onClick={() => void decommission()}>
            Decommission {id}
          </PuniButton>
        </div>
      )}
    </li>
  );
}

function PuniScim({ organization }: { readonly organization: string }) {
  const [connections, setConnections] = useState<readonly PuniScimConnectionBody[]>();
  const [issued, setIssued] = useState<PuniScimTokenBody>();
  const [refusal, setRefusal] = useState<string>();
  const readConnections = async () => {
    const answer = await scimConnectionsOf(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else {
      setRefusal(undefined);
      setConnections(answer.body);
    }
  };
  useEffect(() => {
    void readConnections();
  }, [organization]);
  const issueBy = async (asked: ReturnType<typeof createScimConnection>) => {
    const answer = await asked;
    if ('refusal' in answer) {
      setRefusal(answer.refusal);
      return;
    }
    setIssued(answer.body);
    await readConnections();
  };
  const decommission = async (connection: string) => {
    const answer = await decommissionScimConnection(organization, connection);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else {
      setIssued(undefined);
      await readConnections();
    }
  };
  return (
    <PuniCard
      title="SCIM"
      description="A directory provisions the organization's members through a SCIM connection, by a token shown once."
    >
      <PuniSsoLinks organization={organization} />
      <PuniSelection organization={organization} onSelected={readConnections} />
      <PuniRefusal refusal={refusal} />
      {issued !== undefined && <PuniIssuedToken issued={issued} />}
      <ul className="flex flex-col gap-4" aria-label="SCIM connections">
        {connections?.map((connection) => (
          <PuniScimConnection
            key={connection.id}
            connection={connection}
            rotate={() => issueBy(rotateScimCredential(organization, connection.id))}
            decommission={() => decommission(connection.id)}
          />
        ))}
      </ul>
      <PuniButton onClick={() => void issueBy(createScimConnection(organization))}>
        Create a SCIM connection
      </PuniButton>
    </PuniCard>
  );
}

export function PuniScimPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="SCIM">
      <PuniScim organization={organization} />
    </PuniSignedInOnly>
  );
}
