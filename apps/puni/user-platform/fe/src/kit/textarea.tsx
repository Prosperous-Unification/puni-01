import type { ComponentProps } from 'react';
import { joinClasses } from './classes';
import { inputClasses } from './input';

export type PuniTextareaProps = ComponentProps<'textarea'>;

export function PuniTextarea({ className, ...props }: PuniTextareaProps) {
  return (
    <textarea className={joinClasses(inputClasses, 'h-32 py-2 font-mono', className)} {...props} />
  );
}
