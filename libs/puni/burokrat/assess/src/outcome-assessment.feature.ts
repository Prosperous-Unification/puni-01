import { describeCause } from '@puni-monorepo/shared-failures';
import { posix } from 'node:path';
import { explainDefect, type PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type {
  PuniAcceptedOutcomesResource,
  PuniDeliveriesResource,
  PuniDeliveringRepository,
  PuniHarnessLogsResource,
  PuniLeafJournalsResource,
  PuniOutcomeCostAssessor,
  PuniRateCardResource,
  PuniStoredRunsResource,
} from './contract';
import { buildBreakdown } from './breakdown';
import { trackDeliveries } from './delivery-tracking';
import {
  PuniHarnessLogInvalid,
  PuniHarnessLogUnreadable,
  PuniAcceptedOutcomesUnreadable,
  PuniDeliveriesUnreadable,
  PuniDeliveringClonePartial,
  PuniDeliveringCloneShallow,
  PuniFetchedMainMissing,
  PuniLeafJournalUnreadable,
  PuniRunStoreUnreadable,
  PuniUsagePeriodRefused,
  PuniRateCardInvalid,
  PuniRateCardUnreadable,
} from './failures';
import { readPeriod } from './period';

/** `<owner>/<name>` of a checkout's remote. */
function repositoryOf(
  kind: PuniDeliveringRepository['kind'],
  root: string,
  url: string,
): PuniDeliveringRepository {
  return { kind, root, repository: new URL(url).pathname.slice(1) };
}

/**
 * The rate card is read first, then the outcomes and deliveries, then the run stores given, then
 * the logs, the costliest.
 */
export function createOutcomeAssessment({
  checkoutRegistry,
  rateCards,
  acceptedOutcomes,
  deliveries,
  harnessLogs,
  storedRuns,
  leafJournals,
}: {
  checkoutRegistry: PuniRepositoryRegistryResource;
  rateCards: PuniRateCardResource;
  acceptedOutcomes: PuniAcceptedOutcomesResource;
  deliveries: PuniDeliveriesResource;
  harnessLogs: PuniHarnessLogsResource;
  storedRuns: PuniStoredRunsResource;
  leafJournals: PuniLeafJournalsResource;
}): PuniOutcomeCostAssessor {
  return {
    async assess(cwd, request) {
      const resolve = (path: string) => posix.resolve(cwd, path);
      const given = (paths: readonly string[], fallback: readonly string[]) =>
        paths.length === 0 ? fallback : paths.map(resolve);
      try {
        const period = readPeriod(request.since, request.until);
        const found = checkoutRegistry.locate(cwd);
        const state = checkoutRegistry.resolve(found, 'system-state');
        const { repos } = state.registry;
        const stateRepository = repositoryOf('state', state.root, repos['system-state'].remote.url);
        const { repository } = stateRepository;
        const rateCard = rateCards.load(
          request.rateCard === undefined ? undefined : resolve(request.rateCard),
        );
        const outcomes = acceptedOutcomes.list(state.root, period);
        const records = checkoutRegistry.resolve(found, 'system-records');
        const delivered = deliveries.list(
          stateRepository,
          repositoryOf('records', records.root, repos['system-records'].remote.url),
          period,
        );
        const stores = request.runStores.map(resolve);
        const stored = await storedRuns.read(stores);
        const defaults = harnessLogs.defaultSources;
        const usage = harnessLogs.read(
          {
            claudeProjects: given(request.claudeProjects, defaults.claudeProjects),
            codexSessions: given(request.codexSessions, defaults.codexSessions),
          },
          period,
          repository,
        );
        return {
          kind: 'assessed',
          breakdown: buildBreakdown({
            ...{ usage, outcomes, rateCard, period, repository },
            deliveries: trackDeliveries({
              ...{ reading: delivered, stored, stores, period },
              hookFirings: usage.hookFirings,
              readJournal: (path) => leafJournals.read(path),
            }),
          }),
        };
      } catch (caught) {
        if (caught instanceof PuniUsagePeriodRefused)
          return { kind: 'refused', reason: caught.message };
        if (
          caught instanceof PuniRateCardUnreadable ||
          caught instanceof PuniRateCardInvalid ||
          caught instanceof PuniAcceptedOutcomesUnreadable ||
          caught instanceof PuniDeliveriesUnreadable ||
          caught instanceof PuniDeliveringCloneShallow ||
          caught instanceof PuniDeliveringClonePartial ||
          caught instanceof PuniFetchedMainMissing ||
          caught instanceof PuniRunStoreUnreadable ||
          caught instanceof PuniLeafJournalUnreadable ||
          caught instanceof PuniHarnessLogUnreadable ||
          caught instanceof PuniHarnessLogInvalid
        ) {
          return { kind: 'defective', reason: describeCause(caught) };
        }
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason, cause: caught };
      }
    },
  };
}
