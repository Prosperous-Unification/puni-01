import { useActionState, useEffect, useState } from 'react';
import { PuniButton, PuniCard, PuniField, PuniInput, PuniSelect } from '../../kit';
import { navigate } from '../../navigation';
import { readText } from '../sign-in/ask-auth';
import {
  organizationsPath,
  PuniOrganizationLinks,
  PuniRefusal,
  PuniSignedInOnly,
  useOrganizationOfPage,
} from './organization-frame';
import {
  cancelInvitation,
  changeMemberRole,
  invitationsOf,
  inviteMember,
  leaveOrganization,
  membersOf,
  type PuniInvitationListed,
  type PuniMemberListed,
  type PuniRole,
  removeMember,
  selectOrganization,
} from './organization-routes';

const roleOptions: readonly { readonly value: PuniRole; readonly label: string }[] = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
  { value: 'owner', label: 'Owner' },
];

const isRole = (value: string): value is PuniRole =>
  roleOptions.some((role) => role.value === value);

function PuniMemberRow({
  member,
  changeRole,
  remove,
}: {
  readonly member: PuniMemberListed;
  readonly changeRole: (role: PuniRole) => Promise<void>;
  readonly remove: () => Promise<void>;
}) {
  const { email } = member.user;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span>{email}</span>
      <PuniSelect
        aria-label={`Role of ${email}`}
        value={member.role}
        options={roleOptions}
        className="w-28"
        onChange={(event) => {
          const role = event.target.value;
          if (isRole(role)) void changeRole(role);
        }}
      />
      <PuniButton
        variant="outline"
        size="sm"
        aria-label={`Remove ${email}`}
        onClick={() => void remove()}
      >
        Remove
      </PuniButton>
    </li>
  );
}

function PuniOrganization({ organization }: { readonly organization: string }) {
  const [members, setMembers] = useState<readonly PuniMemberListed[]>();
  const [invitations, setInvitations] = useState<readonly PuniInvitationListed[]>();
  const [refusal, setRefusal] = useState<string>();
  const [selectedUntil, setSelectedUntil] = useState<string>();

  const readLists = async () => {
    const [listed, invited] = await Promise.all([
      membersOf(organization),
      invitationsOf(organization),
    ]);
    if ('refusal' in listed) {
      setRefusal(listed.refusal);
      return;
    }
    setRefusal(undefined);
    setMembers(listed.body.members);
    if ('refusal' in invited) setRefusal(invited.refusal);
    else setInvitations(invited.body.filter(({ status }) => status === 'pending'));
  };
  useEffect(() => {
    void readLists();
  }, [organization]);

  /** Shows the refusal of `asked`, or reads the lists again once it is done. */
  const changeBy = async (asked: Promise<{ readonly refusal: string } | object>) => {
    const answer = await asked;
    if ('refusal' in answer) setRefusal(answer.refusal);
    else await readLists();
  };
  const select = async () => {
    const answer = await selectOrganization(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else {
      setSelectedUntil(answer.body.expiresAt);
      await readLists();
    }
  };
  const leave = async () => {
    const answer = await leaveOrganization(organization);
    if ('refusal' in answer) setRefusal(answer.refusal);
    else navigate(organizationsPath);
  };
  const [invited, inviteWithForm, isInviting] = useActionState(
    async (_state: { readonly refusal?: string }, form: FormData) => {
      const role = readText(form, 'role');
      const answer = await inviteMember(organization, {
        email: readText(form, 'email'),
        role: isRole(role) ? role : 'member',
      });
      if ('refusal' in answer) return { refusal: answer.refusal };
      await readLists();
      return {};
    },
    {},
  );

  return (
    <>
      <PuniCard title="Organization" description={`Its id: ${organization}`}>
        <PuniOrganizationLinks organization={organization} />
        <PuniRefusal refusal={refusal} />
        {selectedUntil === undefined ? (
          <PuniButton onClick={() => void select()}>Select this organization</PuniButton>
        ) : (
          <p role="status">Selected until {new Date(selectedUntil).toLocaleString()}</p>
        )}
      </PuniCard>
      <PuniCard title="Members">
        <ul className="flex flex-col gap-2" aria-label="Members">
          {members?.map((member) => (
            <PuniMemberRow
              key={member.id}
              member={member}
              changeRole={(role) => changeBy(changeMemberRole(organization, member.userId, role))}
              remove={() => changeBy(removeMember(organization, member.userId))}
            />
          ))}
        </ul>
        <PuniButton variant="destructive" onClick={() => void leave()}>
          Leave the organization
        </PuniButton>
      </PuniCard>
      <PuniCard title="Invitations" description="The invited join by their verified email address.">
        <PuniRefusal refusal={invited.refusal} />
        <ul className="flex flex-col gap-2" aria-label="Pending invitations">
          {invitations?.map(({ id, email, role }) => (
            <li key={id} className="flex items-center justify-between gap-4">
              <span>
                {email} as {role}
              </span>
              <PuniButton
                variant="outline"
                size="sm"
                aria-label={`Cancel the invitation of ${email}`}
                onClick={() => void changeBy(cancelInvitation(id))}
              >
                Cancel
              </PuniButton>
            </li>
          ))}
        </ul>
        <form className="flex flex-col gap-4" action={inviteWithForm}>
          <PuniField label="Email of the invited">
            {(id) => <PuniInput id={id} name="email" type="email" required />}
          </PuniField>
          <PuniField label="Role">
            {(id) => <PuniSelect id={id} name="role" options={roleOptions.slice(0, 2)} />}
          </PuniField>
          <PuniButton type="submit" disabled={isInviting}>
            Invite
          </PuniButton>
        </form>
      </PuniCard>
    </>
  );
}

export function PuniOrganizationPage() {
  const organization = useOrganizationOfPage();
  return (
    <PuniSignedInOnly title="Organization">
      <PuniOrganization organization={organization} />
    </PuniSignedInOnly>
  );
}
