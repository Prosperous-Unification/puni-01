import { useEffect } from 'react';
import { PuniAlert, PuniSeparator } from './kit';
import { usePathname } from './navigation';
import { findPage } from './router';

export function PuniShell() {
  const page = findPage(usePathname());
  useEffect(() => {
    document.title = page === undefined ? 'PUNI' : `${page.title} · PUNI`;
  }, [page]);
  return (
    <div className="min-h-screen">
      <header className="px-6 py-4">
        <a href="/" className="font-semibold">
          PUNI
        </a>
      </header>
      <PuniSeparator />
      <main className="mx-auto flex max-w-md flex-col gap-6 px-6 py-10">
        {page === undefined ? (
          <PuniAlert variant="destructive" title="No such page" />
        ) : (
          <page.render />
        )}
      </main>
    </div>
  );
}
