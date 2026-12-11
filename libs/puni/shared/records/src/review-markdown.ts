import { parseFrontMatter, parseJson, type PuniRecordKind } from '@puni-monorepo/shared-checkout';
import type { PuniRunLink } from './document-parts';
import {
  percentOfTenths,
  percentText,
  pointProofSchema,
  proofText,
  type PuniWorkflowPoint,
  roundedPercent,
} from '@puni-monorepo/shared-points';
import {
  parseReviewRecord,
  type PuniReviewProofContext,
  type PuniReviewRecord,
  type PuniReviewScale,
} from './review-record';
import { PuniReviewRecordInvalid } from './failures';
import { describeCause } from '@puni-monorepo/shared-failures';
import { beforeRecordPoints, readRecordPoints } from './record-points';

function bullet(label: string, value: string): string {
  return `- ${label}: ${JSON.stringify(value).slice(1, -1)}`;
}

function optionalBullet(label: string, value: string | undefined): string[] {
  return value === undefined ? [] : [bullet(label, value)];
}

function runBullets(run: PuniRunLink | undefined): string[] {
  if (run === undefined) return [];
  const { subject } = run;
  return [
    bullet('Run', run.id),
    bullet('Workflow', run.workflow),
    bullet('Definition digest', run.definitionDigest),
    ...optionalBullet('Start commit', run.startCommit),
    bullet('Started at', run.startedAt),
    ...(subject === undefined
      ? []
      : [
          bullet('Project', subject.projectId),
          bullet('Project revision', String(subject.projectRevision)),
          bullet('Work package', subject.workPackageId),
          bullet('Work item', subject.workItemId),
        ]),
  ];
}

/** A score as a review on `scale` writes it: a percentage with `%`, or a `tenths` one bare. */
function scoreText(value: number, scale: PuniReviewScale): string {
  return scale === 'percent' ? percentText(value) : String(value);
}

interface PuniReviewPointsContext {
  readonly points?: readonly Pick<PuniWorkflowPoint, 'id' | 'proof'>[] | undefined;
}

// What a parse of the review checks its run counts against: the points, when the record files them.
const proofContextOf = ({ points }: PuniReviewPointsContext): PuniReviewProofContext | undefined =>
  points === undefined ? undefined : { points };

function proofLine({ points }: PuniReviewPointsContext, id: string): string | undefined {
  const proof = points?.find((point) => point.id === id)?.proof;
  return proof === undefined ? undefined : proofText({ proof });
}

/** A review's Markdown; a finding whose point in `points` has a proof gets a {@link proofText} Proof bullet. */
function renderBody(
  review: PuniReviewRecord,
  scale: PuniReviewScale,
  context: PuniReviewPointsContext,
): string {
  const {
    subject,
    instruction,
    criteria,
    template,
    snapshot,
    model,
    effort,
    run,
    filing,
    runs,
    maxRuns,
    stop,
    findings,
  } = review;
  return [
    [
      '# Review',
      bullet('Subject', subject),
      bullet('Instruction', instruction),
      ...optionalBullet('Snapshot', snapshot),
      ...optionalBullet('Model', model),
      ...optionalBullet('Effort', effort),
      ...optionalBullet('Template', template?.id),
      ...optionalBullet('Template version', template?.version),
      ...optionalBullet('Filing', filing),
      ...runBullets(run),
    ].join('\n'),
    '## Criteria',
    ...criteria.map(({ id, goal, guidance }) =>
      [`### ${id}`, bullet('Goal', goal), ...optionalBullet('Guidance', guidance)].join('\n'),
    ),
    [
      '## Runs',
      bullet('New findings per run', runs.join(', ')),
      bullet('Run limit', String(maxRuns)),
      bullet('Stop', stop),
    ].join('\n'),
    '## Findings',
    ...(findings.length === 0
      ? ['No findings.']
      : findings.map((finding) =>
          [
            `### ${finding.id}`,
            bullet('Title', finding.title),
            bullet('Criteria', finding.criteria.join(', ')),
            ...finding.evidence.map((value) => bullet('Evidence', value)),
            bullet('Improvement', finding.improvement),
            bullet('Impact', scoreText(finding.impact, scale)),
            ...optionalBullet(
              'Confidence',
              finding.confidence === undefined ? undefined : scoreText(finding.confidence, scale),
            ),
            bullet('Rationale', finding.rationale),
            ...optionalBullet('Proof', proofLine(context, finding.id)),
          ].join('\n'),
        )),
  ].join('\n\n');
}

/** {@link renderBody}; pass the `points` the record files: they count in its runs and give each Proof. */
export function formatReviewBody(
  review: PuniReviewRecord,
  context: PuniReviewPointsContext = {},
): string {
  return renderBody(
    parseReviewRecord(review, 'percent', proofContextOf(context)),
    'percent',
    context,
  );
}

function value(line: string, label: string): string {
  const prefix = `- ${label}: `;
  if (!line.startsWith(prefix))
    throw new PuniReviewRecordInvalid({ details: { reason: `must have a ${label} field` } });
  const decoded = parseJson(`"${line.slice(prefix.length)}"`);
  if ('problem' in decoded || typeof decoded.value !== 'string') {
    throw new PuniReviewRecordInvalid({
      details: { reason: `${label} must be text with any control characters escaped` },
    });
  }
  return decoded.value;
}

function readBlock(lines: readonly string[]) {
  let next = 0;
  const take = (label: string): string => value(lines[next++] ?? '', label);
  const has = (label: string): boolean => lines[next]?.startsWith(`- ${label}: `) === true;
  return {
    take,
    optional: (label: string): string | undefined => (has(label) ? take(label) : undefined),
    repeated(label: string): string[] {
      const values: string[] = [];
      while (has(label)) values.push(take(label));
      return values;
    },
    finish(section: string) {
      if (next < lines.length)
        throw new PuniReviewRecordInvalid({
          details: { reason: `${section} has an unexpected field` },
        });
    },
  };
}

function readFinding(block: string) {
  const [heading = '', ...lines] = block.split('\n');
  if (!heading.startsWith('### '))
    throw new PuniReviewRecordInvalid({
      details: { reason: 'each Findings entry must have a ### ID heading' },
    });
  const fields = readBlock(lines);
  const id = heading.slice(4);
  const title = fields.take('Title');
  const criteria = fields.take('Criteria').split(', ');
  const evidence = fields.repeated('Evidence');
  const improvement = fields.take('Improvement');
  const impact = fields.take('Impact');
  const confidence = fields.optional('Confidence');
  const finding = {
    id,
    title,
    criteria,
    evidence,
    improvement,
    impact: scoreOf(impact),
    ...(confidence === undefined ? {} : { confidence: scoreOf(confidence) }),
    rationale: fields.take('Rationale'),
  };
  const proof = fields.optional('Proof');
  fields.finish('the finding');
  return { finding, proof, scale: impact.endsWith('%') ? 'percent' : 'tenths' } as const;
}

const scoreOf = (text: string): number => Number(text.replace(/%$/u, ''));

/** A review filed on the `tenths` scale, with its scores as percentages. */
function reviewInPercent(review: PuniReviewRecord): PuniReviewRecord {
  return {
    ...review,
    findings: review.findings.map(({ impact, confidence, ...finding }) => ({
      ...finding,
      impact: percentOfTenths(impact),
      ...(confidence === undefined ? {} : { confidence: roundedPercent(confidence) }),
    })),
  };
}

function readCriterion(block: string) {
  const [heading = '', ...lines] = block.split('\n');
  if (!heading.startsWith('### '))
    throw new PuniReviewRecordInvalid({
      details: { reason: 'each Criteria entry must have a ### ID heading' },
    });
  const fields = readBlock(lines);
  const criterion = {
    id: heading.slice(4),
    goal: fields.take('Goal'),
    guidance: fields.optional('Guidance'),
  };
  fields.finish('the criterion');
  return criterion;
}

function readHeader(block: string) {
  const [heading, ...lines] = block.split('\n');
  if (heading !== '# Review')
    throw new PuniReviewRecordInvalid({ details: { reason: 'must have a # Review section' } });
  const fields = readBlock(lines);
  const subject = fields.take('Subject');
  const instruction = fields.take('Instruction');
  const snapshot = fields.optional('Snapshot');
  const model = fields.optional('Model');
  const effort = fields.optional('Effort');
  const template = fields.optional('Template');
  const version = template === undefined ? undefined : fields.take('Template version');
  const filing = fields.optional('Filing');
  const run = readRunBullets(fields);
  fields.finish('the Review section');
  return {
    subject,
    instruction,
    snapshot,
    model,
    effort,
    template: template === undefined ? undefined : { id: template, version },
    run,
    filing,
  };
}

function readRunBullets(fields: ReturnType<typeof readBlock>): object | undefined {
  const id = fields.optional('Run');
  if (id === undefined) return undefined;
  const workflow = fields.take('Workflow');
  const definitionDigest = fields.take('Definition digest');
  const startCommit = fields.optional('Start commit');
  const startedAt = fields.take('Started at');
  const projectId = fields.optional('Project');
  const subject =
    projectId === undefined
      ? undefined
      : {
          projectId,
          projectRevision: Number(fields.take('Project revision')),
          workPackageId: fields.take('Work package'),
          workItemId: fields.take('Work item'),
        };
  return {
    id,
    workflow,
    definitionDigest,
    ...(startCommit === undefined ? {} : { startCommit }),
    startedAt,
    ...(subject === undefined ? {} : { subject }),
  };
}

function readRuns(block: string) {
  const [, ...lines] = block.split('\n');
  const fields = readBlock(lines);
  const runList = fields.take('New findings per run');
  const runs = runList === '' ? [] : runList.split(', ').map(Number);
  const maxRuns = Number(fields.take('Run limit'));
  const stop = fields.take('Stop');
  fields.finish('the Runs section');
  return { runs, maxRuns, stop };
}

function parseBody(body: string, context: PuniReviewPointsContext): PuniReviewRecord {
  const [header = '', criteriaHeader, ...blocks] = body.split('\n\n');
  const fields = readHeader(header);
  if (criteriaHeader !== '## Criteria')
    throw new PuniReviewRecordInvalid({ details: { reason: 'must have a ## Criteria section' } });
  const runs = blocks.findIndex((block) => block.startsWith('## Runs\n') || block === '## Runs');
  const runsBlock = blocks[runs];
  if (runsBlock === undefined)
    throw new PuniReviewRecordInvalid({ details: { reason: 'must have a ## Runs section' } });
  if (blocks[runs + 1] !== '## Findings')
    throw new PuniReviewRecordInvalid({ details: { reason: 'must have a ## Findings section' } });
  const findingBlocks = blocks.slice(runs + 2);
  if (findingBlocks.length === 0 || findingBlocks[0] === '') {
    throw new PuniReviewRecordInvalid({
      details: { reason: 'the Findings section must have finding entries or say No findings.' },
    });
  }
  const read =
    findingBlocks.length === 1 && findingBlocks[0] === 'No findings.'
      ? []
      : findingBlocks.map(readFinding);
  const scale = read[0]?.scale ?? 'percent';
  for (const { finding, proof } of read) {
    if (proof !== proofLine(context, finding.id)) {
      throw new PuniReviewRecordInvalid({
        details: {
          reason: `the Proof of ${finding.id} must be generated from its point's proof in the puni-points block, and absent when the point has none`,
        },
      });
    }
  }
  const review = parseReviewRecord(
    {
      ...fields,
      criteria: blocks.slice(0, runs).map(readCriterion),
      ...readRuns(runsBlock),
      findings: read.map(({ finding }) => finding),
    },
    scale,
    proofContextOf(context),
  );
  if (renderBody(review, scale, context) !== body) {
    throw new PuniReviewRecordInvalid({
      details: { reason: 'must use the generated review Markdown format' },
    });
  }
  return scale === 'percent' ? review : reviewInPercent(review);
}

export function isReviewRecordKind(kind: PuniRecordKind): kind is 'finding' | 'assessment-review' {
  return kind === 'finding' || kind === 'assessment-review';
}

/**
 * A review filed before its scores were percentages, `Impact: 7` and `Confidence: 0.55` with no `%`,
 * reads with them as percentages: an impact `n` as `n × 10`, a confidence as the nearest percentage.
 */
function readReviewBody(body: string): PuniReviewRecord {
  const markdown = beforeRecordPoints(body).replaceAll('\r\n', '\n').replace(/\n+$/u, '');
  return parseBody(markdown, filedPoints(body));
}

function filedPoints(body: string): PuniReviewPointsContext {
  const held = readRecordPoints(body);
  if (held.kind !== 'document') return {};
  return {
    points: held.document.points.map(({ id, proof }) => ({
      id,
      // The block's type loses the proof's non-empty lists, which its schema gives back.
      proof: proof === undefined ? undefined : pointProofSchema.assert(proof),
    })),
  };
}

export interface PuniFiledReviewRecord {
  readonly commit: string | undefined;
  readonly review: PuniReviewRecord;
}

export function readFiledReview(text: string): PuniFiledReviewRecord {
  const front = parseFrontMatter(text);
  if ('problem' in front)
    throw new PuniReviewRecordInvalid({
      details: { reason: `its front matter is ${front.problem}` },
    });
  const commit = front.fields.find(({ key }) => key === 'commit')?.value;
  const lines = text.split(/\r?\n/u);
  const start = lines.indexOf('---', 1) + 1;
  const body = lines.slice(lines[start] === '' ? start + 1 : start).join('\n');
  return {
    commit: commit === '' ? undefined : commit,
    review: readReviewBody(body),
  };
}

/** Other kinds allow free-form bodies. */
export function judgeReviewBody(kind: PuniRecordKind, body: string): string | undefined {
  if (!isReviewRecordKind(kind)) return undefined;
  try {
    const review = readReviewBody(body);
    if (kind === 'assessment-review' && review.template === undefined) {
      return 'must name the assessment template and its version';
    }
    if (kind === 'finding' && review.template !== undefined) {
      return 'must omit the template unless the record is an assessment review';
    }
    return undefined;
  } catch (cause) {
    return describeCause(cause);
  }
}
