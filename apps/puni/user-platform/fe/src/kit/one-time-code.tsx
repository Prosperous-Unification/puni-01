import type { ComponentProps } from 'react';
import { joinClasses } from './classes';
import { inputClasses } from './input';

export type PuniOneTimeCodeProps = Omit<
  ComponentProps<'input'>,
  'value' | 'onChange' | 'maxLength' | 'type'
> & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** How many digits the code has. */
  readonly length?: number;
};

export function PuniOneTimeCode({
  value,
  onChange,
  length = 6,
  className,
  ...props
}: PuniOneTimeCodeProps) {
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern={`\\d{${String(length)}}`}
      maxLength={length}
      value={value}
      onChange={(event) => {
        onChange(event.target.value.replace(/\D/gu, '').slice(0, length));
      }}
      className={joinClasses(inputClasses, 'font-mono tracking-[0.5em]', className)}
      {...props}
    />
  );
}
