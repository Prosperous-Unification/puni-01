import { explainDefect, type RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { serviceOf } from '@puni-monorepo/shared-service';
import type {
  CreateInput,
  ExecInput,
  RemoveInput,
  ResourceWorktreesResource,
  Resources,
  ResourcesOutcome,
  ResourcesServices,
} from './contract';
import {
  ResourceExists,
  ResourceGitFailed,
  ResourceNameRefused,
  ResourceNotDisposable,
  ResourceUnknown,
} from './failures';

/**
 * The {@link Resources}. The system-state repository is the one the nearest `puni.json` at or
 * above `cwd` names, and its resources live under its main worktree, so a command run inside a
 * resource sees the same resources. A refused name, a taken name or branch, an unknown resource,
 * a removal that would lose work and an empty command are `refused`; a registry or checkout that
 * cannot be found, and git failing, are `failed`, a defect's reason ending in `; fix: <remedy>`.
 * Anything else propagates.
 */
export function createResources({
  checkoutRegistry,
  resourceWorktrees,
}: {
  checkoutRegistry: RepositoryRegistryResource;
  resourceWorktrees: ResourceWorktreesResource;
}): Resources {
  const inMain = <Done>(cwd: string, work: (main: string) => Done): ResourcesOutcome<Done> => {
    try {
      const state = checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-state');
      return { kind: 'done', done: work(resourceWorktrees.findMain(state.root)) };
    } catch (caught) {
      if (
        caught instanceof ResourceNameRefused ||
        caught instanceof ResourceExists ||
        caught instanceof ResourceUnknown ||
        caught instanceof ResourceNotDisposable
      ) {
        return { kind: 'refused', reason: caught.message };
      }
      if (caught instanceof ResourceGitFailed) return { kind: 'failed', reason: caught.message };
      const reason = explainDefect(caught);
      if (reason === undefined) throw caught;
      return { kind: 'failed', reason };
    }
  };
  return {
    create: (cwd, name, from) => inMain(cwd, (main) => resourceWorktrees.create(main, name, from)),
    list: (cwd) => inMain(cwd, (main) => resourceWorktrees.list(main)),
    exec(cwd, name, command) {
      if (command.length === 0) {
        return { kind: 'refused', reason: `give the command to run in resource ${name}` };
      }
      return inMain(cwd, (main) =>
        resourceWorktrees.run(resourceWorktrees.find(main, name).path, command),
      );
    },
    remove: (cwd, name, force) =>
      inMain(cwd, (main) => resourceWorktrees.remove(main, name, force)),
  };
}

/** What a resources service needs: the resources capability it runs. */
interface ResourcesServiceRequirements {
  readonly resources: Resources;
}

/**
 * The service `dash resources create` runs. Like every resources service it is named by its
 * command path and finds the system-state repository from the call's workspace root.
 */
export function createCreateService({
  resources,
}: ResourcesServiceRequirements): ResourcesServices['dashResourcesCreateService'] {
  return serviceOf('dash resources create', (root, input: CreateInput) =>
    resources.create(root, input.name, input.from),
  );
}

/** The service `dash resources list` runs, as {@link createCreateService} says. */
export function createListService({
  resources,
}: ResourcesServiceRequirements): ResourcesServices['dashResourcesListService'] {
  return serviceOf('dash resources list', (root) => resources.list(root));
}

/** The service `dash resources exec` runs, attached to this terminal. */
export function createExecService({
  resources,
}: ResourcesServiceRequirements): ResourcesServices['dashResourcesExecService'] {
  return serviceOf('dash resources exec', (root, input: ExecInput) =>
    resources.exec(root, input.name, input.command),
  );
}

/** The service `dash resources remove` runs, as {@link createCreateService} says. */
export function createRemoveService({
  resources,
}: ResourcesServiceRequirements): ResourcesServices['dashResourcesRemoveService'] {
  return serviceOf('dash resources remove', (root, input: RemoveInput) =>
    resources.remove(root, input.name, input.force),
  );
}
