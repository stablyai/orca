import type { EphemeralVmRecipeCleanupArgs } from './ephemeral-vm-recipe-runner'
import { runRecipeStep } from './ephemeral-vm-recipe-step'
import type { ProcessRunResult } from './ephemeral-vm-recipe-process'

/** skipped: the recipe has no capacity step; otherwise its output, or how it failed. */
export type EphemeralVmRecipeCapacityResult =
  | { ok: true; skipped: true }
  | { ok: true; skipped: false; stdout: string }
  | ({ ok: false } & ProcessRunResult)

/**
 * Runs the recipe's optional capacity step (no stdin, no instance): it prints the room left for
 * new members, read before a pool grows. A recipe without one reports nothing.
 */
export async function runEphemeralVmRecipeCapacity(
  args: Pick<
    EphemeralVmRecipeCleanupArgs,
    'recipe' | 'repoPath' | 'context' | 'env' | 'signal' | 'maxCaptureBytes' | 'spawnCommand'
  >
): Promise<EphemeralVmRecipeCapacityResult> {
  if (!args.recipe.capacity) {
    return { ok: true, skipped: true }
  }
  const result = await runRecipeStep(args, 'capacity', args.recipe.capacity, args.context)
  if (result.timedOut || result.aborted || result.exitCode !== 0) {
    return { ok: false, ...result }
  }
  return { ok: true, skipped: false, stdout: result.stdout }
}
