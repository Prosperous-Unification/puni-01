import type { ComponentType } from 'react';
import { PuniAccountPage } from './screens/account/linked-methods-page';
import { PuniActivityPage } from './screens/activity/activity-page';
import { PuniEnforcementPage } from './screens/enforcement/enforcement-page';
import {
  PuniRecoveryConfirmationPage,
  PuniRecoveryPage,
} from './screens/enforcement/recovery-pages';
import { PuniDomainsPage } from './screens/organization/domains-page';
import { PuniJoinRequestsPage } from './screens/organization/join-requests-page';
import { PuniOrganizationPage } from './screens/organization/organization-page';
import { PuniOrganizationsPage } from './screens/organization/organizations-page';
import { PuniSessionPolicyPage } from './screens/organization/session-policy-page';
import { PuniHomeAndLinkPromptsPage } from './screens/rollout/link-prompts';
import { PuniRolloutPage } from './screens/rollout/rollout-page';
import { PuniResetPasswordPage } from './screens/sign-in/reset-password-page';
import { PuniSignInPage } from './screens/sign-in/sign-in-page';
import { PuniSignUpPage } from './screens/sign-in/sign-up-page';
import { PuniVerifyEmailPage } from './screens/sign-in/verify-email-page';
import { PuniSsoConnectionPage } from './screens/sso/connection-page';
import { PuniScimPage } from './screens/sso/scim-page';
import { PuniSsoWizardPage } from './screens/sso/sso-wizard-page';

export interface PuniPage {
  /** A segment that starts with a colon matches any one segment. */
  readonly path: string;
  readonly title: string;
  readonly render: ComponentType;
}

/**
 * The fe's server answers a GET for each of these paths with the page and forwards every other
 * request to auth, a POST to a page's path among them; so no page takes a path auth answers by GET.
 */
const pages: readonly PuniPage[] = [
  { path: '/', title: 'Home', render: PuniHomeAndLinkPromptsPage },
  { path: '/sign-in', title: 'Sign in', render: PuniSignInPage },
  { path: '/sign-up', title: 'Create an account', render: PuniSignUpPage },
  // Mailed links open these, which send the token back to auth's routes of the same paths by POST.
  { path: '/verify-email', title: 'Verify your email address', render: PuniVerifyEmailPage },
  { path: '/reset-password', title: 'Reset your password', render: PuniResetPasswordPage },
  // A recovery's mailed link, which confirms it by a POST to auth's route under /organizations.
  { path: '/recovery', title: 'Confirm the recovery', render: PuniRecoveryConfirmationPage },
  { path: '/account', title: 'Sign-in methods', render: PuniAccountPage },
  // Under /orgs, since auth answers GETs under /organizations.
  { path: '/orgs', title: 'Organizations', render: PuniOrganizationsPage },
  { path: '/orgs/:organization', title: 'Organization', render: PuniOrganizationPage },
  { path: '/orgs/:organization/domains', title: 'Domains', render: PuniDomainsPage },
  {
    path: '/orgs/:organization/join-requests',
    title: 'Join requests',
    render: PuniJoinRequestsPage,
  },
  {
    path: '/orgs/:organization/session-policy',
    title: 'Session policy',
    render: PuniSessionPolicyPage,
  },
  { path: '/orgs/:organization/sso', title: 'Single sign-on', render: PuniSsoWizardPage },
  {
    path: '/orgs/:organization/sso/:connection',
    title: 'Connection',
    render: PuniSsoConnectionPage,
  },
  { path: '/orgs/:organization/scim', title: 'SCIM', render: PuniScimPage },
  { path: '/orgs/:organization/rollout', title: 'SSO rollout', render: PuniRolloutPage },
  { path: '/orgs/:organization/enforcement', title: 'Enforced SSO', render: PuniEnforcementPage },
  { path: '/orgs/:organization/recovery', title: 'Recovery', render: PuniRecoveryPage },
  { path: '/orgs/:organization/activity', title: 'Activity log', render: PuniActivityPage },
];

export function findPage(pathname: string): PuniPage | undefined {
  const segments = pathname.split('/');
  return pages.find(({ path }) => {
    const pattern = path.split('/');
    return (
      pattern.length === segments.length &&
      pattern.every((part, index) =>
        part.startsWith(':') ? segments[index] !== '' : part === segments[index],
      )
    );
  });
}
