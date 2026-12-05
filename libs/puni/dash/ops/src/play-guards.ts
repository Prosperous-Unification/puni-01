/**
 * What a playbook may never hold, each with why: each runs something even in a preview, or runs
 * it somewhere other than on the node over the SSH connection puni checked.
 */
const forbidden: readonly (readonly [RegExp, string])[] = [
  [
    /^\s*(?:-\s+)?check_mode:\s*(?:false|no)\b/iu,
    'check_mode: false runs a task even in a preview',
  ],
  [
    /^\s*(?:-\s+)?(?:ansible\.(?:builtin|legacy)\.)?(?:raw|script):/u,
    'raw and script run commands Ansible cannot preview',
  ],
  [/^\s*(?:-\s+)?delegate_to:/u, 'delegate_to runs a task on another host'],
  [/^\s*(?:-\s+)?local_action:/u, 'local_action runs a task on the controller'],
  [/^\s*(?:-\s+)?connection:/u, 'connection: changes how the node is reached'],
  [
    /(?:lookup|query)\(\s*['"](?:ansible\.builtin\.)?(?:pipe|lines)['"]|with_(?:pipe|lines)\b/u,
    'a pipe or lines lookup runs a command on the controller, even in a preview',
  ],
];

/**
 * Why the playbook files `files` may not be run, naming the first file and line that breaks a
 * rule of {@link forbidden}, or `undefined` when none does. A comment line is skipped.
 */
export function scanPlaybooks(
  files: readonly { readonly path: string; readonly text: string }[],
): string | undefined {
  for (const { path, text } of files) {
    for (const [index, line] of text.split('\n').entries()) {
      if (/^\s*#/u.test(line)) continue;
      const broken = forbidden.find(([pattern]) => pattern.test(line));
      if (broken !== undefined) return `${path}:${String(index + 1)}: ${broken[1]}`;
    }
  }
  return undefined;
}

/** Whether `value` is a plain JSON object. */
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The extra Ansible variables in the JSON text `text` of the vars file `file`, or why they may not
 * be used. The file must hold a JSON object. No key, at any depth, may start with `ansible_`,
 * since those choose how and where Ansible connects; and no string may hold `{{` or `{%`, since a
 * template there, such as a lookup, runs on the controller even in a preview.
 */
export function readVars(
  file: string,
  text: string,
): { readonly vars: Readonly<Record<string, unknown>> } | { readonly refused: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { refused: `the vars file ${file} is not JSON` };
  }
  if (!isObject(parsed)) return { refused: `the vars file ${file} is not a JSON object` };
  const problem = (value: unknown, where: string): string | undefined => {
    if (typeof value === 'string') {
      return /\{\{|\{%/u.test(value)
        ? `${where} holds a template ({{ or {%), which would run on the controller`
        : undefined;
    }
    if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        const found = problem(entry, `${where}[${String(index)}]`);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (!isObject(value)) return undefined;
    for (const [key, entry] of Object.entries(value)) {
      const path = where === '' ? key : `${where}.${key}`;
      if (key.startsWith('ansible_'))
        return `${path} is an Ansible setting, which puni sets itself`;
      const found = problem(entry, path);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const found = problem(parsed, '');
  if (found !== undefined) {
    return { refused: `the vars file ${file} may not be used: ${found}` };
  }
  return { vars: parsed };
}
