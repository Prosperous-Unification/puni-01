import type { ComponentProps } from 'react';
import { joinClasses } from './classes';

export type PuniButtonProps = ComponentProps<'button'> & {
  readonly variant?: 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'link';
  readonly size?: 'default' | 'sm' | 'lg';
};

const variants: Readonly<Record<NonNullable<PuniButtonProps['variant']>, string>> = {
  default: 'bg-puni-accent text-puni-accent-ink hover:opacity-90',
  secondary: 'bg-puni-line text-puni-ink hover:opacity-90',
  outline: 'border border-puni-line bg-puni-surface text-puni-ink hover:bg-puni-canvas',
  ghost: 'text-puni-ink hover:bg-puni-canvas',
  destructive: 'bg-puni-danger text-puni-danger-ink hover:opacity-90',
  link: 'text-puni-accent underline-offset-4 hover:underline',
};

const sizes: Readonly<Record<NonNullable<PuniButtonProps['size']>, string>> = {
  default: 'h-9 px-4 text-sm',
  sm: 'h-8 px-3 text-xs',
  lg: 'h-10 px-6 text-base',
};

export function PuniButton({
  variant = 'default',
  size = 'default',
  type = 'button',
  className,
  ...props
}: PuniButtonProps) {
  return (
    <button
      type={type}
      className={joinClasses(
        'inline-flex items-center justify-center gap-2 rounded-md font-medium transition',
        'disabled:pointer-events-none disabled:opacity-50',
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  );
}
