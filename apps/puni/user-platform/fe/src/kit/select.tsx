import type { ComponentProps } from 'react';
import { joinClasses } from './classes';
import { inputClasses } from './input';

export type PuniSelectProps = Omit<ComponentProps<'select'>, 'children'> & {
  readonly options: readonly { readonly value: string; readonly label: string }[];
};

export function PuniSelect({ options, className, ...props }: PuniSelectProps) {
  return (
    <select className={joinClasses(inputClasses, className)} {...props}>
      {options.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}
