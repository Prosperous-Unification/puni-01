import { explainDefect, type PuniRepository } from '@puni-monorepo/shared-checkout';
import {
  handedAway,
  planSettings,
  type PuniSettingsDefinition,
  PuniSettingsRefused,
  PuniSettingsUnreadable,
  type PuniWithAcceptance,
} from '@puni-monorepo/shared-planning';
import { planningKindsEpoch } from '@puni-monorepo/shared-records';
import { defectCall, refuseCall, serviceOf } from '@puni-monorepo/shared-service';
import type {
  PuniCheckoutState,
  PuniPlanningLookInput,
  PuniPlanningPin,
  PuniPlanningPinInput,
  PuniPlanningRunRequirements,
  PuniPlanningRunServices,
  PuniPlanningRunRepositories,
} from './contract';
import { PuniCheckoutStateUnreadable } from './failures';

/** The remote a run fetches from and pushes to. */
const remote = 'origin';

/** What `work` answers; a failure it names is thrown as the call's. */
function inCall<Answer>(work: () => Answer): Answer {
  try {
    return work();
  } catch (caught) {
    if (caught instanceof PuniSettingsRefused) return refuseCall(caught.message, caught);
    if (caught instanceof PuniCheckoutStateUnreadable || caught instanceof PuniSettingsUnreadable) {
      return defectCall(caught.message, caught);
    }
    const reason = explainDefect(caught);
    if (reason === undefined) throw caught;
    return defectCall(reason, caught);
  }
}

/** Refuses a run that stands in another repository than the one it was pinned to. */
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

/** The default port of each scheme a repository's URL may have. */
const defaultPorts: Readonly<Record<string, string>> = {
  https: '443',
  ssh: '22',
  'git+ssh': '22',
};

/**
 * The host, owner and name `url` gives a repository, in one case, or nothing where it is of another
 * form than https and ssh URLs at their own ports, and the short ssh one. The other names of
 * `github.com` are that host: `www.github.com`, and `ssh.github.com` for ssh at port 443.
 */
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

/**
 * The {@link PuniPlanningRunServices}. Each `pin` answers what a run of its workflow that starts here is pinned to, and
 * refuses a pair whose rules do not know the records it would file, and a records checkout of another
 * repository than `puni.json` registers. It refuses settings that waive acceptance from a file that
 * the state remote's default branch, fetched, does not hold as it is. `look` answers the checkout as
 * it is, and refuses one of other repositories than the run was pinned to. Both fail as
 * `PuniCallDefective` where git, a remote or a file cannot be read.
 */
export function createPlanningServices({
  checkoutRegistry,
  planningSettings,
  checkoutState,
}: PuniPlanningRunRequirements & {
  readonly checkoutState: PuniCheckoutState;
}): PuniPlanningRunServices {
  const locate = (root: string) => {
    const state = checkoutRegistry.locate(root);
    if (state.type !== 'system-state') {
      refuseCall(`${state.root} is a ${state.type} repository; run from the system-state one`);
    }
    const records = checkoutRegistry.resolve(state, 'system-records');
    const place = (
      { registry }: PuniRepository,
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
  /**
   * Refuses a checkout of the `type` repository whose remote is not the repository `puni.json`
   * registers for it.
   */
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
    <Values extends PuniWithAcceptance>(definition: PuniSettingsDefinition<Values>) =>
    (cwd: string, given: PuniPlanningPinInput): PuniPlanningPin<Values> =>
      inCall(() => {
        const { state, places } = locate(cwd);
        const { rules } = state.registry;
        if (rules < planningKindsEpoch) {
          refuseCall(
            `puni.json pins rules epoch ${String(rules)}, and ${definition.workflow} files records of epoch ${String(planningKindsEpoch)}; pin that epoch first`,
          );
        }
        judgeRegistered('system-state', places.state);
        judgeRegistered('system-records', places.records);
        const { head, tree } = checkoutState.read(state.root);
        const settings = planningSettings.resolve({
          definition,
          root: state.root,
          commit: head,
          settings: given.settings,
          set: given.set,
        });
        const handed = handedAway(settings.values);
        if (handed.length > 0) {
          const tip = checkoutState.defaultTip(state.root, remote).commit;
          const [held, here] = [tip, head].map((commit) =>
            checkoutState.blobAt(state.root, commit, settings.source),
          );
          if (held === undefined || held !== here) {
            refuseCall(
              `${settings.source} would ${handed.join(' and ')}, and the default branch of ${remote} does not hold it as the commit ${head} does; push and merge it first`,
            );
          }
        }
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
