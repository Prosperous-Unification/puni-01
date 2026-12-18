import { useEffect, useState } from 'react';
import type { PuniUnlinkedBody } from '@puni-monorepo/user-platform-contracts';
import { authClient } from '../../auth-client';
import { PuniAlert, PuniButton, PuniCard } from '../../kit';
import { askAuth, describeRefusal } from '../sign-in/ask-auth';
import { PuniPageLink } from '../sign-in/page-link';
import { signInAddressOf } from '../sign-in/return-address';
import {
  isSocialProvider,
  type PuniSocialProvider,
  providerNames,
  socialProviders,
} from '../sign-in/sign-in-methods';

interface PuniLinkedMethod {
  readonly id: string;
  readonly providerId: string;
}

const pagePath = '/account';

function methodNameOf(providerId: string): string {
  if (providerId === 'credential') return 'Email and password';
  return isSocialProvider(providerId)
    ? providerNames[providerId]
    : `Your organization's sign-in (${providerId})`;
}

function PuniLinkedMethods() {
  const [methods, setMethods] = useState<readonly PuniLinkedMethod[]>();
  const [refusal, setRefusal] = useState<string>();
  const failure = new URLSearchParams(window.location.search).get('error');

  const readMethods = async () => {
    const { data: listed, error } = await authClient.listAccounts();
    if (error === null) setMethods(listed);
    else setRefusal(describeRefusal(error));
  };
  useEffect(() => {
    void readMethods();
  }, []);

  const unlink = async (method: PuniLinkedMethod) => {
    const path = `/linked-methods/${encodeURIComponent(method.id)}`;
    const answer = await askAuth<PuniUnlinkedBody>('DELETE', path);
    if ('refusal' in answer) setRefusal(answer.refusal);
    // The sessions the method made end, this page's among them, maybe.
    else window.location.reload();
  };
  const link = async (provider: PuniSocialProvider) => {
    const back = new URL(pagePath, window.location.origin).href;
    const { error } = await authClient.linkSocial({
      provider,
      callbackURL: back,
      errorCallbackURL: back,
    });
    if (error !== null) setRefusal(describeRefusal(error));
  };

  return (
    <PuniCard title="Sign-in methods" description="The ways you sign in to this account.">
      {failure !== null && <PuniAlert variant="destructive" title={`Not linked: ${failure}`} />}
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <ul className="flex flex-col gap-2" aria-label="Linked methods">
        {methods?.map((method) => (
          <li key={method.id} className="flex items-center justify-between gap-4">
            <span>{methodNameOf(method.providerId)}</span>
            <PuniButton
              variant="outline"
              size="sm"
              aria-label={`Unlink ${methodNameOf(method.providerId)}`}
              onClick={() => void unlink(method)}
            >
              Unlink
            </PuniButton>
          </li>
        ))}
      </ul>
      {socialProviders.map((provider) => (
        <PuniButton key={provider} variant="outline" onClick={() => void link(provider)}>
          Link {providerNames[provider]}
        </PuniButton>
      ))}
    </PuniCard>
  );
}

export function PuniAccountPage() {
  const { data: signedIn, isPending, error } = authClient.useSession();
  if (isPending) return <PuniCard title="Sign-in methods" description="Asking auth who you are" />;
  if (error !== null) return <PuniAlert variant="destructive" title={describeRefusal(error)} />;
  if (signedIn === null) {
    return (
      <PuniCard title="Sign-in methods" description="You are not signed in.">
        <PuniPageLink to={signInAddressOf(pagePath)}>Sign in</PuniPageLink>
      </PuniCard>
    );
  }
  return <PuniLinkedMethods />;
}
