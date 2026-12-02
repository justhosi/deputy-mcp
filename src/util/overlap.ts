export interface TimeInterval {
  id?: number;
  startUnix: number;
  endUnix: number;
}

/**
 * Returns true if two half-open intervals [start, end) overlap.
 * Adjacent shifts (a.endUnix === b.startUnix) do not overlap.
 */
export function intervalsOverlap(a: TimeInterval, b: TimeInterval): boolean {
  return a.startUnix < b.endUnix && b.startUnix < a.endUnix;
}

/**
 * Finds all existing shifts that overlap with the candidate shift (excluding the same shift id).
 */
export function findOverlappingShifts<T extends TimeInterval>(
  candidate: TimeInterval,
  existingShifts: readonly T[],
): T[] {
  return existingShifts.filter((existing) => {
    if (candidate.id !== undefined && existing.id !== undefined && candidate.id === existing.id) {
      return false;
    }
    return intervalsOverlap(candidate, existing);
  });
}
