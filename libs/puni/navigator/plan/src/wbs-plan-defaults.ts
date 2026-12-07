/** The lowest version that holds a budget factor. */
export const wbsPlanVersion = 11;

export const projectDefaults = { budgetFactor: 1, timezone: 'UTC' } as const;

/** The smallest is anything above 0. */
export const mostBudgetFactor = 1000;

export const neutralSettings = {
  restricted: false,
  startDate: null,
  solutionRef: null,
  optimizationEnabled: false,
  scheduleEngine: 'fast',
  scheduleObjective: 'pri',
} as const;

export const neutralStep = { allowancePercent: 0, estimateUnit: 'workdays' } as const;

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

export const neutralDirectory = {
  teams: [],
  people: [],
  tags: [],
  services: [],
  externalSystems: [],
  resources: [],
} as const;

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
