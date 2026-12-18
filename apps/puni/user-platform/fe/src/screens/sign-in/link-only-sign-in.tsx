import { useActionState } from 'react';
import { PuniAlert, PuniButton, PuniField, PuniInput } from '../../kit';
import { askAuth, readText } from './ask-auth';
import { type PuniSocialProvider, providerNames, socialProviders } from './sign-in-methods';

interface PuniLinkOnlySignInProps {
  readonly email: string;
  readonly callbackUrl: string;
  readonly errorUrl: string;
}

/**
 * Proves the account made before its organization enforced its sign-in, by its password or a
 * provider linked to it, solely to link the organization's identity; it signs nobody in.
 */
export function PuniLinkOnlySignIn({ email, callbackUrl, errorUrl }: PuniLinkOnlySignInProps) {
  const start = async (_refused: string | undefined, form: FormData) => {
    const provider = readText(form, 'provider');
    const started =
      provider === ''
        ? await askAuth<{ readonly url: string }>('POST', '/link-only-sign-ins/password', {
            email,
            password: readText(form, 'password'),
            callbackUrl,
            errorUrl,
          })
        : await askAuth<{ readonly url: string }>('POST', '/link-only-sign-ins/providers', {
            email,
            provider,
            callbackUrl,
            errorUrl,
          });
    if ('refusal' in started) return started.refusal;
    window.location.assign(started.body.url);
    return undefined;
  };
  const [refusal, startWithForm, isSending] = useActionState(start, undefined);
  const linkBy = (provider: PuniSocialProvider) => (
    <PuniButton
      key={provider}
      type="submit"
      name="provider"
      value={provider}
      variant="outline"
      formNoValidate
      disabled={isSending}
    >
      Link by {providerNames[provider]}
    </PuniButton>
  );
  return (
    <form className="flex flex-col gap-4" action={startWithForm}>
      <PuniAlert title="Your organization now signs you in. An account you made before is linked to it once: prove it by its password or a provider, then sign in through your organization." />
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <PuniField label="Password of your existing account">
        {(id) => (
          <PuniInput id={id} name="password" type="password" autoComplete="current-password" />
        )}
      </PuniField>
      <PuniButton type="submit" disabled={isSending}>
        Link by password
      </PuniButton>
      {socialProviders.map(linkBy)}
    </form>
  );
}
