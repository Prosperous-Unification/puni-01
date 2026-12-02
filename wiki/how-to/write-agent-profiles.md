---
puni-doc-type: wiki-page
title: Writing agent profiles
read-when: writing or changing the profiles a host performs agent tasks with
---

# Writing agent profiles

Profiles live in the host's configuration: `profiles.json` in `PUNI_CONFIG_HOME`, else in
`$XDG_CONFIG_HOME/puni`, else in `~/.config/puni`. A workflow or a repository never holds them.

```json
{
  "sandbox": "worktree",
  "profiles": {
    "claude": {
      "agent": { "strategy": "cli", "agent": "claude" },
      "model": { "model": "sonnet", "effort": "medium" },
      "permissions": {
        "push": "forbidden",
        "tools": { "execute": "forbidden", "fetch": "forbidden" }
      }
    }
  },
  "hints": { "deep": "claude" },
  "logins": { "cli/claude": { "roundsAtOnce": 2 } }
}
```

Each field of a profile is one axis. Every field except `agent` and `model` has a default.

- **`agent`.** The strategy, the agent, and the adapter's own fields, such as a `command`.
- **`model`.** The model, always named, and the `effort`, which is the agent's default when left
  out.
- **`credential`.** One of three sources:
  - the host's login, `{"source": "hostLogin"}`, the default;
  - a secret by reference, `{"source": "secret", "ref": {"provider": "env", "path": "VAR"}, "use":
"apiKey"}`, whose `use` may also be `subscriptionToken` or `bearerToken`;
  - a cloud identity, `{"source": "cloudIdentity", "cloud": "aws"}`.

  The agent's process gets its credential's variables and no other credential. It always
  gets `HOME`, `PATH`, the locale, the XDG directories, the SSH agent and its own configuration
  directory, so it acts as the host's user. A cloud's variables pass only for that cloud's
  identity.

- **`endpoint`.** The vendor's, by default, or `{"kind": "gateway", "baseUrl": "…"}`.
- **`permissions`.** `subscriptionLogin`, `push` and `pullRequest` are each allowed by default.
  The `tools` are set by kind (`read`, `edit`, `execute` and `fetch`), and all are allowed by
  default. An adapter refuses tools it cannot enforce:
  - An agent allowed to `execute` can edit and fetch through its shell, so Claude and ACP agents
    refuse `edit` or `fetch` forbidden while `execute` is allowed.
  - Codex allows `edit` and `execute` together or neither.

  An ACP agent's `mode` decides which tools it asks puni about, so pick one that asks before
  every tool the profile forbids; a forbidden tool used unasked fails its round, and so does a
  turn still going two minutes after puni denied a tool.
  [`createAcpAgent`](../../libs/puni/shared/adapters/src/acp-agent.repository.ts#createAcpAgent)
  says what each ACP agent needs.

  Pushes and pull requests are observed, not prevented: a forbidden one fails its round. Codex's
  sandbox keeps git's data read-only, so puni commits what a Codex round changed in a worktree;
  a Codex round cannot push.

- **`limits`.** `refusals` is how many refused rounds in a row are allowed before the task is
  handed out (3 by default). `roundTimeoutMs` caps a round (30 minutes by default).

`hints` maps a task's `profileHint` to a profile.

`logins` caps the rounds a host login runs at once across the host's processes. Its key is the
credential's `login`, else `strategy/agent`. The cap is 1 by default.

`sandbox` is where runs work unless they name one: `worktree` or `workspace`.
