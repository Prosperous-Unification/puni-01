import { defineException } from 'application-exception';

/** bundle.js's refusal, thrown as it loads on a page whose React is not the major it was built for. */
export const PuniUiDesignReactNotPinned = defineException({
  tag: 'puni/ui-design/ReactNotPinned',
  message: ({ found, pinned }: { found: string; pinned: string }) =>
    `bundle.js runs on React ${pinned} and the page has ${found}: load components/lib/react19.js in a script of its own on the line before support.js, which assigns React 18 otherwise`,
});

export const PuniUiDesignBuildFailed = defineException({
  tag: 'puni/ui-design/BuildFailed',
  message: ({ file, logs }: { file: string; logs: string }) =>
    `Bun could not build ${file}: ${logs}`,
});

export const PuniUiDesignReactImportUnknown = defineException({
  tag: 'puni/ui-design/ReactImportUnknown',
  message: ({ specifier, known }: { specifier: string; known: readonly string[] }) =>
    `bundle.js takes React from the page's globals and has none for ${specifier}; it maps ${known.join(', ')}`,
});

export const PuniUiDesignFileRefused = defineException({
  tag: 'puni/ui-design/FileRefused',
  message: ({ file, problem }: { file: string; problem: string }) =>
    `${file} breaks Claude Design's format: ${problem}`,
});

export const PuniUiDesignCommitUnread = defineException({
  tag: 'puni/ui-design/CommitUnread',
  message: ({ stderr }: { stderr: string }) =>
    `git rev-parse HEAD failed, so bundle.js would carry no source commit: ${stderr}`,
});

export const PuniUiDesignComponentUnexported = defineException({
  tag: 'puni/ui-design/ComponentUnexported',
  message: ({ file, name }: { file: string; name: string }) =>
    `the kit has examples in ${file} but exports no component ${name} from its index`,
});
