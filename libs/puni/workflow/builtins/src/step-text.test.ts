import { describe, expect, test } from 'bun:test';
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
