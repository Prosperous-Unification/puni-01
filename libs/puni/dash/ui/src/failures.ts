import { defineException } from 'application-exception';

export const PuniUiComponentNameRefused = defineException({
  tag: 'puni/dash-ui/ComponentNameRefused',
  message: ({ component }: { component: string }) =>
    `component name ${JSON.stringify(component)} is refused; expected lower-case letters and digits joined by single hyphens`,
});

export const PuniUiKitAbsent = defineException({
  tag: 'puni/dash-ui/KitAbsent',
  message: ({ path }: { path: string }) =>
    `${path} is absent; puni dash ui add works only in a repository that holds the UI kit`,
});

export const PuniUiComponentExists = defineException({
  tag: 'puni/dash-ui/ComponentExists',
  message: ({ component, path }: { component: string; path: string }) =>
    `the kit already holds ${component}: ${path}; edit that file, or delete it to add the component again`,
});

export const PuniUiManifestInvalid = defineException({
  tag: 'puni/dash-ui/ManifestInvalid',
  message: ({ path, problem }: { path: string; problem: string }) => `${path} ${problem}`,
});

export const PuniUiComponentNotAdded = defineException({
  tag: 'puni/dash-ui/ComponentNotAdded',
  message: ({
    component,
    reasons,
    printed,
  }: {
    component: string;
    reasons: readonly string[];
    printed: string;
  }) =>
    `component ${component} is not added, and the kit is as it was: ${reasons.join('; ')}; shadcn printed: ${printed}`,
});

export const PuniUiImportsUnlinked = defineException({
  tag: 'puni/dash-ui/ImportsUnlinked',
  message: ({
    files,
    added,
    alias,
    printed,
  }: {
    files: readonly string[];
    added: readonly string[];
    alias: string;
    printed: string;
  }) =>
    `${files.join(', ')} still imports through ${alias}* or cn; make those imports relative by hand; the run wrote ${added.join(', ')}; the lint printed: ${printed}`,
});

export const PuniUiKitCopyFailed = defineException({
  tag: 'puni/dash-ui/KitCopyFailed',
  message: ({ directory, tool, reason }: { directory: string; tool: string; reason: string }) =>
    `the copy of ${directory} that shadcn and the lint are run against failed: ${tool} printed: ${reason}`,
});

export const PuniUiProjectUnknown = defineException({
  tag: 'puni/dash-ui/ProjectUnknown',
  message: ({ project, known }: { project: string; known: readonly string[] }) =>
    known.length === 0
      ? `no project named ${project}; there are no projects`
      : `no project named ${project}; the projects are ${known.join(', ')}`,
});

export const PuniUiBrowserTestsAbsent = defineException({
  tag: 'puni/dash-ui/BrowserTestsAbsent',
  message: ({ project, directory }: { project: string; directory: string }) =>
    `project ${project} has no browser test: no file under ${directory} ends in .browser.test.ts or .browser.test.tsx`,
});

export const PuniUiDesignAppAbsent = defineException({
  tag: 'puni/dash-ui/DesignAppAbsent',
  message: ({ path }: { path: string }) =>
    `${path} is absent; puni dash ui design-system and design-check work only in a repository that holds the design app`,
});
