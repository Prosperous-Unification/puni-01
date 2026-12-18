import { cva } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type * as React from 'react';
import { cloneElement, isValidElement } from 'react';
import { cn } from '../lib/cn';

/** What the button takes beside the attributes of a `<button>` element. */
export interface PuniButtonProps {
  /** What the button does, from the main action of a view to a link that only reads as one. */
  variant?: 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
  /** The button's height and padding; the icon sizes make a square button for an icon alone. */
  size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg';
  /**
   * Renders the one child element, such as a link, in the button's place, with the button's
   * classes and props merged into it.
   */
  asChild?: boolean;
  disabled?: boolean;
  /** What the button does in a form: `submit` sends it, `reset` clears it, `button` neither. */
  type?: 'button' | 'submit' | 'reset';
  onClick?: React.MouseEventHandler;
  /** Classes added to the button's own; where two Tailwind utilities conflict, these win. */
  className?: string;
  children?: React.ReactNode;
}

type PuniButtonVariant = NonNullable<PuniButtonProps['variant']>;

type PuniButtonSize = NonNullable<PuniButtonProps['size']>;

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        destructive:
          'bg-destructive text-destructive-foreground hover:ring-2 hover:ring-destructive/30 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40',
        outline:
          'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        ghost: 'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        link: 'text-primary underline-offset-4 hover:underline',
      } satisfies Record<PuniButtonVariant, string>,
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5',
        lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
        icon: 'size-9',
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-8',
        'icon-lg': 'size-10',
      } satisfies Record<PuniButtonSize, string>,
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/**
 * The kit's button, added from shadcn's new-york style on Radix. Its looks, the classes of each
 * variant and size, are stand-ins, neutral until the owner approves mockups; a later plan sets
 * them here, in this file alone.
 */
export function PuniButton({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  disabled,
  onClick,
  children,
  ...props
}: PuniButtonProps & Omit<React.ComponentProps<'button'>, keyof PuniButtonProps>) {
  const Root = asChild ? Slot.Root : 'button';
  const shared = {
    'data-slot': 'button',
    'data-variant': variant,
    'data-size': size,
    className: cn(buttonVariants({ variant, size, className })),
    ...props,
  };
  if (asChild && disabled === true && isValidElement(children)) {
    // Slot lets the child's own props win, so the disabled state goes on the child itself.
    const forced = nativelyDisabled(children) ? { disabled: true } : inertChild;
    return <Slot.Root {...shared}>{cloneElement(children, forced)}</Slot.Root>;
  }

  return (
    <Root {...shared} disabled={disabled} onClick={onClick}>
      {children}
    </Root>
  );
}

/** The elements whose own disabled attribute the browser enforces, given it when slotted. */
const nativelyDisabledTags = new Set(['button', 'input', 'select', 'textarea', 'fieldset']);

function nativelyDisabled(child: React.ReactElement): boolean {
  return typeof child.type === 'string' && nativelyDisabledTags.has(child.type);
}

/**
 * What a disabled slotted child, such as a link, is given over its own props: it leaves the tab
 * order and its clicks, Enter's among them, are cancelled before its own handler can act.
 */
const inertChild = {
  'aria-disabled': true,
  tabIndex: -1,
  onClick: (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  },
} as const;
