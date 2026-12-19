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
    `${file} declares the component ${name}, which the kit's index does not export, so bundle.js would have no ${name} for its card`,
});

export const PuniUiDesignExamplesUnlisted = defineException({
  tag: 'puni/ui-design/ExamplesUnlisted',
  message: ({ component, file }: { component: string; file: string }) =>
    `the card of ${component} mounts PuniUi.examples['${file}'], which examples in libs/puni/ui/kit/src/examples.ts does not list; add the file there`,
});

export const PuniUiDesignPropsImportUnresolved = defineException({
  tag: 'puni/ui-design/PropsImportUnresolved',
  message: ({
    component,
    name,
    specifier,
    modulePath,
  }: {
    component: string;
    name: string;
    specifier: string;
    modulePath: string;
  }) =>
    `${component}Props in ${modulePath} names ${name} from ${specifier}, which components/index.d.ts cannot resolve apart from the kit; write the members out with literals, primitives and React's named types`,
});

export const PuniUiDesignPropsTypeLocal = defineException({
  tag: 'puni/ui-design/PropsTypeLocal',
  message: ({
    component,
    name,
    modulePath,
  }: {
    component: string;
    name: string;
    modulePath: string;
  }) =>
    `${component}Props in ${modulePath} names ${name}, which that module declares and components/index.d.ts would leave undeclared; write the members out with literals, primitives and React's named types`,
});

export const PuniUiDesignTokenUnwritable = defineException({
  tag: 'puni/ui-design/TokenUnwritable',
  message: ({ token, reason }: { token: string; reason: string }) =>
    `${token} cannot be written in a form Claude Design reads, which would drop it without a message: ${reason}`,
});

export const PuniUiDesignTokenUnplaced = defineException({
  tag: 'puni/ui-design/TokenUnplaced',
  message: ({ token }: { token: string }) =>
    `${token} is in no namespace the design app places in a family of tokens.json or leaves out with a reason; place its namespace in tokens-file.ts on purpose`,
});

export const PuniUiDesignOverCap = defineException({
  tag: 'puni/ui-design/OverCap',
  message: ({ what, count, cap }: { what: string; count: number; cap: number }) =>
    `tokens.json would hold ${String(count)} ${what}, over Claude Design's cap of ${String(cap)}, past which the page shows and compiles nothing and says nothing`,
});

export const PuniUiDesignOverridesAbsent = defineException({
  tag: 'puni/ui-design/OverridesAbsent',
  message: ({ variable, directory }: { variable: string; directory: string }) =>
    `${variable} names ${directory}, which is no directory of files to stand in for the command's`,
});

export const PuniUiDesignOverrideUnknown = defineException({
  tag: 'puni/ui-design/OverrideUnknown',
  message: ({ file, known }: { file: string; known: readonly string[] }) =>
    `${file} stands in for no file of the command, which takes ${known.join(', ')}`,
});

export const PuniUiDesignFileOverCap = defineException({
  tag: 'puni/ui-design/FileOverCap',
  message: ({ file, bytes, cap }: { file: string; bytes: number; cap: string }) =>
    `${file} would be ${String(bytes)} bytes as written, over Claude Design's cap of ${cap} for it, so no file of the tree was written`,
});

export const PuniUiDesignCheckPathUnread = defineException({
  tag: 'puni/ui-design/CheckPathUnread',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `puni dash ui design-check cannot read ${path}: ${reason}`,
});

export const PuniUiDesignCheckNoCanvas = defineException({
  tag: 'puni/ui-design/CheckNoCanvas',
  message: ({ path }: { path: string }) =>
    `${path} holds no canvas file to check: give .html, .dc.html or .css files, or a directory holding them`,
});
