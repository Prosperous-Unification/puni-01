import { expect, test } from 'bun:test';

const root = new URL('../', import.meta.url).pathname;

/** What lets a repository's writes carry failure text: a helper of `@puni-monorepo/shared-failures`. */
const scrubbing = /\b(?:scrubbedFields|corj|reportFailure|describeCause)\b/u;

const passesThrough =
  'a generic writer: the text it is handed is its caller’s, judged by puni/scrubbed-writes where it is built';

/**
 * Every repository, which alone reaches the runtime, says how its writes treat failure text:
 * `scrubs` (it imports a shared-failures helper and runs its failure text through it) or why it
 * writes none. A new repository fails here until it is placed, so no writer goes unjudged
 * whatever its methods are named.
 */
const repositoryFailureText: Readonly<Record<string, 'scrubs' | { readonly none: string }>> = {
  'libs/puni/shared/adapters/src/acp-agent.repository.ts': {
    none: 'starts agent sessions; their failures leave through acp-session',
  },
  'libs/puni/shared/adapters/src/acp-choices.repository.ts': {
    none: 'constant model and mode choices',
  },
  'libs/puni/shared/adapters/src/acp-tool-guard.repository.ts': {
    none: 'answers tool permission requests; writes nothing',
  },
  'libs/puni/shared/adapters/src/acp-session.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/agent-processes.repository.ts': {
    none: 'builds agent process environments; writes nothing',
  },
  'libs/puni/shared/adapters/src/agent-telemetry.repository.ts': {
    none: 'agent telemetry settings; writes nothing',
  },
  'libs/puni/shared/adapters/src/api-chat-agent.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/api-chat-models.repository.ts': {
    none: 'builds chat model clients; writes nothing',
  },
  'libs/puni/shared/adapters/src/build-git.repository.ts': { none: passesThrough },
  'libs/puni/shared/adapters/src/build-journal-stores.repository.ts': {
    none: 'uses a SQLite transaction to lock the journal and reads saved run records without writing failure text',
  },
  'libs/puni/shared/adapters/src/bubblewrap.repository.ts': {
    none: 'builds the bwrap command that confines an agent; writes nothing',
  },
  'libs/puni/shared/adapters/src/bun-attached-sessions.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/bun-git-publishing.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/bun-shim.repository.ts': {
    none: 'writes the bun shim, whose only failure text names the real bun path it was written with; its refusals are thrown',
  },
  'libs/puni/shared/adapters/src/bun-git-run.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/bun-git.repository.ts': {
    none: 'reads git; writes go through bun-git-run',
  },
  'libs/puni/shared/adapters/src/bun-process-runner.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/bun-sqlite-checkpointer.repository.ts': {
    none: 'LangGraph checkpoints; a task failure reaches them already redacted by reportingFailures',
  },
  'libs/puni/shared/adapters/src/claude-cli-agent.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/claude-cli-reading.repository.ts': {
    none: "reads Claude Code's login status and result; writes nothing",
  },
  'libs/puni/shared/adapters/src/codex-cli-agent.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/codex-commit.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/codex-home.repository.ts': {
    none: 'finds and mounts a Codex home; writes nothing but the home it makes',
  },
  'libs/puni/shared/adapters/src/env-secret-provider.repository.ts': {
    none: 'reads the environment; writes nothing',
  },
  'libs/puni/shared/adapters/src/git-leaf-builds.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/git-test-runs.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/git-tree-differences.repository.ts': {
    none: 'reads Git trees and blobs; returns them unredacted and writes no failure text',
  },
  'libs/puni/shared/adapters/src/host-configuration.repository.ts': {
    none: 'reads host settings; writes nothing',
  },
  'libs/puni/shared/adapters/src/host-state.repository.ts': {
    none: "names puni's state directory; writes nothing",
  },
  'libs/puni/shared/adapters/src/leaf-commands.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/login-account.repository.ts': {
    none: 'reads the login account; writes nothing',
  },
  'libs/puni/shared/adapters/src/node-file-system.repository.ts': { none: passesThrough },
  'libs/puni/shared/adapters/src/poll-until-answered.repository.ts': {
    none: 'waits between questions; writes nothing',
  },
  'libs/puni/shared/adapters/src/round-journal.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/round-slots.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/run-records.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/run-sandboxes.repository.ts': {
    none: 'writes hook wrappers and the opened-from note, no failure text',
  },
  'libs/puni/shared/adapters/src/run-stores.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/system-clock.repository.ts': { none: 'reads the clock' },
  'libs/puni/shared/adapters/src/system-ids.repository.ts': { none: 'makes ids' },
  'libs/puni/shared/adapters/src/system-timers.repository.ts': { none: 'schedules calls' },
  'libs/puni/shared/adapters/src/test-service-host.repository.ts': {
    none: 'starts helpers that run an argv once this process ends, whose output is not kept, returns why a service did not answer without writing it, and digests text',
  },
  'libs/puni/shared/adapters/src/trace-sender.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/wbs-plans.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/wbs-runtime-journal.repository.ts': 'scrubs',
  'libs/puni/shared/adapters/src/wbs-runtime-mcp.repository.ts': {
    none: 'interprets MCP reads and reports refusals without writing them',
  },
  'libs/puni/shared/adapters/src/wbs-step-run.repository.ts': {
    none: 'coordinates guarded WBS commands; their writes go through the runtime journal',
  },
  'libs/puni/shared/adapters/src/workflow-modules.repository.ts': {
    none: 'imports workflow modules; writes nothing',
  },
  'libs/puni/shared/adapters/src/working-tree-digest.repository.ts': {
    none: 'digests files and keeps snapshot refs; writes no failure text',
  },
  'libs/puni/shared/adapters/src/worktree-dependencies.repository.ts': {
    none: 'links node_modules',
  },
  'libs/puni/shared/auth-client/src/credential-file.repository.ts': {
    none: 'writes an agent token and the path of its key; no failure text',
  },
  'libs/puni/shared/auth-client/src/device-client.repository.ts': {
    none: 'sends device, token and resource requests; writes no failure text',
  },
  'libs/puni/shared/auth-client/src/key-file.repository.ts': {
    none: 'writes a private key file; no failure text',
  },
  'libs/puni/shared/typescript/src/typescript-compiler.repository.ts': {
    none: 'compiles and reads TypeScript',
  },
  'libs/puni/user-platform/secrets/src/environment-secret-store.repository.ts': {
    none: 'reads the environment; writes nothing',
  },
  'libs/puni/user-platform/secrets/src/envelopes.repository.ts': {
    none: 'encrypts and decrypts text its caller stores; writes nothing',
  },
  'libs/puni/user-platform/secrets/src/wrapper.repository.ts': { none: passesThrough },
  'libs/puni/user-platform/store/src/event-feed.repository.ts': {
    none: 'writes events whose kind and payload are its caller’s, judged where they are built, and where each topic and all of them stand',
  },
  'libs/puni/user-platform/store/src/generate-tables.repository.ts': {
    none: 'writes the table files generated from the schema and nothing else',
  },
  'libs/puni/user-platform/store/src/lock-rows.repository.ts': {
    none: 'writes the key of a lock and nothing else',
  },
  'libs/puni/user-platform/store/src/migrate.repository.ts': {
    none: 'writes the names and hashes of the migrations it applies; its refusals are thrown',
  },
  'libs/puni/user-platform/store/src/postgres-transaction.repository.ts': { none: passesThrough },
  'libs/puni/user-platform/store/src/repositories/better-auth-database.repository.ts': {
    none: "builds better-auth's adapter over the store; writes nothing itself",
  },
  'libs/puni/user-platform/store/src/repositories/consent-choices.repository.ts': {
    none: 'writes consent choices, none of whose columns holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/device.repository.ts': {
    none: 'writes device extensions, the decisions on device codes and the uses of DPoP proofs, none of whose columns holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/domains.repository.ts': {
    none: 'writes domain claims and join policies, none of whose columns holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/feed-queue.repository.ts': {
    none: 'holds the events a transaction tells and appends them through the event feed; writes nothing itself',
  },
  'libs/puni/user-platform/store/src/repositories/grants.repository.ts': {
    none: 'writes grants and agents, none of whose columns holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/linked-methods.repository.ts': {
    none: 'reads accounts and the sessions they made; writes nothing',
  },
  'libs/puni/user-platform/store/src/repositories/oauth-clients.repository.ts': {
    none: "reads oauth-provider's clients and writes an organization's DCR setting, a boolean",
  },
  'libs/puni/user-platform/store/src/repositories/people.repository.ts': {
    none: 'writes people, organizations and memberships, none of whose columns holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/rate-counter.repository.ts': {
    none: 'writes counters of requests, a key, a count and a time; no column of theirs holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/refresh-tokens.repository.ts': {
    none: 'writes refresh families and the digests of refresh tokens; no column of theirs holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/rollouts.repository.ts': {
    none: 'writes rollout states, grace dates, postponed link prompts and recoveries; no column of theirs holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/session-policies.repository.ts': {
    none: 'reads the session policies of organizations; writes nothing',
  },
  'libs/puni/user-platform/store/src/repositories/sign-in-counter.repository.ts': {
    none: 'writes the sign-in counter, its number on a person and that an address is verified',
  },
  'libs/puni/user-platform/store/src/repositories/sso.repository.ts': {
    none: 'writes link intents, when a session re-authenticated, that a domain is verified and the revisions by which it holds a SCIM link; no column of theirs holds failure text',
  },
  'libs/puni/user-platform/store/src/repositories/transaction-runner.repository.ts': {
    none: 'starts transactions; what is written in one is its caller’s',
  },
  'libs/puni/user-platform/store/src/repositories/ways-in.repository.ts': {
    none: 'lists and removes rows; writes no text',
  },
  'libs/puni/user-platform/store/src/sqlite-transaction.repository.ts': { none: passesThrough },
  'libs/puni/user-platform/dns/src/system-resolver.repository.ts': {
    none: 'asks DNS; writes nothing',
  },
  'libs/puni/user-platform/email/src/file-outbox.repository.ts': {
    none: 'writes the messages it is handed as files; a refusal leaves as a thrown failure',
  },
  'libs/puni/user-platform/email/src/smtp.repository.ts': {
    none: 'hands the messages it is handed to an SMTP server; a failure leaves thrown',
  },
  'libs/puni/user-platform/outbound/src/feed-client.repository.ts': {
    none: "reads auth's event feed and writes nothing; a failure names auth's answer",
  },
  'libs/puni/user-platform/outbound/src/introspection-client.repository.ts': {
    none: "asks auth about tokens and writes nothing; a failure names auth's answer, never the token",
  },
  'libs/puni/user-platform/outbound/src/jwks-source.repository.ts': {
    none: "reads auth's public keys; writes nothing",
  },
  'libs/puni/user-platform/outbound/src/safe-fetch.repository.ts': {
    none: "sends its callers' requests; a refusal leaves as a thrown failure",
  },
};

const repositories = Bun.spawnSync(
  ['git', 'ls-files', 'libs/*.repository.ts', 'apps/*.repository.ts'],
  {
    cwd: root,
  },
)
  .stdout.toString()
  .split('\n')
  .filter((path) => path !== '');

test('[p10] every repository is placed by how its writes treat failure text', () => {
  expect(repositories.filter((path) => !(path in repositoryFailureText))).toEqual([]);
  expect(Object.keys(repositoryFailureText).filter((path) => !repositories.includes(path))).toEqual(
    [],
  );
});

test('[p10] a repository placed as scrubbing uses a shared-failures helper', async () => {
  const placed = Object.entries(repositoryFailureText).filter(([, how]) => how === 'scrubs');
  const without: string[] = [];
  for (const [path] of placed) {
    if (!scrubbing.test(await Bun.file(`${root}${path}`).text())) without.push(path);
  }
  expect(without).toEqual([]);
});
