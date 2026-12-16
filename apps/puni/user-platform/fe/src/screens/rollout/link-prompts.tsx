import { useEffect, useState } from 'react';
import type {
  PuniLinkPromptBody,
  PuniReauthenticationWay,
} from '@puni-monorepo/user-platform-contracts';
import { authClient } from '../../auth-client';
import { PuniAlert, PuniButton, PuniCard } from '../../kit';
import { PuniHomePage } from '../home/home-page';
import { organizationsOfSession } from '../organization/organization-routes';
import { PuniReauthenticationStep } from '../reauthentication/reauthentication-step';
import { linkPromptsOfSession, postponeLinkPrompt, startPromptedLink } from './rollout-routes';

/** Names the organization whose link a new sign-in interrupted, so that the page starts it again. */
const resumeParameter = 'resumeLink';
const linkedParameter = 'linked';

interface PuniAskedReauthentication {
  readonly organization: string;
  readonly ways: readonly PuniReauthenticationWay[];
}

const pageAddressOf = (query: Readonly<Record<string, string>> = {}) => {
  const address = new URL(window.location.pathname, window.location.origin);
  for (const [name, value] of Object.entries(query)) address.searchParams.set(name, value);
  return address;
};

const pathAndQueryOf = ({ pathname, search }: URL) => `${pathname}${search}`;

function PuniLinkPrompts() {
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const [prompts, setPrompts] = useState<readonly PuniLinkPromptBody[]>();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [refusal, setRefusal] = useState<string>();
  const [reauthentication, setReauthentication] = useState<PuniAskedReauthentication>();

  const link = async (organization: string) => {
    setRefusal(undefined);
    const answer = await startPromptedLink(organization, {
      callbackUrl: pageAddressOf({ [linkedParameter]: organization }).href,
      errorUrl: pageAddressOf().href,
    });
    if ('body' in answer) {
      window.location.assign(answer.body.url);
      return;
    }
    const ways = answer.reauthenticationWays;
    if (ways === undefined) setRefusal(answer.refusal);
    setReauthentication(ways && { organization, ways });
  };
  const postpone = async (organization: string) => {
    const answer = await postponeLinkPrompt(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else setPrompts((shown) => shown?.filter((prompt) => prompt.organization !== organization));
  };

  useEffect(() => {
    // Taken off the address at once, so that the link starts again once only.
    const resumed = new URLSearchParams(window.location.search).get(resumeParameter);
    if (resumed !== null) window.history.replaceState(null, '', pageAddressOf().pathname);
    void (async () => {
      const [read, organizations] = await Promise.all([
        linkPromptsOfSession(),
        organizationsOfSession(),
      ]);
      if ('body' in organizations) {
        setNames(new Map(organizations.body.map(({ id, name }) => [id, name])));
      }
      if ('refusal' in read) {
        setRefusal(read.refusal);
        return;
      }
      setPrompts(read.body);
      const isAsked = read.body.some(({ organization }) => organization === resumed);
      if (resumed !== null && isAsked) await link(resumed);
    })();
  }, []);

  const linked = query.get(linkedParameter);
  const failure = query.get('error');
  if (prompts?.length === 0 && linked === null && failure === null && refusal === undefined) {
    return null;
  }
  const nameOf = (organization: string) => names.get(organization) ?? organization;
  return (
    <PuniCard title="Your organization's sign-in">
      {linked !== null && (
        <PuniAlert title={`Your account is linked to the sign-in of ${nameOf(linked)}.`} />
      )}
      {failure !== null && <PuniAlert variant="destructive" title={`Not linked: ${failure}`} />}
      {refusal !== undefined && <PuniAlert variant="destructive" title={refusal} />}
      <ul className="flex flex-col gap-4" aria-label="Link prompts">
        {prompts?.map(({ organization, graceDate }) => (
          <li key={organization} aria-label={nameOf(organization)} className="flex flex-col gap-2">
            <p>
              {nameOf(organization)} asks you to sign in through its identity provider from now on.
              Link it to this account once; you keep the account and its organizations.
              {graceDate !== undefined &&
                ` Link it by ${new Date(graceDate).toLocaleDateString()}.`}
            </p>
            <div className="flex gap-2">
              <PuniButton onClick={() => void link(organization)}>
                Link your organization&apos;s sign-in
              </PuniButton>
              <PuniButton variant="outline" onClick={() => void postpone(organization)}>
                Later
              </PuniButton>
            </div>
          </li>
        ))}
      </ul>
      {reauthentication !== undefined && (
        <PuniReauthenticationStep
          ways={reauthentication.ways}
          returnAddress={pathAndQueryOf(
            pageAddressOf({ [resumeParameter]: reauthentication.organization }),
          )}
          onReauthenticated={() => link(reauthentication.organization)}
        />
      )}
    </PuniCard>
  );
}

/** The start page, where a person signed in is asked to link the sign-in of each organization that asks. */
export function PuniHomeAndLinkPromptsPage() {
  const { data: signedIn } = authClient.useSession();
  return (
    <>
      <PuniHomePage />
      {signedIn !== null && <PuniLinkPrompts />}
    </>
  );
}
