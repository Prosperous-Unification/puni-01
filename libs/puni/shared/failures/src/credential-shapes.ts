export interface PuniCredentialShape {
  readonly name: string;
  readonly pattern: RegExp;
}

const credentialKey = String.raw`\b[A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key)["']?`;

const longValue = '16,';

export const credentialShapes: readonly PuniCredentialShape[] = [
  {
    name: 'a private key block',
    pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/u,
  },
  { name: 'an AWS access key id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u },
  {
    name: 'a GitHub token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/u,
  },
  { name: 'an sk- token', pattern: /\bsk-[A-Za-z0-9_-]{20,}/u },
  { name: 'a Slack token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/u },
  { name: 'a bearer token', pattern: /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/iu },
  {
    name: 'a URL holding a password',
    pattern: /\b[A-Za-z][\w+.-]*:\/\/[^\s:/@]+:[^\s/@$<>{}]+@[^\s/@]/u,
  },
  {
    name: 'a JSON web token',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/u,
  },
  { name: 'a Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}/u },
  { name: 'an age secret key', pattern: /\bAGE-SECRET-KEY-1[0-9A-Z]{58}/u },
  {
    name: 'a WBS API key',
    pattern:
      /\bwbs_mk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}/u,
  },
  {
    name: 'a credential assigned a literal',
    pattern: new RegExp(
      `${credentialKey}\\s*(?:[=:]\\s*(?:"[^"\\s]{${longValue}}"|'[^'\\s]{${longValue}}')|=\\s*[A-Za-z0-9+/_-]{${longValue}}(?=\\s|$))`,
      'iu',
    ),
  },
];

export const configuredCredential: PuniCredentialShape = {
  name: 'a credential assigned in configuration',
  pattern: new RegExp(`${credentialKey}\\s*[=:]\\s*["']?[^\\s"'$<{#,][^\\s"'#,]{15,}`, 'iu'),
};
