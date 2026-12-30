import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const CleanupPreconditions = lazyZodSchema(() => {
  const value = z.string().regex(/\S/)
  return z
    .strictObject({
      expectInstance: value.optional(),
      expectRevision: value.optional(),
      expectUnpinned: z.literal(true).optional(),
      requireNoLiveSessions: z.literal(true).optional(),
      expectHead: z
        .string()
        .regex(/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/)
        .optional(),
      expectReleasedDispatch: value.optional()
    })
    .refine(
      (p) =>
        Object.values(p).some((v) => v !== undefined) &&
        (!p.expectReleasedDispatch || !!p.expectInstance)
    )
})

export type CleanupConditions = z.infer<typeof CleanupPreconditions>

export function validCleanupRequest(method: string, params: Record<string, unknown>): boolean {
  const parsed = CleanupPreconditions.safeParse(params.preconditions)
  if (!parsed.success) {
    return false
  }
  const p = parsed.data
  if (
    params.force ||
    params.allowUnverifiedPtyStop ||
    params.allowFailedArchiveHook ||
    params.approvedNestedWorktrees ||
    params.destroyHost ||
    params.requireMissingCheckout
  ) {
    return false
  }
  switch (method) {
    case 'worktree.rm':
      return !(p.expectReleasedDispatch && params.deleteBranch)
    case 'worktree.archive':
      return !p.expectReleasedDispatch && !params.deleteBranch
    case 'folderWorkspace.delete':
    case 'terminal.closeAll':
      return !p.expectHead && !p.expectReleasedDispatch && !params.deleteBranch
    default:
      return false
  }
}
