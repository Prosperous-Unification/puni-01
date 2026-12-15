import type { ComponentProps } from 'react';
import { joinClasses } from './classes';

export type PuniSeparatorProps = ComponentProps<'div'> & {
  readonly orientation?: 'horizontal' | 'vertical';
};

export function PuniSeparator({
  orientation = 'horizontal',
  className,
  ...props
}: PuniSeparatorProps) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={joinClasses(
        'shrink-0 bg-puni-line',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        className,
      )}
      {...props}
    />
  );
}
