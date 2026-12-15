import type { ComponentProps } from 'react';
import { joinClasses } from './classes';

export type PuniInputProps = ComponentProps<'input'>;

export const inputClasses =
  'h-9 w-full rounded-md border border-puni-line bg-puni-surface px-3 text-sm text-puni-ink outline-none focus:border-puni-accent aria-invalid:border-puni-danger disabled:opacity-50';

export function PuniInput({ className, ...props }: PuniInputProps) {
  return <input className={joinClasses(inputClasses, className)} {...props} />;
}
