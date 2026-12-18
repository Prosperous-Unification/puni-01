import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readKitComponents } from './component-cards';

const scratchDirectories: string[] = [];

afterAll(() => {
  for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true });
});

/** The type imports readKitComponents gives PuniLabel of a scratch kit whose label.tsx opens with `head`. */
async function readLabelTypeImports(head: string, props: string): Promise<readonly string[]> {
  const kitSource = mkdtempSync(join(tmpdir(), 'puni-design-type-imports-'));
  scratchDirectories.push(kitSource);
  mkdirSync(join(kitSource, 'components'));
  writeFileSync(
    join(kitSource, 'components/label.tsx'),
    [
      head,
      `export interface PuniLabelProps { ${props} }`,
      '/** Shows a label. */',
      'export function PuniLabel({ label }: PuniLabelProps) { return <span>{label}</span>; }',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(kitSource, 'components/label.examples.tsx'),
    'import { PuniLabel } from \'./label\';\nexport const plain = <PuniLabel label="Name" />;\n',
  );
  const [label] = await readKitComponents({
    kitSource,
    kitExports: { PuniLabel: () => null },
    listedExamples: ['components/label.examples.tsx'],
  });
  return label?.typeImports ?? [];
}

test('[p20] a prop named as a runtime import of the module needs no import', async () => {
  const imports = await readLabelTypeImports(
    "import { label } from './label-text';",
    'readonly label: string;',
  );
  expect(imports).toEqual([]);
});

test('[p20] a type named inside a template literal type is imported', async () => {
  const imports = await readLabelTypeImports(
    "import type { AriaRole } from 'react';",
    'readonly label: string; readonly role?: `${AriaRole}-row`;',
  );
  expect(imports).toEqual(["import type { AriaRole } from 'react';"]);
});
