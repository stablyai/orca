import { link } from 'node:fs/promises'

// Neither rename nor exchange checks the destination snapshot atomically. Never replace a live rule set.
export async function publishGuardedHookFile(
  src: string,
  dst: string,
  expected: string | null
): Promise<boolean> {
  if (expected !== null) {
    return false
  }
  try {
    await link(src, dst)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return false
    }
    throw error
  }
}
