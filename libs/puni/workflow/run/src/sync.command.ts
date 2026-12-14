import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, flag, integer, message, object, option, optional, string } from '@optique/core';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { PuniWorkflowGroupCommandBindings } from './contract';

export const workflowSyncParser = object({
  kind: constant('workflow sync'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Sync the run whose state file is at this path.`,
  }),
  mcpUrl: option('--wbs-mcp-url', string({ metavar: 'URL' }), {
    description: message`The WBS MCP endpoint, such as https://wbs.example/mcp; its API key is PUNI_WBS_API_KEY.`,
  }),
  pullNumber: optional(
    option('--wbs-pr', integer({ metavar: 'N', min: 1 }), {
      description: message`The pull request that supplies completion evidence.`,
    }),
  ),
  complete: optional(
    flag('--wbs-complete', {
      description: message`Submit the completed workflow's retained WBS evidence.`,
    }),
  ),
  renew: optional(
    flag('--wbs-renew', {
      description: message`Renew the machine person's claim leases while reading WBS transitions.`,
    }),
  ),
  blocked: optional(
    flag('--wbs-blocked', {
      description: message`Record that the workflow cannot finish this Step and release its claim.`,
    }),
  ),
  events: optional(
    flag('--wbs-events', {
      description: message`Read the next WBS workflow transition page and save its cursor.`,
    }),
  ),
  head: optional(
    option('--wbs-head', string({ metavar: 'SHA' }), {
      description: message`The exact pull-request head commit whose check must pass.`,
    }),
  ),
});

function readEndpoint(url: string): string {
  if (!URL.canParse(url)) return refuseCall(`--wbs-mcp-url ${url} is not a URL`);
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return refuseCall(`--wbs-mcp-url ${url} is not an http or https URL`);
  }
  return url;
}

export const workflowSyncCommandBinding: PuniWorkflowGroupCommandBindings['workflow sync'] = {
  input: ({ state, mcpUrl, pullNumber, head, complete, events, blocked, renew }) => {
    if (renew === true && events !== true) return refuseCall('--wbs-renew requires --wbs-events');
    if (
      Number(events === true) +
        Number(blocked === true) +
        Number(complete === true) +
        Number(pullNumber !== undefined || head !== undefined) >
      1
    )
      return refuseCall(
        'read transitions, report a blockage or submit completion evidence in separate calls',
      );
    if ((pullNumber === undefined) !== (head === undefined))
      return refuseCall('--wbs-pr and --wbs-head are given together');
    if (head !== undefined && !/^[a-f0-9]{40}$/u.test(head))
      return refuseCall('--wbs-head is a lowercase 40-digit Git commit');
    return {
      state,
      mcpUrl: readEndpoint(mcpUrl),
      pullNumber,
      head,
      complete,
      events,
      blocked,
      renew,
    };
  },
  print(report, io) {
    io.stdout(`${JSON.stringify(report)}\n`);
    return puniExitCodes.done.code;
  },
};
