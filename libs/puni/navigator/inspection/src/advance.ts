import {
  type Inspection,
  type InspectionNode,
  inspectionReplies,
  type InspectionTarget,
  readInspection,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import {
  judgeInspectionDocument,
  judgeStamp,
  type StoredStamp,
} from '@puni-monorepo/shared-records';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import { takeAsk, takeAssess, takeConclude, takeReassess } from './agent-replies';
import { assumeTheRest, recordValuesOf, settle } from './closing';
import { takeInterview } from './interview';
import { type InspectionNext, nextOf } from './next';
import { addNotice, type Step, type Turn } from './step';
import { openTicket } from './ticket';

/**
 * One reply to take: an `Inspection`, the reply, its `StoredStamp` without an id, and the time as an
 * ISO 8601 instant. All of it is checked, since a workflow's state or a command line gives it.
 */
export interface AdvanceInput {
  readonly inspection: unknown;
  readonly reply: unknown;
  readonly stamp: unknown;
  readonly at: unknown;
}

/** The next inspection and where it leads, or everything the reply must change. */
export type Advanced =
  | { readonly kind: 'advanced'; readonly inspection: Inspection; readonly next: InspectionNext }
  | { readonly kind: 'refused'; readonly problems: readonly string[] };

/** What no change to a reply can mend: the inspection, its stamp or the time is wrong. */
export interface AdvanceFault {
  readonly kind: 'fault';
  readonly reason: string;
}

const instant = type('string.date.iso');

/** What `reply`, checked against its node's schema, makes of `inspection`. */
function take(node: InspectionNode, inspection: Inspection, reply: unknown, turn: Turn): Step {
  const refuse = (errors: type.errors): Step => ({ problems: [errors.summary] });
  switch (node) {
    case 'ask': {
      const read = inspectionReplies.ask(reply);
      return read instanceof type.errors ? refuse(read) : takeAsk(inspection, read, turn);
    }
    case 'assess': {
      const read = inspectionReplies.assess(reply);
      return read instanceof type.errors ? refuse(read) : takeAssess(inspection, read, turn);
    }
    case 'interview': {
      const read = inspectionReplies.interview(reply);
      return read instanceof type.errors ? refuse(read) : takeInterview(inspection, read, turn);
    }
    case 'reassess': {
      const read = inspectionReplies.reassess(reply);
      return read instanceof type.errors ? refuse(read) : takeReassess(inspection, read, turn);
    }
    case 'conclude': {
      const read = inspectionReplies.conclude(reply);
      return read instanceof type.errors ? refuse(read) : takeConclude(inspection, read);
    }
  }
}

/** `inspection` with `stamp` kept, and a notice when the checkout is not as it was pinned. */
function keepStamp(inspection: Inspection, stamp: StoredStamp): Inspection {
  const { document, work } = inspection;
  const kept = { ...document, stamps: [...document.stamps, stamp] };
  const same = (left: string, right: string) => left.startsWith(right) || right.startsWith(left);
  if (same(stamp.head, document.commit) && stamp.tree === document.tree) {
    return { document: kept, work };
  }
  const text = `the checkout is at ${stamp.head} with the working tree ${stamp.tree}, not as pinned`;
  const known = document.notices.some((notice) => notice.kind === 'moved' && notice.text === text);
  return { document: known ? kept : addNotice(kept, { kind: 'moved', text }), work };
}

/** `step` once its target is reached: a ticket opened, what is left assumed, the record's values made. */
function enter(
  { document, work, to }: Extract<Step, { to: InspectionTarget }>,
  at: string,
  settings: InspectSettings,
): Inspection {
  const isClosing =
    to === 'conclude' || (to === 'file' && document.decision?.verdict !== 'abandon');
  const opened = to === 'interview' ? openTicket(document, at, settings) : document;
  const reached = isClosing ? assumeTheRest(opened) : opened;
  const settled = settle(reached, at, settings);
  const record = to === 'file' ? { record: work.record ?? recordValuesOf(settled) } : {};
  return { document: settled, work: { ...work, ...record, next: to } };
}

/**
 * Takes one reply: judges it, and answers the next inspection and where it leads. It decides every
 * route and reads nothing, so the same input always has the same answer.
 */
export function advance({
  inspection: given,
  reply,
  stamp: givenStamp,
  at: givenAt,
}: AdvanceInput): Advanced | AdvanceFault {
  const fault = (reason: string): AdvanceFault => ({ kind: 'fault', reason });
  const read = readInspection(given);
  if ('problem' in read) return fault(`the inspection cannot be read: ${read.problem}`);
  const { inspection, settings } = read;
  const node = inspection.work.next;
  if (node === 'file') return fault('the inspection takes no more replies: it is to be filed');
  const id = `S${String(inspection.document.stamps.length + 1)}`;
  const stamped = judgeStamp({ ...(isRecord(givenStamp) ? givenStamp : {}), id });
  if ('problem' in stamped) return fault(`the stamp cannot be used: ${stamped.problem}`);
  const { stamp } = stamped;
  if (stamp.node !== node) return fault(`the reply is of ${stamp.node}; the next is of ${node}`);
  const at = instant(givenAt);
  if (at instanceof type.errors) return fault(`the time cannot be used: ${at.summary}`);
  const kept = keepStamp(inspection, stamp);
  const step = take(node, kept, reply, { stamp, at, settings });
  if ('problems' in step) return { kind: 'refused', problems: step.problems };
  const reached = enter(step, at, settings);
  const judged = judgeInspectionDocument(reached.document);
  if ('problem' in judged) return fault(`the next document is invalid: ${judged.problem}`);
  return { kind: 'advanced', inspection: reached, next: nextOf(reached, settings) };
}
