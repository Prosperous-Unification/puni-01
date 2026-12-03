import type { RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { Commands } from '@puni-monorepo/shared-command';
import type {
  Inspection,
  InspectionReply,
  InspectionStart,
} from '@puni-monorepo/shared-inspection';
import type { Service, Services } from '@puni-monorepo/shared-service';
import type { Advanced, AdvanceInput } from './advance';
import type { AnswerEntry, OwnerEntry } from './answer-entries';
import type { InspectionNext } from './next';

/** A new inspection, and what its first node is shown. */
export interface InspectionStarted {
  readonly inspection: Inspection;
  readonly next: InspectionNext;
}

/** A parsed `inspection advance` request: the JSON text of an {@link AdvanceInput}. */
export interface AdvanceRequest {
  readonly kind: 'navigator inspection advance';
  readonly input: string;
}

/** A parsed `inspection answer` request: the run and one thing its owner said. */
export interface AnswerRequest {
  readonly kind: 'navigator inspection answer';
  readonly state: string;
  readonly id: string;
  readonly ticket: number;
  readonly question?: string | undefined;
  readonly version?: number | undefined;
  readonly choice?: string | undefined;
  readonly other?: string | undefined;
  readonly note?: string | undefined;
  readonly defer: boolean;
  readonly finish?: 'proceed' | 'reject' | 'abandon' | undefined;
  readonly reason?: string | undefined;
}

/** An `inspection answer` call's input: the run's state file, whose answers file is beside it. */
export interface AnswerInput {
  readonly state: string;
  readonly entry: OwnerEntry;
}

/**
 * What `inspection answer` answers: whether the entry is new, and the reply the interview takes,
 * which holds everything in the file that may be kept.
 */
export interface AnswerTaken {
  readonly added: boolean;
  readonly reply: InspectionReply['interview'];
}

/** The answers file of each run, a line of JSON an entry, by absolute path. */
export interface AnswersFiles {
  /**
   * The entries of the file at `path`, oldest first; none where there is no file.
   *
   * @throws AnswersFileUnusable when it cannot be read or a line is no entry.
   */
  read(path: string): readonly AnswerEntry[];
  /**
   * What `work` answers of the file at `path`, given its entries and a way to add one after them. No
   * other process changes the file meanwhile.
   *
   * @throws AnswersFileUnusable when it cannot be read or written.
   */
  update<Answer>(
    path: string,
    work: (entries: readonly AnswerEntry[], add: (entry: AnswerEntry) => void) => Answer,
  ): Answer;
}

/** What the answers of the inspection module need. */
export interface InspectionRequirements {
  readonly answersFiles: AnswersFiles;
  readonly checkoutRegistry: RepositoryRegistryResource;
}

/** The leaves of the inspection group, by command path. */
export interface InspectionLeaves {
  readonly 'navigator inspection advance': {
    readonly request: AdvanceRequest;
    readonly input: AdvanceInput;
    readonly output: Advanced;
  };
  readonly 'navigator inspection answer': {
    readonly request: AnswerRequest;
    readonly input: AnswerInput;
    readonly output: AnswerTaken;
  };
}

/** The commands of the inspection group, as the command line runs them. */
export type InspectionCommands = Commands<InspectionLeaves>;

/**
 * The answers file of a run: its state file, beside which it is, and the directories whose paths the
 * run's documents may not name.
 */
export interface AnswersInput {
  readonly state: string;
  readonly roots: readonly string[];
}

/** What an answers file is marked with before the run asks: the newest ticket it shows, where it shows one. */
export interface PinInput extends AnswersInput {
  readonly ticket?: number | undefined;
}

/** What closes an answers file: the ticket whose finish the run takes, and the reply that came with it. */
export interface CloseInput extends AnswersInput {
  readonly ticket: number;
  readonly reply: InspectionReply['interview'];
}

/**
 * Everything a run's owner said in time, as one reply without a finish that was taken; and the last
 * ticket whose finish was taken, 0 for none, with that finish where it may be kept.
 */
export interface AnswersKept {
  readonly reply: InspectionReply['interview'];
  readonly finished: number;
  readonly finish?: InspectionReply['interview']['finish'];
}

/** What the services of a run take and answer. Only workflows call them; none is a command. */
export interface InspectionOperations {
  readonly 'navigator inspection answers': {
    readonly input: AnswersInput;
    readonly output: AnswersKept;
  };
  readonly 'navigator inspection close': {
    readonly input: CloseInput;
    readonly output: AnswersKept;
  };
  readonly 'navigator inspection pin': {
    readonly input: PinInput;
    readonly output: { readonly added: boolean };
  };
  readonly 'navigator inspection start': {
    readonly input: InspectionStart;
    readonly output: InspectionStarted;
  };
}

/** The services of {@link InspectionOperations}, by path. */
export type InspectionRunServices = {
  readonly [Path in keyof InspectionOperations]: Service<
    InspectionOperations[Path]['input'],
    InspectionOperations[Path]['output']
  >;
};

/** What the inspection module exports: the services of its leaves and of runs, by path. */
export interface InspectionExports {
  readonly navigatorInspectionServices: Services<InspectionLeaves>;
  readonly navigatorInspectionRunServices: InspectionRunServices;
}
