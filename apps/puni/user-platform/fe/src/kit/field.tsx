import { type ReactNode, useId } from 'react';

export interface PuniFieldProps {
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  /** What is wrong with the value, shown in place of the hint. */
  readonly problem?: ReactNode;
  /** The control, given the id the label points at. */
  readonly children: (id: string) => ReactNode;
}

export function PuniField({ label, hint, problem, children }: PuniFieldProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-puni-ink">
        {label}
      </label>
      {children(id)}
      {problem === undefined ? (
        hint !== undefined && <p className="text-xs text-puni-muted">{hint}</p>
      ) : (
        <p role="alert" className="text-xs text-puni-danger">
          {problem}
        </p>
      )}
    </div>
  );
}
