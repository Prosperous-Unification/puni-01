import { expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PuniButton } from './button';

/** The element PuniButton hands its slot, as the slot merges it: the child's props. */
function slottedChild(element: ReactElement): Record<string, unknown> {
  const slot = element as ReactElement<{ children: ReactElement<Record<string, unknown>> }>;
  return slot.props.children.props;
}

test('[p20] a disabled link keeps out of the tab order and its own action never runs', () => {
  const ran: string[] = [];
  const link = (
    <PuniButton asChild disabled>
      <a href="#settings" tabIndex={0} onClick={() => ran.push('child action')}>
        Settings
      </a>
    </PuniButton>
  );
  const cancelled: string[] = [];
  const onClick = slottedChild(PuniButton(link.props as never))['onClick'] as (
    event: unknown,
  ) => void;
  onClick({
    preventDefault: () => cancelled.push('default'),
    stopPropagation: () => cancelled.push('propagation'),
  });
  const markup = renderToStaticMarkup(link);
  expect({
    ariaDisabled: markup.includes('aria-disabled="true"'),
    tabIndex: /tabindex="-1"/u.test(markup) && !/tabindex="0"/u.test(markup),
    disabledAttribute: / disabled=""/u.test(markup),
    cancelled,
    ran,
  }).toEqual({
    ariaDisabled: true,
    tabIndex: true,
    disabledAttribute: false,
    cancelled: ['default', 'propagation'],
    ran: [],
  });
});

test('[p20] a disabled slotted submit button keeps its native disabled attribute', () => {
  const markup = renderToStaticMarkup(
    <PuniButton asChild disabled>
      <button type="submit">Send</button>
    </PuniButton>,
  );
  expect({
    disabled: / disabled=""/u.test(markup),
    ariaDisabled: markup.includes('aria-disabled="'),
  }).toEqual({ disabled: true, ariaDisabled: false });
});

test('[p20] a disabled slotted submit button stays disabled over its own disabled false', () => {
  const markup = renderToStaticMarkup(
    <PuniButton asChild disabled>
      <button type="submit" disabled={false}>
        Send
      </button>
    </PuniButton>,
  );
  expect(/ disabled=""/u.test(markup)).toBe(true);
});

test('[p20] a disabled native button keeps its disabled attribute', () => {
  const markup = renderToStaticMarkup(<PuniButton disabled>Saving</PuniButton>);
  expect(/ disabled=""/u.test(markup)).toBe(true);
});

test('[p20] the destructive button keeps an opaque surface at rest, in dark mode and on hover', () => {
  const markup = renderToStaticMarkup(<PuniButton variant="destructive">Delete</PuniButton>);
  const translucent = markup.match(/(?:dark:|hover:)*bg-destructive\/\d+/gu) ?? [];
  expect({ opaque: markup.includes('bg-destructive '), translucent }).toEqual({
    opaque: true,
    translucent: [],
  });
});
