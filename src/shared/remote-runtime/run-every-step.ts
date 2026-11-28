/** Runs every step even when an earlier one throws, then rethrows the first failure, so cleanup
 *  never skips sibling work and the caller can retry what failed. */
export function runEveryStep(steps: Iterable<() => void>): void {
  let failure: { error: unknown } | null = null
  for (const step of steps) {
    try {
      step()
    } catch (error) {
      failure ??= { error }
    }
  }
  if (failure) {
    throw failure.error
  }
}
