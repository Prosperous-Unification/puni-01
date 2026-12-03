/** The version of the platform's import file an export writes: the lowest that holds a budget factor. */
export const wbsPlanVersion = 11;

/** What the project an export goes to is taken to have, unless its options say otherwise. */
export const projectDefaults = { budgetFactor: 1, timezone: 'UTC' } as const;

/** The largest budget factor the platform takes; the smallest is anything above 0. */
export const mostBudgetFactor = 1000;

/** Settings a plan says nothing of: no start date, no solution, the platform's plain scheduling. */
export const neutralSettings = {
  restricted: false,
  startDate: null,
  solutionRef: null,
  optimizationEnabled: false,
  scheduleEngine: 'fast',
  scheduleObjective: 'pri',
} as const;

/** A plan estimates each step in workdays, with nothing added. */
export const neutralStep = { allowancePercent: 0, estimateUnit: 'workdays' } as const;

/** What a plan says of no work item: dates, teams, people, and anything already done. */
export const neutralRow = {
  startNoEarlierThan: null,
  startNoEarlierThanReason: null,
  deadline: null,
  factStart: null,
  factEnd: null,
  readiness: null,
  hold: null,
  serviceTeamId: null,
  serviceId: null,
  maxParallel: 1,
  teamIds: [],
  tagIds: [],
  serviceIds: [],
  externalRefs: [],
  actuals: {},
  progress: {},
  assignees: {},
} as const;

/** The directory entries an export names none of; the types come from the plan. */
export const neutralDirectory = {
  teams: [],
  people: [],
  tags: [],
  services: [],
  externalSystems: [],
  resources: [],
} as const;

/** Every other list of the file, with the five priority bands a new project of the platform has. */
export const neutralLists = {
  capacity: [],
  priorityBands: [
    { startsAt: 1, defaultValue: 10, label: 'Critical' },
    { startsAt: 21, defaultValue: 30, label: 'High' },
    { startsAt: 41, defaultValue: 50, label: 'Medium' },
    { startsAt: 61, defaultValue: 70, label: 'Low' },
    { startsAt: 81, defaultValue: 90, label: 'Lowest' },
  ],
  calendarMarkers: [],
  typedDependencies: [],
  stepBlockages: [],
  resourceCapacities: [],
  demands: [],
  measureDefinitions: [],
  measureFacts: [],
  measureEstimates: [],
  budgets: [],
} as const;
