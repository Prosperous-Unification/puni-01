import { describe, expect, test } from 'bun:test';
import * as plan from './index';

// Put together as the tests run, so that no sample stands written out in this file.
const address = ['10', '1', '2', '3'].join('.');
const token = ['ghp', '0'.repeat(36)].join('_');
const root = ['', 'srv', 'mockups'].join('/');
const roots = [root];
const longValue = 'x'.repeat(24);
const configured = `${['to', 'ken'].join('')}: ${longValue}`;

const canvas = { artifact: 'tea-screens', version: '7', kit: 'puni-01@abcdef0' };
const file = (name: string, ...lines: readonly string[]) => ({ name, text: lines.join('\n') });
const home = file(
  'screens/Home.dc.html',
  '<script src="../ds/components/lib/react19.js"></script>',
  '<script src="../support.js"></script>',
  '<a href="Settings.dc.html">Settings</a>',
);
const settings = file('screens/Settings.dc.html', '<a href="Home.dc.html">Home</a>');
const canvasJson = file('canvas.json', '{', '  "artboards": ["Home", "Settings"]', '}');
const session = file('sessions/brew.txt', '$ tea brew', 'Brewed.', '$ tea pour', 'error: no cup');

describe('[p20] the files of a mockup', () => {
  test('a mockup is refused by file and line for an address, a credential or a path of this host', () => {
    const { mockupProblem } = plan;
    const cases = [
      [
        file('canvas.json', '{', `  "host": "${address}"`, '}'),
        /^canvas\.json line 2 holds an IPv4/u,
      ],
      [
        file('sessions/brew.txt', '$ tea brew', `export GH=${token}`),
        /^sessions\/brew\.txt line 2 holds what looks like/u,
      ],
      [
        file('screens/Home.dc.html', `<p>${root}/tea</p>`),
        /^screens\/Home\.dc\.html line 1 names a path of this host/u,
      ],
    ] as const;
    for (const [bad, refusal] of cases) {
      const others = [canvasJson, session].filter(({ name }) => name !== bad.name);
      const problem = mockupProblem({ files: [...others, bad], canvas }, roots) ?? '';
      expect(problem).toMatch(refusal);
      for (const sample of [address, token, root]) expect(problem).not.toContain(sample);
    }
  });

  test('a file whose name holds a number in four parts is refused by its place, and the name is not quoted', () => {
    const { mockupProblem } = plan;
    const named = file(`sessions/tea-${address}.txt`, '$ tea brew');
    const problem = mockupProblem({ files: [session, named] }, roots) ?? '';
    expect(problem).toMatch(/^the name of file 2 holds an IPv4 address/u);
    expect(problem).not.toContain(address);
  });

  test('an unquoted key with a long value is refused in a configuration file and in canvas.json, by file and line, and stands in a session written as text', () => {
    const { mockupProblem } = plan;
    const refusedIn = [
      file('sessions/tea.yml', 'kettle: quiet', configured),
      file('canvas.json', '{', configured, '}'),
    ];
    for (const bad of refusedIn) {
      const problem = mockupProblem({ files: [bad], canvas }, roots) ?? '';
      expect(problem).toBe(
        `${bad.name} line 2 holds what looks like a credential assigned in configuration`,
      );
      expect(problem).not.toContain(longValue);
    }
    const asText = file('sessions/tea.txt', '$ tea config', configured);
    expect(mockupProblem({ files: [asText] }, roots)).toBeUndefined();
  });

  test('a screen loads react19.js before the canvas runtime, and its links lead to screens that are there', () => {
    const { mockupProblem } = plan;
    const files = [canvasJson, home, settings];
    expect(mockupProblem({ files, canvas }, roots)).toBeUndefined();
    const lines = home.text.split('\n');
    const late = { ...home, text: [lines[1], lines[0], lines[2]].join('\n') };
    expect(mockupProblem({ files: [canvasJson, late, settings], canvas }, roots)).toBe(
      'screens/Home.dc.html line 1 loads the canvas runtime before react19.js; load react19.js first, so the canvas runs React 19',
    );
    const without = { ...home, text: [lines[1], lines[2]].join('\n') };
    expect(mockupProblem({ files: [canvasJson, without, settings], canvas }, roots)).toMatch(
      /^screens\/Home\.dc\.html line 1 loads the canvas runtime before react19\.js/u,
    );
    const lost = file('screens/Settings.dc.html', '<a href="../Home.dc.html">Home</a>');
    expect(mockupProblem({ files: [canvasJson, home, lost], canvas }, roots)).toBe(
      'screens/Settings.dc.html line 1 links to a screen that is not among the files',
    );
    expect(mockupProblem({ files: [canvasJson, home], canvas }, roots)).toBe(
      'screens/Home.dc.html line 3 links to a screen that is not among the files',
    );
    const script = file('screens/Settings.dc.html', '<script src="app.js"></script>');
    expect(mockupProblem({ files: [canvasJson, home, script], canvas }, roots)).toBe(
      'screens/Settings.dc.html line 1 loads a file that is not among the files',
    );
  });

  test('canvas.json, artboards in folders and sessions are taken under their paths, and a kit file, a path that climbs out or a kit without its version is refused', () => {
    const { mockupDigest, mockupProblem } = plan;
    const files = [canvasJson, home, settings, session];
    expect(mockupProblem({ files, canvas, changed: 'A cup on Home.' }, roots)).toBeUndefined();
    const digest = mockupDigest({ files, canvas });
    expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(mockupDigest({ files: files.toReversed(), canvas, changed: 'Again.' })).toBe(digest);
    expect(mockupDigest({ files, canvas: { ...canvas, version: '8' } })).not.toBe(digest);
    expect(mockupDigest({ files, canvas: { ...canvas, kit: 'puni-01@1234567' } })).not.toBe(digest);
    const refused = [
      [
        [...files, file('ds/tokens.css', ':root {}')],
        canvas,
        /^ds\/tokens\.css is a file of the installed kit/u,
      ],
      [
        [...files, file('../Home.dc.html', '')],
        canvas,
        /^file 5 is named \.\.\/Home\.dc\.html, not a relative path/u,
      ],
      [
        [...files, file('notes.md', 'Tea.')],
        canvas,
        /^notes\.md is not canvas\.json, an artboard/u,
      ],
      [[...files, session], canvas, /^sessions\/brew\.txt is named twice$/u],
      [
        files,
        { artifact: canvas.artifact, version: canvas.version },
        /^the artboards load the installed kit from ds\/, and canvas\.kit names no version/u,
      ],
      [files, undefined, /^canvas\.json and the artboards come with canvas/u],
      [[], canvas, /^a mockup shows at least one file$/u],
    ] as const;
    for (const [given, held, refusal] of refused) {
      const mockup = { files: [...given], ...(held === undefined ? {} : { canvas: held }) };
      expect(mockupProblem(mockup, roots) ?? '').toMatch(refusal);
    }
  });

  test('a link and a kit script whose tags span lines are read, so the broken link and the kit without canvas.kit are refused', () => {
    const { mockupProblem } = plan;
    const unversioned = { artifact: canvas.artifact, version: canvas.version };
    const spanning = file(
      'screens/Home.dc.html',
      '<script',
      '  src="../ds/components/lib/react19.js"></script>',
      '<script src="../support.js"></script>',
      '<a class="next"',
      '  href="Gone.dc.html">Gone</a>',
    );
    expect(mockupProblem({ files: [canvasJson, spanning], canvas }, roots)).toBe(
      'screens/Home.dc.html line 4 links to a screen that is not among the files',
    );
    const kitOnly = { ...spanning, text: spanning.text.split('\n').slice(0, 3).join('\n') };
    expect(mockupProblem({ files: [canvasJson, kitOnly], canvas: unversioned }, roots)).toMatch(
      /^the artboards load the installed kit from ds\/, and canvas\.kit names no version/u,
    );
  });
});
