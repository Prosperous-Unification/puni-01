import { isAbsolute, relative, resolve } from 'node:path';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  type PuniStressSdk,
  type PuniStressSubject,
  recordedSubject,
  readStressRecord,
  type PuniRepositoryPlace,
  repositoryPlaces,
} from './stress';
import { PuniReviewRefused } from './failures';

const revisionWord = /^(?:[^\s.]\S*\.{2,3}\S+|[0-9a-f]{7,40})$/u;

/** A goal that merely mentions a file is not code: every word must be a path, a commit id or a range. */
function codeIn(
  subject: string,
  places: readonly PuniRepositoryPlace[],
  exists: (path: string) => boolean,
): string | undefined {
  const code = (text: string) => {
    const recorded = recordedSubject(text, places, exists);
    return 'text' in recorded && recorded.text.startsWith('code: ')
      ? recorded.text.slice('code: '.length)
      : undefined;
  };
  const fromCheckout = (word: string) => {
    const root = places[0]?.root;
    if (root === undefined || isAbsolute(word)) return undefined;
    const way = relative(root, resolve(root, word));
    if (way === '..' || way.startsWith('../') || !exists(resolve(root, word))) return undefined;
    return way === '' ? '.' : way;
  };
  const whole = code(subject);
  if (whole !== undefined) return whole;
  const words = subject
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== '');
  const named = words.map((word) =>
    revisionWord.test(word) ? word : (code(word) ?? fromCheckout(word)),
  );
  return words.length > 0 && named.every((each) => each !== undefined)
    ? named.join(', ')
    : undefined;
}

// The subject a stress review reads, refused when it is code, which another template reviews.
export function stressSubject(
  puni: Pick<PuniStressSdk, 'checkoutRegistry' | 'fileSystem' | 'checkoutFiles'>,
  subject: string,
  env: PuniServiceCallEnv,
  { save }: { readonly save: boolean },
): PuniStressSubject {
  const places = repositoryPlaces(puni.checkoutRegistry, env);
  const exists = (path: string) => puni.fileSystem.exists(path);
  const code = codeIn(subject, places, exists);
  if (code !== undefined) {
    throw new PuniReviewRefused({
      details: {
        reason: `the stress template is not for code, and the subject is code: ${code}; review code with another template, such as code-quality`,
      },
    });
  }
  const recorded = recordedSubject(subject, places, exists);
  if ('problem' in recorded) {
    if (!save) return subject;
    throw new PuniReviewRefused({ details: { reason: recorded.problem } });
  }
  return (
    readStressRecord(recorded.text, places, puni.checkoutFiles) ?? (save ? recorded.text : subject)
  );
}
