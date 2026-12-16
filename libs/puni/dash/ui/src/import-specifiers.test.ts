import { expect, test } from 'bun:test';
import { importSpecifiers, withImportSpecifiersReplaced } from './import-specifiers';

test('[p20] every form of import is listed, and none that a comment or a string shows', () => {
  expect(
    importSpecifiers(`import { cn } from "cn"
import './theme.css';
export { Field } from './field';
const lazy = () => import('./lazy');
/** @example import { A } from 'in-a-comment' */
// import { B } from 'in-a-line'
const shown = "import { C } from 'in-a-string'";
const template = \`import { D } from 'in-a-template'\`;
const letters = Array.from('not-a-module');
const url = 'https://example.com'; import last from 'last';
`),
  ).toEqual(['cn', './theme.css', './field', './lazy', 'last']);
});

test('[p20] only the specifier of an import is replaced, its quotes kept', () => {
  expect(
    withImportSpecifiersReplaced(
      `import { cn } from "cn"\n// from 'cn'\nconst name = 'cn';\n`,
      (specifier) => `${specifier}/x`,
    ),
  ).toBe(`import { cn } from "cn/x"\n// from 'cn'\nconst name = 'cn';\n`);
});

// Hosted qualification range fixture.
