import { useActionState } from 'react';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import { askAuth, readText } from './ask-auth';
import { PuniPageLink } from './page-link';

type PuniVerifyState = { readonly refusal?: string; readonly isVerified?: boolean };

async function verifyEmail(_state: PuniVerifyState, form: FormData): Promise<PuniVerifyState> {
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  const password = readText(form, 'password');
  const answer = await askAuth('POST', '/verify-email', {
    token,
    ...(password !== '' && { password }),
  });
  return 'refusal' in answer ? { refusal: answer.refusal } : { isVerified: true };
}

export function PuniVerifyEmailPage() {
  const [{ refusal, isVerified }, verifyWithForm, isSending] = useActionState(verifyEmail, {});
  if (isVerified === true) {
    return (
      <PuniCard title="Your email address is verified">
        <PuniPageLink to="/sign-in">Sign in</PuniPageLink>
      </PuniCard>
    );
  }
  return (
    <PuniCard
      title="Verify your email address"
      description="Enter your account's password; in the browser you signed up in, you need not."
    >
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <form className="flex flex-col gap-4" action={verifyWithForm}>
        <PuniField label="Password">
          {(id) => (
            <PuniInput id={id} name="password" type="password" autoComplete="current-password" />
          )}
        </PuniField>
        <PuniButton type="submit" disabled={isSending}>
          Verify
        </PuniButton>
      </form>
    </PuniCard>
  );
}
