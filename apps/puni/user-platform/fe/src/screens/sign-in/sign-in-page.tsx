import { useActionState } from 'react';
import { authClient } from '../../auth-client';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import { navigate } from '../../navigation';

function readText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** Signs in with what `form` holds, and answers auth's refusal, if any. */
async function signIn(_refused: string | undefined, form: FormData): Promise<string | undefined> {
  const { error } = await authClient.signIn.email({
    email: readText(form, 'email'),
    password: readText(form, 'password'),
  });
  if (error === null) {
    navigate('/');
    return undefined;
  }
  return error.message ?? error.statusText;
}

export function PuniSignInPage() {
  const [refusal, signInWithForm, isSending] = useActionState(signIn, undefined);
  return (
    <PuniCard title="Sign in" description="With your email address and password.">
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <form className="flex flex-col gap-4" action={signInWithForm}>
        <PuniField label="Email">
          {(id) => <PuniInput id={id} name="email" type="email" autoComplete="email" required />}
        </PuniField>
        <PuniField label="Password">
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
        <PuniButton type="submit" disabled={isSending}>
          Sign in
        </PuniButton>
      </form>
    </PuniCard>
  );
}
