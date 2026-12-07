/** A criterion points are found by. */
export interface PuniWorkflowPointCriterion {
  readonly id: string;
  readonly goal: string;
}

/** What a plan's stress test judges it by. */
export const planCriteria: readonly PuniWorkflowPointCriterion[] = [
  { id: 'fits-the-facts', goal: 'Nothing contradicts the code, the docs or the records.' },
  { id: 'says-its-assumptions', goal: 'Everything it relies on is said.' },
  { id: 'leaves-nothing-undecided', goal: 'No choice that changes the outcome is left open.' },
  { id: 'delivers-the-goal', goal: 'Everything in scope is delivered, and nothing else.' },
  { id: 'can-be-proved', goal: 'The evidence of each piece of work would show its outcome.' },
  { id: 'can-be-ordered', goal: 'No dependency is missing, false or hidden.' },
  { id: 'survives-failure', goal: 'Work that stops half way leaves nothing broken or lost.' },
];
