import type { PuniRoundImpediment } from './agent-port';

export function impedimentReason(impediment: PuniRoundImpediment): string {
  switch (impediment.kind) {
    case 'adapter':
      if (impediment.lacks === 'confines') {
        return `the ${impediment.strategy} adapter for ${impediment.agent} cannot confine a prove round's edits and commands to its workspace`;
      }
      return impediment.problem === undefined
        ? `the host installs no ${impediment.strategy} adapter for ${impediment.agent}`
        : `the ${impediment.strategy} adapter for ${impediment.agent} did not load: ${impediment.problem}`;
    case 'agentCommand':
      return `the agent's command ${impediment.command} is not on this host`;
    case 'login':
      return `the agent is not logged in as ${impediment.expected}${impediment.found === undefined ? '' : ` (found ${impediment.found})`}: ${impediment.how}`;
    case 'secret':
      return `the credential ${impediment.ref.provider}:${impediment.ref.path} cannot be had: ${impediment.problem}`;
    case 'permission':
      return `the profile forbids ${impediment.permission}`;
    case 'quota':
      return `the login's usage limit is reached${impediment.resetsAt === undefined ? '' : ` until ${impediment.resetsAt}`}`;
    case 'profile':
      return impediment.problem;
    case 'host':
      return `the round is unfinished on the host ${impediment.host}; finish it there`;
  }
}
