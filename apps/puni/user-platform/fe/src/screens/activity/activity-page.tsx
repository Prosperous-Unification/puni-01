import { type SubmitEvent, useEffect, useState } from 'react';
import type { PuniActivityRowBody } from '@puni-monorepo/user-platform-contracts';
import { PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import {
  PuniOrganizationLinks,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from '../organization/organization-frame';
import { askOwnRoute } from '../reauthentication/ask-own-route';
import { PuniRolloutLinks } from '../rollout/rollout-page';
import { activityQueryOf } from './activity-query';

function describeActor({ actor }: PuniActivityRowBody): string {
  return actor.kind === 'system' ? 'system' : `${actor.kind}:${actor.id}`;
}

type PuniActivityState = {
  readonly refusal?: string;
  readonly activity?: readonly PuniActivityRowBody[];
};

function PuniActivityLog({ organization }: { readonly organization: string }) {
  const [{ refusal, activity }, setShown] = useState<PuniActivityState>({});
  const [isReading, setReading] = useState(false);
  const show = async (form: FormData | undefined) => {
    setReading(true);
    const answer = await askOwnRoute<readonly PuniActivityRowBody[]>(
      'GET',
      `/organizations/${encodeURIComponent(organization)}/activity-log`,
      { query: activityQueryOf(form) },
    );
    setShown('refusal' in answer ? { refusal: answer.refusal } : { activity: answer.body });
    setReading(false);
  };
  useEffect(() => {
    void show(undefined);
  }, [organization]);
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void show(new FormData(event.currentTarget));
  };
  return (
    <PuniCard
      title="Activity log"
      description="Every administrative change, newest first. Nobody edits or deletes a row."
    >
      <PuniOrganizationLinks organization={organization} />
      <PuniRolloutLinks organization={organization} />
      <form className="flex flex-col gap-2" onSubmit={submit}>
        <PuniField label="Action" hint="Such as enforcement.on or member.remove.">
          {(id) => <PuniInput id={id} name="action" />}
        </PuniField>
        <PuniField label="Actor" hint="person:<id>, scim-connection:<id> or system.">
          {(id) => <PuniInput id={id} name="actor" />}
        </PuniField>
        <PuniField label="From">{(id) => <PuniInput id={id} name="from" type="date" />}</PuniField>
        <PuniField label="To">{(id) => <PuniInput id={id} name="to" type="date" />}</PuniField>
        <PuniButton type="submit" variant="outline" disabled={isReading}>
          Show the activity
        </PuniButton>
      </form>
      <PuniRefusal refusal={refusal} />
      <ul className="flex flex-col gap-2" aria-label="Activity">
        {activity?.map((row, index) => (
          <li key={index} aria-label={row.action}>
            {new Date(row.at).toLocaleString()} · {describeActor(row)} · {row.action} · {row.target}
            : {row.summary}
          </li>
        ))}
      </ul>
    </PuniCard>
  );
}

export function PuniActivityPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="Activity log">
      <PuniActivityLog organization={organization} />
    </PuniSignedInOnly>
  );
}
