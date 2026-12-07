import { constant, message, object, option, string } from '@optique/core';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { PuniWorkflowGroupCommandBindings } from './contract';

/** `sync --state FILE --wbs-mcp-url URL`: post what a run has done to its WBS work item. */
export const workflowSyncParser = object({
  kind: constant('workflow sync'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Sync the run whose state file is at this path.`,
  }),
  mcpUrl: option('--wbs-mcp-url', string({ metavar: 'URL' }), {
    description: message`The WBS MCP endpoint, such as https://wbs.example/mcp; its API key is PUNI_WBS_API_KEY.`,
  }),
});

/** `url` when it is an http or https URL, refused as `PuniServiceCallRefused` otherwise. */
function readEndpoint(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refuseCall(`--wbs-mcp-url ${url} is not a URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return refuseCall(`--wbs-mcp-url ${url} is not an http or https URL`);
  }
  return url;
}

/** Prints what the sync posted as JSON. */
export const workflowSyncCommandBinding: PuniWorkflowGroupCommandBindings['workflow sync'] = {
  input: ({ state, mcpUrl }) => ({ state, mcpUrl: readEndpoint(mcpUrl) }),
  print(report, io) {
    io.stdout(`${JSON.stringify(report)}\n`);
    return 0;
  },
};
