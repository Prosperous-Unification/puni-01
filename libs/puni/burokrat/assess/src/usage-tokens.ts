import type { PuniUsageCategory, PuniUsageTokens } from './contract';

export const usageCategories: readonly PuniUsageCategory[] = [
  'input',
  'cacheWrite',
  'cacheWriteExtended',
  'cacheRead',
  'output',
];

export const noTokens: PuniUsageTokens = {
  input: 0,
  cacheWrite: 0,
  cacheWriteExtended: 0,
  cacheRead: 0,
  output: 0,
};

export function sumOfTokens(left: PuniUsageTokens, right: PuniUsageTokens): PuniUsageTokens {
  return {
    input: left.input + right.input,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    cacheWriteExtended: left.cacheWriteExtended + right.cacheWriteExtended,
    cacheRead: left.cacheRead + right.cacheRead,
    output: left.output + right.output,
  };
}

export function isNoUsage(tokens: PuniUsageTokens): boolean {
  return usageCategories.every((category) => tokens[category] === 0);
}
