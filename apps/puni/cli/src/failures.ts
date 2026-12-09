import { defineException } from 'application-exception';

export const PuniShippedRegistryInvalid = defineException({
  tag: 'puni/cli/ShippedRegistryInvalid',
  message: 'the puni.json puni ships names no system-state remote with an owner',
});

export const PuniActorKindUnknown = defineException({
  tag: 'puni/cli/ActorKindUnknown',
  message: ({ named, known }: { named: string; known: string }) =>
    `PUNI_ACTOR_KIND is ${named}; it names the caller as ${known}`,
});

export const PuniCommandCloseFailed = defineException({
  tag: 'puni/cli/CommandCloseFailed',
  message: 'the command failed, then closing its services failed',
});

export const PuniPackageUnbuildable = defineException({
  tag: 'puni/cli/PackageUnbuildable',
  message: ({ reason }: { reason: string }) => reason,
});
