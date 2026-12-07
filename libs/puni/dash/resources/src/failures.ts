import { defineException } from 'application-exception';

export const PuniResourceNameRefused = defineException({
  tag: 'puni/dash-resources/ResourceNameRefused',
  message: ({ name }: { name: string }) =>
    `resource name ${JSON.stringify(name)} is refused; expected lower-case letters and digits joined by single hyphens`,
});

export const PuniResourceExists = defineException({
  tag: 'puni/dash-resources/ResourceExists',
  message: ({ name, taken }: { name: string; taken: string }) =>
    `resource ${name} cannot be created: ${taken}; choose another name or remove it first`,
});

export const PuniResourceUnknown = defineException({
  tag: 'puni/dash-resources/ResourceUnknown',
  message: ({ name, known }: { name: string; known: readonly string[] }) =>
    known.length === 0
      ? `no resource named ${name}; there are no resources`
      : `no resource named ${name}; the resources are ${known.join(', ')}`,
});

export const PuniResourceNotDisposable = defineException({
  tag: 'puni/dash-resources/ResourceNotDisposable',
  message: ({ name, reasons }: { name: string; reasons: readonly string[] }) =>
    `resource ${name} is not removed: ${reasons.join(', and ')}; keep that work first, or pass --force to discard it`,
});

export const PuniResourceGitFailed = defineException({
  tag: 'puni/dash-resources/ResourceGitFailed',
  message: ({ doing, reason }: { doing: string; reason: string }) =>
    `git could not ${doing}: ${reason}`,
});
