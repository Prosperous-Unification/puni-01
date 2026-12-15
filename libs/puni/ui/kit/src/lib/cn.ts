import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Joins class names as clsx does, then lets the last of two conflicting Tailwind utilities win, so
 * that a `className` given to a component overrides the component's own.
 */
export function cn(...inputs: readonly ClassValue[]): string {
  return twMerge(clsx(inputs));
}
