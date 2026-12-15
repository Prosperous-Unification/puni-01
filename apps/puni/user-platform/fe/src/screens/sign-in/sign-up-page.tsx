import { useActionState } from 'react';
import { authClient } from '../../auth-client';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import { readText } from './ask-auth';
import { PuniPageLink } from './page-link';

/** The header auth reads the token of a passed sign-up challenge from. */
const challengeHeader = 'x-challenge-token';

type PuniSignUpState = { readonly refusal?: string; readonly sentTo?: string };

async function signUp(_state: PuniSignUpState, form: FormData): Promise<PuniSignUpState> {
  const email = readText(form, 'email');
  const { error } = await authClient.signUp.email(
    { name: readText(form, 'name'), email, password: readText(form, 'password') },
    { headers: { [challengeHeader]: readText(form, 'challenge') } },
  );
  return error === null ? { sentTo: email } : { refusal: error.message ?? error.statusText };
}

export function PuniSignUpPage() {
  const [{ refusal, sentTo }, signUpWithForm, isSending] = useActionState(signUp, {});
  if (sentTo !== undefined) {
    return (
      <PuniCard
        title="Check your mail"
        description={`A link to verify ${sentTo} is on its way. Open it to finish signing up.`}
      />
    );
  }
  return (
    <PuniCard title="Create an account" description="With your email address and a password.">
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <form className="flex flex-col gap-4" action={signUpWithForm}>
        <PuniField label="Name">
          {(id) => <PuniInput id={id} name="name" autoComplete="name" required />}
        </PuniField>
        <PuniField label="Email">
          {(id) => <PuniInput id={id} name="email" type="email" autoComplete="email" required />}
        </PuniField>
        <PuniField label="Password">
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
        <PuniField
          label="Challenge"
          hint="The answer to the sign-up challenge, which shows that a person signs up."
        >
          {(id) => <PuniInput id={id} name="challenge" autoComplete="off" required />}
        </PuniField>
        <PuniButton type="submit" disabled={isSending}>
          Create the account
        </PuniButton>
      </form>
      <PuniPageLink to="/sign-in">Sign in instead</PuniPageLink>
    </PuniCard>
  );
}
