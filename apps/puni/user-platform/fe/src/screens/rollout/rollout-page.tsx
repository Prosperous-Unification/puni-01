import { useActionState, useEffect, useState } from 'react';
import type {
  PuniMemberLinkBody,
  PuniRolloutBody,
  PuniRolloutMove,
} from '@puni-monorepo/user-platform-contracts';
import { PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import {
  organizationPathOf,
  PuniOrganizationLinks,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from '../organization/organization-frame';
import { readText } from '../sign-in/ask-auth';
import { PuniPageLink } from '../sign-in/page-link';
import { PuniSelection } from '../sso/sso-frame';
import { type PuniSsoProviderListed, ssoProvidersOf } from '../sso/sso-routes';
import { moveRollout, rolloutOf, setGraceDate, startSsoSignIn } from './rollout-routes';

const stateNames: Readonly<Record<PuniRolloutMove['state'], string>> = {
  off: 'Off',
  available: 'Available',
  enforced: 'Enforced',
};

export function PuniRolloutLinks({ organization }: { readonly organization: string }) {
  return (
    <nav aria-label="SSO rollout pages" className="flex flex-wrap gap-4 text-sm">
      <PuniPageLink to={organizationPathOf(organization, '/rollout')}>Rollout</PuniPageLink>
      <PuniPageLink to={organizationPathOf(organization, '/enforcement')}>Enforcement</PuniPageLink>
      <PuniPageLink to={organizationPathOf(organization, '/activity')}>Activity log</PuniPageLink>
    </nav>
  );
}

function describeLink({ email, role, isLinked, isPostponed }: PuniMemberLinkBody) {
  const linked = isLinked ? 'linked' : isPostponed ? 'not linked, postponed' : 'not linked';
  return `${email} (${role}): ${linked}`;
}

/** Making SSO available asks for the admin's own sign-in through one of the connections. */
function PuniConnectionSignIn({ organization }: { readonly organization: string }) {
  const [providers, setProviders] = useState<readonly PuniSsoProviderListed[]>();
  const [refusal, setRefusal] = useState<string>();
  const readProviders = async () => {
    const answer = await ssoProvidersOf(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else setProviders(answer.body.providers);
  };
  const signIn = async (connection: string) => {
    const back = new URL(window.location.pathname, window.location.origin).href;
    const started = await startSsoSignIn(connection, back);
    if ('refusal' in started) setRefusal(started.refusal);
    else window.location.assign(started.body.url);
  };
  return (
    <section className="flex flex-col gap-2">
      <p>
        SSO becomes available once you have signed in through one of the organization&apos;s
        connections with your own linked identity.
      </p>
      <PuniSelection organization={organization} onSelected={readProviders} />
      <PuniRefusal refusal={refusal} />
      <ul className="flex flex-col gap-2" aria-label="Connections to sign in through">
        {providers?.map(({ providerId, issuer }) => (
          <li key={providerId}>
            <PuniButton variant="outline" onClick={() => void signIn(providerId)}>
              Sign in through {issuer}
            </PuniButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PuniGraceDateForm({
  organization,
  showRollout,
}: {
  readonly organization: string;
  readonly showRollout: (rollout: PuniRolloutBody) => void;
}) {
  const [{ refusal }, saveWithForm, isSaving] = useActionState(
    async (_state: { readonly refusal?: string }, form: FormData) => {
      const date = readText(form, 'graceDate');
      const answer = await setGraceDate(
        organization,
        date === '' ? null : new Date(`${date}T00:00:00`).toISOString(),
      );
      if ('refusal' in answer) return { refusal: answer.refusal };
      showRollout(answer.body);
      return {};
    },
    {},
  );
  return (
    <form className="flex flex-col gap-2" action={saveWithForm}>
      <PuniRefusal refusal={refusal} />
      <PuniField
        label="Grace date"
        hint="Members who have not linked by then are reminded by email. Leave it empty to clear it."
      >
        {(id) => <PuniInput id={id} name="graceDate" type="date" />}
      </PuniField>
      <PuniButton type="submit" variant="outline" disabled={isSaving}>
        Save the grace date
      </PuniButton>
    </form>
  );
}

function PuniRollout({ organization }: { readonly organization: string }) {
  const [rollout, setRollout] = useState<PuniRolloutBody>();
  const [refusal, setRefusal] = useState<string>();
  useEffect(() => {
    void rolloutOf(organization).then((answer) => {
      if ('refusal' in answer) setRefusal(answer.refusal);
      else setRollout(answer.body);
    });
  }, [organization]);
  // A move answers the rollout without its members, which stay as they were.
  const showRollout = (answered: PuniRolloutBody) => {
    setRefusal(undefined);
    setRollout((shown) => ({ ...answered, members: answered.members ?? shown?.members }));
  };
  const move = async (state: PuniRolloutMove['state']) => {
    const answer = await moveRollout(organization, state);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else showRollout(answer.body);
  };
  const state = rollout?.state;
  return (
    <PuniCard
      title="SSO rollout"
      description="Off, available with prompts to link, or enforced. Nothing switches on by itself."
    >
      <PuniOrganizationLinks organization={organization} />
      <PuniRolloutLinks organization={organization} />
      {rollout !== undefined && (
        <p role="status">
          SSO rollout: {stateNames[rollout.state]}
          {rollout.graceDate !== undefined &&
            `, grace date ${new Date(rollout.graceDate).toLocaleDateString()}`}
        </p>
      )}
      <PuniRefusal refusal={refusal} />
      {state === 'off' && (
        <>
          <PuniButton onClick={() => void move('available')}>Make SSO available</PuniButton>
          <PuniConnectionSignIn organization={organization} />
        </>
      )}
      {state === 'available' && (
        <>
          <PuniButton variant="outline" onClick={() => void move('off')}>
            Turn SSO off
          </PuniButton>
          <PuniGraceDateForm organization={organization} showRollout={showRollout} />
        </>
      )}
      <ul className="flex flex-col gap-1" aria-label="Linked state of the members">
        {rollout?.members?.map((member) => (
          <li key={member.person} aria-label={member.email}>
            {describeLink(member)}
          </li>
        ))}
      </ul>
    </PuniCard>
  );
}

export function PuniRolloutPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="SSO rollout">
      <PuniRollout organization={organization} />
    </PuniSignedInOnly>
  );
}
