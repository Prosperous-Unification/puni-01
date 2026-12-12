import { describe, expect, test } from 'bun:test';
import { pointProofSchema, proofEligibilityProblem } from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import { testCaseOf } from './find-code';
import { stepRules, stepText } from './step-text';

const prompt = '---\npuni-doc-type: product\n---\n\n# Step\n\nDo the step.\n';

describe('[p30] stepText', () => {
  test('drops the front matter and appends no sentence when the step names none', () => {
    expect(stepText(prompt)).toBe('# Step\n\nDo the step.\n');
  });

  test('appends the shared sentences the step names, in its order, as one closing paragraph', () => {
    expect(stepText(prompt, ['readOnly', 'privateReply'])).toBe(
      `# Step\n\nDo the step.\n\n${stepRules.readOnly} ${stepRules.privateReply}\n`,
    );
  });
});

describe('[p20] the proof form finders are given', () => {
  test("its example is a bug's proof that the review accepts, its test naming a case in its file", () => {
    const example = /For example: `(?<json>.+)`\.$/u.exec(stepRules.proofForm)?.groups?.['json'];
    const proof = pointProofSchema(JSON.parse(example ?? 'null'));
    if (proof instanceof type.errors) throw new Error(proof.summary);
    expect(proofEligibilityProblem({ kind: 'bug', title: 'Sums', proof })).toBeUndefined();
    const [first] = 'tests' in proof ? proof.tests : [];
    const named = testCaseOf(first?.name ?? '');
    expect(named).toEqual({
      file: first?.files[0]?.path ?? '',
      title: 'sum adds a negative number',
    });
    expect(first?.files[0]?.content).toContain(`test('${'title' in named ? named.title : ''}'`);
  });
});
