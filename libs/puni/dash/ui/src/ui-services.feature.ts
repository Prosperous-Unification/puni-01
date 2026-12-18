import { resolve } from 'node:path';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import type { PuniAttachedProcessOutcome } from '@puni-monorepo/shared-command';
import { describeCause } from '@puni-monorepo/shared-failures';
import {
  defectCall,
  defectToolUnstarted,
  type PuniServiceTable,
  PuniToolUnstarted,
  refuseCall,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type {
  PuniBrowserTestsResource,
  PuniDesignAppResource,
  PuniKitWorkspaceResource,
  PuniUiCommandSignatures,
  PuniUiRequirements,
} from './contract';
import {
  PuniUiBrowserTestsAbsent,
  PuniUiComponentExists,
  PuniUiComponentNameRefused,
  PuniUiComponentNotAdded,
  PuniUiDesignAppAbsent,
  PuniUiImportsUnlinked,
  PuniUiKitAbsent,
  PuniUiKitCopyFailed,
  PuniUiManifestInvalid,
  PuniUiProjectUnknown,
} from './failures';

const refusals = [
  PuniUiComponentNameRefused,
  PuniUiKitAbsent,
  PuniUiComponentExists,
  PuniUiDesignAppAbsent,
];

const defects = [
  PuniUiManifestInvalid,
  PuniUiComponentNotAdded,
  PuniUiImportsUnlinked,
  PuniUiKitCopyFailed,
  PuniUiProjectUnknown,
  PuniUiBrowserTestsAbsent,
  PuniToolUnstarted,
];

export function createUiServices({
  checkoutRegistry,
  kitWorkspace,
  browserTests,
  designApp,
}: {
  readonly checkoutRegistry: PuniUiRequirements['checkoutRegistry'];
  readonly kitWorkspace: PuniKitWorkspaceResource;
  readonly browserTests: PuniBrowserTestsResource;
  readonly designApp: PuniDesignAppResource;
}): PuniServiceTable<PuniUiCommandSignatures> {
  const inRepository = <Done>(cwd: string, work: (root: string) => Done): Done => {
    try {
      return work(checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-state').root);
    } catch (caught) {
      if (refusals.some((kind) => caught instanceof kind)) {
        return refuseCall(describeCause(caught), caught);
      }
      if (defects.some((kind) => caught instanceof kind)) {
        return defectCall(describeCause(caught), caught);
      }
      const reason = explainDefect(caught);
      if (reason === undefined) throw caught;
      return defectCall(reason, caught);
    }
  };
  const runBun = (cwd: string, work: (root: string) => PuniAttachedProcessOutcome) => {
    const ran = inRepository(cwd, work);
    return ran.kind === 'exited' ? ran : defectToolUnstarted('bun', ran.reason);
  };
  return {
    'dash ui add': serviceOf('dash ui add', (cwd, { component }) =>
      inRepository(cwd, (root) => {
        const files = kitWorkspace.generateComponent(root, component);
        kitWorkspace.relinkImports(root, files);
        return { files };
      }),
    ),
    'dash ui test-browser': serviceOf('dash ui test-browser', (cwd, { project }) =>
      runBun(cwd, (root) => browserTests.run(root, project)),
    ),
    'dash ui design-system': serviceOf('dash ui design-system', (cwd, { title, out }) =>
      runBun(cwd, (root) =>
        designApp.writeDesignSystem(root, {
          title,
          out: out === undefined ? undefined : resolve(cwd, out),
        }),
      ),
    ),
    'dash ui design-check': serviceOf('dash ui design-check', (cwd, { paths }) =>
      runBun(cwd, (root) => designApp.checkDesign(root, cwd, paths)),
    ),
  };
}
