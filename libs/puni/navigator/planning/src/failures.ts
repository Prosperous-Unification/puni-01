import { defineException } from 'application-exception';

/** What a run must know of a checkout cannot be read. */
export const PuniCheckoutStateUnreadable = defineException({
  tag: 'puni/navigator-planning/CheckoutStateUnreadable',
  message: ({ doing, reason }: { readonly doing: string; readonly reason: string }) =>
    `cannot ${doing}: ${reason}`,
});
