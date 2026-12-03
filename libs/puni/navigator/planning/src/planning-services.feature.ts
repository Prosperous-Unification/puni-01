import { type CheckoutFiles, explainDefect, type Repository } from '@puni-monorepo/shared-checkout';
import {
  inspectSettings,
  intentSettings,
  planSettings,
  type SettingsDefinition,
  SettingsRefused,
  SettingsUnreadable,
  type WithAcceptance,
} from '@puni-monorepo/shared-planning';
import { planningKindsEpoch } from '@puni-monorepo/shared-records';
import { defectCall, refuseCall, serviceOf } from '@puni-monorepo/shared-service';
import type {
  CheckoutState,
  LookInput,
  Pinned,
  PinInput,
  PlanningRunRequirements,
  PlanningRunServices,
  RunRepositories,
} from './contract';
import { CheckoutStateUnreadable } from './failures';

/** The remote a run fetches from and pushes to. */
const remote = 'origin';

/** What `work` answers; a failure it names is thrown as the call's. */
function inCall<Answer>(work: () => Answer): Answer {
  try {
    return work();
  } catch (caught) {
    if (caught instanceof SettingsRefused) return refuseCall(caught.message, caught);
    if (caught instanceof CheckoutStateUnreadable || caught instanceof SettingsUnreadable) {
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

/** Whether `files` shows a file at `path`. */
function holdsFile(files: CheckoutFiles, path: string): boolean {
  return files.isShown(path) && files.describe(path) === 'file';
}

/**
 * The {@link PlanningRunServices}. Each `pin` answers what a run of its workflow that starts here is pinned to, and
 * refuses a pair whose rules do not know the records it would file. `look` answers the checkout as
 * it is, and refuses one of other repositories than the run was pinned to. Both fail as
 * `CallDefective` where git, a remote or a file cannot be read.
 */
export function createPlanningServices({
  checkoutRegistry,
  checkoutFiles,
  planningSettings,
  checkoutState,
}: PlanningRunRequirements & { readonly checkoutState: CheckoutState }): PlanningRunServices {
  const locate = (root: string) => {
    const state = checkoutRegistry.locate(root);
    if (state.type !== 'system-state') {
      refuseCall(`${state.root} is a ${state.type} repository; run from the system-state one`);
    }
    const records = checkoutRegistry.resolve(state, 'system-records');
    const place = ({ registry }: Repository, type: 'system-state' | 'system-records', at: string) =>
      ({ root: at, remote, url: registry.repos[type].remote.url }) as const;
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
  const withBranches = ({ state, records }: ReturnType<typeof locate>['places']) => {
    const branchOf = (place: typeof state) => ({
      branch: checkoutState.defaultBranch(place.root, place.remote),
    });
    return {
      state: { ...state, ...branchOf(state) },
      records: { ...records, ...branchOf(records) },
    } satisfies RunRepositories;
  };
  const pin =
    <Values extends WithAcceptance>(definition: SettingsDefinition<Values>) =>
    (cwd: string, given: PinInput): Pinned<Values> =>
      inCall(() => {
        const { state, places } = locate(cwd);
        const { rules } = state.registry;
        if (rules < planningKindsEpoch) {
          refuseCall(
            `puni.json pins rules epoch ${String(rules)}, and ${definition.workflow} files records of epoch ${String(planningKindsEpoch)}; pin that epoch first`,
          );
        }
        const { head, tree } = checkoutState.read(state.root);
        const settings = planningSettings.resolve({
          definition,
          root: state.root,
          commit: head,
          settings: given.settings,
          set: given.set,
        });
        return { commit: head, tree, settings, repositories: withBranches(places) };
      });
  return {
    'navigator planning pin inspect': serviceOf(
      'navigator planning pin inspect',
      pin(inspectSettings),
    ),
    'navigator planning pin intent': serviceOf(
      'navigator planning pin intent',
      pin(intentSettings),
    ),
    'navigator planning pin plan': serviceOf('navigator planning pin plan', pin(planSettings)),
    'navigator planning look': serviceOf(
      'navigator planning look',
      (cwd, { repositories, commit, branches = false, sources = [] }: LookInput) =>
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
                const files = checkoutFiles.open(records.root, 'system-records');
                return (path) => holdsFile(files, path);
              }),
            ],
          };
        }),
    ),
  };
}
