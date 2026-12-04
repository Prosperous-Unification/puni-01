---
puni-doc-type: wiki-page
title: Performing agent tasks
read-when: having puni perform a workflow's agent tasks itself, or adding an agent adapter
---

# Performing agent tasks

An [`agentTask`](../../libs/puni/shared/workflow/src/graph-tasks.ts#agentTask) is handed out to
whoever drives `puni workflow`, unless the run has a profile. With one, puni performs the task
through the profile's agent, then checks and judges the reply as it would a handed-in one.
[Writing agent profiles](write-agent-profiles.md) says how a host names its profiles.

| Strategy and agent                                | Reaches                                                       | Login                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `cli` / `claude`                                  | the host's `claude` CLI, headless                             | the host's Claude Code login, or a secret                                     |
| `cli` / `codex`                                   | the host's `codex exec`                                       | the host's Codex login, or a secret API key                                   |
| `acp` / `claude`, `codex`, `gemini`               | an Agent Client Protocol agent the profile's `command` starts | the agent's own login on the host, or a secret API key                        |
| `api` / `anthropic`, `openai`, `openaiCompatible` | the provider's API through a LangChain chat model             | a secret API key or bearer token; a gateway's base URL for `openaiCompatible` |
| `api` / `bedrock`, `vertex`                       | the cloud's model service                                     | the host's identity in that cloud (`aws`, `gcp`)                              |

## Running

1. **Starting.** `puni workflow run NAME --state FILE --profile NAME` starts a run that performs
   its agent tasks. `--profile-for HINT=NAME` overrides a hint, and `--sandbox workspace` works in
   the workspace.
2. **Changing the profile.** `puni workflow next --state FILE --profile NAME` changes the profile
   from that step on. A task already handed out waits for its reply.
   `--no-profile` hands every task out again. The run record keeps each change and who made it.
3. **Following a step.** While a step runs, `FILE.progress.jsonl` gets a line for each thing the
   agent does.

A run with a profile works in a worktree in the host's puni state directory (`PUNI_STATE_HOME`,
else `~/.local/state/puni`), on the branch `puni/runs/<run>`. Every task works there, including
judges and hand-outs. Its hooks are the repository's own, so its gate still runs there.

A plan's leaves run at once, each in its own worktree.
[`scheduleLeaves`](../../libs/puni/shared/plan/src/leaf-schedule.ts#scheduleLeaves) picks which
start, and [`runLeaves`](../../libs/puni/shared/plan/src/leaf-runner.ts#runLeaves) runs them.

## What is kept

- **The round journal.** Each round is journalled in the run's store before it is performed. The
  row holds the decision, the profile, the session, the login billed, the pushes and pull
  requests, and the reply. A replayed round reuses a kept reply.
- **The host's log.** Each performed round is also appended to `rounds.jsonl` in the state
  directory.
- **Forbidden pushes and pull requests.** A push or pull request the profile forbids fails its
  round.
- **Blocked rounds.** A round puni cannot perform is `blocked` with an
  [`Impediment`](../../libs/puni/shared/ports/src/agent-adapter.port.ts#Impediment), and the tasks
  beside it go on.

## Adding an agent

Write the agent's
[`AgentAdapter`](../../libs/puni/shared/ports/src/agent-adapter.port.ts#AgentAdapter) as a
`*.repository.ts` in `libs/puni/shared/adapters`, as
[`createClaudeCliAgent`](../../libs/puni/shared/adapters/src/claude-cli-agent.repository.ts#createClaudeCliAgent)
does. Then add an entry for it to `agentAdapters` in
[`puniGraph`](../../apps/puni/cli/src/composition.ts#puniGraph). Workflows, the engine and profiles
stay as they are.
