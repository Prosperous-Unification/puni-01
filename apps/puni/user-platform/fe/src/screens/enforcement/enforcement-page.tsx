import { useActionState, useEffect, useState } from 'react';
import type { PuniRolloutBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniEnforcementRefusalReason } from '@puni-monorepo/user-platform-domain';
import { PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import {
  organizationPathOf,
  PuniOrganizationLinks,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from '../organization/organization-frame';
import { PuniRolloutLinks } from '../rollout/rollout-page';
import { rolloutOf } from '../rollout/rollout-routes';
import { readText } from '../sign-in/ask-auth';
import { PuniPageLink } from '../sign-in/page-link';
import { enrolPasskey, turnOffEnforcement, turnOnEnforcement } from './enforcement-routes';

/** In the order auth judges them, under the names it refuses by. */
const preconditions: Readonly<Record<PuniEnforcementRefusalReason, string>> = {
  'rollout-not-available': 'SSO is available, so that members have linked their identities',
  'sso-connection-not-active': 'a connection signs people in at a domain the organization verified',
  'sso-sign-in-required': 'you signed in to this session through one of those connections',
  'owner-passkey-required': 'an owner has a passkey, their way back in if the provider is lost',
};

type PuniEnrolmentState = { readonly refusal?: string; readonly added?: string };

function PuniPasskeyEnrolment() {
  const [{ refusal, added }, enrolWithForm, isEnrolling] = useActionState(
    async (_state: PuniEnrolmentState, form: FormData): Promise<PuniEnrolmentState> => {
      const name = readText(form, 'name');
      const answer = await enrolPasskey(name);
      return 'refusal' in answer ? { refusal: answer.refusal } : { added: name };
    },
    {},
  );
  return (
    <form className="flex flex-col gap-2" action={enrolWithForm}>
      <PuniRefusal refusal={refusal} />
      {added !== undefined && <p role="status">Your passkey {added} is added.</p>}
      <PuniField label="Name of the passkey" hint="So that you can tell your passkeys apart.">
        {(id) => <PuniInput id={id} name="name" required />}
      </PuniField>
      <PuniButton type="submit" variant="outline" disabled={isEnrolling}>
        Add a passkey
      </PuniButton>
    </form>
  );
}

function PuniEnforcement({ organization }: { readonly organization: string }) {
  const [rollout, setRollout] = useState<PuniRolloutBody>();
  const [refusal, setRefusal] = useState<string>();
  useEffect(() => {
    void rolloutOf(organization).then((answer) => {
      if ('refusal' in answer) setRefusal(answer.refusal);
      else setRollout(answer.body);
    });
  }, [organization]);
  const change = async (turn: typeof turnOnEnforcement) => {
    const answer = await turn(organization);
    setRefusal('refusal' in answer ? answer.refusal : undefined);
    if ('body' in answer) setRollout(answer.body);
  };
  const isEnforced = rollout?.state === 'enforced';
  return (
    <PuniCard
      title="Enforced SSO"
      description="People at the organization's domains then sign in only through its identity provider."
    >
      <PuniOrganizationLinks organization={organization} />
      <PuniRolloutLinks organization={organization} />
      {rollout !== undefined && (
        <p role="status">SSO is {isEnforced ? 'enforced' : 'not enforced'}.</p>
      )}
      <p>Enforcement turns on only where each of these holds:</p>
      <ul className="flex flex-col gap-1" aria-label="Preconditions">
        {Object.entries(preconditions).map(([name, holds]) => (
          <li key={name}>
            {name}: {holds}
          </li>
        ))}
      </ul>
      <PuniRefusal refusal={refusal} />
      {isEnforced ? (
        <PuniButton variant="destructive" onClick={() => void change(turnOffEnforcement)}>
          Turn off enforcement
        </PuniButton>
      ) : (
        <PuniButton onClick={() => void change(turnOnEnforcement)}>Turn on enforcement</PuniButton>
      )}
      <PuniPasskeyEnrolment />
      <PuniPageLink to={organizationPathOf(organization, '/recovery')}>
        Recover the organization with an owner&apos;s passkey
      </PuniPageLink>
    </PuniCard>
  );
}

export function PuniEnforcementPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="Enforced SSO">
      <PuniEnforcement organization={organization} />
    </PuniSignedInOnly>
  );
}
