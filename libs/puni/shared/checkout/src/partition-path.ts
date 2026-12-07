export const partitionSegmentPattern = /^[a-z][a-z0-9-]*$/u;

export function isPartitionPath(path: string): boolean {
  return path.split('/').every((segment) => partitionSegmentPattern.test(segment));
}
