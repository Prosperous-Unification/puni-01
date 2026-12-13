import { defineException } from 'application-exception';

export const PuniSignalUnknown = defineException({
  tag: 'puni/shared-adapters/SignalUnknown',
  message: ({ signalCode }: { signalCode: string }) =>
    `a child was ended by the signal ${signalCode}, which has no number here`,
});

/** It would resolve against the working directory, which may be a source tree. */
export const PuniPathNotAbsolute = defineException({
  tag: 'puni/shared-adapters/PathNotAbsolute',
  message: ({ path }: { path: string }) =>
    `${path} is not an absolute path; the file system changes only absolute paths`,
});

export const PuniEnvSecretMissing = defineException({
  tag: 'puni/shared-adapters/EnvSecretMissing',
  message: ({ variable }: { variable: string }) =>
    `the secret ${variable} is not set in this environment; set ${variable}, or name another provider`,
});

export const PuniEnvSecretRefRefused = defineException({
  tag: 'puni/shared-adapters/EnvSecretRefRefused',
  message: ({ variable }: { variable: string }) =>
    `the secret ${variable} names a field or a version, which an environment variable does not have`,
});

export const PuniWbsRequestFailed = defineException({
  tag: 'puni/shared-adapters/WbsRequestFailed',
  message: ({ request, reason }: { request: string; reason: string }) =>
    `the WBS refused or failed ${request}: ${reason}`,
});

export const PuniWbsJournalFailed = defineException({
  tag: 'puni/shared-adapters/WbsJournalFailed',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniRunStoreUnopened = defineException({
  tag: 'puni/shared-adapters/RunStoreUnopened',
  message: ({ store, reason }: { store: string; reason: string }) =>
    `cannot open the run store ${store}: ${reason}`,
});

export const PuniTraceUnsent = defineException({
  tag: 'puni/shared-adapters/TraceUnsent',
  message: ({ address, reason }: { address: string; reason: string }) =>
    `the collector at ${address} did not take the spans: ${reason}`,
});

export const PuniToolFailed = defineException({
  tag: 'puni/shared-adapters/ToolFailed',
  message: ({ reason }: { tool: string; reason: string }) => reason,
});

export const PuniAmbientSettingInvalid = defineException({
  tag: 'puni/shared-adapters/AmbientSettingInvalid',
  message: ({ variable, value }: { variable: string; value: string }) =>
    `${variable} is ${value}, which is not a count of git settings`,
});

export const PuniIdEmpty = defineException({
  tag: 'puni/shared-adapters/IdEmpty',
  message: ({ kind }: { kind: string }) => `${kind} is never empty`,
});

export const PuniProfileUnusable = defineException({
  tag: 'puni/shared-adapters/ProfileUnusable',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniDeliveryRefused = defineException({
  tag: 'puni/shared-adapters/DeliveryRefused',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniCheckpointUnreadable = defineException({
  tag: 'puni/shared-adapters/CheckpointUnreadable',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniCheckpointRequestIncomplete = defineException({
  tag: 'puni/shared-adapters/CheckpointRequestIncomplete',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniRunLeaseLost = defineException({
  tag: 'puni/shared-adapters/RunLeaseLost',
  message: ({ holder, runId }: { holder: string; runId: string }) =>
    `the step ${holder} no longer holds the lease of the run ${runId}`,
});

export const PuniRunMissing = defineException({
  tag: 'puni/shared-adapters/RunMissing',
  message: ({ runId }: { runId: string }) => `the store holds no run ${runId}`,
});

export const PuniRunExists = defineException({
  tag: 'puni/shared-adapters/RunExists',
  message: ({ runId }: { runId: string }) => `the store already holds the run ${runId}`,
});

export const PuniRunRevisionStale = defineException({
  tag: 'puni/shared-adapters/RunRevisionStale',
  message: ({ runId, stored, expected }: { runId: string; stored: number; expected: number }) =>
    `the run ${runId} is at revision ${String(stored)}, not ${String(expected)}: another step changed it`,
});

export const PuniRunStoreLocationInvalid = defineException({
  tag: 'puni/shared-adapters/RunStoreLocationInvalid',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniWorktreeBroken = defineException({
  tag: 'puni/shared-adapters/WorktreeBroken',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniSandboxRefused = defineException({
  tag: 'puni/shared-adapters/SandboxRefused',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniHostConfigurationUnreadable = defineException({
  tag: 'puni/shared-adapters/HostConfigurationUnreadable',
  message: ({ path }: { path: string }) => `the host configuration ${path} is not JSON`,
});

export const PuniProcessUnstoppable = defineException({
  tag: 'puni/shared-adapters/ProcessUnstoppable',
  message: ({ pid }: { pid: number }) =>
    `process ${String(pid)} is still running after it was killed`,
});

export const PuniWorkingTreeUnfingerprintable = defineException({
  tag: 'puni/shared-adapters/WorkingTreeUnfingerprintable',
  message: ({ path }: { path: string }) =>
    `cannot fingerprint working-tree entry ${path}; review the committed tree instead`,
});

export const PuniWorkingTreeMoved = defineException({
  tag: 'puni/shared-adapters/WorkingTreeMoved',
  message: ({ root }: { root: string }) =>
    `the working tree in ${root} changed while it was captured; capture it again once it is still`,
});

// Published only where absent, so no review repoints another's ref.
export const PuniSnapshotRefExists = defineException({
  tag: 'puni/shared-adapters/SnapshotRefExists',
  message: ({ root, ref }: { root: string; ref: string }) =>
    `the snapshot ref ${ref} already exists in ${root}; another review holds it, so start this one under another run`,
});

export const PuniSnapshotMissing = defineException({
  tag: 'puni/shared-adapters/SnapshotMissing',
  message: ({ root, ref }: { root: string; ref: string }) =>
    `no snapshot ref ${ref} is kept in ${root}; it was released or never captured, so start a new review`,
});

export const PuniSnapshotReplayDiffers = defineException({
  tag: 'puni/shared-adapters/SnapshotReplayDiffers',
  message: ({ digest, replayed }: { digest: string; replayed: string }) =>
    `the replayed snapshot reads as ${replayed}, not ${digest}: the reviewed working tree holds what a Git tree does not keep (an unstaged deletion, or a mode other than Git's), so commit or stage it and start a new review`,
});

export const PuniAcpRoundFailed = defineException({
  tag: 'puni/shared-adapters/AcpRoundFailed',
  message: ({ reason }: { reason: string }) => reason,
});
