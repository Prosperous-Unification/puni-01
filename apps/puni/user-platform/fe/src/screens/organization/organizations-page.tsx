import { useActionState, useEffect, useState } from 'react';
import { PuniButton, PuniCard, PuniField, PuniInput } from '../../kit';
import { navigate } from '../../navigation';
import { readText } from '../sign-in/ask-auth';
import { PuniPageLink } from '../sign-in/page-link';
import { organizationPathOf, PuniRefusal, PuniSignedInOnly } from './organization-frame';
import {
  acceptInvitation,
  createOrganization,
  invitationsToSession,
  organizationsOfSession,
  type PuniInvitationListed,
  type PuniOrganizationListed,
  requestToJoin,
} from './organization-routes';

type PuniFormState = { readonly refusal?: string; readonly done?: string };

async function createFromForm(_state: PuniFormState, form: FormData): Promise<PuniFormState> {
  const answer = await createOrganization({
    name: readText(form, 'name'),
    slug: readText(form, 'slug'),
  });
  if ('refusal' in answer) return { refusal: answer.refusal };
  navigate(organizationPathOf(answer.body.organization));
  return {};
}

async function requestFromForm(_state: PuniFormState, form: FormData): Promise<PuniFormState> {
  const answer = await requestToJoin(readText(form, 'organization'));
  if ('refusal' in answer) return { refusal: answer.refusal };
  return { done: `Your request to join is ${answer.body.state}.` };
}

function PuniYourOrganizations() {
  const [organizations, setOrganizations] = useState<readonly PuniOrganizationListed[]>();
  const [invitations, setInvitations] = useState<readonly PuniInvitationListed[]>();
  const [refusal, setRefusal] = useState<string>();
  const readLists = async () => {
    const [listed, invited] = await Promise.all([organizationsOfSession(), invitationsToSession()]);
    if ('refusal' in listed) setRefusal(listed.refusal);
    else setOrganizations(listed.body);
    if ('refusal' in invited) setRefusal(invited.refusal);
    else setInvitations(invited.body);
  };
  useEffect(() => {
    void readLists();
  }, []);
  const accept = async (invitation: PuniInvitationListed) => {
    const answer = await acceptInvitation(invitation);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else navigate(organizationPathOf(invitation.organizationId));
  };
  const [created, createWithForm, isCreating] = useActionState(createFromForm, {});
  const [requested, requestWithForm, isRequesting] = useActionState(requestFromForm, {});

  return (
    <>
      <PuniCard title="Organizations" description="The organizations you are a member of.">
        <PuniRefusal refusal={refusal} />
        <ul className="flex flex-col gap-2" aria-label="Your organizations">
          {organizations?.map(({ id, name }) => (
            <li key={id}>
              <PuniPageLink to={organizationPathOf(id)}>{name}</PuniPageLink>
            </li>
          ))}
        </ul>
      </PuniCard>
      <PuniCard title="Invitations to you">
        <ul className="flex flex-col gap-2" aria-label="Invitations to you">
          {invitations?.map((invitation) => (
            <li key={invitation.id} className="flex items-center justify-between gap-4">
              <span>
                {invitation.organizationName ?? invitation.organizationId} as {invitation.role}
              </span>
              <PuniButton size="sm" onClick={() => void accept(invitation)}>
                Accept
              </PuniButton>
            </li>
          ))}
        </ul>
      </PuniCard>
      <PuniCard title="Create an organization" description="You become its owner.">
        <PuniRefusal refusal={created.refusal} />
        <form className="flex flex-col gap-4" action={createWithForm}>
          <PuniField label="Name">{(id) => <PuniInput id={id} name="name" required />}</PuniField>
          <PuniField label="Slug" hint="A short name of lowercase letters, digits and hyphens.">
            {(id) => <PuniInput id={id} name="slug" required />}
          </PuniField>
          <PuniButton type="submit" disabled={isCreating}>
            Create the organization
          </PuniButton>
        </form>
      </PuniCard>
      <PuniCard
        title="Ask to join"
        description="Where your email address is at a domain an organization verified, and it takes requests to join."
      >
        <PuniRefusal refusal={requested.refusal} />
        {requested.done !== undefined && <p role="status">{requested.done}</p>}
        <form className="flex flex-col gap-4" action={requestWithForm}>
          <PuniField label="Organization id">
            {(id) => <PuniInput id={id} name="organization" required />}
          </PuniField>
          <PuniButton type="submit" variant="outline" disabled={isRequesting}>
            Ask to join
          </PuniButton>
        </form>
      </PuniCard>
    </>
  );
}

export function PuniOrganizationsPage() {
  return (
    <PuniSignedInOnly title="Organizations">
      <PuniYourOrganizations />
    </PuniSignedInOnly>
  );
}
