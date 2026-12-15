import type { ComponentProps, ReactNode } from 'react';
import { joinClasses } from './classes';

export type PuniAlertProps = Omit<ComponentProps<'div'>, 'title'> & {
  readonly variant?: 'default' | 'destructive';
  readonly title?: ReactNode;
};

const variants: Readonly<Record<NonNullable<PuniAlertProps['variant']>, string>> = {
  default: 'border-puni-line bg-puni-surface text-puni-ink',
  destructive: 'border-puni-danger bg-puni-danger-surface text-puni-danger',
};

export function PuniAlert({
  variant = 'default',
  title,
  className,
  children,
  ...props
}: PuniAlertProps) {
  return (
    <div
      role={variant === 'destructive' ? 'alert' : 'status'}
      className={joinClasses('rounded-md border px-4 py-3 text-sm', variants[variant], className)}
      {...props}
    >
      {title !== undefined && <p className="font-medium">{title}</p>}
      {children}
    </div>
  );
}
