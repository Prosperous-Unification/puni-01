import { expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PuniButton } from './button';

/** The props PuniButton hands the element it renders. */
function renderedProps(element: ReactElement): Record<string, unknown> {
  return (element as ReactElement<Record<string, unknown>>).props;
}

test('[p20] a disabled link is out of the tab order and Enter or a click does not follow it', () => {
  const link = PuniButton({
    asChild: true,
    disabled: true,
    children: <a href="#settings">Settings</a>,
  });
  const props = renderedProps(link);
  const cancelled: string[] = [];
  const onClick = props['onClick'] as (event: unknown) => void;
  onClick({
    preventDefault: () => cancelled.push('default'),
    stopPropagation: () => cancelled.push('propagation'),
  });
  const markup = renderToStaticMarkup(link);
  expect({
    ariaDisabled: markup.includes('aria-disabled="true"'),
    tabIndex: markup.includes('tabindex="-1"'),
    disabledAttribute: / disabled=""/u.test(markup),
    cancelled,
  }).toEqual({
    ariaDisabled: true,
    tabIndex: true,
    disabledAttribute: false,
    cancelled: ['default', 'propagation'],
  });
});

test('[p20] a disabled native button keeps its disabled attribute and no click guard', () => {
  const props = renderedProps(PuniButton({ disabled: true, children: 'Saving' }));
  expect({ disabled: props['disabled'], onClick: props['onClick'] }).toEqual({
    disabled: true,
    onClick: undefined,
  });
});

test('[p20] the destructive button paints an opaque surface in both palettes', () => {
  const markup = renderToStaticMarkup(<PuniButton variant="destructive">Delete</PuniButton>);
  const translucent = markup.match(/(?<=[\s"])(?:dark:)?bg-destructive\/\d+/gu) ?? [];
  expect({ opaque: markup.includes('bg-destructive '), translucent }).toEqual({
    opaque: true,
    translucent: [],
  });
});
