import { useActionState } from 'react';
import type { PuniReauthenticationWay } from '@puni-monorepo/user-platform-contracts';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import { readText } from '../sign-in/ask-auth';
import { PuniPageLink } from '../sign-in/page-link';
import { signInAddressOf } from '../sign-in/return-address';
import { askOwnRoute } from './ask-own-route';

/**
 * Asks the person to prove themself again by each of `ways` alone. A password goes on with
 * `onReauthenticated`, in this session; a new sign-in makes another session and comes back to
 * `returnAddress`, which then asks again.
 */
export function PuniReauthenticationStep({
  ways,
  returnAddress,
  onReauthenticated,
}: {
  readonly ways: readonly PuniReauthenticationWay[];
  readonly returnAddress: string;
  readonly onReauthenticated: () => Promise<void>;
}) {
  const [{ refusal }, confirmWithForm, isConfirming] = useActionState(
    async (_state: { readonly refusal?: string }, form: FormData) => {
      const answer = await askOwnRoute<{ readonly reauthenticatedAt: string }>(
        'POST',
        '/reauthentication',
        { body: { password: readText(form, 'password') } },
      );
      if ('refusal' in answer) return { refusal: answer.refusal };
      await onReauthenticated();
      return {};
    },
    {},
  );
  return (
    <PuniCard
      title="Confirm it is you"
      description="This needs a proof that it is still you from the last 10 minutes."
    >
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      {ways.includes('password') && (
        <form className="flex flex-col gap-4" action={confirmWithForm}>
          <PuniField label="Your password">
            {(id) => (
              <PuniInput
                id={id}
                name="password"
                type="password"
                autoComplete="current-password"
                required
              />
            )}
          </PuniField>
          <PuniButton type="submit" disabled={isConfirming}>
            Confirm with your password
          </PuniButton>
        </form>
      )}
      {ways.includes('sign-in') && (
        <PuniPageLink to={signInAddressOf(returnAddress)}>Sign in again</PuniPageLink>
      )}
    </PuniCard>
  );
}
