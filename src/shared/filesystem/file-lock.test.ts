import { mkdir, mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { lock } from './file-lock'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-file-lock-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('file-lock', () => {
  it('enforces mutual exclusion with ELOCKED and releases cleanly', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'state.json')

    const release = await lock(target, { retries: 0 })
    await expect(lock(target, { retries: 0 })).rejects.toMatchObject({ code: 'ELOCKED' })

    const lockDirStat = await stat(`${target}.lock`)
    expect(lockDirStat.isDirectory()).toBe(true)

    await release()
    await expect(stat(`${target}.lock`)).rejects.toMatchObject({ code: 'ENOENT' })

    const releaseAgain = await lock(target, { retries: 0 })
    await releaseAgain()
  })

  it('waits via retries and acquires once the holder releases', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'config.json')

    const releaseFirst = await lock(target, { retries: 0 })
    setTimeout(() => {
      void releaseFirst()
    }, 40)

    const releaseSecond = await lock(target, {
      retries: { retries: 20, factor: 1, minTimeout: 15, maxTimeout: 20 }
    })
    await releaseSecond()
  })

  it('reclaims a stale lock directory whose mtime exceeds the stale window', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'stale-target')
    const lockPath = `${target}.lock`
    await mkdir(lockPath)
    const oldTime = new Date(Date.now() - 10_000)
    await utimes(lockPath, oldTime, oldTime)

    const release = await lock(target, { stale: 2_000, retries: 0 })
    const refreshed = await stat(lockPath)
    expect(Date.now() - refreshed.mtimeMs).toBeLessThan(2_000)
    await release()
  })

  it('detects external lock removal via onCompromised and preserves a new owner lock', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'compromised-target')
    const lockPath = `${target}.lock`

    let compromisedError: Error | undefined
    const release = await lock(target, {
      stale: 2_000,
      update: 1_000,
      retries: 0,
      onCompromised: (error) => {
        compromisedError = error
      }
    })

    await rm(lockPath, { recursive: true, force: true })
    await new Promise((resolve) => setTimeout(resolve, 1_250))

    expect(compromisedError).toMatchObject({ code: 'ECOMPROMISED' })

    // Another owner acquires the lock; releasing the compromised handle must not remove it.
    const releaseNewOwner = await lock(target, { retries: 0 })
    await release()
    expect((await stat(lockPath)).isDirectory()).toBe(true)
    await releaseNewOwner()
  })
})
