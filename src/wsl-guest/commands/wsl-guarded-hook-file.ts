import { link, lstat, mkdir, readFile, rm, rmdir } from 'node:fs/promises'
import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'

async function exchangeFiles(staged: string, target: string): Promise<void> {
  const result = await runProcess({
    program: '/usr/bin/mv',
    args: ['--exchange', '--no-copy', '-T', '--', staged, target],
    timeoutMs: 2_000
  })
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      'Updating existing WSL hooks requires mv --exchange --no-copy and filesystem exchange support'
    )
  }
}

export async function publishGuardedHookFile(
  src: string,
  dst: string,
  expected: string | null,
  exchange = exchangeFiles
): Promise<boolean> {
  if (expected === null) {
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

  const recovery = `${dst}.orca-swap`
  const staged = posix.join(recovery, posix.basename(dst))
  await mkdir(recovery, { mode: 0o700 })
  let keep = false
  try {
    const original = Buffer.from(expected)
    if (!(await lstat(dst)).isFile() || !(await readFile(dst)).equals(original)) {
      return false
    }
    const replacement = await readFile(src)
    if (replacement.equals(original)) {
      return true
    }
    // The host always cleans src, so exchange a separate link and verify the inode actually displaced.
    await link(src, staged)
    keep = true
    let failure: unknown
    try {
      await exchange(staged, dst)
      if ((await lstat(staged)).isFile() && (await readFile(staged)).equals(original)) {
        keep = false
        return (await readFile(dst)).equals(replacement)
      }
      if ((await readFile(dst)).equals(replacement)) {
        await exchange(staged, dst)
      }
    } catch (error) {
      failure = error
    }
    // A second save may have won during rollback. Only discard our own inode.
    const [a, b] = await Promise.all([lstat(staged), lstat(src)])
    keep = a.dev !== b.dev || a.ino !== b.ino || !(await readFile(staged)).equals(replacement)
    if (keep) {
      throw new Error(`Concurrent hook edit: reconcile ${staged} with ${dst} before retrying`)
    }
    if (failure) {
      throw failure
    }
    return false
  } finally {
    if (!keep) {
      await rm(staged, { force: true })
      await rmdir(recovery)
    }
  }
}
