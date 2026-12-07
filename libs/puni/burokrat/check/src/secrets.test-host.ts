const wbsKeyId = '1234abcd-12ab-34cd-56ef-1234567890ab';

const agePrefix = `${['AGE', 'SECRET', 'KEY'].join('-')}-1`;
const wbsPrefix = `${['wbs', 'mk'].join('_')}_`;

/** Built at test time so no file holds one and this repository's own `secrets.plaintext` scan stays clean. */
export const credentialSamples: readonly (readonly [string, string])[] = [
  ['a private key block', ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' ')],
  ['an AWS access key id', `key ${['AK', 'IA'].join('')}${'Q7'.repeat(8)}`],
  ['a GitHub token', `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`],
  ['an sk- token', `export KEY=${['s', 'k-'].join('')}${'x9'.repeat(12)}`],
  ['a Slack token', `${['xo', 'xb-'].join('')}${'1234-'.repeat(3)}abc`],
  ['a bearer token', `Authorization: ${['Bear', 'er'].join('')} ${'Tk9'.repeat(8)}`],
  ['a URL holding a password', `postgres://app:${'Pw4'.repeat(4)}@db.internal/app`],
  [
    'a JSON web token',
    [['ey', 'J'].join('') + 'hbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjMifQ', 'c2lnbmF0dXJlLXg'].join('.'),
  ],
  ['a Google API key', `${['AI', 'za'].join('')}${'Sy7'.repeat(11)}Qx`],
  ['an age secret key', `# key: ${agePrefix}${'QZ7'.repeat(19)}X`],
  ['a WBS API key', `WBS_KEY ${wbsPrefix}${wbsKeyId}.${'aB3_-'.repeat(8)}abc`],
  ['a credential assigned a literal', `${['pass', 'word'].join('')} = "${'hunter2'.repeat(3)}"`],
  ['a credential assigned a literal', `GITHUB_${['TOK', 'EN'].join('')}=${'Zq3'.repeat(6)}`],
  ['a credential assigned a literal', `"api${['Ke', 'y'].join('')}": "${'v4lue'.repeat(4)}"`],
];

export const configuredSamples: readonly (readonly [string, string])[] = [
  ['config.yml', `${['tok', 'en'].join('')}: ${'Ab3'.repeat(10)}`],
  ['settings.yaml', `  db_${['pass', 'word'].join('')}: ${'S3cr'.repeat(5)}`],
  ['.env', `API_${['KE', 'Y'].join('')}=${'k9.'.repeat(8)}`],
  ['app.toml', `client_${['sec', 'ret'].join('')} = ${'x7~'.repeat(7)}`],
  ['service.ini', `${['pass', 'wd'].join('')} = ${'Lm8!'.repeat(5)}`],
  ['.env.local', `SESSION_${['SEC', 'RET'].join('')}: ${'zZ9'.repeat(6)}`],
];

export const credentialLookalikes: readonly string[] = [
  `const ${['tok', 'en'].join('')} = readTokenFromEnvironment();`,
  `${['tok', 'en'].join('')}: 'short-value',`,
  `${['pass', 'word'].join('')} = process.env.SERVICE_PASSWORD_VALUE;`,
  '-----BEGIN PUBLIC KEY-----',
  'sk-short',
  `Authorization: ${['Bear', 'er'].join('')} $TOKEN`,
  `send a ${['bear', 'er'].join('')} token in the header`,
  'https://user@example.com/repository',
  'postgres://app:${DB_PASSWORD}@db/app',
  'http://localhost:8080/a@b',
  `${['ey', 'J'].join('')}hbGciOiJIUzI1NiJ9.only-two`,
  `${['AI', 'za'].join('')}TooShort`,
  `${agePrefix}${'QZ7'.repeat(19)}`,
  `${wbsPrefix}${wbsKeyId}.${'aB3_-'.repeat(8)}ab`,
];

export const configuredLookalikes: readonly string[] = [
  `${['tok', 'en'].join('')}: \${{ secrets.GITHUB_TOKEN }}`,
  `${['pass', 'word'].join('')}_file: /run/secrets/database-password`,
  `${['tok', 'en'].join('')}: short`,
  `${['sec', 'ret'].join('')}: <the secret from the store>`,
  'tokenizer: whitespace-and-punctuation',
];

export const forbiddenAddress = [10, 20, 30, 40].join('.');
