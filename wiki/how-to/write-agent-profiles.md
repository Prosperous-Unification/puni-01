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
      "permissions": { "push": "forbidden", "tools": { "fetch": "allowed" } }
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

  The agent's process gets only the variables its credential needs.

- **`endpoint`.** The vendor's, by default, or `{"kind": "gateway", "baseUrl": "…"}`.
- **`permissions`.** `subscriptionLogin`, `push` and `pullRequest` are each allowed by default. The
  `tools` are set by kind: `read`, `edit` and `execute` are allowed and `fetch` is forbidden by
  default. An adapter refuses tools it cannot enforce: Codex allows `edit` and `execute` together
  or neither.
- **`limits`.** `refusals` is how many refused rounds in a row are allowed before the task is
  handed out (3 by default). `roundTimeoutMs` caps a round (30 minutes by default).

`hints` maps a task's `profileHint` to a profile.

`logins` caps the rounds a host login runs at once across the host's processes. Its key is the
credential's `login`, else `strategy/agent`. The cap is 1 by default.

`sandbox` is where runs work unless they name one: `worktree` or `workspace`.
