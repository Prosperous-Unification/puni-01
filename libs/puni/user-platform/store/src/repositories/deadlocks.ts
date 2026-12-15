/** PostgreSQL's code of a transaction it ended to break a deadlock; SQLite runs one at a time. */
const deadlockCode = '40P01';

/** Whether `cause`, or what it was caused by, is a transaction PostgreSQL ended as a deadlock. */
export function isDeadlock(cause: unknown): boolean {
  for (let current = cause; typeof current === 'object' && current !== null;) {
    if (Reflect.get(current, 'code') === deadlockCode) return true;
    current = Reflect.get(current, 'cause');
  }
  return false;
}
