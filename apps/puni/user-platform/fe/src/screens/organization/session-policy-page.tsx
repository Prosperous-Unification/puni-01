import { useActionState, useEffect, useState } from 'react';
import type { PuniSessionPolicyBody } from '@puni-monorepo/user-platform-contracts';
import { PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import { readText } from '../sign-in/ask-auth';
import {
  PuniOrganizationLinks,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from './organization-frame';
import { sessionPolicyOf, setSessionPolicy } from './organization-routes';

const minuteSeconds = 60;

const minutesOf = (seconds: number) => String(seconds / minuteSeconds);

function describePolicy({ lifetimeSeconds, idleTimeoutSeconds }: PuniSessionPolicyBody) {
  return `Sessions last ${minutesOf(lifetimeSeconds)} minutes at most, and end after ${minutesOf(idleTimeoutSeconds)} minutes unused.`;
}

function PuniSessionPolicy({ organization }: { readonly organization: string }) {
  const [policy, setPolicy] = useState<PuniSessionPolicyBody>();
  const [readRefusal, setReadRefusal] = useState<string>();
  useEffect(() => {
    void sessionPolicyOf(organization).then((answer) => {
      if ('refusal' in answer) setReadRefusal(answer.refusal);
      else setPolicy(answer.body);
    });
  }, [organization]);
  const [{ refusal }, saveWithForm, isSaving] = useActionState(
    async (_state: { readonly refusal?: string }, form: FormData) => {
      const answer = await setSessionPolicy(organization, {
        lifetimeSeconds: Number(readText(form, 'lifetime')) * minuteSeconds,
        idleTimeoutSeconds: Number(readText(form, 'idle')) * minuteSeconds,
      });
      if ('refusal' in answer) return { refusal: answer.refusal };
      setReadRefusal(undefined);
      setPolicy(answer.body);
      return {};
    },
    {},
  );
  return (
    <PuniCard
      title="Session policy"
      description="How long a session may act in the organization, and how long unused."
    >
      <PuniOrganizationLinks organization={organization} />
      <PuniRefusal refusal={readRefusal} />
      {policy !== undefined && <p role="status">{describePolicy(policy)}</p>}
      <PuniRefusal refusal={refusal} />
      <form className="flex flex-col gap-4" action={saveWithForm}>
        <PuniField label="Lifetime in minutes" hint="From 5 minutes to 30 days.">
          {(id) => <PuniInput id={id} name="lifetime" type="number" step="1" required />}
        </PuniField>
        <PuniField label="Idle timeout in minutes" hint="From 5 minutes to 7 days.">
          {(id) => <PuniInput id={id} name="idle" type="number" step="1" required />}
        </PuniField>
        <PuniButton type="submit" disabled={isSaving}>
          Save the session policy
        </PuniButton>
      </form>
    </PuniCard>
  );
}

export function PuniSessionPolicyPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="Session policy">
      <PuniSessionPolicy organization={organization} />
    </PuniSignedInOnly>
  );
}
