import { useActionState, useEffect, useState } from 'react';
import type { PuniSsoConnectionBody } from '@puni-monorepo/user-platform-contracts';
import { findGuide, guides, guideValues, type PuniGuide } from '../../guides';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniSelect } from '../../kit';
import {
  organizationPathOf,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from '../organization/organization-frame';
import { PuniPageLink } from '../sign-in/page-link';
import {
  type PuniProviderValue,
  PuniProviderValues,
  PuniServiceProviderValues,
  readProviderValues,
} from './provider-values';
import { PuniSelection, PuniSsoLinks, ssoPathOf } from './sso-frame';
import {
  type PuniSsoProviderListed,
  registerSsoConnection,
  ssoProvidersOf,
  startTestSignIn,
} from './sso-routes';

const guideOptions = guides.map(({ id, name, protocol }) => ({
  value: id,
  label: `${name} (${protocol.toUpperCase()})`,
}));

export async function runTestSignIn(organization: string, connection: string) {
  const back = new URL(ssoPathOf(organization, connection), window.location.origin);
  back.searchParams.set('test', 'ran');
  const started = await startTestSignIn(connection, back.href);
  if ('refusal' in started) return started.refusal;
  window.location.assign(started.body.url);
  return undefined;
}

function PuniSteps({
  label,
  steps,
}: {
  readonly label: string;
  readonly steps: readonly string[];
}) {
  return (
    <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm" aria-label={label}>
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

function PuniRegistered({
  organization,
  guide,
  connection,
}: {
  readonly organization: string;
  readonly guide: PuniGuide;
  readonly connection: PuniSsoConnectionBody;
}) {
  const [refusal, setRefusal] = useState<string>();
  return (
    <PuniCard title="Connection registered" description={`Its id: ${connection.id}`}>
      <PuniServiceProviderValues connection={connection} />
      {!connection.domainVerified && (
        <PuniAlert
          title={`Nobody signs in through it until the organization verifies ${connection.domain}.`}
        >
          <PuniPageLink to={organizationPathOf(organization, '/domains')}>Domains</PuniPageLink>
        </PuniAlert>
      )}
      <PuniSteps label="At the provider, then" steps={guide.afterRegistration} />
      {guide.scim !== undefined && <p className="text-sm">{guide.scim}</p>}
      <PuniRefusal refusal={refusal} />
      <PuniButton onClick={() => void runTestSignIn(organization, connection.id).then(setRefusal)}>
        Run the test sign-in
      </PuniButton>
      <PuniPageLink to={ssoPathOf(organization, connection.id)}>Open the connection</PuniPageLink>
    </PuniCard>
  );
}

function PuniGuideForm({
  organization,
  guide,
  onRegistered,
}: {
  readonly organization: string;
  readonly guide: PuniGuide;
  readonly onRegistered: (connection: PuniSsoConnectionBody) => void;
}) {
  const hinted = guideValues.flatMap((value) => {
    const hint = guide.hints[value];
    return hint === undefined ? [] : [[value, hint] as const];
  });
  const values: readonly (readonly [PuniProviderValue, string | undefined])[] = [
    ...hinted,
    ['domain', 'An organization-verified domain: auth signs in only addresses there.'],
  ];
  const [{ refusal }, registerWithForm, isRegistering] = useActionState(
    async (_state: { readonly refusal?: string }, form: FormData) => {
      const request = readProviderValues(
        form,
        values.map(([value]) => value),
      );
      const answer = await registerSsoConnection(organization, request);
      if ('refusal' in answer) return { refusal: answer.refusal };
      onRegistered(answer.body);
      return {};
    },
    {},
  );
  return (
    <form className="flex flex-col gap-4" action={registerWithForm}>
      <PuniSteps label={`At ${guide.name}`} steps={guide.atProvider} />
      <PuniProviderValues values={values} />
      <PuniRefusal refusal={refusal} />
      <PuniButton type="submit" disabled={isRegistering}>
        Register the connection
      </PuniButton>
    </form>
  );
}

function PuniProviders({ organization }: { readonly organization: string }) {
  const [providers, setProviders] = useState<readonly PuniSsoProviderListed[]>();
  const [refusal, setRefusal] = useState<string>();
  const readProviders = async () => {
    const answer = await ssoProvidersOf(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else {
      setRefusal(undefined);
      setProviders(answer.body.providers);
    }
  };
  useEffect(() => {
    void readProviders();
  }, [organization]);
  return (
    <PuniCard title="Single sign-on" description={`Of the organization ${organization}`}>
      <PuniSsoLinks organization={organization} />
      <PuniSelection organization={organization} onSelected={readProviders} />
      <PuniRefusal refusal={refusal} />
      <ul className="flex flex-col gap-2" aria-label="Registered connections">
        {providers?.map(({ providerId, type, issuer, domain, domainVerified }) => (
          <li key={providerId}>
            <PuniPageLink to={ssoPathOf(organization, providerId)}>
              {type.toUpperCase()} {issuer} for {domain}
              {domainVerified ? '' : ' (domain not verified)'}
            </PuniPageLink>
          </li>
        ))}
      </ul>
    </PuniCard>
  );
}

function PuniSsoWizard({ organization }: { readonly organization: string }) {
  const [guide, setGuide] = useState(guides[0]);
  const [registered, setRegistered] = useState<PuniSsoConnectionBody>();
  return (
    <>
      <PuniProviders organization={organization} />
      <PuniCard
        title="Set up a connection"
        description="Pick the identity provider, do the steps its guide gives, and register the connection; then give the provider the values auth shows and run the test sign-in."
      >
        <PuniField label="Identity provider">
          {(id) => (
            <PuniSelect
              id={id}
              options={guideOptions}
              value={guide?.id}
              onChange={(event) => {
                setGuide(findGuide(event.target.value));
                setRegistered(undefined);
              }}
            />
          )}
        </PuniField>
        {guide !== undefined && (
          <>
            <p role="note" className="text-sm">
              {guide.name} guide, version {guide.version} of {guide.revised}
            </p>
            <PuniGuideForm
              key={guide.id}
              organization={organization}
              guide={guide}
              onRegistered={setRegistered}
            />
          </>
        )}
      </PuniCard>
      {guide !== undefined && registered !== undefined && (
        <PuniRegistered organization={organization} guide={guide} connection={registered} />
      )}
    </>
  );
}

export function PuniSsoWizardPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="Single sign-on">
      <PuniSsoWizard organization={organization} />
    </PuniSignedInOnly>
  );
}
