import { type SubmitEvent, useEffect, useState } from 'react';
import type { PuniHomeRealmBody } from '@puni-monorepo/user-platform-contracts';
import { PuniAlert, PuniButton, PuniCard, PuniField, PuniInput, PuniSeparator } from '../../kit';
import { askAuth, readText } from './ask-auth';
import { PuniPageLink } from './page-link';
import { PuniLinkOnlySignIn } from './link-only-sign-in';
import { signInWithPasskey } from './passkey-sign-in';
import { returnAddressOf, signInAddressOf } from './return-address';
import { signInClient } from './sign-in-client';
import {
  type PuniSignInMethod,
  type PuniSocialProvider,
  providerNames,
  signInMethodsOf,
  socialProviders,
} from './sign-in-methods';

const lookupDelayMs = 400;

function domainOf(email: string): string | undefined {
  return /^[^\s@]+@([^\s@]+\.[^\s@]+)$/u.exec(email.trim())?.[1]?.toLowerCase();
}

interface PuniRealm {
  readonly domain: string;
  readonly answer: PuniHomeRealmBody;
}

function signInPageOf(returnAddress: string, more: Readonly<Record<string, string>> = {}) {
  return new URL(signInAddressOf(returnAddress, more), window.location.origin).href;
}

function PuniSignInNotices({ isRefused }: { readonly isRefused: boolean }) {
  const query = new URLSearchParams(window.location.search);
  const failure = query.get('error');
  return (
    <>
      {isRefused && (
        <PuniAlert
          variant="destructive"
          title="The address to come back to is not on this site, so you go to the start page."
        />
      )}
      {failure !== null && <PuniAlert variant="destructive" title={`Not signed in: ${failure}`} />}
      {query.has('linked') && (
        <PuniAlert title="Your account is linked to your organization's sign-in. Continue with it to sign in." />
      )}
    </>
  );
}

export function PuniSignInPage() {
  const { address: returnAddress, isRefused } = returnAddressOf(
    window.location.search,
    window.location.origin,
  );
  const [email, setEmail] = useState('');
  const [realm, setRealm] = useState<PuniRealm>();
  const [askedDomain, setAskedDomain] = useState<string>();
  const [refusal, setRefusal] = useState<string>();
  const [isAnotherWayChosen, setAnotherWayChosen] = useState(false);
  const [isSending, setSending] = useState(false);
  const domain = domainOf(email);
  const answer = realm !== undefined && realm.domain === domain ? realm.answer : undefined;
  const methods = answer === undefined ? [] : signInMethodsOf(answer, { isAnotherWayChosen });
  const offers = (method: PuniSignInMethod) => methods.includes(method);

  const lookUp = async (address: string, at: string) => {
    setAskedDomain(at);
    const looked = await askAuth<PuniHomeRealmBody>('POST', '/home-realm', { email: address });
    if ('refusal' in looked) setRefusal(looked.refusal);
    else setRealm({ domain: at, answer: looked.body });
  };

  useEffect(() => {
    if (domain === undefined || askedDomain === domain) return undefined;
    const timer = setTimeout(() => void lookUp(email, domain), lookupDelayMs);
    return () => {
      clearTimeout(timer);
    };
  });

  const send = async (step: () => Promise<string | undefined>) => {
    setSending(true);
    setRefusal(undefined);
    const refused = await step();
    setRefusal(refused);
    setSending(false);
  };

  const signInWithPassword = async (password: string) => {
    const { error } = await signInClient.signIn.email({
      email,
      password,
      callbackURL: returnAddress,
    });
    return error === null ? undefined : (error.message ?? error.statusText);
  };

  const signInWithProvider = async (provider: PuniSocialProvider) => {
    const { error } = await signInClient.signIn.social({
      provider,
      callbackURL: returnAddress,
      errorCallbackURL: signInPageOf(returnAddress),
    });
    return error === null ? undefined : (error.message ?? error.statusText);
  };

  const signInWithOrganization = async (connection: string) => {
    const started = await askAuth<{ readonly url: string }>(
      'POST',
      `/sso-connections/${encodeURIComponent(connection)}/sign-ins`,
      { callbackUrl: returnAddress, errorUrl: signInPageOf(returnAddress) },
    );
    if ('refusal' in started) return started.refusal;
    window.location.assign(started.body.url);
    return undefined;
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (domain === undefined) {
      setRefusal('Enter your whole email address.');
    } else if (offers('password')) {
      void send(() => signInWithPassword(readText(form, 'password')));
    } else if (answer === undefined) {
      void send(async () => {
        await lookUp(email, domain);
        return undefined;
      });
    }
  };

  return (
    <PuniCard title="Sign in" description="Enter your email address to see how you sign in.">
      <PuniSignInNotices isRefused={isRefused} />
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      {answer?.signIn === 'none' && (
        <PuniAlert variant="destructive" title={answer.error_description} />
      )}
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <PuniField label="Email">
          {(id) => (
            <PuniInput
              id={id}
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
            />
          )}
        </PuniField>
        {offers('password') && (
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
        )}
        {offers('password') ? (
          <PuniButton type="submit" disabled={isSending}>
            Sign in
          </PuniButton>
        ) : (
          answer === undefined && (
            <PuniButton type="submit" disabled={isSending}>
              Continue
            </PuniButton>
          )
        )}
      </form>
      {answer?.signIn === 'sso' && (
        <PuniButton
          disabled={isSending}
          onClick={() => void send(() => signInWithOrganization(answer.connection))}
        >
          Continue with your organization
        </PuniButton>
      )}
      {offers('another-way') && (
        <PuniButton
          variant="link"
          onClick={() => {
            setAnotherWayChosen(true);
          }}
        >
          Sign in another way
        </PuniButton>
      )}
      {socialProviders.some(offers) && <PuniSeparator />}
      {socialProviders.filter(offers).map((provider) => (
        <PuniButton
          key={provider}
          variant="outline"
          disabled={isSending}
          onClick={() => void send(() => signInWithProvider(provider))}
        >
          Continue with {providerNames[provider]}
        </PuniButton>
      ))}
      {offers('passkey') && (
        <PuniButton
          variant="outline"
          disabled={isSending}
          onClick={() => void send(() => signInWithPasskey(returnAddress))}
        >
          Use a passkey
        </PuniButton>
      )}
      {offers('link-only') && (
        <PuniLinkOnlySignIn
          email={email}
          callbackUrl={signInPageOf(returnAddress, { linked: 'sso' })}
          errorUrl={signInPageOf(returnAddress)}
        />
      )}
      <PuniSeparator />
      <PuniPageLink to="/sign-up">Create an account</PuniPageLink>
      <PuniPageLink to="/reset-password">Forgot your password?</PuniPageLink>
    </PuniCard>
  );
}
