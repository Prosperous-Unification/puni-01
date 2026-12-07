---
puni-doc-type: wiki-page
title: Performing agent tasks
read-when: having puni perform a workflow's agent tasks itself, or adding an agent adapter
---

# Performing agent tasks

An [`createAgentTask`](../../libs/puni/shared/workflow/src/graph-tasks.ts#createAgentTask) is handed out to
whoever drives `puni workflow`, unless the run has a profile: `--profile` on `workflow run` or
`workflow next` (their `--help` gives the rest). [Writing agent profiles](write-agent-profiles.md)
says how a host names its profiles.

| Strategy | Agents                                                         |
| -------- | -------------------------------------------------------------- |
| `cli`    | `claude`, `codex`                                              |
| `acp`    | `claude`, `codex`, `gemini`                                    |
| `api`    | `anthropic`, `openai`, `openaiCompatible`, `bedrock`, `vertex` |

A run with a profile works in a git worktree under the host's state directory
([`hostStateDirectory`](../../libs/puni/shared/adapters/src/round-slots.repository.ts#hostStateDirectory)),
so the repository's own hooks and gate run there. A round puni cannot perform is `blocked` with a
[`PuniRoundImpediment`](../../libs/puni/shared/ports/src/agent-adapter.port.ts#PuniRoundImpediment).

## Adding an agent

Write its [`PuniAgentAdapter`](../../libs/puni/shared/ports/src/agent-adapter.port.ts#PuniAgentAdapter)
as a `*.repository.ts` in `libs/puni/shared/adapters`, copying
[`createClaudeCliAgent`](../../libs/puni/shared/adapters/src/claude-cli-agent.repository.ts#createClaudeCliAgent),
and add it to `agentAdapters` in [`puniGraph`](../../apps/puni/cli/src/composition.ts#puniGraph).
Workflows, the engine and profiles stay as they are.
