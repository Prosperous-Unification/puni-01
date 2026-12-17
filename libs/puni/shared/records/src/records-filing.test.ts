import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import {
  PuniCheckoutPathRefused,
  checkoutModule,
  PuniFileUnreadable,
  parseFrontMatter,
} from '@puni-monorepo/shared-checkout';
import {
  closeAfterEach,
  type PuniMemoryTree,
  createMemoryHost,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniRecordStatusChangeRequest, PuniRecordDraft } from './contract';
import { authorOf, isAuthor } from './record-author';
import {
  PuniBodyFileMissing,
  PuniRecordStatusRefused,
  PuniRecordStatusMoveRefused,
  PuniRecordExists,
  PuniRecordTitleUnsluggable,
  PuniRecordKindUnpinned,
  PuniRecordValueRefused,
  PuniSupersededRecordRefused,
} from './failures';
import { formatIdeaData } from './idea-data';
import { judgeRecordValue } from './record-values';
import { recordKeyForms } from './record-values';
import {
  firstStatuses,
  ideaRulesVersion,
  kindRulesVersion,
  recordDirectories,
  recordKinds,
  recordStatuses,
} from './records-schema';
import { isReviewRecordKind } from './review-markdown';
import { slugifyTitle } from './record-text';
import { recordsModule } from './module';
import endedPlan from './filed-data/plan-7.json' with { type: 'json' };

const track = closeAfterEach();

const draft: PuniRecordDraft = {
  kind: 'plan',
  title: 'Run k3s: first steps!',
  topics: 'ops, k3s',
  summary: 'How the first node gets its cluster.',
  commit: 'abc1234',
  rules: 5,
};

function open(
  tree: PuniMemoryTree = {},
  options: {
    readonly now?: Date;
    readonly beforeBodyRead?: (host: ReturnType<typeof createMemoryHost>) => void;
    readonly afterMakeDirectory?: (path: string, host: ReturnType<typeof createMemoryHost>) => void;
    /** Runs around each new file and each write; one that throws is a process that stopped there. */
    readonly atWrite?: (
      path: string,
      host: ReturnType<typeof createMemoryHost>,
      write: () => void,
    ) => void;
  } = {},
) {
  const host = createMemoryHost(tree, options.now === undefined ? {} : { now: options.now });
  let now = host.services.clock().now();
  const fileSystem = host.services.fileSystem();
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule])
      .withServices({
        ...host.services,
        clock: () => ({ now: () => now }),
        fileSystem: (): typeof fileSystem => ({
          ...fileSystem,
          readText(path) {
            if (path === '/notes/body.md') options.beforeBodyRead?.(host);
            return fileSystem.readText(path);
          },
          writeNew(path, text) {
            const write = () => {
              fileSystem.writeNew(path, text);
            };
            if (options.atWrite === undefined) write();
            else options.atWrite(path, host, write);
          },
          write(path, text) {
            const write = () => {
              fileSystem.write(path, text);
            };
            if (options.atWrite === undefined) write();
            else options.atWrite(path, host, write);
          },
          makeDirectory(path) {
            fileSystem.makeDirectory(path);
            options.afterMakeDirectory?.(path, host);
          },
        }),
      })
      .buildContainer(),
  );
  const files = container.resolve('checkoutFiles').open('/r', 'system-records');
  return {
    host,
    file: (changes: Partial<PuniRecordDraft> = {}) =>
      container.resolve('recordsCatalog').file(files, { ...draft, ...changes }),
    changeStatus: (change: PuniRecordStatusChangeRequest) =>
      container.resolve('recordsCatalog').changeStatus(files, change),
    /** Sets the clock. */
    at: (next: Date) => {
      now = next;
    },
  };
}

describe('[p20] slugifyTitle', () => {
  test.each([
    ['Run k3s: first steps!', 'run-k3s-first-steps'],
    ['  --Ünïcode__and  spaces--  ', 'n-code-and-spaces'],
    ['!!!', ''],
    ['', ''],
  ])('%j is %j', (title, slug) => {
    expect(slugifyTitle(title)).toBe(slug);
  });
});

describe('recordsCatalog.file', () => {
  test('[p20] a date and a suffix may be given, the suffix used when the name is taken', () => {
    const { host, file } = open();
    const given = { date: '2031-03-04', suffix: 'a1' };
    const path = 'nav/plans/2031-03-04-run-k3s-first-steps.md';
    expect(file(given)).toBe(path);
    expect(host.nodes.get(`/r/${path}`)).toContain('\ndate: 2031-03-04\n');
    const first = host.nodes.get(`/r/${path}`);
    expect(file(given)).toBe('nav/plans/2031-03-04-run-k3s-first-steps-a1.md');
    expect(host.nodes.get(`/r/${path}`)).toBe(first);
    for (const [changes, kind] of [
      [given, PuniRecordExists],
      [{ date: '2031-02-30' }, PuniRecordValueRefused],
    ] as const) {
      throws(
        () => file(changes),
        (caught) => caught instanceof kind,
      );
    }
  });

  describe('[p20] a digest suffix', () => {
    const plain = '/r/nav/plans/2031-04-05-run-k3s-first-steps';
    const digest = '0123456789abcdef';

    test('a taken name takes the first eight characters of the digest, then four more while that name is held', () => {
      const { file } = open({ [`${plain}.md`]: 'kept' });
      expect(file({ suffix: { digest } })).toBe(
        'nav/plans/2031-04-05-run-k3s-first-steps-01234567.md',
      );
      expect(file({ suffix: { digest } })).toBe(
        'nav/plans/2031-04-05-run-k3s-first-steps-0123456789ab.md',
      );
      expect(file({ suffix: { digest } })).toBe(
        'nav/plans/2031-04-05-run-k3s-first-steps-0123456789abcdef.md',
      );
      const free = open();
      expect(free.file({ suffix: { digest } })).toBe('nav/plans/2031-04-05-run-k3s-first-steps.md');
    });

    test('a digest suffix that is not hexadecimal fails naming the value', () => {
      for (const given of ['not-a-digest', '0123456789ABCDEF', '0123456', '01234567 ']) {
        const { host, file } = open();
        throws(
          () => file({ suffix: { digest: given } }),
          (caught) =>
            caught instanceof PuniRecordValueRefused &&
            caught.message ===
              `suffix digest is ${JSON.stringify(given)}; expected lowercase hexadecimal of at least eight characters`,
        );
        expect([...host.nodes.keys()]).toEqual([]);
      }
    });

    test('a name held at the whole digest raises PuniRecordExists naming it', () => {
      const whole = `${plain}-${digest}.md`;
      const { host, file } = open({
        [`${plain}.md`]: 'plain',
        [`${plain}-01234567.md`]: 'eight',
        [`${plain}-0123456789ab.md`]: 'twelve',
        [whole]: 'whole',
      });
      throws(
        () => file({ suffix: { digest } }),
        (caught) =>
          caught instanceof PuniRecordExists &&
          caught.message.startsWith(
            'nav/plans/2031-04-05-run-k3s-first-steps-0123456789abcdef.md already exists',
          ),
      );
      expect(host.nodes.get(whole)).toBe('whole');
    });
  });

  test('[p10] [smoke] files the record dated today in UTC with the front matter the rules require, its document type first', () => {
    const { host, file } = open();
    expect(file()).toBe('nav/plans/2031-04-05-run-k3s-first-steps.md');
    const text = host.nodes.get('/r/nav/plans/2031-04-05-run-k3s-first-steps.md');
    expect(text).toBe(
      [
        '---',
        'puni-doc-type: record',
        'kind: plan',
        'title: Run k3s: first steps!',
        'date: 2031-04-05',
        'commit: abc1234',
        'topics: ops, k3s',
        'summary: How the first node gets its cluster.',
        '---',
        '',
        '# Run k3s: first steps!',
        '',
      ].join('\n'),
    );
    const parsed = parseFrontMatter(typeof text === 'string' ? text : '');
    if (!('fields' in parsed)) throw new Error('no front matter');
    for (const { key, value } of parsed.fields) {
      if (key === 'kind' || key === 'title' || key === 'date' || key === 'commit') {
        const recordFile = {
          path: 'nav/plans/2031-04-05-run-k3s-first-steps.md',
          kind: 'plan',
        } as const;
        expect([key, judgeRecordValue(recordFile, key, value)]).toEqual([key, undefined]);
      }
    }
  });

  test('[p20] files a rules version 6 plan in nav/plans', () => {
    const path = 'nav/plans/2031-04-05-run-k3s-first-steps.md';
    const { host, file } = open();
    expect(file({ kind: 'plan', rules: 6 })).toBe(path);
    expect(host.nodes.get(`/r/${path}`)).toContain('\nkind: plan\n');
  });

  test('[p30] the date is the UTC day, whatever the local time zone', () => {
    const zone = process.env['TZ'];
    process.env['TZ'] = 'Pacific/Kiritimati';
    try {
      expect(open({}, { now: new Date('2031-04-05T23:30:00Z') }).file()).toStartWith(
        'nav/plans/2031-04-05-',
      );
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  test('[p20] without a body file the body is the title heading, then each section empty', () => {
    const { host, file } = open();
    const path = file({ sections: ['Decision', 'Why'] });
    expect(host.nodes.get(`/r/${path}`)).toEndWith(
      '---\n\n# Run k3s: first steps!\n\n## Decision\n\n## Why\n',
    );
    const withBody = open({ '/notes/body.md': 'Mine.\n' });
    const bodyPath = withBody.file({ sections: ['Decision'], bodyFile: '/notes/body.md' });
    expect(withBody.host.nodes.get(`/r/${bodyPath}`)).toEndWith('---\n\nMine.\n');
  });

  test('[p20] the body is the body file, given a final newline', () => {
    const { host, file } = open({ '/notes/body.md': '# Plan\n\nSteps.' });
    const path = file({ bodyFile: '/notes/body.md' });
    expect(host.nodes.get(`/r/${path}`)).toEndWith('---\n\n# Plan\n\nSteps.\n');
  });

  test.each([
    [{ title: '' }, 'title is empty; expected non-empty text on one line'],
    [{ title: 'two\nlines' }, 'title is not on one line; expected non-empty text on one line'],
    [
      { topics: 'Ops,k3s' },
      `topics has invalid entries ["Ops"]; expected ${recordKeyForms.topics}`,
    ],
    [{ topics: 'a,a' }, `topics repeats a; expected ${recordKeyForms.topics}`],
    [{ topics: 'a,b,c,d,e,f' }, `topics has 6 entries; expected ${recordKeyForms.topics}`],
    [{ summary: ' ' }, `summary is empty; expected ${recordKeyForms.summary}`],
    [{ summary: 'w '.repeat(31) }, `summary has 31 words; expected ${recordKeyForms.summary}`],
    [{ commit: 'HEAD' }, `commit is HEAD; expected ${recordKeyForms.commit}`],
  ] as const)('[p20] %j is refused: %s', (changes, message) => {
    const { host, file } = open();
    throws(
      () => file(changes),
      (caught) => caught instanceof PuniRecordValueRefused && caught.message === message,
    );
    expect([...host.nodes.keys()]).toEqual([]);
  });

  test('[p30] a title with no letter or digit is refused', () => {
    throws(
      () => open().file({ title: '!!!' }),
      (caught) =>
        caught instanceof PuniRecordTitleUnsluggable &&
        caught.message ===
          'title "!!!" gives an empty file name; it needs at least one letter or digit',
    );
  });

  test('[p20] an existing record is refused and kept', () => {
    const existing = '/r/nav/plans/2031-04-05-run-k3s-first-steps.md';
    const { host, file } = open({ [existing]: 'kept' });
    throws(
      () => file(),
      (caught) =>
        caught instanceof PuniRecordExists &&
        caught.message ===
          'nav/plans/2031-04-05-run-k3s-first-steps.md already exists in the records repository; a record is never overwritten, so give another title or wait a day',
    );
    expect(host.nodes.get(existing)).toBe('kept');
  });

  test('[p30] a record filed while the draft is read is kept', () => {
    const path = '/r/nav/plans/2031-04-05-run-k3s-first-steps.md';
    const { host, file } = open(
      { '/notes/body.md': 'New draft.' },
      {
        beforeBodyRead({ nodes }) {
          nodes.set(path, 'Concurrent record.');
        },
      },
    );
    throws(() => file({ bodyFile: '/notes/body.md' }), PuniRecordExists);
    expect(host.nodes.get(path)).toBe('Concurrent record.');
  });

  test.each(['nav', 'nav/plans'])(
    '[p30] refuses a symlink at %s before publishing a record',
    (path) => {
      const { host, file } = open({
        [`/r/${path}`]: { symlink: '/outside' },
        '/outside': { directory: true },
      });
      throws(() => file(), PuniCheckoutPathRefused);
      expect([...host.nodes.keys()]).toEqual([`/r/${path}`, '/outside']);
    },
  );

  test('[p30] checks a newly made parent again before creating its child', () => {
    const { host, file } = open(
      { '/r/existing': 'Keep.', '/outside': { directory: true } },
      {
        afterMakeDirectory(path, { nodes }) {
          if (path === '/r/nav') nodes.set(path, { symlink: '/outside' });
        },
      },
    );
    throws(() => file(), PuniCheckoutPathRefused);
    expect(host.nodes.has('/r/nav/plans')).toBe(false);
  });

  test('[p20] a missing body file is refused; one that cannot be read is FileUnreadable', () => {
    throws(
      () => open().file({ bodyFile: '/notes/missing.md' }),
      (caught) =>
        caught instanceof PuniBodyFileMissing &&
        caught.message === 'the body file /notes/missing.md does not exist',
    );
    throws(
      () => open({ '/notes/dir': { directory: true } }).file({ bodyFile: '/notes/dir' }),
      (caught) =>
        caught instanceof PuniFileUnreadable &&
        caught.message === 'cannot read /notes/dir: EISDIR: /notes/dir',
    );
  });

  const old = '/r/nav/plans/2031-04-01-old-plan.md';
  const oldText =
    '---\nkind: plan\ntitle: Old plan\ndate: 2031-04-01\ncommit: abc1234\ntopics: ops\nsummary: The old plan.\n---\n\n# Old plan\n';

  test('[p20] superseding a record links both: the new one names the old, the old names the new', () => {
    const { host, file } = open({ [old]: oldText });
    const path = file({ supersedes: 'nav/plans/2031-04-01-old-plan.md' });
    expect(host.nodes.get(`/r/${path}`)).toContain(
      'summary: How the first node gets its cluster.\nsupersedes: nav/plans/2031-04-01-old-plan.md\n---\n',
    );
    expect(host.nodes.get(old)).toBe(
      oldText.replace('\n---\n\n', `\nsuperseded-by: ${path}\n---\n\n`),
    );
  });

  test.each([
    ['../outside.md', `supersedes is "../outside.md"; expected ${recordKeyForms.supersedes}`],
    [
      'nav/plans/2031-04-02-missing.md',
      'supersedes nav/plans/2031-04-02-missing.md is not a record in a kind directory',
    ],
    ['nav/notes.md', 'supersedes nav/notes.md is not a record in a kind directory'],
    [
      'nav/plans/2031-04-03-bad.md',
      'supersedes nav/plans/2031-04-03-bad.md has front matter that cannot be read',
    ],
    [
      'nav/plans/2031-04-04-done.md',
      'supersedes nav/plans/2031-04-04-done.md is already superseded by nav/plans/2031-04-04-next.md',
    ],
  ] as const)('[p20] superseding %s is refused and writes nothing', (supersedes, message) => {
    const tree: PuniMemoryTree = {
      [old]: oldText,
      '/r/nav/notes.md': oldText,
      '/r/nav/plans/2031-04-03-bad.md': 'no front matter\n',
      '/r/nav/plans/2031-04-04-done.md': oldText.replace(
        '\n---\n\n',
        '\nsuperseded-by: nav/plans/2031-04-04-next.md\n---\n\n',
      ),
    };
    const { host, file } = open(tree);
    throws(
      () => file({ supersedes }),
      (caught) =>
        (caught instanceof PuniSupersededRecordRefused ||
          caught instanceof PuniRecordValueRefused) &&
        caught.message === message,
    );
    expect(Object.fromEntries(host.nodes)).toEqual(tree);
  });

  const other = '/r/nav/plans/2031-04-02-other-plan.md';
  const notes = '/r/nav/research/2031-04-02-notes.md';
  const both = 'nav/plans/2031-04-01-old-plan.md,nav/plans/2031-04-02-other-plan.md';

  test('[p20] from rules version 6 a record supersedes several, each naming it', () => {
    const { host, file } = open({ [old]: oldText, [other]: oldText });
    const path = file({ supersedes: both, rules: 6 });
    expect(host.nodes.get(`/r/${path}`)).toContain(
      `\nsupersedes: ${both.replace(',', ', ')}\n---\n`,
    );
    const answered = oldText.replace('\n---\n\n', `\nsuperseded-by: ${path}\n---\n\n`);
    expect([host.nodes.get(old), host.nodes.get(other)]).toEqual([answered, answered]);
  });

  test.each([
    [
      'several at rules version 5',
      5,
      both,
      `supersedes ${both} names several records, which rules version 6 allows; puni.json pins 5`,
    ],
    [
      'a mixed kind',
      6,
      'nav/plans/2031-04-01-old-plan.md, nav/research/2031-04-02-notes.md',
      'supersedes nav/research/2031-04-02-notes.md is of kind research, not plan',
    ],
    [
      'a repeated record',
      6,
      'nav/plans/2031-04-01-old-plan.md, nav/plans/2031-04-01-old-plan.md',
      'supersedes nav/plans/2031-04-01-old-plan.md is repeated',
    ],
    [
      'an already superseded record',
      6,
      'nav/plans/2031-04-01-old-plan.md, nav/plans/2031-04-04-done.md',
      'supersedes nav/plans/2031-04-04-done.md is already superseded by nav/plans/2031-04-04-next.md',
    ],
    [
      'an empty path',
      6,
      'nav/plans/2031-04-01-old-plan.md,',
      `supersedes is ""; expected ${recordKeyForms.supersedes}`,
    ],
  ] as const)(
    '[p30] superseding %s is refused and writes nothing',
    (_what, rules, supersedes, message) => {
      const tree: PuniMemoryTree = {
        [old]: oldText,
        [other]: oldText,
        [notes]: oldText.replace('kind: plan', 'kind: research'),
        '/r/nav/plans/2031-04-04-done.md': oldText.replace(
          '\n---\n\n',
          '\nsuperseded-by: nav/plans/2031-04-04-next.md\n---\n\n',
        ),
      };
      const { host, file } = open(tree);
      throws(
        () => file({ supersedes, rules }),
        (caught) =>
          (caught instanceof PuniSupersededRecordRefused ||
            caught instanceof PuniRecordValueRefused) &&
          caught.message === message,
      );
      expect(Object.fromEntries(host.nodes)).toEqual(tree);
    },
  );

  const oldPath = 'nav/plans/2031-04-01-old-plan.md';
  const backlinked = (by: string) =>
    oldText.replace('\n---\n\n', `\nsuperseded-by: ${by}\n---\n\n`);
  const refused = (problem: string) => (caught: unknown) =>
    caught instanceof PuniSupersededRecordRefused && caught.message.includes(problem);

  test.each(['before', 'after', 'at the backlink of'] as const)(
    '[p30] of two filings that supersede one record, the other made %s the first, one succeeds',
    (when) => {
      let isNested = false;
      const opened = open(
        { [old]: oldText },
        {
          atWrite(path, _host, write) {
            const isFirst = !isNested && path.endsWith('/2031-04-05-first.md');
            const isBacklink = !isNested && path === old && when === 'at the backlink of';
            if ((isFirst && when === 'before') || isBacklink) rival();
            write();
            if (isFirst && when === 'after') rival();
          },
        },
      );
      const ended: string[] = [];
      const attempt = (title: string) => {
        try {
          ended.push(opened.file({ title, supersedes: oldPath }));
        } catch (caught) {
          if (!(caught instanceof PuniSupersededRecordRefused)) throw caught;
        }
      };
      const rival = () => {
        isNested = true;
        attempt('Second');
      };
      attempt('First');
      expect(ended).toHaveLength(1);
      const filed = [...opened.host.nodes.keys()].filter((path) => path.includes('2031-04-05'));
      expect(filed).toEqual([`/r/${ended[0] ?? ''}`]);
      expect(opened.host.nodes.get(old)).toBe(backlinked(ended[0] ?? ''));
    },
  );

  test('[p30] a record changed since it was read is kept as it is, and nothing is filed', () => {
    const changed = oldText.replace('# Old plan', '# Changed');
    const { host, file } = open(
      { [old]: oldText },
      {
        atWrite(path, { nodes }, write) {
          if (path !== old) nodes.set(old, changed);
          write();
        },
      },
    );
    throws(() => file({ supersedes: oldPath }), refused('changed while it was being superseded'));
    expect(host.nodes.get(old)).toBe(changed);
    expect([...host.nodes.keys()].filter((path) => path.includes('2031-04-05'))).toEqual([]);
  });

  test.each([
    ['first', old],
    ['second', other],
  ] as const)(
    '[p20] a filing that stopped at its %s backlink is refused to others and finished by the same one',
    (_which, at) => {
      let isStopped = true;
      const { host, file } = open(
        { [old]: oldText, [other]: oldText },
        {
          atWrite(path, _host, write) {
            if (path === at && isStopped) throw new Error('stopped');
            write();
          },
        },
      );
      const whole = { supersedes: both, rules: 6 };
      throws(() => file(whole), /stopped/u);
      isStopped = false;
      const half = 'nav/plans/2031-04-05-run-k3s-first-steps.md';
      const left = new Map(host.nodes);
      throws(
        () => file({ title: 'Other', supersedes: both.split(',')[1] ?? '', rules: 6 }),
        refused(`is also superseded by ${half}`),
      );
      expect(host.nodes).toEqual(left);
      throws(() => file({ ...whole, summary: 'Another one.' }), PuniRecordExists);
      expect(file({ ...whole, commit: 'def5678' })).toBe(half);
      const links = [backlinked(half), backlinked(half)];
      expect([host.nodes.get(old), host.nodes.get(other)]).toEqual(links);
      expect(host.nodes.get(`/r/${half}`)).toContain('\ncommit: abc1234\n');
      throws(() => file(whole), PuniRecordExists);
    },
  );

  test('[p30] at rules version 5 a record supersedes one of another kind', () => {
    const { host, file } = open({ [notes]: oldText.replace('kind: plan', 'kind: research') });
    const path = file({ supersedes: 'nav/research/2031-04-02-notes.md' });
    expect(host.nodes.get(notes)).toContain(`\nsuperseded-by: ${path}\n---\n`);
  });
});

/** The text of the file at `path`. */
function textAt(host: ReturnType<typeof createMemoryHost>, path: string): string {
  const held = host.nodes.get(path);
  if (typeof held !== 'string') throw new Error(`${path} is no file`);
  return held;
}

describe('records from rules version 7', () => {
  const author = 'h_box/u_ann/w_none/h_claude-code/m_model-5/e_high';
  const other = 'h_lap/u_bob/w_plan/h_codex/m_model-6/e_low';
  const stamped = { rules: 7, author } as const;
  const name = 'nav/plans/2031-04-05-run-k3s-first-steps.md';
  const draftPath = name.replace('plans/', 'plans/010-draft/');
  const now = new Date('2031-04-05T10:11:12.345Z');

  test('[p10] [smoke] a plan is filed in the directory of its status, with who filed it and when in place of its date', () => {
    const { host, file } = open({}, { now });
    expect(file(stamped)).toBe(draftPath);
    const text = textAt(host, `/r/${draftPath}`);
    expect(text.split('---\n')[1]).toBe(
      [
        'puni-doc-type: record',
        'kind: plan',
        'title: "Run k3s: first steps!"',
        'status: 010-draft',
        'prev-status: none',
        'status-changed-at: 2031-04-05T10:11:12Z',
        `status-changed-by: ${author}`,
        'created-at: 2031-04-05T10:11:12Z',
        `created-by: ${author}`,
        'updated-at: 2031-04-05T10:11:12Z',
        `updated-by: ${author}`,
        'commit: abc1234',
        'topics: ops, k3s',
        'summary: How the first node gets its cluster.',
        '',
      ].join('\n'),
    );
    expect(file({ ...stamped, title: 'Other', status: '020-confirmed' })).toBe(
      'nav/plans/020-confirmed/2031-04-05-other.md',
    );
  });

  test.each(['plan', 'research', 'adr'] as const)(
    '[p20] a commit of digits alone and a title with a colon are quoted in a record of kind %s',
    (kind) => {
      const { host, file } = open({}, { now });
      const text = textAt(host, `/r/${file({ ...stamped, kind, commit: '2391908' })}`);
      expect(text).toContain('\ncommit: "2391908"\n');
      expect(text).toContain('\ntitle: "Run k3s: first steps!"\n');
    },
  );

  test.each(recordKinds.filter((kind) => !isReviewRecordKind(kind)))(
    '[p20] a record of kind %s is filed in its first status, and in another one its kind has',
    (kind) => {
      const { host, file } = open({}, { now });
      const at = {
        ...stamped,
        kind,
        rules: Math.max(stamped.rules, kindRulesVersion(kind)),
        ...(kind === 'idea'
          ? {
              body: '# First note\n\n## Idea\n\nOne.\n\n## Why not now\n\nTwo.\n\n## When it is a go\n\nThree.\n',
              appendix: formatIdeaData('Three, as asked.', '2031-07-01', ['Three.']),
            }
          : {}),
      };
      const first = file(at);
      expect(first).toBe(
        `${recordDirectories[kind]}/${firstStatuses[kind]}/2031-04-05-run-k3s-first-steps.md`,
      );
      expect(textAt(host, `/r/${first}`)).toContain(
        `\nstatus: ${firstStatuses[kind]}\nprev-status: none\n`,
      );
      const last = recordStatuses.find((status) => status !== firstStatuses[kind]) ?? '010-draft';
      expect(file({ ...at, title: 'Other', status: last })).toBe(
        `${recordDirectories[kind]}/${last}/2031-04-05-other.md`,
      );
    },
  );

  test('[p20] an idea is refused, naming the rules version it needs, where puni.json pins an earlier one', () => {
    const { host, file } = open({}, { now });
    throws(
      () => file({ ...stamped, kind: 'idea', rules: ideaRulesVersion - 1 }),
      (caught) =>
        caught instanceof PuniRecordKindUnpinned &&
        caught.message ===
          `idea records are filed from rules version ${String(ideaRulesVersion)}, and puni.json pins ${String(ideaRulesVersion - 1)}; fix: run puni burokrat repo upgrade, then rerun`,
    );
    expect([...host.nodes.keys()].some((path) => path.includes('nav/ideas'))).toBe(false);
  });

  test('[p20] a plan made earlier is named and stamped by that time', () => {
    const { host, file } = open({}, { now });
    const path = file({ ...stamped, createdAt: new Date('2031-04-03T23:59:59Z') });
    expect(path).toBe('nav/plans/010-draft/2031-04-03-run-k3s-first-steps.md');
    expect(host.nodes.get(`/r/${path}`)).toContain('\ncreated-at: 2031-04-03T23:59:59Z\n');
  });

  test('[p20] a plan without an author is refused, and so is the name of one with another status', () => {
    const { file } = open({}, { now });
    throws(
      () => file({ rules: 7 }),
      (caught) => caught instanceof PuniRecordValueRefused,
    );
    file(stamped);
    throws(
      () => file({ ...stamped, status: '040-completed' }),
      (caught) => caught instanceof PuniRecordExists,
    );
  });

  test('[p30] before rules version 7 a status and an author are left out', () => {
    const { host, file } = open({}, { now });
    expect(file({ rules: 6, author, status: '020-confirmed' })).toBe(name);
    expect(host.nodes.get(`/r/${name}`)).toContain(
      '\ntitle: Run k3s: first steps!\ndate: 2031-04-05\n',
    );
  });

  test('[p20] a superseded plan is stamped where it lies, and both name each other without a status', () => {
    const { host, file, changeStatus } = open({}, { now });
    file(stamped);
    const moved = changeStatus({ record: name, status: '020-confirmed', author: other });
    const newer = file({ ...stamped, title: 'New', author: other, supersedes: moved.path });
    expect(host.nodes.get(`/r/${newer}`)).toContain(`\nsupersedes: ${name}\n`);
    const older = textAt(host, `/r/${moved.path}`);
    expect(older).toContain('\nsuperseded-by: nav/plans/2031-04-05-new.md\n');
    expect(older).toContain(`\nupdated-by: ${other}\n`);
    expect(older).toContain(`\ncreated-by: ${author}\n`);
    throws(
      () => file({ ...stamped, title: 'Third', supersedes: name }),
      (caught) => caught instanceof PuniSupersededRecordRefused,
    );
  });

  test('[p20] a status moves the plan, keeps its body, and says the one before, when and by whom', () => {
    const { host, file, changeStatus, at } = open({}, { now });
    file(stamped);
    const before = textAt(host, `/r/${draftPath}`);
    at(new Date('2031-04-06T01:02:03Z'));
    expect(changeStatus({ record: draftPath, status: '020-confirmed', author: other })).toEqual({
      path: name.replace('plans/', 'plans/020-confirmed/'),
      from: draftPath,
      previous: '010-draft',
    });
    expect(host.nodes.get(`/r/${draftPath}`)).toBeUndefined();
    const after = textAt(host, `/r/${name.replace('plans/', 'plans/020-confirmed/')}`);
    expect(after).toBe(
      before
        .replace(
          'status: 010-draft\nprev-status: none',
          'status: 020-confirmed\nprev-status: 010-draft',
        )
        .replace(
          'status-changed-at: 2031-04-05T10:11:12Z',
          'status-changed-at: 2031-04-06T01:02:03Z',
        )
        .replace('updated-at: 2031-04-05T10:11:12Z', 'updated-at: 2031-04-06T01:02:03Z')
        .replace(`status-changed-by: ${author}`, `status-changed-by: ${other}`)
        .replace(`updated-by: ${author}`, `updated-by: ${other}`),
    );
  });

  test('[p20] a structured draft cannot be confirmed, and can be dropped', () => {
    const { host, file, changeStatus } = open({}, { now });
    const work = { ...endedPlan };
    Reflect.deleteProperty(work, 'run');
    Reflect.deleteProperty(work, 'acceptance');
    const held = { ...work, outcome: 'draft', points: [], rounds: [], reviews: [] };
    const body = ['```json puni-data', JSON.stringify(held), '```'].join('\n');
    const path = file({ ...stamped, body });
    const before = textAt(host, '/r/' + path);
    throws(
      () => changeStatus({ record: path, status: '020-confirmed', author: other }),
      (caught) =>
        caught instanceof PuniRecordStatusRefused &&
        caught.message.includes('needs an accepted plan before moving to 020-confirmed'),
    );
    expect(textAt(host, '/r/' + path)).toBe(before);
    expect(changeStatus({ record: path, status: '040-completed', author: other }).previous).toBe(
      '010-draft',
    );
  });

  test('[p10] [smoke] a move statusMoves does not allow is refused and leaves the record where it lies', () => {
    const { host, file, changeStatus } = open({}, { now });
    file(stamped);
    const before = textAt(host, `/r/${draftPath}`);
    throws(
      () => changeStatus({ record: draftPath, status: '030-in-progress', author: other }),
      (caught) =>
        caught instanceof PuniRecordStatusMoveRefused &&
        caught.message ===
          `${draftPath} cannot move from 010-draft to 030-in-progress; from 010-draft a record moves only to 020-confirmed or 040-completed`,
    );
    expect(textAt(host, `/r/${draftPath}`)).toBe(before);
    expect(
      host.nodes.get(`/r/${name.replace('plans/', 'plans/030-in-progress/')}`),
    ).toBeUndefined();
  });

  test('[p20] a completed record is reopened, and goes on to completed again', () => {
    const { file, changeStatus } = open({}, { now });
    file(stamped);
    for (const status of [
      '020-confirmed',
      '040-completed',
      '030-in-progress',
      '040-completed',
    ] as const) {
      expect(changeStatus({ record: name, status, author: other }).path).toBe(
        name.replace('plans/', `plans/${status}/`),
      );
    }
  });

  test('[p30] a move that stopped after its new copy is finished by the same move', () => {
    const { host, file, changeStatus } = open({}, { now });
    file(stamped);
    const before = textAt(host, `/r/${draftPath}`);
    const confirmed = name.replace('plans/', 'plans/020-confirmed/');
    changeStatus({ record: draftPath, status: '020-confirmed', author: other });
    host.nodes.set(`/r/${draftPath}`, before);
    expect(changeStatus({ record: draftPath, status: '020-confirmed', author: other })).toEqual({
      path: confirmed,
      from: draftPath,
      previous: '010-draft',
    });
    expect(host.nodes.get(`/r/${draftPath}`)).toBeUndefined();
  });

  test('[p30] a record that lies in two places is not moved', () => {
    const { host, file, changeStatus } = open({}, { now });
    file(stamped);
    const elsewhere = name.replace('plans/', 'plans/030-in-progress/');
    host.nodes.set(`/r/${elsewhere}`, textAt(host, `/r/${draftPath}`));
    throws(
      () => changeStatus({ record: draftPath, status: '020-confirmed', author: other }),
      (caught) =>
        caught instanceof PuniRecordStatusRefused &&
        caught.message.includes(`lies in more than one place: ${draftPath}, ${elsewhere}`),
    );
  });

  test('[p30] of two moves at once to other statuses, one that sees the other undoes its own', () => {
    const confirmed = name.replace('plans/', 'plans/020-confirmed/');
    const elsewhere = name.replace('plans/', 'plans/030-in-progress/');
    let isRacing = false;
    const { host, file, changeStatus } = open(
      {},
      {
        now,
        atWrite: (path, at, write) => {
          write();
          if (isRacing && path === `/r/${confirmed}`) {
            at.nodes.set(`/r/${elsewhere}`, textAt(at, `/r/${draftPath}`));
          }
        },
      },
    );
    file(stamped);
    isRacing = true;
    throws(
      () => changeStatus({ record: draftPath, status: '020-confirmed', author: other }),
      (caught) =>
        caught instanceof PuniRecordStatusRefused && caught.message.includes('another move'),
    );
    expect(host.nodes.get(`/r/${confirmed}`)).toBeUndefined();
    expect(host.nodes.get(`/r/${draftPath}`)).toBeString();
  });

  test.each([
    ['one it has', draftPath, '010-draft', 'is 010-draft already'],
    ['one of no record', 'nav/plans/2031-04-05-gone.md', '010-draft', 'is no record'],
    [
      'one of a path outside',
      '../nav/plans/010-draft/2031-04-05-a.md',
      '010-draft',
      'is no record',
    ],
    [
      'one of a plan without a status',
      'nav/plans/2031-04-01-old.md',
      '010-draft',
      'holds no status',
    ],
  ] as const)('[p30] a status is refused: %s', (_name, plan, status, problem) => {
    const { file, changeStatus } = open(
      {
        '/r/nav/plans/2031-04-01-old.md': '---\nkind: plan\n---\n',
        '/r/bur/adr/2031-04-05-a.md': 'a',
      },
      { now },
    );
    file(stamped);
    throws(
      () => changeStatus({ record: plan, status, author }),
      (caught) => caught instanceof PuniRecordStatusRefused && caught.message.includes(problem),
    );
  });
});

describe('[p20] authorOf', () => {
  const labels = {
    machine: 'box',
    user: 'ann',
    harness: 'codex',
    model: 'type/safe 5',
    effort: 'high',
  };
  test.each([
    ['all its labels', labels, 'h_box/u_ann/w_plan/h_codex/m_type-safe-5/e_high'],
    ['no labels', {}, 'h_test/u_test/w_plan/h_none/m_none/e_none'],
    ['an empty one', { ...labels, effort: '' }, 'h_box/u_ann/w_plan/h_codex/m_type-safe-5/e_none'],
  ])('names an env with %s', (_name, given, author) => {
    const env = testEnv('/r', {
      host: { id: 'test', platform: 'linux', labels: given },
      run: { runId: 'r', workflow: 'plan', startedAt: '2031-04-05T00:00:00Z' },
    });
    expect(authorOf(env)).toBe(author);
    expect(isAuthor(author)).toBe(true);
  });
});
