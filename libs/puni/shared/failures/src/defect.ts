import { corj } from './corj';

interface PuniDefectDetails {
  readonly rule: string;
  readonly path: string;
}

export type PuniDefectKind = abstract new (
  ...input: never[]
) => Error & { readonly details: PuniDefectDetails };

export interface PuniRuleFinding {
  readonly rule: string;
  readonly path: string;
  readonly about?: readonly string[] | undefined;
  readonly message: string;
  readonly remedy: string;
}

export function formatFinding(finding: PuniRuleFinding): string {
  return `${finding.rule} ${finding.path}: ${finding.message}; fix: ${finding.remedy}`;
}

export interface PuniDefectRemedy {
  readonly kind: PuniDefectKind;
  remedy(details: PuniDefectDetails): string;
}

export function remedyDefect<Kind extends PuniDefectKind>(
  kind: Kind,
  remedy: (details: InstanceType<Kind>['details']) => string,
): PuniDefectRemedy {
  return { kind, remedy };
}

export function findDefect(
  caught: unknown,
  remedies: readonly PuniDefectRemedy[],
): PuniRuleFinding | undefined {
  const known = remedies.find(({ kind }) => caught instanceof kind);
  if (known === undefined || !(caught instanceof known.kind)) return undefined;
  const { details } = caught;
  return {
    rule: details.rule,
    path: details.path,
    message: corj.scrubText(caught.message),
    remedy: known.remedy(details),
  };
}
