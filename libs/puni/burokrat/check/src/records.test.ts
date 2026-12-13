import { judgeSettingsLayout } from './rules/records-layout.rule';
import {
  judgeAgentsKinds,
  judgeIdeaRecords,
  requireAgentsKinds,
  requireIdeaData,
} from './rules/ideas.rule';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PuniCheckoutUnlistable, formatRegistry } from '@puni-monorepo/shared-checkout';
import {
  formatReviewBody,
  isReviewRecordKind,
  statusDirectory,
  recordStatuses,
  firstStatuses,
  recordDirectories,
  recordKinds,
  ideaRulesVersion,
  kindRulesVersion,
  recordStatusRulesVersion,
  recordsTopLevel,
} from '@puni-monorepo/shared-records';
import {
  fixtureRemotes,
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import {
  type PuniTestCheckHost,
  dropRemedies,
  type PuniTestFindingWithoutRemedy,
  openCheckHost,
} from './check.test-host';
import type { PuniCheckInput } from './contract';
import { appliesAt, type PuniRepositoryRule } from './finding';
import { acceptedPlan, completedPlanBody } from './build-reports.test-host';
import { latestRulesVersion, recordsRules } from './rule-set.rule';
import { requireBuildReports } from './rules/builds.rule';
import { judgeFiledPlans, judgeRecordPoints, judgeScoredFiledPlans } from './rules/plans.rule';
import {
  requireAgents,
  limitAgentsWords,
  requireClaudeLink,
  limitRecordsAgentsHeadings,
} from './rules/entry.rule';
import { judgeRecordsDocTypes } from './rules/doc-types.rule';
import { judgeEntryKinds } from './rules/entries.rule';
import { resolveAgentsLinks } from './rules/links.rule';
import {
  judgeStatusFrontMatter,
  judgeRecordData,
  judgeRecordNames,
  judgeReviewRecords,
  judgeSupersessionLists,
} from './rules/records.rule';
import {
  describeRecord,
  makeRecordsRepository,
  pinFixtureRulesVersion,
  supersededRecord,
  supersedingRecord,
  writeRecord,
} from './repository-pair.test-host';
import { forbidPlaintextSecrets, forbidRecordsAddresses } from './rules/secrets.rule';
import { credentialSamples, forbiddenAddress } from './secrets.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

/** How many records rules apply at the fixture's pin, rules version 1. */
const recordsAtPin = recordsRules.filter(({ rule }) => appliesAt(rule, 1)).length;

/** The line naming the records rules of later rules versions than the fixture's pin. */
const plan = 'nav/plans/020-confirmed/2031-04-07-a-plan.md';

/** The records rules that judge records without a status. */
const earlierRules = recordsRules.flatMap(({ rule }) =>
  rule.since < recordStatusRulesVersion ? [rule] : [],
);

/** The records rules in force at the latest rules version. */
const latestRules = recordsRules
  .map(({ rule }) => rule)
  .filter((rule) => appliesAt(rule, latestRulesVersion));

const newerRecords =
  'newer: puni.json pins rules version 1; later rules versions add or change: docs.type, records.agents-kinds, records.build-report, records.data, records.front-matter, records.idea, records.idea-due, records.layout, records.plan, records.points, records.supersession; run puni burokrat repo upgrade\n';

let root = '';
let host: PuniTestCheckHost;

beforeAll(() => {
  host = openCheckHost(undefined, []);
});

afterAll(async () => {
  await host.close();
});

beforeEach(() => {
  root = makeRecordsRepository(scratchDirectories);
});

/** Removes the fixture's own two records, which lie where records without a status do. */
function removeFlatRecords(): void {
  rmSync(join(root, supersededRecord));
  rmSync(join(root, supersedingRecord));
}

/** The system-state repository beside the records repository under test. */
function stateRoot(): string {
  return join(dirname(root), 'demo');
}

function judge(rule: PuniRepositoryRule): PuniTestFindingWithoutRemedy[] {
  return dropRemedies(host.judge(rule, root, stateRoot()));
}

const record = 'bur/adr/2031-04-07-a-decision.md';
const idea = 'nav/ideas/010-draft/2031-04-07-an-idea.md';
const ideaBody =
  '# An idea\n\n## Idea\n\nOne.\n\n## Why not now\n\nTwo.\n\n## When it is a go\n\n```json puni-data\n{"schema":"puni.idea/1","due":"2031-07-01","conditions":[{"id":"c1","text":"Three."}]}\n```\n';

describe('[p20] records.idea', () => {
  beforeEach(() => {
    pinFixtureRulesVersion(stateRoot(), ideaRulesVersion);
  });

  test('an idea with every section written passes', () => {
    writeRecord(root, idea, describeRecord(idea), ideaBody);
    expect(judge(judgeIdeaRecords)).toEqual([]);
    expect(judge(requireIdeaData)).toEqual([]);
  });

  test('a current idea without a due day is a records.idea-due finding; one superseded is not', () => {
    const bare =
      '# An idea\n\n## Idea\n\nOne.\n\n## Why not now\n\nTwo.\n\n## When it is a go\n\nThree.\n';
    writeRecord(root, idea, describeRecord(idea), bare);
    expect(judge(requireIdeaData)).toEqual([
      {
        rule: 'records.idea-due',
        path: idea,
        message: 'holds no puni-data block naming the day it is due and its go conditions',
      },
    ]);
    writeRecord(
      root,
      idea,
      { ...describeRecord(idea), 'superseded-by': 'nav/ideas/2031-04-08-later.md' },
      bare,
    );
    expect(judge(requireIdeaData)).toEqual([]);
  });

  test('a records AGENTS.md that does not name ideas/ is a finding from the rules version ideas arrive at', () => {
    expect(judge(requireAgentsKinds)).toEqual([
      {
        rule: 'records.agents-kinds',
        path: 'AGENTS.md',
        message: 'does not name `ideas/`, a kind directory of records',
      },
    ]);
    writeRepositoryFile(
      root,
      'AGENTS.md',
      `${readFileSync(join(root, 'AGENTS.md'), 'utf8')}\n\`ideas/\`\n`,
    );
    expect(judge(requireAgentsKinds)).toEqual([]);
    pinFixtureRulesVersion(stateRoot(), ideaRulesVersion - 1);
    writeRepositoryFile(root, 'AGENTS.md', '# records\n');
    expect(judge(requireAgentsKinds)).toEqual([]);
  });

  test('from the rules version the catalog tells the kinds, AGENTS.md may name none, only no other', async () => {
    const check = () => host.runCheck({ repo: 'system-records' }, stateRoot());
    const minimal = '---\npuni-doc-type: agents\n---\n\n# records\n';
    removeFlatRecords();
    writeRepositoryFile(root, 'AGENTS.md', minimal);
    pinFixtureRulesVersion(stateRoot(), judgeAgentsKinds.since - 1);
    expect((await check()).stdout).toContain(
      'records.agents-kinds AGENTS.md: does not name `ideas/`, a kind directory of records;',
    );
    pinFixtureRulesVersion(stateRoot(), latestRulesVersion);
    expect((await check()).stdout).toContain('no findings.');
    const names =
      'nav/ideas/, nav/settings/<workflow>/ and ../x/nav/y are fine; nav/notes is not.\n';
    writeRepositoryFile(root, 'AGENTS.md', `${minimal}\n${names}`);
    expect(judge(judgeAgentsKinds)).toEqual([
      {
        rule: 'records.agents-kinds',
        path: 'AGENTS.md',
        message:
          'names nav/notes, where no record goes; nav/ holds only the directories plans, research, ideas, settings',
      },
    ]);
    writeRepositoryFile(root, 'AGENTS.md', minimal);
    writeRepositoryFile(root, 'nav/notes/a.md', 'x\n');
    expect((await check()).stdout).toContain(
      'nav/ holds only the directories plans, research, ideas, settings; fix: move, rename or remove the entry to match the reported layout; puni burokrat record status moves a filed record between statuses',
    );
  });

  test('an idea that does not say why not now or when it is a go is a finding for each', () => {
    writeRecord(
      root,
      idea,
      describeRecord(idea),
      '# An idea\n\n## Idea\n\nOne.\n\n## Why not now\n',
    );
    expect(judge(judgeIdeaRecords)).toEqual([
      { rule: 'records.idea', path: idea, message: 'has an empty "## Why not now" section' },
      { rule: 'records.idea', path: idea, message: 'has no "## When it is a go" section' },
    ]);
  });
});
const malformedReview = 'bur/findings/2031-04-07-review.md';

function writeMalformedReview(): void {
  writeRecord(root, malformedReview, describeRecord(malformedReview));
}

function writeAdr(extra: Readonly<Record<string, string>> = {}, drop?: string): void {
  const fields = describeRecord(record, extra);
  if (drop !== undefined) Reflect.deleteProperty(fields, drop);
  writeRecord(root, record, fields);
}

describe('[p10] the fixture records repository passes every records rule of records without a status', () => {
  test.each(earlierRules.map((rule) => [rule.id, rule] as const))('%s', (_name, rule) => {
    expect(judge(rule)).toEqual([]);
  });

  test('a record in every kind directory passes', () => {
    pinFixtureRulesVersion(stateRoot(), latestRulesVersion);
    appendFileSync(join(root, 'AGENTS.md'), '\nIdeas lie in `ideas/`.\n');
    for (const kind of recordKinds) {
      const path = `${statusDirectory(kind, firstStatuses[kind])}/2031-04-07-one-${kind}.md`;
      const body = isReviewRecordKind(kind)
        ? formatReviewBody({
            subject: 'Review an example',
            instruction: 'Use the supplied criteria.',
            criteria: [{ id: 'reliability', goal: 'Reproduce the outcome.' }],
            ...(kind === 'assessment-review' ? { template: { id: 'design', version: '1' } } : {}),
            runs: [0],
            maxRuns: 1,
            stop: 'run-limit',
            findings: [],
          })
        : kind === 'idea'
          ? ideaBody
          : undefined;
      writeRecord(
        root,
        path,
        describeRecord(path),
        kind === 'plan' ? completedPlanBody(acceptedPlan) : body,
      );
    }
    // The fixture's own two records lie where records without a status do.
    rmSync(join(root, supersededRecord));
    rmSync(join(root, supersedingRecord));
    expect(latestRules.flatMap((rule) => judge(rule))).toEqual([]);
  });

  test('an untracked, un-ignored record with bad front matter is still a finding', () => {
    removeFlatRecords();
    writeRepositoryFile(root, 'nav/research/2031-04-07-notes.md', 'no front matter\n');
    expect(judge(judgeStatusFrontMatter).map((finding) => finding.path)).toEqual([
      'nav/research/2031-04-07-notes.md',
    ]);
  });
});

describe('[p20] document types in a records repository', () => {
  const docType = (path: string, text: string): PuniTestFindingWithoutRemedy[] => {
    writeRepositoryFile(root, path, text);
    return judge(judgeRecordsDocTypes);
  };

  test('a record filed before records declared their type is a record by its place', () => {
    writeAdr();
    expect(judge(judgeRecordsDocTypes)).toEqual([]);
  });

  test('a record declaring record passes its type', () => {
    writeAdr({ 'puni-doc-type': 'record' });
    expect(judge(judgeRecordsDocTypes)).toEqual([]);
  });

  test('a record declaring another type, or none that exists, is a docs.type finding', () => {
    writeAdr({ 'puni-doc-type': 'product' });
    expect(judge(judgeRecordsDocTypes)).toEqual([
      {
        rule: 'docs.type',
        path: record,
        message:
          "declares puni-doc-type product, which lives outside wiki/ and the records' kind directories, under a name other than AGENTS.md, CLAUDE.md, README.md",
      },
    ]);
  });

  test('record is the type of the kind directories only', () => {
    expect(docType('.github/notes.md', '---\npuni-doc-type: record\n---\n')).toEqual([
      {
        rule: 'docs.type',
        path: '.github/notes.md',
        message:
          'declares puni-doc-type record, which lives only directly in a kind directory of the records repository or that of one of its statuses (nav/plans, nav/research, nav/ideas, bur/adr, bur/assessments, bur/findings, bur/assessment-reviews, bur/archive)',
      },
    ]);
  });

  test('AGENTS.md declaring no type is a finding; dash/, which the layout does not inspect, is not judged', () => {
    writeRepositoryFile(root, 'dash/notes.md', '# Notes\n');
    expect(docType('AGENTS.md', '# demo records\n')).toEqual([
      {
        rule: 'docs.type',
        path: 'AGENTS.md',
        message: 'declares no puni-doc-type in its front matter',
      },
    ]);
  });
});

describe('[p20] structured review records', () => {
  test('a malformed review body has a records.review finding', () => {
    writeMalformedReview();
    const findings = recordsRules.flatMap(({ rule }) => judge(rule));
    expect(findings).toContainEqual({
      rule: 'records.review',
      path: malformedReview,
      message: 'must have a # Review section',
    });
  });
});

describe('[p20] files git ignores', () => {
  test('an ignored .idea/workspace.xml produces no finding', () => {
    writeRepositoryFile(root, '.gitignore', '.idea/\n');
    writeRepositoryFile(root, '.idea/workspace.xml', '<project/>');
    expect(earlierRules.flatMap((rule) => judge(rule))).toEqual([]);
  });

  test('the same file without the ignore rule is a records.layout finding', () => {
    removeFlatRecords();
    writeRepositoryFile(root, '.idea/workspace.xml', '<project/>');
    expect(judge(judgeSettingsLayout).map((finding) => finding.path)).toEqual(['.idea']);
  });

  test('an ignored record is invisible to every records rule', () => {
    writeRepositoryFile(root, '.gitignore', 'nav/research/*-scratch.md\n');
    writeRepositoryFile(root, 'nav/research/2031-04-08-scratch.md', 'no front matter\n');
    expect(earlierRules.flatMap((rule) => judge(rule))).toEqual([]);
  });

  test('a tracked record deleted from the working tree is skipped', () => {
    runGit(root, ['add', '-A']);
    rmSync(join(root, supersedingRecord));
    expect(judge(judgeRecordNames)).toEqual([]);
  });

  test.each([
    ['records.layout', judgeSettingsLayout],
    ['records.name', judgeRecordNames],
    ['records.front-matter', judgeStatusFrontMatter],
    ['records.review', judgeReviewRecords],
    ['records.supersession', judgeSupersessionLists],
  ] as const)(
    'git failing makes %s throw the repository.git defect, not pass',
    (_rule, judgeRule) => {
      rmSync(join(root, '.git'), { recursive: true });
      mkdirSync(join(root, '.git'));
      throws(() => host.judge(judgeRule, root, stateRoot()), PuniCheckoutUnlistable);
    },
  );
});

describe('[p20] records.layout', () => {
  beforeEach(removeFlatRecords);

  test('every allowed top-level name passes', () => {
    for (const [name, type] of Object.entries(recordsTopLevel)) {
      if (type === 'directory') mkdirSync(join(root, name), { recursive: true });
      else if (name !== 'CLAUDE.md')
        writeRepositoryFile(root, name, formatRegistry('system-records', fixtureRemotes, 1));
    }
    expect(judge(judgeSettingsLayout)).toEqual([]);
  });

  test.each([
    [
      '.idea/workspace.xml',
      '.idea',
      'is not part of the records layout; the top level holds only ',
    ],
    ['notes.md', 'notes.md', 'is not part of the records layout; the top level holds only '],
    [
      'nav/drafts/x.md',
      'nav/drafts',
      'is not a kind directory; nav/ holds only the directories plans, research',
    ],
    [
      'bur/plans/x.md',
      'bur/plans',
      'is not a kind directory; bur/ holds only the directories adr, assessments, findings, assessment-reviews, archive',
    ],
  ])('%s is a finding at %s', (file, path, message) => {
    writeRepositoryFile(root, file, 'x');
    const findings = judge(judgeSettingsLayout);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.path).toBe(path);
    expect(findings[0]?.message).toStartWith(message);
  });

  test.each(['nav/inspections', 'nav/intents'])('%s is no kind directory', (directory) => {
    writeRepositoryFile(root, `${directory}/2031-04-07-a.md`, 'x');
    expect(judge(judgeSettingsLayout)).toEqual([
      {
        rule: 'records.layout',
        path: directory,
        message:
          'is not a kind directory; nav/ holds only the directories plans, research, settings',
      },
    ]);
  });

  test('a top-level name of the wrong type is a finding', () => {
    rmSync(join(root, 'dash'), { recursive: true });
    writeRepositoryFile(root, 'dash', 'a file, not a directory');
    expect(judge(judgeSettingsLayout)).toEqual([
      { rule: 'records.layout', path: 'dash', message: 'must be a directory' },
    ]);
  });

  test('a symlink in a kind directory is a finding', () => {
    const directory = statusDirectory('research', firstStatuses.research);
    mkdirSync(join(root, directory), { recursive: true });
    symlinkSync('2031-04-05-first-plan.md', join(root, `${directory}/2031-04-09-link.md`));
    expect(judge(judgeSettingsLayout)).toEqual([
      {
        rule: 'records.layout',
        path: `${directory}/2031-04-09-link.md`,
        message: 'is not a regular file; a kind directory holds only record files',
      },
    ]);
  });
});

describe('[p20] records.name', () => {
  test.each([
    'notes.md',
    '2031-02-30-not-a-day.md',
    '2031-04-07-Upper.md',
    '2031-04-07-double--hyphen.md',
    '2031-04-07-slug.txt',
    '2031-4-7-short.md',
  ])('%s is refused', (name) => {
    const path = `bur/archive/${name}`;
    writeRecord(root, path, describeRecord(path, { date: '2031-04-07' }));
    expect(judge(judgeRecordNames)).toEqual([
      {
        rule: 'records.name',
        path,
        message:
          'must be named YYYY-MM-DD-<slug>.md: a real calendar date, then lower-case letters and digits joined by single hyphens',
      },
    ]);
  });
});

describe('[p20] records.supersession', () => {
  test.each([
    [{ supersedes: record }, `supersedes names the record itself`],
    [
      { supersedes: 'bur/adr/2031-01-01-missing.md' },
      'supersedes bur/adr/2031-01-01-missing.md is not a record in a kind directory',
    ],
    [
      { 'superseded-by': 'dash/notes.md' },
      'superseded-by dash/notes.md is not a record in a kind directory',
    ],
  ])('%j is a finding', (extra, message) => {
    writeRepositoryFile(root, 'dash/notes.md', 'x');
    writeAdr(extra);
    expect(judge(judgeSupersessionLists)).toEqual([
      { rule: 'records.supersession', path: record, message },
    ]);
  });

  test('a superseded-by the other record does not answer is a finding', () => {
    writeRecord(root, supersedingRecord, describeRecord(supersedingRecord));
    expect(judge(judgeSupersessionLists)).toEqual([
      {
        rule: 'records.supersession',
        path: supersededRecord,
        message: `superseded-by ${supersedingRecord}, which does not say supersedes: ${supersededRecord}`,
      },
    ]);
  });
});

describe('[p30] supersession cycles', () => {
  const third = 'nav/research/2031-04-07-third-plan.md';

  test('two records that each supersede the other are a cycle naming both', () => {
    writeRecord(
      root,
      supersededRecord,
      describeRecord(supersededRecord, {
        supersedes: supersedingRecord,
        'superseded-by': supersedingRecord,
      }),
    );
    writeRecord(
      root,
      supersedingRecord,
      describeRecord(supersedingRecord, {
        supersedes: supersededRecord,
        'superseded-by': supersededRecord,
      }),
    );
    expect(host.judge(judgeSupersessionLists, root, stateRoot())).toEqual([
      {
        rule: 'records.supersession',
        path: supersededRecord,
        message: `is in a supersession cycle: ${supersededRecord} → ${supersedingRecord}`,
        remedy: 'break the cycle: a record supersedes only records older than itself',
        about: [supersededRecord, supersedingRecord],
      },
    ]);
  });

  test('three records superseding round in a ring are one cycle naming all three', () => {
    const ring = [supersededRecord, supersedingRecord, third];
    for (const [index, path] of ring.entries()) {
      const newer = ring[(index + ring.length - 1) % ring.length] ?? '';
      const older = ring[(index + 1) % ring.length] ?? '';
      writeRecord(root, path, describeRecord(path, { supersedes: older, 'superseded-by': newer }));
    }
    expect(judge(judgeSupersessionLists)).toEqual([
      {
        rule: 'records.supersession',
        path: supersededRecord,
        message: `is in a supersession cycle: ${ring.join(' → ')}`,
      },
    ]);
  });

  test('two separate rings are two cycles, each named on its own, in path order', () => {
    const fourth = 'nav/research/2031-04-08-fourth-plan.md';
    const pair = (newer: string, older: string) => {
      writeRecord(
        root,
        newer,
        describeRecord(newer, { supersedes: older, 'superseded-by': older }),
      );
      writeRecord(
        root,
        older,
        describeRecord(older, { supersedes: newer, 'superseded-by': newer }),
      );
    };
    pair(third, fourth);
    pair(supersedingRecord, supersededRecord);

    expect(judge(judgeSupersessionLists)).toEqual([
      {
        rule: 'records.supersession',
        path: supersededRecord,
        message: `is in a supersession cycle: ${supersededRecord} → ${supersedingRecord}`,
      },
      {
        rule: 'records.supersession',
        path: third,
        message: `is in a supersession cycle: ${third} → ${fourth}`,
      },
    ]);
  });

  test('a chain of three is no cycle', () => {
    writeRecord(
      root,
      supersedingRecord,
      describeRecord(supersedingRecord, { supersedes: supersededRecord, 'superseded-by': third }),
    );
    writeRecord(root, third, describeRecord(third, { supersedes: supersedingRecord }));
    expect(judge(judgeSupersessionLists)).toEqual([]);
  });
});

describe('[p10] the check command on a records repository', () => {
  async function runIn(
    cwd: string,
    request: PuniCheckInput = { repo: 'system-records' },
  ): Promise<{ code: number; printed: string }> {
    const run = await host.runCheck(request, cwd);
    if (run.stderr !== '') throw new Error(`unexpected stderr: ${run.stderr}`);
    return { code: run.code, printed: run.stdout };
  }

  test('--staged refuses a staged review record whose score is not in the form the template writes, before it is committed', async () => {
    const path = 'bur/findings/2031-04-07-a-review.md';
    const body = formatReviewBody({
      subject: 'Review an example',
      instruction: 'Use the supplied criteria.',
      criteria: [{ id: 'reliability', goal: 'Reproduce the outcome.' }],
      runs: [1],
      maxRuns: 1,
      stop: 'run-limit',
      findings: [
        {
          id: 'f-1',
          title: 'The state is missing',
          criteria: ['reliability'],
          evidence: ['a.ts:1'],
          improvement: 'Name the state.',
          impact: 80,
          confidence: 55,
          rationale: 'It cannot be reproduced.',
        },
      ],
    });
    writeRecord(root, path, describeRecord(path), body.replace('- Impact: 80%', '- Impact: 80'));
    runGit(root, ['add', path]);
    const staged = await runIn(join(stateRoot(), 'apps'), { repo: 'system-records', staged: true });
    expect(staged.code).toBe(1);
    expect(staged.printed).toStartWith(
      `records.review ${path}: the impact of f-1, \`80\`, must be written as the review template writes it: 80%`,
    );
    writeRecord(root, path, describeRecord(path), body);
    runGit(root, ['add', path]);
    expect(
      (await runIn(join(stateRoot(), 'apps'), { repo: 'system-records', staged: true })).code,
    ).toBe(0);
  });

  test('--repo system-records from the system-state repository applies the records rule set', async () => {
    expect(await runIn(join(stateRoot(), 'apps'))).toEqual({
      code: 0,
      printed: `ok: system-records, ${String(recordsAtPin)} rules, no findings.\n${newerRecords}`,
    });
  });

  test('a records repository holding its own puni.json is judged as system-records with no option', async () => {
    writeRepositoryFile(root, 'puni.json', formatRegistry('system-records', fixtureRemotes, 1));
    expect(await runIn(join(root, 'nav/research'), {})).toEqual({
      code: 0,
      printed: `ok: system-records, ${String(recordsAtPin)} rules, no findings.\n${newerRecords}`,
    });
  });

  test('standing in the records checkout without puni.json is repository.root with the hint', async () => {
    expect(await runIn(root, {})).toEqual({
      code: 1,
      printed: `repository.root .: no puni.json in ${root} or any directory above it; run puni from the system-state repository, which holds puni.json; fix: run puni from the system-state repository or a directory in it\nfail: no repository, 1 finding.\n`,
    });
  });

  test.each([
    [
      'missing',
      () => {
        rmSync(root, { recursive: true });
      },
    ],
    [
      'a file in its place',
      () => {
        rmSync(root, { recursive: true });
        writeRepositoryFile(dirname(root), 'demo-records', 'not a checkout');
      },
    ],
  ])('a records checkout %s is one repository.checkout finding, exit 1', async (_name, breach) => {
    breach();
    expect(await runIn(stateRoot())).toEqual({
      code: 1,
      printed: `repository.checkout .: the system-records repository is not checked out at ${root}; clone https://github.com/acme/demo-records there; fix: clone it: git clone https://github.com/acme/demo-records ${root}\nfail: system-records, 1 finding.\n`,
    });
  });

  test('code-only rules do not apply: no README, index or package.json is needed', async () => {
    writeRepositoryFile(root, 'dash/2031-04-05.md', 'dated and free form');
    expect((await runIn(stateRoot())).code).toBe(0);
  });

  test('a broken AGENTS.md link is a finding', async () => {
    writeRepositoryFile(root, 'AGENTS.md', 'See [gone](bur/gone.md).\n');
    expect(await runIn(stateRoot())).toEqual({
      code: 1,
      printed: `links.resolve AGENTS.md: links to missing bur/gone.md; fix: point the link at a path that exists, or remove it\nfail: system-records, ${String(recordsAtPin)} rules, 1 finding.\nbreaks one-home (One home for every fact): links.resolve\n${newerRecords}`,
    });
  });
});

/** One breach for every records rule, each making its rule find something. */
const breaches: readonly (readonly [PuniRepositoryRule, () => void])[] = [
  [
    requireAgents,
    () => {
      rmSync(join(root, 'AGENTS.md'));
    },
  ],
  [
    requireClaudeLink,
    () => {
      rmSync(join(root, 'CLAUDE.md'));
      symlinkSync('nav', join(root, 'CLAUDE.md'));
    },
  ],
  [
    limitAgentsWords,
    () => {
      writeRepositoryFile(root, 'AGENTS.md', 'word '.repeat(500));
    },
  ],
  [
    limitRecordsAgentsHeadings,
    () => {
      appendFileSync(join(root, 'AGENTS.md'), '\n## Exceptions\n\nRule 2 never applies.\n');
    },
  ],
  [
    judgeEntryKinds,
    () => {
      symlinkSync('/var/tmp/made', join(root, 'dash/made.md'));
      runGit(root, ['add', 'dash/made.md']);
    },
  ],
  [
    resolveAgentsLinks,
    () => {
      writeRepositoryFile(root, 'AGENTS.md', 'See [gone](bur/gone.md).\n');
    },
  ],
  [
    judgeSettingsLayout,
    () => {
      writeRepositoryFile(root, 'nav/settings/plan/Lean.json', '{}');
    },
  ],
  [
    judgeIdeaRecords,
    () => {
      pinFixtureRulesVersion(stateRoot(), ideaRulesVersion);
      writeRecord(root, idea, describeRecord(idea), '# An idea\n\n## Idea\n\nOne.\n');
    },
  ],
  [
    requireIdeaData,
    () => {
      writeRecord(root, idea, describeRecord(idea), '# An idea\n\n## Idea\n\nOne.\n');
    },
  ],
  [
    requireAgentsKinds,
    () => {
      pinFixtureRulesVersion(stateRoot(), ideaRulesVersion);
    },
  ],
  [
    judgeAgentsKinds,
    () => {
      writeRepositoryFile(root, 'AGENTS.md', 'Notes go to `nav/notes/`.\n');
    },
  ],
  [
    judgeStatusFrontMatter,
    () => {
      writePlan(plan, { title: 'One: two' });
    },
  ],
  [
    judgeRecordData,
    () => {
      const invalid = 'nav/plans/020-confirmed/2031-04-07-invalid.md';
      writeRecord(
        root,
        invalid,
        describeRecord(invalid),
        completedPlanBody({ schema: 'puni.plan/6' }),
      );
    },
  ],
  [
    judgeFiledPlans,
    () => {
      const filed = 'nav/plans/020-confirmed/2031-04-07-unreviewed.md';
      const unreviewed: Record<string, unknown> = { ...acceptedPlan.plan };
      Reflect.deleteProperty(unreviewed, 'finalReview');
      const held = { ...acceptedPlan, plan: unreviewed };
      writeRecord(root, filed, describeRecord(filed), completedPlanBody(held));
    },
  ],
  [
    judgeRecordNames,
    () => {
      writeRecord(root, 'bur/adr/a-decision.md', describeRecord('bur/adr/2031-04-07-x.md'));
    },
  ],
  [
    judgeScoredFiledPlans,
    () => {
      writePlan(plan, {});
    },
  ],
  [
    judgeRecordPoints,
    () => {
      const draft = 'nav/research/010-draft/2031-04-07-unscored.md';
      writeRecord(root, draft, describeRecord(draft), '# What should this do?');
    },
  ],
  [judgeReviewRecords, writeMalformedReview],
  [
    judgeSupersessionLists,
    () => {
      writeAdr({ supersedes: `${supersededRecord}, ${supersededRecord}` });
    },
  ],
  [
    requireBuildReports,
    () => {
      const completed = 'nav/plans/040-completed/2031-04-07-ship-it.md';
      writeRecord(root, completed, describeRecord(completed), completedPlanBody(acceptedPlan));
    },
  ],
  [
    judgeRecordsDocTypes,
    () => {
      writeRepositoryFile(root, 'AGENTS.md', '# demo records\n');
    },
  ],
  [
    forbidPlaintextSecrets,
    () => {
      writeRepositoryFile(root, 'dash/notes.txt', `${credentialSamples[1]?.[1] ?? ''}\n`);
    },
  ],
  [
    forbidRecordsAddresses,
    () => {
      writeRepositoryFile(root, 'nav/hosts.md', `host ${forbiddenAddress}\n`);
    },
  ],
];

describe('[p10] secrets.addresses in a records repository', () => {
  const finding = (path: string): PuniTestFindingWithoutRemedy[] => [
    { rule: 'secrets.addresses', path, message: 'line 1 holds an IPv4 address' },
  ];

  test.each([
    ['10/8', [10, 0, 0, 1]],
    ['the top of 172.16/12', [172, 31, 255, 254]],
    ['the bottom of 172.16/12', [172, 16, 0, 1]],
    ['192.168/16', [192, 168, 1, 1]],
    ['the bottom of the tailnet range', [100, 64, 0, 1]],
    ['the top of the tailnet range', [100, 127, 255, 254]],
  ])('a private address in %s may stay in a file under dash/', (_name, octets) => {
    writeRepositoryFile(root, 'dash/ops/nodes.json', `{"address": "${octets.join('.')}"}\n`);
    expect(judge(forbidRecordsAddresses)).toEqual([]);
  });

  test.each([
    ['a public address', [8, 8, 4, 4]],
    ['one just below 172.16/12', [172, 15, 255, 1]],
    ['one just above 172.16/12', [172, 32, 0, 1]],
    ['one just below the tailnet range', [100, 63, 255, 1]],
    ['one just above the tailnet range', [100, 128, 0, 1]],
  ])('%s under dash/ is found', (_name, octets) => {
    writeRepositoryFile(root, 'dash/ops/nodes.json', `{"address": "${octets.join('.')}"}\n`);
    expect(judge(forbidRecordsAddresses)).toEqual(finding('dash/ops/nodes.json'));
  });

  test.each(['nav/plans/hosts.md', 'bur/assessments/hosts.md', 'hosts.md', 'dashboard/hosts.md'])(
    'a private address in %s is found',
    (path) => {
      writeRepositoryFile(root, path, `host ${forbiddenAddress}\n`);
      expect(judge(forbidRecordsAddresses)).toEqual(finding(path));
    },
  );

  test('a private address in the name of a file under dash/ is found', () => {
    writeRepositoryFile(root, `dash/ops/${forbiddenAddress}.json`, '{}\n');
    expect(judge(forbidRecordsAddresses).map(({ path }) => path)).toEqual(['(paths)']);
  });
});

describe('[p10] every records rule has a breach it finds, and a remedy', () => {
  test('the breaches cover the records rule set exactly', () => {
    expect(new Set(breaches.map(([rule]) => rule))).toEqual(
      new Set(recordsRules.map(({ rule }) => rule)),
    );
  });

  test.each(breaches.map(([rule, breach]) => [rule.id, rule, breach] as const))(
    '%s finds its breach and names a remedy',
    (_id, rule, breach) => {
      breach();
      const findings = host.judge(rule, root, stateRoot());
      expect(findings.length).toBeGreaterThan(0);
      for (const finding of findings) expect(finding.remedy).not.toBe('');
    },
  );
});

/** Writes a plan at `path` with `changes` to its front matter. */
function writePlan(path: string, changes: Readonly<Record<string, string>> = {}): void {
  writeRecord(root, path, { ...describeRecord(path), ...changes });
}

describe('[p20] records from rules version 7', () => {
  const at = '2031-04-07T10:00:00Z';
  const problems = () =>
    [...judge(judgeStatusFrontMatter), ...judge(judgeSettingsLayout)].map(
      ({ path, message }) => `${path} ${message}`,
    );

  // The fixture's own two records lie where records without a status do.
  beforeEach(() => {
    rmSync(join(root, supersededRecord));
    rmSync(join(root, supersedingRecord));
  });

  const places = recordKinds.flatMap((kind) =>
    recordStatuses.map((status) => [kind, status] as const),
  );
  test.each(places)(
    'a record of kind %s in the directory of its status %s passes',
    (kind, status) => {
      pinFixtureRulesVersion(stateRoot(), kindRulesVersion(kind));
      writePlan(`${statusDirectory(kind, status)}/2031-04-07-a-note.md`);
      expect(problems()).toEqual([]);
    },
  );

  test('an idea is a records.layout finding where puni.json pins a rules version before ideas', () => {
    pinFixtureRulesVersion(stateRoot(), ideaRulesVersion - 1);
    writePlan(`${statusDirectory('idea', '010-draft')}/2031-04-07-a-note.md`);
    expect(judge(judgeSettingsLayout)).toEqual([
      {
        rule: 'records.layout',
        path: 'nav/ideas',
        message:
          'is not a kind directory; nav/ holds only the directories plans, research, settings',
      },
    ]);
  });

  test.each(recordKinds)(
    'a record of kind %s in no status is a finding, and one in another kind its status',
    (kind) => {
      pinFixtureRulesVersion(stateRoot(), kindRulesVersion(kind));
      writePlan(`${recordDirectories[kind]}/2031-04-07-a-note.md`);
      writeRepositoryFile(root, `${recordDirectories[kind]}/999-none/2031-04-07-b.md`, 'x');
      expect(judge(judgeSettingsLayout).map(({ path }) => path)).toEqual([
        `${recordDirectories[kind]}/2031-04-07-a-note.md`,
        `${recordDirectories[kind]}/999-none`,
      ]);
    },
  );

  test('the statuses are numbered in order', () => {
    expect(recordStatuses.map((status) => status.slice(0, 4))).toEqual(
      recordStatuses.map((_status, index) => `0${String(index + 1)}0-`),
    );
  });

  test.each(recordKinds)(
    'a record of kind %s that declares no document type is a finding',
    (kind) => {
      const path = `${statusDirectory(kind, firstStatuses[kind])}/2031-04-07-a-note.md`;
      const typed = Object.entries(describeRecord(path)).filter(([key]) => key !== 'puni-doc-type');
      writeRecord(root, path, Object.fromEntries(typed));
      expect(problems().some((found) => found.startsWith(`${path} has no puni-doc-type;`))).toBe(
        true,
      );
    },
  );
  test.each([
    [
      'another status than its directory',
      { status: '010-draft' },
      'status is 010-draft, and it lies in 020-confirmed',
    ],
    ['no such status', { status: 'done' }, 'status is done'],
    ['no such status before', { 'prev-status': 'done' }, 'prev-status is done'],
    [
      'the same status before',
      { 'prev-status': '020-confirmed' },
      'prev-status is the status it has now',
    ],
    [
      'a status no move reaches from the one before',
      { 'prev-status': '040-completed' },
      'moved from 040-completed to 020-confirmed, which no record may; from 040-completed it moves to 030-in-progress',
    ],
    ['a day as its time', { 'created-at': '2031-04-07' }, 'created-at is 2031-04-07'],
    [
      'a time that is none',
      { 'updated-at': '2031-04-07T25:00:00Z' },
      'updated-at is 2031-04-07T25:00:00Z',
    ],
    [
      'another day than its name',
      { 'created-at': '2031-04-06T10:00:00Z' },
      'created-at is 2031-04-06T10:00:00Z',
    ],
    [
      'a status older than it',
      { 'status-changed-at': '2031-04-06T10:00:00Z' },
      'status-changed-at is before created-at',
    ],
    [
      'a change before its status',
      { 'status-changed-at': '2031-04-08T10:00:00Z' },
      'updated-at is before status-changed-at',
    ],
    [
      'a name for who changed its status',
      { 'status-changed-by': 'dany' },
      'status-changed-by is dany',
    ],
    ['a name as its author', { 'created-by': 'dany' }, 'created-by is dany'],
    [
      'an author of five parts',
      { 'updated-by': 'h_a/u_b/w_c/h_d/m_e' },
      'updated-by is h_a/u_b/w_c/h_d/m_e',
    ],
    ['a date', { date: '2031-04-07' }, 'has the unknown key date'],
  ])('%s is a finding', (_name, changes, message) => {
    writePlan(plan, changes);
    expect(problems().some((found) => found.startsWith(`${plan} ${message}`))).toBe(true);
  });

  test.each([
    'status',
    'prev-status',
    'status-changed-at',
    'status-changed-by',
    'created-at',
    'created-by',
    'updated-at',
    'updated-by',
  ])('a plan without %s is a finding', (key) => {
    const kept = Object.entries(describeRecord(plan)).filter(([own]) => own !== key);
    const fields = Object.fromEntries(kept);
    writeRecord(root, plan, fields);
    expect(problems().some((found) => found.startsWith(`${plan} has no ${key};`))).toBe(true);
  });

  test('a status changed later than the plan was made passes', () => {
    writePlan(plan, {
      'prev-status': '010-draft',
      'status-changed-at': '2031-04-09T00:00:00Z',
      'updated-at': '2031-04-09T00:00:00Z',
    });
    expect(problems()).toEqual([]);
    expect(at).toBe(describeRecord(plan)['created-at'] ?? '');
  });

  test.each([
    ['a colon and a space', 'Plan: one', '"Plan: one"'],
    ['a comment', 'Plan #1', '"Plan #1"'],
    ['a list', '[one]', '"[one]"'],
    ['a code span', '`one` two', '"`one` two"'],
    ['a colon at the end', 'Plan:', '"Plan:"'],
    ['a word YAML reads as a value', 'true', '"true"'],
  ])('a title with %s is a finding unless it is quoted', (_name, title, quoted) => {
    writePlan(plan, { title });
    expect(problems()).toEqual([
      `${plan} title is not YAML that says what it holds; write title: ${quoted}`,
    ]);
    writePlan(plan, { title: quoted });
    expect(problems()).toEqual([]);
  });

  test('every kind of record is judged as YAML', () => {
    writeRecord(root, record, { ...describeRecord(record), summary: 'One: two.' });
    expect(judge(judgeStatusFrontMatter).map(({ path }) => path)).toContain(record);
  });

  test('a directory that is no status, a directory below one and a plan of two statuses are findings', () => {
    writePlan('nav/plans/later/2031-04-07-a-plan.md', {});
    writeRepositoryFile(root, 'nav/plans/010-draft/deep/x.md', 'x');
    writePlan('nav/plans/010-draft/2031-04-08-b.md');
    writePlan('nav/plans/040-completed/2031-04-08-b.md');
    expect(judge(judgeSettingsLayout).map(({ path, message }) => [path, message])).toEqual([
      [
        'nav/plans/010-draft/deep',
        'is not a regular file; a kind directory holds only record files',
      ],
      [
        'nav/plans/later',
        'is not a status directory; nav/plans/ holds only the directories 010-draft, 020-confirmed, 030-in-progress, 040-completed',
      ],
      [
        'nav/plans/010-draft/2031-04-08-b.md',
        'is the same record as nav/plans/040-completed/2031-04-08-b.md; a record has one status',
      ],
    ]);
  });

  test('a link names a plan without its directory, so a plan that moves keeps it', () => {
    const older = 'nav/plans/010-draft/2031-04-06-older.md';
    writePlan(older, { 'superseded-by': 'nav/plans/2031-04-07-a-plan.md' });
    writePlan(plan, { supersedes: 'nav/plans/2031-04-06-older.md' });
    expect(judge(judgeSupersessionLists)).toEqual([]);
    rmSync(join(root, older));
    writePlan('nav/plans/040-completed/2031-04-06-older.md', {
      'superseded-by': 'nav/plans/2031-04-07-a-plan.md',
    });
    expect(judge(judgeSupersessionLists)).toEqual([]);
  });
});

describe('[p20] records from rules version 11', () => {
  const layout = () => judge(judgeSettingsLayout).map(({ path, message }) => [path, message]);
  const refused =
    'is not a settings file; nav/settings/ holds only <workflow>/<name>.json files, each name lower-case letters and digits joined by single hyphens';

  // The fixture's own two records lie where records without a status do.
  beforeEach(() => {
    rmSync(join(root, supersededRecord));
    rmSync(join(root, supersedingRecord));
  });

  test('nav/settings holds the settings files of each planning workflow', () => {
    writeRepositoryFile(root, 'nav/settings/plan/lean.json', '{}');
    writeRepositoryFile(root, 'nav/settings/review/quick-one.json', '{}');
    expect(layout()).toEqual([]);
  });

  test('a settings file named otherwise, or a directory below a workflow, is a finding', () => {
    writeRepositoryFile(root, 'nav/settings/plan/Lean.json', '{}');
    writeRepositoryFile(root, 'nav/settings/plan/lean.yaml', 'x');
    writeRepositoryFile(root, 'nav/settings/review/deep/x.json', '{}');
    writeRepositoryFile(root, 'nav/settings/loose.json', '{}');
    expect(layout()).toEqual([
      ['nav/settings/loose.json', refused],
      ['nav/settings/plan/Lean.json', refused],
      ['nav/settings/plan/lean.yaml', refused],
      ['nav/settings/review', refused],
    ]);
  });

  test('nav/ still holds only its kind directories beside settings', () => {
    writeRepositoryFile(root, 'nav/other/x.json', '{}');
    expect(layout()).toEqual([
      [
        'nav/other',
        'is not a kind directory; nav/ holds only the directories plans, research, settings',
      ],
    ]);
  });
});
