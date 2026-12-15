import { useActionState } from 'react';
import { authClient } from '../../auth-client';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import { askAuth, readText } from './ask-auth';
import { PuniPageLink } from './page-link';

type PuniResetState = { readonly refusal?: string; readonly isDone?: boolean };

async function askForReset(_state: PuniResetState, form: FormData): Promise<PuniResetState> {
  const { error } = await authClient.requestPasswordReset({ email: readText(form, 'email') });
  return error === null ? { isDone: true } : { refusal: error.message ?? error.statusText };
}

async function resetPassword(_state: PuniResetState, form: FormData): Promise<PuniResetState> {
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  const newPassword = readText(form, 'password');
  const answer = await askAuth('POST', '/reset-password', { token, newPassword });
  return 'refusal' in answer ? { refusal: answer.refusal } : { isDone: true };
}

function PuniResetRequest() {
  const [{ refusal, isDone }, askWithForm, isSending] = useActionState(askForReset, {});
  if (isDone === true) {
    return (
      <PuniCard
        title="Check your mail"
        description="If an account has this address, a link to choose a new password is on its way."
      />
    );
  }
  return (
    <PuniCard title="Reset your password" description="We mail you a link to choose a new one.">
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <form className="flex flex-col gap-4" action={askWithForm}>
        <PuniField label="Email">
          {(id) => <PuniInput id={id} name="email" type="email" autoComplete="email" required />}
        </PuniField>
        <PuniButton type="submit" disabled={isSending}>
          Send the link
        </PuniButton>
      </form>
    </PuniCard>
  );
}

function PuniNewPassword() {
  const [{ refusal, isDone }, resetWithForm, isSending] = useActionState(resetPassword, {});
  if (isDone === true) {
    return (
      <PuniCard title="Your password is changed" description="Every session of the account ended.">
        <PuniPageLink to="/sign-in">Sign in</PuniPageLink>
      </PuniCard>
    );
  }
  return (
    <PuniCard title="Choose a new password">
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <form className="flex flex-col gap-4" action={resetWithForm}>
        <PuniField label="New password">
          {(id) => (
            <PuniInput
              id={id}
              name="password"
              type="password"
              autoComplete="new-password"
              required
            />
          )}
        </PuniField>
        <PuniButton type="submit" disabled={isSending}>
          Set the password
        </PuniButton>
      </form>
    </PuniCard>
  );
}

export function PuniResetPasswordPage() {
  return new URLSearchParams(window.location.search).has('token') ? (
    <PuniNewPassword />
  ) : (
    <PuniResetRequest />
  );
}
