import type { PuniAgentAdapter, PuniAgentName } from '@puni-monorepo/shared-ports';
import { hostLoginReplacingAgents } from './acp-choices.repository';
import { isRecord, processAmbientNames, shellProblem } from './agent-processes.repository';
import { type PuniAcpAgentSpec, afterDenialMs, performAcpRound } from './acp-session.repository';

/**
 * The {@link PuniAgentAdapter} of the ACP agent named `agent`, one client for every agent that speaks
 * the Agent Client Protocol over stdio: a profile names the agent's command, the agent is no
 * dependency of puni. The host registers it once per agent name it accepts, under `acp` and that
 * name. The agent names its session (`reportedId`); model, effort and mode are set through the
 * session's config options; its tools are allowed by the profile's tool permissions, kind by
 * kind, a turn still working `denialGraceMs` after a denial cancelled; its reply is the last
 * fenced JSON block of its final text.
 *
 * A host login is observed as `unknown` billing, since no ACP call tells it without starting
 * the agent, and a secret is taken only as an API key, passed to the agent's API key method, except
 * by an agent that would keep the key as the host's own login (see
 * {@link hostLoginReplacingAgents}).
 *
 * What the agents puni has run need of a profile:
 * - Claude (`@agentclientprotocol/claude-agent-acp`): its `default` mode asks before edits and
 *   commands; it has no API key method.
 * - Codex (`@agentclientprotocol/codex-acp`): its default mode edits without asking, so a profile
 *   forbidding `edit` names `"mode": "read-only"`; it takes no secret, since it would keep an API
 *   key as the host's Codex login, so give `cli/codex` the key instead.
 * - Gemini (`@google/gemini-cli --acp`): its models and modes are set through `session/set_model`
 *   and `session/set_mode`; it keeps the login method it is given, such as an API key, in the host
 *   user's Gemini settings.
 */
export function createAcpAgent(
  agent: PuniAgentName,
  { denialGraceMs = afterDenialMs }: { readonly denialGraceMs?: number } = {},
): PuniAgentAdapter<PuniAcpAgentSpec> {
  return {
    strategy: 'acp',
    agent,
    continuation: 'reportedId',
    readSpec(value) {
      if (!isRecord(value)) return { problem: 'its agent is not an object' };
      const { strategy, command, args, mode } = value;
      if (strategy !== 'acp' || value['agent'] !== agent) {
        return { problem: `its agent is not acp ${agent}` };
      }
      if (typeof command !== 'string' || command === '') {
        return { problem: `names no command that starts ${agent} as an ACP agent` };
      }
      const argList: string[] = [];
      if (args !== undefined) {
        if (!Array.isArray(args)) return { problem: `its ${agent} args are not a list` };
        for (const arg of args) {
          if (typeof arg !== 'string') return { problem: `its ${agent} args are not all strings` };
          argList.push(arg);
        }
      }
      if (mode !== undefined && (typeof mode !== 'string' || mode === '')) {
        return { problem: `its ${agent} mode is not a mode's value` };
      }
      return {
        value: {
          strategy,
          agent,
          command,
          ...(args === undefined ? {} : { args: argList }),
          ...(mode === undefined ? {} : { mode }),
        },
      };
    },
    readModel(value) {
      if (!isRecord(value) || typeof value['model'] !== 'string' || value['model'] === '') {
        return { problem: `names no model, one of ${agent}'s model option values` };
      }
      const { effort } = value;
      if (effort !== undefined && (typeof effort !== 'string' || effort === '')) {
        return { problem: `names an effort that is not one of ${agent}'s levels` };
      }
      return { value: { model: value['model'], ...(effort === undefined ? {} : { effort }) } };
    },
    ambientNames: (profile) => processAmbientNames(agent, profile),
    readPermissions(tools) {
      const problem = shellProblem(tools);
      return problem === undefined ? { value: tools } : { problem };
    },
    observeLogin(profile) {
      const { credential } = profile;
      if (credential.source === 'hostLogin') {
        return Promise.resolve({
          kind: 'observed',
          login: { billing: 'unknown', method: `acp:${agent}` },
        });
      }
      if (credential.source === 'secret' && hostLoginReplacingAgents.has(agent)) {
        return Promise.resolve({
          kind: 'blocked',
          by: {
            kind: 'login',
            expected: `a host login for acp ${agent}`,
            found: credential.use,
            how: `acp ${agent} saves an API key as the host's ${agent} login, replacing it; use a host login, or cli/${agent} for an API key`,
          },
        });
      }
      if (credential.source === 'secret' && credential.use === 'apiKey') {
        return Promise.resolve({
          kind: 'observed',
          login: { billing: 'metered', method: 'apiKey' },
        });
      }
      return Promise.resolve({
        kind: 'blocked',
        by: {
          kind: 'login',
          expected: `a host login or an API key for acp ${agent}`,
          found: credential.source === 'secret' ? credential.use : credential.source,
          how: 'ACP passes no other credential; give the profile a host login or an apiKey secret',
        },
      });
    },
    performRound: (round, signal) => performAcpRound(round, signal, denialGraceMs),
  };
}
