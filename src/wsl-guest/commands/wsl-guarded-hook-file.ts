import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { link, lstat, readFile, unlink } from 'node:fs/promises'
import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { WslHookPublication } from '../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

const MV = '/usr/bin/mv'
const EXCHANGE_FLAGS = ['--exchange', '--no-copy', '-T']

function sameFile(first: Stats, second: Stats): boolean {
  return first.dev === second.dev && first.ino === second.ino
}

async function exchangeFiles(staged: string, target: string): Promise<void | 'refused'> {
  const result = await runProcess({
    program: MV,
    args: [...EXCHANGE_FLAGS, '--', staged, target],
    timeoutMs: 2_000
  })
  if (result.code === 1 && !result.timedOut) {
    return 'refused'
  }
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
): Promise<WslHookPublication> {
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
    const outcome = await swap(backup, dst)
    const [displaced, live, staged] = await Promise.all([lstat(backup), lstat(dst), lstat(src)])
    if (outcome === 'refused') {
      if (
        sameFile(displaced, staged) &&
        sameFile(live, before) &&
        (await readFile(dst)).equals(original) &&
        (await readFile(backup)).equals(replacement)
      ) {
        await unlink(backup)
        return { published: false, refused: true }
      }
    } else if (
      sameFile(displaced, before) &&
      sameFile(live, staged) &&
      (await readFile(backup)).equals(original) &&
      (await readFile(dst)).equals(replacement)
    ) {
      return { published: true, backup }
    }
    // No compensating exchange: it could move a later editor save out of the live path.
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${detail}; reconcile ${backup} with ${dst}`)
  }
  throw new Error(`Concurrent hook edit: reconcile ${backup} with ${dst}`)
}
