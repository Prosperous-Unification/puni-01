import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniConsentChoice,
  PuniConsentChoiceRepository,
} from '@puni-monorepo/user-platform-ports';
import { storedTargets } from './grants.repository';
import { optionalText, storedTableOf } from './stored-table';

const choiceRow = type({
  '+': 'delete',
  id: 'string',
  person: 'string',
  client: 'string',
  session: 'string',
  requestDigest: 'string',
  organization: 'string',
  agent: optionalText,
  newAgentName: optionalText,
  asThemself: 'boolean',
  scopes: 'string[]',
  targets: storedTargets,
  lifetimeSeconds: 'number',
  state: "'pending' | 'used'",
  expiresAt: 'Date',
});

/** Lists every column, so that one a change of `PuniConsentChoice` adds is not left out unnoticed. */
function choiceColumnsOf(choice: PuniConsentChoice) {
  return {
    id: choice.id,
    person: choice.person,
    client: choice.client,
    session: choice.session,
    requestDigest: choice.requestDigest,
    organization: choice.organization,
    agent: choice.agent,
    newAgentName: choice.newAgentName,
    asThemself: choice.asThemself,
    scopes: choice.scopes,
    targets: choice.targets,
    lifetimeSeconds: choice.lifetimeSeconds,
    state: choice.state,
    expiresAt: choice.expiresAt,
  } satisfies Record<keyof PuniConsentChoice, unknown>;
}

export function createConsentChoiceRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniConsentChoiceRepository {
  const choices = storedTableOf({ authAdapter, table: 'consent_choice', readRow: choiceRow });
  return {
    add: (choice) => choices.add(choiceColumnsOf(choice)),
    byId: (id) => choices.find({ id }),
    pendingOf: ({ session, requestDigest }) =>
      choices.find({ session, requestDigest, state: 'pending' }),
    removePending: ({ session, requestDigest }) =>
      choices.remove({ session, requestDigest, state: 'pending' }),
    markUsed: async (id) =>
      (await choices.replaceMatching({ id, state: 'pending' }, { state: 'used' })) === 1
        ? 'used'
        : 'taken',
  };
}
