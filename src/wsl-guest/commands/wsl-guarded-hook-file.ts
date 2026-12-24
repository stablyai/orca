import { randomUUID } from 'node:crypto'
import { link, lstat, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'

const MV = '/usr/bin/mv'
const EXCHANGE_FLAGS = ['--exchange', '--no-copy', '-T']

async function exchangeFiles(staged: string, target: string): Promise<void> {
  const result = await runProcess({
    program: MV,
    args: [...EXCHANGE_FLAGS, '--', staged, target],
    timeoutMs: 2_000
  })
  if (result.code !== 0 || result.timedOut) {
    throw new Error('Could not exchange WSL hook files on this filesystem')
  }
}

async function requireExchange(): Promise<typeof exchangeFiles> {
  const result = await runProcess({
    program: MV,
    args: [...EXCHANGE_FLAGS, '--version'],
    timeoutMs: 2_000
  })
  if (result.code !== 0 || result.timedOut) {
    throw new Error('Updating existing WSL hooks requires mv --exchange --no-copy')
  }
  return exchangeFiles
}

export async function publishGuardedHookFile(
  src: string,
  dst: string,
  expected: string | null,
  exchange?: typeof exchangeFiles
): Promise<{ published: boolean; backup?: string }> {
  if (expected === null) {
    try {
      await link(src, dst)
      return { published: true }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        return { published: false }
      }
      throw error
    }
  }

  const original = Buffer.from(expected)
  const before = await lstat(dst)
  if ((!before.isFile() && !before.isSymbolicLink()) || !(await readFile(dst)).equals(original)) {
    return { published: false }
  }
  const replacement = await readFile(src)
  if (replacement.equals(original)) {
    return { published: true }
  }
  const swap = exchange ?? (await requireExchange())
  // A sibling keeps relative symlinks valid. Never unlink a displaced inode: editors may still hold it open.
  const backup = posix.join(posix.dirname(dst), `.orca-hooks-${randomUUID()}.bak`)
  await link(src, backup)
  try {
    await swap(backup, dst)
    const displaced = await lstat(backup)
    const unchanged =
      displaced.dev === before.dev &&
      displaced.ino === before.ino &&
      (await readFile(backup)).equals(original)
    if ((await readFile(dst)).equals(replacement)) {
      if (unchanged) {
        return { published: true, backup }
      }
      await swap(backup, dst)
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${detail}; reconcile ${backup} with ${dst}`)
  }
  throw new Error(`Concurrent hook edit: reconcile ${backup} with ${dst}`)
}
