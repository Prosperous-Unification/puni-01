import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PuniPageRootMissing } from './failures';
import { PuniShell } from './shell';

const root = document.getElementById('root');
if (root === null) throw new PuniPageRootMissing({ details: {} });
createRoot(root).render(
  <StrictMode>
    <PuniShell />
  </StrictMode>,
);
