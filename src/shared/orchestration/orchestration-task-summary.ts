import { sliceAtGraphemeCodeUnitLimit } from '../text/surrogate-safe-text-slice'

const TASK_SPEC_BRIEF_LENGTH = 160

export function abbreviateOrchestrationTasks<T extends { spec: string }>(
  tasks: readonly T[]
): (T & { spec_truncated: boolean })[] {
  return tasks.map((task) => ({
    ...task,
    spec: abbreviateOrchestrationText(task.spec),
    // Whitespace cleanup alone must not trigger agents to refetch an already complete brief.
    spec_truncated: task.spec.replace(/\s+/g, ' ').trim().length > TASK_SPEC_BRIEF_LENGTH
  }))
}

/** One line of at most 160 characters, ending in … when cut. */
export function abbreviateOrchestrationText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  // Cut at 159 code units without splitting a grapheme cluster or surrogate pair.
  return flat.length > TASK_SPEC_BRIEF_LENGTH
    ? `${sliceAtGraphemeCodeUnitLimit(flat, TASK_SPEC_BRIEF_LENGTH - 1).trimEnd()}…`
    : flat
}
