import { explainDefect, type PuniRegisteredRepository } from '@puni-monorepo/shared-checkout';
import {
  planSettings,
  type PuniPlanningLookInput,
  type PuniPlanningPin,
  type PuniPlanningPinInput,
  type PuniPlanningRunRepositories,
  type PuniPlanningSettingsDefinition,
  PuniPlanningSettingsRefused,
  PuniPlanningSettingsUnreadable,
  type PuniAcceptanceSettings,
} from '@puni-monorepo/shared-planning';
import { planningRecordsRulesVersion } from '@puni-monorepo/shared-records';
import {
  defectCall,
  type PuniServiceTable,
  refuseCall,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type {
  PuniCheckoutStateResource,
  PuniPlanningRunRequirements,
  PuniPlanningWorkflowOperations,
} from './contract';
import { PuniCheckoutStateUnreadable } from './failures';

const remote = 'origin';

function inCall<Answer>(work: () => Answer): Answer {
  try {
    return work();
  } catch (caught) {
    if (caught instanceof PuniPlanningSettingsRefused) return refuseCall(caught.message, caught);
    if (
      caught instanceof PuniCheckoutStateUnreadable ||
      caught instanceof PuniPlanningSettingsUnreadable
    ) {
      return defectCall(caught.message, caught);
    }
    const reason = explainDefect(caught);
    if (reason === undefined) throw caught;
    return defectCall(reason, caught);
  }
}

function judgePlace(
  name: string,
  found: Readonly<Record<string, string>>,
  pinned: Readonly<Record<string, string>>,
): void {
  for (const [key, value] of Object.entries(found)) {
    if (value !== pinned[key]) {
      refuseCall(
        `the ${key} of the ${name} repository here is ${value}, not ${pinned[key] ?? 'known'}, which the run started with`,
      );
    }
  }
}

const defaultPorts: Readonly<Record<string, string>> = {
  https: '443',
  ssh: '22',
  'git+ssh': '22',
};

/** Only https and ssh URLs at default ports, or short ssh; `www.` and `ssh.github.com` fold in. */
function identityOf(url: string): string | undefined {
  const [, scheme = '', named = '', port, whole = ''] =
    /^(https|ssh|git\+ssh):\/\/(?:[^/@]*@)?([^/:@]+)(?::(\d+))?\/(.+)$/iu.exec(url) ?? [];
  const [, shortHost = '', shortPath = ''] = /^(?:[^/:@]+@)?([^/:@]+):(.+)$/u.exec(url) ?? [];
  const isShort = scheme === '';
  const own = defaultPorts[scheme.toLowerCase()];
  const isOverHttps = own === '22' && port === '443' && named.toLowerCase() === 'ssh.github.com';
  if (!isShort && port !== undefined && port !== own && !isOverHttps) return undefined;
  const host = (isShort ? shortHost : named).toLowerCase();
  const path = isShort ? shortPath : whole;
  const [owner = '', name = '', ...more] = path.replace(/\/$/u, '').split('/');
  const bare = name.replace(/\.git$/iu, '');
  if (owner === '' || bare === '' || more.length > 0) return undefined;
  const known = isOverHttps || host === 'www.github.com' ? 'github.com' : host;
  return `${known}/${owner}/${bare}`.toLowerCase();
}

/** Settings are read from the fetched remote branch, never from what is only in a checkout. */
export function createPlanningServices({
  checkoutRegistry,
  planningSettings,
  checkoutState,
}: PuniPlanningRunRequirements & {
  readonly checkoutState: PuniCheckoutStateResource;
}): PuniServiceTable<PuniPlanningWorkflowOperations> {
  const locate = (root: string) => {
    const state = checkoutRegistry.locate(root);
    if (state.type !== 'system-state') {
      refuseCall(`${state.root} is a ${state.type} repository; run from the system-state one`);
    }
    const records = checkoutRegistry.resolve(state, 'system-records');
    const place = (
      { registry }: PuniRegisteredRepository,
      type: 'system-state' | 'system-records',
      at: string,
    ) => ({ root: at, remote, url: registry.repos[type].remote.url }) as const;
    return {
      state,
      records,
      places: {
        state: place(state, 'system-state', checkoutState.mainCheckout(state.root)),
        records: {
          ...place(records, 'system-records', records.root),
          destination: checkoutState.destination(records.root, remote),
        },
      },
    };
  };
  const judgeRegistered = (
    type: 'system-state' | 'system-records',
    { root, url }: { readonly root: string; readonly url: string },
  ) => {
    const registered = identityOf(url);
    const configured = checkoutState.configuredUrls(root, remote);
    const isRegistered = configured.length === 1 && identityOf(configured[0] ?? '') === registered;
    if (registered === undefined || !isRegistered) {
      refuseCall(
        `${remote} of ${root} is not ${url}, the ${type} repository puni.json registers; use a checkout of that one, or, where this is one under an alias, set its URL to the registered one and map that with git config url.<alias>.insteadOf`,
      );
    }
  };
  const withBranches = ({ state, records }: ReturnType<typeof locate>['places']) => {
    const branchOf = (place: typeof state) => ({
      branch: checkoutState.defaultTip(place.root, place.remote).branch,
    });
    return {
      state: { ...state, ...branchOf(state) },
      records: { ...records, ...branchOf(records) },
    } satisfies PuniPlanningRunRepositories;
  };
  const pin =
    <Values extends PuniAcceptanceSettings>(definition: PuniPlanningSettingsDefinition<Values>) =>
    (cwd: string, given: PuniPlanningPinInput): PuniPlanningPin<Values> =>
      inCall(() => {
        const { state, places } = locate(cwd);
        const { rulesVersion } = state.registry;
        if (rulesVersion < planningRecordsRulesVersion) {
          refuseCall(
            `puni.json pins rules version ${String(rulesVersion)}, and ${definition.workflow} files records of rules version ${String(planningRecordsRulesVersion)}; pin that rules version first`,
          );
        }
        judgeRegistered('system-state', places.state);
        judgeRegistered('system-records', places.records);
        const { head, tree } = checkoutState.read(state.root);
        const settings = planningSettings.resolve({
          definition,
          root: places.records.root,
          commit: checkoutState.defaultTip(places.records.root, remote).commit,
          settings: given.settings,
          set: given.set,
        });
        return { commit: head, tree, settings, repositories: withBranches(places) };
      });
  return {
    'navigator planning pin plan': serviceOf('navigator planning pin plan', pin(planSettings)),
    'navigator planning look': serviceOf(
      'navigator planning look',
      (cwd, { repositories, commit, branches = false, sources = [] }: PuniPlanningLookInput) =>
        inCall(() => {
          const { state, records, places } = locate(cwd);
          const found = branches ? withBranches(places) : places;
          judgePlace('system-state', found.state, { ...repositories.state });
          judgePlace('system-records', found.records, { ...repositories.records });
          const cited = (kind: 'file' | 'record', open: () => (path: string) => boolean) => {
            const paths = sources.filter((source) => source.kind === kind).map(({ at }) => at);
            if (paths.length === 0) return [];
            const isThere = open();
            return paths.filter((path) => !isThere(path));
          };
          return {
            ...checkoutState.read(state.root),
            missing: [
              ...cited('file', () => {
                const files = checkoutState.filesOf(state.root, commit);
                return (path) => files.has(path);
              }),
              ...cited('record', () => {
                const tip = checkoutState.defaultTip(records.root, remote);
                judgePlace('system-records', { branch: tip.branch }, { ...repositories.records });
                const files = checkoutState.filesOf(records.root, tip.commit);
                return (path) => files.has(path);
              }),
            ],
          };
        }),
    ),
  };
}
