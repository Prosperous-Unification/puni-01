import { useActionState, useState } from 'react';
import type {
  PuniDomainClaimBody,
  PuniJoinPolicyRequest,
} from '@puni-monorepo/user-platform-contracts';
import { PuniButton, PuniCard, PuniField, PuniInput, PuniSelect } from '../../kit';
import { readText } from '../sign-in/ask-auth';
import {
  PuniOrganizationLinks,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from './organization-frame';
import { claimDomain, setJoinPolicy, verifyDomain } from './organization-routes';

const modeOptions = [
  { value: 'invite-only', label: 'Invite only' },
  { value: 'request-to-join', label: 'Request to join' },
  { value: 'automatic', label: 'Join automatically' },
];

const defaultRoleOptions = [
  { value: 'member', label: 'as member' },
  { value: 'admin', label: 'as admin' },
];

function joinRuleOf(form: FormData): PuniJoinPolicyRequest {
  const mode = readText(form, 'mode');
  if (mode === 'automatic') {
    return { mode, defaultRole: readText(form, 'defaultRole') === 'admin' ? 'admin' : 'member' };
  }
  return { mode: mode === 'request-to-join' ? mode : 'invite-only' };
}

type PuniSaveState = { readonly refusal?: string; readonly saved?: string };

function PuniJoinPolicyForm({
  organization,
  domain,
}: {
  readonly organization: string;
  readonly domain: string;
}) {
  const [{ refusal, saved }, saveWithForm, isSaving] = useActionState(
    async (_state: PuniSaveState, form: FormData): Promise<PuniSaveState> => {
      const answer = await setJoinPolicy(organization, domain, joinRuleOf(form));
      if ('refusal' in answer) return { refusal: answer.refusal };
      const { mode } = answer.body;
      const label = modeOptions.find((option) => option.value === mode)?.label ?? mode;
      return { saved: `Join policy of ${domain}: ${label}` };
    },
    {},
  );
  return (
    <form className="flex flex-col gap-2" action={saveWithForm}>
      <PuniRefusal refusal={refusal} />
      {saved !== undefined && <p role="status">{saved}</p>}
      <PuniField label={`Join policy of ${domain}`}>
        {(id) => <PuniSelect id={id} name="mode" options={modeOptions} />}
      </PuniField>
      <PuniField label="Default role" hint="For a join by the automatic policy alone.">
        {(id) => <PuniSelect id={id} name="defaultRole" options={defaultRoleOptions} />}
      </PuniField>
      <PuniButton type="submit" variant="outline" disabled={isSaving}>
        Save the join policy
      </PuniButton>
    </form>
  );
}

function PuniDomainClaim({
  organization,
  claim,
  showClaim,
}: {
  readonly organization: string;
  readonly claim: PuniDomainClaimBody;
  readonly showClaim: (claim: PuniDomainClaimBody) => void;
}) {
  const [refusal, setRefusal] = useState<string>();
  const verify = async () => {
    const answer = await verifyDomain(organization, claim.domain);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else {
      setRefusal(undefined);
      showClaim(answer.body);
    }
  };
  return (
    <li className="flex flex-col gap-2" aria-label={claim.domain}>
      <p className="font-medium">
        {claim.domain}: {claim.state}
        {claim.missingSince !== undefined && `, its record missing since ${claim.missingSince}`}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt>TXT record name</dt>
        <dd className="font-mono break-all">{claim.recordName}</dd>
        <dt>TXT record value</dt>
        <dd className="font-mono break-all">{claim.challenge}</dd>
      </dl>
      <PuniRefusal refusal={refusal} />
      <PuniButton variant="outline" onClick={() => void verify()}>
        Check the record of {claim.domain}
      </PuniButton>
      {claim.state === 'verified' && (
        <PuniJoinPolicyForm organization={organization} domain={claim.domain} />
      )}
    </li>
  );
}

function PuniDomains({ organization }: { readonly organization: string }) {
  const [claims, setClaims] = useState<readonly PuniDomainClaimBody[]>([]);
  const showClaim = (shown: PuniDomainClaimBody) => {
    setClaims((before) => [shown, ...before.filter(({ domain }) => domain !== shown.domain)]);
  };
  const [{ refusal }, claimWithForm, isClaiming] = useActionState(
    async (_state: { readonly refusal?: string }, form: FormData) => {
      const answer = await claimDomain(organization, readText(form, 'domain'));
      if ('refusal' in answer) return { refusal: answer.refusal };
      showClaim(answer.body);
      return {};
    },
    {},
  );
  return (
    <PuniCard
      title="Domains"
      description="Prove a domain by publishing a TXT record of the name and value shown. Claiming a domain again shows its record."
    >
      <PuniOrganizationLinks organization={organization} />
      <PuniRefusal refusal={refusal} />
      <form className="flex flex-col gap-4" action={claimWithForm}>
        <PuniField label="Domain">{(id) => <PuniInput id={id} name="domain" required />}</PuniField>
        <PuniButton type="submit" disabled={isClaiming}>
          Claim the domain
        </PuniButton>
      </form>
      <ul className="flex flex-col gap-6" aria-label="Claimed domains">
        {claims.map((claim) => (
          <PuniDomainClaim
            key={claim.domain}
            organization={organization}
            claim={claim}
            showClaim={showClaim}
          />
        ))}
      </ul>
    </PuniCard>
  );
}

export function PuniDomainsPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="Domains">
      <PuniDomains organization={organization} />
    </PuniSignedInOnly>
  );
}
