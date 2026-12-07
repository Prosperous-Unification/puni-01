---
puni-doc-type: wiki-page
title: Writing agent profiles
read-when: writing or changing the profiles a host performs agent tasks with
---

# Writing agent profiles

Profiles live in `profiles.json` in the host's configuration directory
([`hostConfigurationDirectory`](../../libs/puni/shared/adapters/src/host-configuration.repository.ts#hostConfigurationDirectory)),
never in a workflow or a repository. Every field except `agent` and `model` has a default; the
reader in [`agent-profiles.ts`](../../libs/puni/shared/workflow/src/agent-profiles.ts) holds the
fields and their defaults, and an adapter refuses permissions it cannot enforce.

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

An ACP agent's `mode` decides which tools it asks puni about, so pick one that asks before every
tool the profile forbids; [`createAcpAgent`](../../libs/puni/shared/adapters/src/acp-agent.repository.ts#createAcpAgent)
says what each ACP agent needs. Pushes and pull requests are observed, not prevented: a forbidden
one fails its round.
