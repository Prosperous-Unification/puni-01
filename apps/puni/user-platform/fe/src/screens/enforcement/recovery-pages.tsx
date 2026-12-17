import { useActionState } from 'react';
import { PuniAlert, PuniButton, PuniCard } from '../../kit';
import { organizationPathOf, useOrganizationOfPage } from '../organization/organization-frame';
import { PuniPageLink } from '../sign-in/page-link';
import { confirmRecovery, startRecovery } from './enforcement-routes';

type PuniStepState = { readonly refusal?: string; readonly isDone?: boolean };

/** An owner's way back in under enforced SSO: their passkey, and then the link auth mails them. */
export function PuniRecoveryPage() {
  const organization = useOrganizationOfPage();
  const [{ refusal, isDone }, begin, isBeginning] = useActionState(
    async (): Promise<PuniStepState> => {
      const answer = await startRecovery(organization);
      return 'refusal' in answer ? { refusal: answer.refusal } : { isDone: true };
    },
    {},
  );
  return (
    <PuniCard
      title="Recover the organization"
      description="If its identity provider is lost, an owner opens its SSO settings for one hour with their passkey and a link mailed to them."
    >
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      {isDone === true ? (
        <p role="status">
          Your passkey is accepted. Open the link mailed to you in this browser to open the
          recovery.
        </p>
      ) : (
        <form action={begin}>
          <PuniButton type="submit" disabled={isBeginning}>
            Begin the recovery with your passkey
          </PuniButton>
        </form>
      )}
    </PuniCard>
  );
}

/** The mailed link of a recovery opens this page, which confirms it in the session it began in. */
export function PuniRecoveryConfirmationPage() {
  const query = new URLSearchParams(window.location.search);
  const organization = query.get('organization') ?? '';
  const [state, confirm, isConfirming] = useActionState(
    async (): Promise<PuniStepState & { readonly endsAt?: string }> => {
      const answer = await confirmRecovery(organization, query.get('token') ?? '');
      return 'refusal' in answer ? { refusal: answer.refusal } : { endsAt: answer.body.endsAt };
    },
    {},
  );
  if (state.endsAt !== undefined) {
    return (
      <PuniCard
        title="The recovery is open"
        description={`Until ${new Date(state.endsAt).toLocaleString()} this session may change the organization's SSO connections, enforcement and rollout, and nothing else.`}
      >
        <PuniPageLink to={organizationPathOf(organization, '/sso')}>Single sign-on</PuniPageLink>
        <PuniPageLink to={organizationPathOf(organization, '/enforcement')}>
          Enforcement
        </PuniPageLink>
      </PuniCard>
    );
  }
  return (
    <PuniCard title="Confirm the recovery" description="Open it in the browser you began it in.">
      {state.refusal !== undefined && <PuniAlert variant="destructive" title={state.refusal} />}
      <form action={confirm}>
        <PuniButton type="submit" disabled={isConfirming}>
          Open the recovery
        </PuniButton>
      </form>
    </PuniCard>
  );
}
