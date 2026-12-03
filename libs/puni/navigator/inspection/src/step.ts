import type {
  Inspection,
  InspectionTarget,
  InspectionWork,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import type { InspectionDocument, StoredStamp } from '@puni-monorepo/shared-records';

/** The reply being taken: its kept stamp, the time, and the run's settings. */
export interface Turn {
  readonly stamp: StoredStamp;
  readonly at: string;
  readonly settings: InspectSettings;
}

/** What a reply makes of an inspection and where it leads, or everything wrong with it. */
export type Step =
  | {
      readonly document: InspectionDocument;
      readonly work: Omit<InspectionWork, 'next'>;
      readonly to: InspectionTarget;
    }
  | { readonly problems: readonly string[] };

/** A notice of an inspection. */
export type Notice = InspectionDocument['notices'][number];

/** Whether `notice` waits for the owner: it is open, and not one that is only recorded. */
function waits({ kind, closedBy }: Notice): boolean {
  return kind !== 'moved' && closedBy === undefined;
}

/** Whether anything waits for the owner. */
export function ownerIsWaitedFor({ notices }: InspectionDocument): boolean {
  return notices.some(waits);
}

/** `document` with the waiting notices that `closes` and that a ticket up to `ticket` showed closed by that ticket. */
export function closeNotices(
  document: InspectionDocument,
  ticket: number,
  closes: (notice: Notice) => boolean,
): InspectionDocument {
  return {
    ...document,
    notices: document.notices.map((notice) =>
      waits(notice) && notice.shown !== undefined && notice.shown <= ticket && closes(notice)
        ? { ...notice, closedBy: ticket }
        : notice,
    ),
  };
}

/** `document` with `notice` open. */
export function addNotice(document: InspectionDocument, notice: Notice): InspectionDocument {
  return { ...document, notices: [...document.notices, notice] };
}

/** `document` with the question `id` changed by `change`. */
export function changeQuestion(
  document: InspectionDocument,
  id: string,
  change: (
    question: InspectionDocument['questions'][number],
  ) => InspectionDocument['questions'][number],
): InspectionDocument {
  return {
    ...document,
    questions: document.questions.map((question) =>
      question.id === id ? change(question) : question,
    ),
  };
}

/** `value` without its `key`. */
export function without<Value extends object, Key extends keyof Value>(
  value: Value,
  key: Key,
): Omit<Value, Key> {
  const rest = { ...value };
  Reflect.deleteProperty(rest, key);
  return rest;
}

/** The number in an id such as `Q12`. */
export function ordinalOf(id: string): number {
  return Number(id.slice(1));
}

/** The work of `inspection` without its node. */
export function workOf({ work }: Inspection): Omit<InspectionWork, 'next'> {
  return {
    ...(work.asking === undefined ? {} : { asking: work.asking }),
    ...(work.record === undefined ? {} : { record: work.record }),
  };
}
