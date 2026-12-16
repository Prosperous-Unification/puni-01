import { useState } from 'react';
import { PuniButton } from '../../kit';
import { usePathname } from '../../navigation';
import { organizationPathOf, PuniRefusal } from '../organization/organization-frame';
import { selectOrganization } from '../organization/organization-routes';
import { PuniPageLink } from '../sign-in/page-link';

export const ssoPathOf = (organization: string, connection?: string) =>
  organizationPathOf(
    organization,
    connection === undefined ? '/sso' : `/sso/${encodeURIComponent(connection)}`,
  );

const scimPathOf = (organization: string) => organizationPathOf(organization, '/scim');

export function useConnectionOfPage(): string {
  return decodeURIComponent(usePathname().split('/')[4] ?? '');
}

export function PuniSsoLinks({ organization }: { readonly organization: string }) {
  return (
    <nav aria-label="Sign-in pages" className="flex flex-wrap gap-4 text-sm">
      <PuniPageLink to={organizationPathOf(organization)}>Organization</PuniPageLink>
      <PuniPageLink to={ssoPathOf(organization)}>Single sign-on</PuniPageLink>
      <PuniPageLink to={scimPathOf(organization)}>SCIM</PuniPageLink>
    </nav>
  );
}

/** A sign-in through a connection makes a new session, which has selected no organization. */
export function PuniSelection({
  organization,
  onSelected,
}: {
  readonly organization: string;
  readonly onSelected: () => Promise<void>;
}) {
  const [selectedUntil, setSelectedUntil] = useState<string>();
  const [refusal, setRefusal] = useState<string>();
  const select = async () => {
    const answer = await selectOrganization(organization);
    if ('refusal' in answer) {
      setRefusal(answer.refusal);
      return;
    }
    setRefusal(undefined);
    setSelectedUntil(answer.body.expiresAt);
    await onSelected();
  };
  return (
    <>
      <PuniRefusal refusal={refusal} />
      {selectedUntil === undefined ? (
        <PuniButton variant="outline" onClick={() => void select()}>
          Select this organization
        </PuniButton>
      ) : (
        <p role="status">Selected until {new Date(selectedUntil).toLocaleString()}</p>
      )}
    </>
  );
}
