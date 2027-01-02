import { compareNumericLocaleText } from '../i18n/locale-text-collators'
import type { Worktree } from './types'

// Persisted/discovered rows can lack required displayName (crash 99657ab1).
export function compareDisplayName(
  a: string | null | undefined,
  b: string | null | undefined
): number {
  const left = a ?? ''
  const right = b ?? ''
  // "item 1" and "item 01" are the same number; keep their order fixed.
  return compareNumericLocaleText(left, right) || left.localeCompare(right)
}

export function compareWorktreeDisplayName(a: Worktree, b: Worktree): number {
  return compareDisplayName(a.displayName, b.displayName)
}
