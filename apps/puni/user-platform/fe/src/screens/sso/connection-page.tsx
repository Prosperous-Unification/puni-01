import { useActionState, useEffect, useState } from 'react';
import type {
  PuniCertificateStatusBody,
  PuniScimConnectionBody,
  PuniSsoConnectionBody,
} from '@puni-monorepo/user-platform-contracts';
import { authClient } from '../../auth-client';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniInput, PuniSelect } from '../../kit';
import { navigate } from '../../navigation';
import {
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from '../organization/organization-frame';
import { readText } from '../sign-in/ask-auth';
import {
  type PuniProviderValue,
  PuniProviderValues,
  PuniServiceProviderValues,
  readProviderValues,
} from './provider-values';
import { PuniSelection, PuniSsoLinks, ssoPathOf, useConnectionOfPage } from './sso-frame';
import {
  certificateStatusOf,
  deleteSsoConnection,
  pairScimConnection,
  scimConnectionsOf,
  updateSsoConnection,
} from './sso-routes';
import { runTestSignIn } from './sso-wizard-page';

interface PuniConnectionKey {
  readonly organization: string;
  readonly connection: string;
}

type PuniChangeState = { readonly refusal?: string; readonly changed?: PuniSsoConnectionBody };
type PuniPairingState = { readonly refusal?: string; readonly to?: string };

interface PuniLinkedAccount {
  readonly providerId: string;
  readonly accountId: string;
}

const statusTexts: Readonly<Record<PuniCertificateStatusBody['status'], string>> = {
  healthy: 'Healthy',
  expiring:
    'Expiring: a signing certificate ends within 30 days; add the next one by new metadata.',
  failing: 'Failing: a signing certificate has expired, and the provider still signs with it.',
};

const samlValues: readonly [PuniProviderValue, string][] = [
  ['metadataUrl', 'New metadata, by URL or as XML: its certificates replace those above.'],
  ['metadataXml', 'Both the ending and the next certificate, during a rollover.'],
];
const oidcValues: readonly [PuniProviderValue, string][] = [
  ['discoveryUrl', 'Only to change it.'],
  ['clientId', 'Only to change it.'],
  ['clientSecret', 'Only to replace it.'],
];

function PuniTestSignIn({ organization, connection }: PuniConnectionKey) {
  const { data: signedIn } = authClient.useSession();
  const [linked, setLinked] = useState<PuniLinkedAccount>();
  const [refusal, setRefusal] = useState<string>();
  const search = new URLSearchParams(window.location.search);
  const hasRun = search.get('test') === 'ran';
  const failure = search.get('error');
  useEffect(() => {
    void authClient.listAccounts().then(({ data: accounts }) => {
      setLinked(accounts?.find(({ providerId }) => providerId === connection));
    });
  }, [connection]);
  return (
    <PuniCard
      title="Test sign-in"
      description="Your own sign-in through the connection, which links that identity to your account."
    >
      {hasRun && failure !== null && (
        <PuniAlert
          variant="destructive"
          title={`The test sign-in failed: ${failure}: ${search.get('error_description') ?? ''}`}
        />
      )}
      {hasRun && failure === null && linked !== undefined && (
        <PuniAlert
          title={`The test sign-in passed: you signed in as ${signedIn?.user.email ?? ''}, whom the provider names ${linked.accountId}.`}
        />
      )}
      {!hasRun && linked !== undefined && (
        <p role="status">
          Your account is linked to this connection, which names you {linked.accountId}.
        </p>
      )}
      <PuniRefusal refusal={refusal} />
      <PuniButton onClick={() => void runTestSignIn(organization, connection).then(setRefusal)}>
        Run the test sign-in
      </PuniButton>
    </PuniCard>
  );
}

function PuniCertificates({ status }: { readonly status: PuniCertificateStatusBody | undefined }) {
  if (status === undefined) return null;
  const { certificates } = status;
  return (
    <PuniCard title="Signing certificates">
      <PuniAlert
        variant={status.status === 'failing' ? 'destructive' : 'default'}
        title={`Certificate status: ${statusTexts[status.status]}`}
      />
      {certificates.length === 0 ? (
        <p className="text-sm">
          None: an OIDC provider signs by the keys it publishes, which auth reads at each sign-in.
        </p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm" aria-label="Certificates">
          {certificates.map(({ fingerprint, notAfter, status: each }) => (
            <li key={fingerprint} className="break-all">
              <span className="font-mono">{fingerprint}</span>: {each}, until{' '}
              {new Date(notAfter).toLocaleString()}
            </li>
          ))}
        </ul>
      )}
    </PuniCard>
  );
}

function PuniConnectionChange({
  organization,
  connection,
  isSaml,
  onChanged,
}: PuniConnectionKey & { readonly isSaml: boolean; readonly onChanged: () => Promise<void> }) {
  const values = isSaml ? samlValues : oidcValues;
  const [{ refusal, changed }, changeWithForm, isChanging] = useActionState(
    async (_state: PuniChangeState, form: FormData): Promise<PuniChangeState> => {
      const update = readProviderValues(
        form,
        values.map(([value]) => value),
      );
      const answer = await updateSsoConnection(organization, connection, update);
      if ('refusal' in answer) return { refusal: answer.refusal };
      await onChanged();
      return { changed: answer.body };
    },
    {},
  );
  return (
    <PuniCard title="Change the connection">
      <form className="flex flex-col gap-4" action={changeWithForm}>
        <PuniProviderValues values={values} />
        <PuniRefusal refusal={refusal} />
        {changed !== undefined && (
          <>
            <p role="status">Changed. Give the provider these values:</p>
            <PuniServiceProviderValues connection={changed} />
          </>
        )}
        <PuniButton type="submit" variant="outline" disabled={isChanging}>
          Save the changes
        </PuniButton>
      </form>
    </PuniCard>
  );
}

function PuniScimPairing({ organization, connection }: PuniConnectionKey) {
  const [directories, setDirectories] = useState<readonly PuniScimConnectionBody[]>();
  const [refusal, setRefusal] = useState<string>();
  const readDirectories = async () => {
    const answer = await scimConnectionsOf(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else {
      setRefusal(undefined);
      setDirectories(answer.body.filter(({ state }) => state === 'active'));
    }
  };
  useEffect(() => {
    void readDirectories();
  }, [organization]);
  const [paired, pairWithForm, isPairing] = useActionState(
    async (_state: PuniPairingState, form: FormData): Promise<PuniPairingState> => {
      const scimConnection = readText(form, 'scimConnection');
      const answer = await pairScimConnection(organization, connection, {
        scimConnection,
        externalIdClaim: readText(form, 'externalIdClaim'),
      });
      return 'refusal' in answer ? { refusal: answer.refusal } : { to: scimConnection };
    },
    {},
  );
  const options = (directories ?? []).map(({ id }) => ({ value: id, label: id }));
  return (
    <PuniCard
      title="SCIM pairing"
      description="Signs in whom a directory provisioned by the claim of the provider that carries the directory's externalId."
    >
      <PuniSelection organization={organization} onSelected={readDirectories} />
      <PuniRefusal refusal={refusal ?? paired.refusal} />
      {paired.to !== undefined && <p role="status">Paired with the SCIM connection {paired.to}.</p>}
      <form className="flex flex-col gap-4" action={pairWithForm}>
        <PuniField label="SCIM connection">
          {(id) => <PuniSelect id={id} name="scimConnection" options={options} />}
        </PuniField>
        <PuniField label="Claim that carries externalId">
          {(id) => <PuniInput id={id} name="externalIdClaim" />}
        </PuniField>
        <PuniButton type="submit" variant="outline" disabled={isPairing}>
          Pair with the SCIM connection
        </PuniButton>
      </form>
    </PuniCard>
  );
}

function PuniSsoConnection({ organization, connection }: PuniConnectionKey) {
  const [status, setStatus] = useState<PuniCertificateStatusBody>();
  const [refusal, setRefusal] = useState<string>();
  const readStatus = async () => {
    const answer = await certificateStatusOf(organization, connection);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else setStatus(answer.body);
  };
  useEffect(() => {
    void readStatus();
  }, [organization, connection]);
  const remove = async () => {
    const answer = await deleteSsoConnection(organization, connection);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else navigate(ssoPathOf(organization));
  };
  return (
    <>
      <PuniCard title="Connection" description={`Its id: ${connection}`}>
        <PuniSsoLinks organization={organization} />
        <PuniRefusal refusal={refusal} />
      </PuniCard>
      <PuniTestSignIn organization={organization} connection={connection} />
      <PuniCertificates status={status} />
      {status !== undefined && (
        <PuniConnectionChange
          organization={organization}
          connection={connection}
          // Registration refuses SAML metadata without a signing certificate; OIDC has none.
          isSaml={status.certificates.length > 0}
          onChanged={readStatus}
        />
      )}
      <PuniScimPairing organization={organization} connection={connection} />
      <PuniButton variant="destructive" onClick={() => void remove()}>
        Delete the connection
      </PuniButton>
    </>
  );
}

export function PuniSsoConnectionPage() {
  const organization = useOrganizationOfPage();
  const connection = useConnectionOfPage();
  return (
    <PuniSignedInOnly title="Connection">
      <PuniSsoConnection organization={organization} connection={connection} />
    </PuniSignedInOnly>
  );
}
