import type { ReactNode } from 'react';
import { authClient } from '../../auth-client';
import { PuniAlert, PuniCard } from '../../kit';
import { usePathname } from '../../navigation';
import { describeRefusal } from '../sign-in/ask-auth';
import { PuniPageLink } from '../sign-in/page-link';
import { signInAddressOf } from '../sign-in/return-address';

export const organizationsPath = '/orgs';

export const organizationPathOf = (organization: string, rest = '') =>
  `${organizationsPath}/${encodeURIComponent(organization)}${rest}`;

/** The organization of a page under `/orgs/:organization`. */
export function useOrganizationOfPage(): string {
  return decodeURIComponent(usePathname().split('/')[2] ?? '');
}

/** `children` once auth says who is signed in; else where to sign in, back to this page. */
export function PuniSignedInOnly({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  const pathname = usePathname();
  const { data: signedIn, isPending, error } = authClient.useSession();
  if (isPending) return <PuniCard title={title} description="Asking auth who you are" />;
  if (error !== null) return <PuniAlert variant="destructive" title={describeRefusal(error)} />;
  if (signedIn === null) {
    return (
      <PuniCard title={title} description="You are not signed in.">
        <PuniPageLink to={signInAddressOf(pathname)}>Sign in</PuniPageLink>
      </PuniCard>
    );
  }
  return children;
}

export function PuniOrganizationLinks({ organization }: { readonly organization: string }) {
  return (
    <nav aria-label="Organization pages" className="flex flex-wrap gap-4 text-sm">
      <PuniPageLink to={organizationsPath}>All organizations</PuniPageLink>
      <PuniPageLink to={organizationPathOf(organization)}>Members</PuniPageLink>
      <PuniPageLink to={organizationPathOf(organization, '/domains')}>Domains</PuniPageLink>
      <PuniPageLink to={organizationPathOf(organization, '/join-requests')}>
        Join requests
      </PuniPageLink>
      <PuniPageLink to={organizationPathOf(organization, '/session-policy')}>
        Session policy
      </PuniPageLink>
    </nav>
  );
}

/** A refusal of auth, or nothing where there is none. */
export function PuniRefusal({ refusal }: { readonly refusal: string | undefined }) {
  return refusal === undefined ? null : <PuniAlert variant="destructive" title={refusal} />;
}
