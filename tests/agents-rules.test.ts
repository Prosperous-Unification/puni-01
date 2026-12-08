import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  agentsRulesDigests,
  burokratCheckModule,
  digestRulesSection,
  readRulesSection,
  rulesDigestAt,
} from '@puni-monorepo/burokrat-check';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import { nodeHostModule, testEnvServices } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';

const root = new URL('../', import.meta.url).pathname;
const { 'rules-version': pin } = JSON.parse(readFileSync(join(root, 'puni.json'), 'utf8')) as {
  'rules-version': number;
};

const container = DiBag.createBuilder()
  .withInstalledModules([nodeHostModule, checkoutModule, recordsModule, burokratCheckModule])
  .withServices({
    commandCatalog: () => ({ list: () => [] }),
    programSource: () => ({ version: 'test', agents: '', owner: 'test' }),
    projectSources: () => [],
    sourceReaders: () => [],
    workflowDeclarations: () => ({ read: () => undefined }),
  })
  .withServices(testEnvServices)
  .buildContainer();

afterAll(async () => {
  await container.close();
});

describe("[p20] this repository's rules pin", () => {
  test('is the latest rules version of the rules it ships', () => {
    expect(pin).toBe(container.resolve('latestRules').rulesVersion);
  });

  test('reaches every rules version at which the rules text changed', () => {
    expect(
      Object.keys(agentsRulesDigests)
        .map(Number)
        .filter((rulesVersion) => rulesVersion > pin),
    ).toEqual([]);
  });

  test("has in force the digest of this repository's AGENTS.md rules section", () => {
    const section = readRulesSection(readFileSync(join(root, 'AGENTS.md'), 'utf8'));
    expect(section === undefined ? undefined : digestRulesSection(section)).toBe(
      rulesDigestAt(agentsRulesDigests, pin),
    );
  });
});
