import { defineException } from 'application-exception';

export const PuniCheckoutStateUnreadable = defineException({
  tag: 'puni/navigator-planning/CheckoutStateUnreadable',
  message: ({ doing, reason }: { readonly doing: string; readonly reason: string }) =>
    `cannot ${doing}: ${reason}`,
});
