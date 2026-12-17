import { useEffect, useState } from 'react';
import type { PuniJoinRequestBody } from '@puni-monorepo/user-platform-contracts';
import { PuniButton, PuniCard } from '../../kit';
import {
  PuniOrganizationLinks,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from './organization-frame';
import { decideJoinRequest, openJoinRequestsOf } from './organization-routes';

function PuniJoinRequests({ organization }: { readonly organization: string }) {
  const [requests, setRequests] = useState<readonly PuniJoinRequestBody[]>();
  const [refusal, setRefusal] = useState<string>();
  const readRequests = async () => {
    const answer = await openJoinRequestsOf(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else setRequests(answer.body);
  };
  useEffect(() => {
    void readRequests();
  }, [organization]);
  const decide = async (request: string, decision: 'approval' | 'refusal') => {
    const answer = await decideJoinRequest(organization, request, decision);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else await readRequests();
  };
  return (
    <PuniCard title="Join requests" description="People at a verified domain who asked to join.">
      <PuniOrganizationLinks organization={organization} />
      <PuniRefusal refusal={refusal} />
      <ul className="flex flex-col gap-2" aria-label="Open join requests">
        {requests?.map(({ id, person }) => (
          <li key={id} className="flex flex-wrap items-center justify-between gap-2">
            <span>{person}</span>
            <PuniButton size="sm" onClick={() => void decide(id, 'approval')}>
              Approve
            </PuniButton>
            <PuniButton variant="outline" size="sm" onClick={() => void decide(id, 'refusal')}>
              Refuse
            </PuniButton>
          </li>
        ))}
      </ul>
    </PuniCard>
  );
}

export function PuniJoinRequestsPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="Join requests">
      <PuniJoinRequests organization={organization} />
    </PuniSignedInOnly>
  );
}
