import type { ReactNode } from 'react';
import { navigate } from '../../navigation';

/** A link to another of the fe's pages, which opens it without loading the app again. */
export function PuniPageLink({
  to,
  children,
}: {
  readonly to: string;
  readonly children: ReactNode;
}) {
  return (
    <a
      href={to}
      onClick={(event) => {
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}
