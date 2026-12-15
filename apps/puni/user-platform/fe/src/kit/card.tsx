import type { ComponentProps, ReactNode } from 'react';
import { joinClasses } from './classes';

export type PuniCardProps = Omit<ComponentProps<'section'>, 'title'> & {
  readonly title?: ReactNode;
  readonly description?: ReactNode;
};

export function PuniCard({ title, description, className, children, ...props }: PuniCardProps) {
  return (
    <section
      className={joinClasses(
        'flex flex-col gap-4 rounded-lg border border-puni-line bg-puni-surface p-6 shadow-sm',
        className,
      )}
      {...props}
    >
      {(title !== undefined || description !== undefined) && (
        <header className="flex flex-col gap-1">
          {title !== undefined && <h1 className="text-lg font-semibold">{title}</h1>}
          {description !== undefined && <p className="text-sm text-puni-muted">{description}</p>}
        </header>
      )}
      {children}
    </section>
  );
}
