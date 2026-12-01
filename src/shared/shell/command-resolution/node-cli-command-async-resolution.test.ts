import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsStatControl: {
  count: number
  beforeStat: ((target: string) => Promise<void>) | null
} = vi.hoisted(() => ({
  count: 0,
  beforeStat: null
}))

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises')
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      fsStatControl.count += 1
      if (fsStatControl.beforeStat) {
        await fsStatControl.beforeStat(String(args[0]))
      }
      return actual.stat(...args)
    }
  }
})

import {
  MISSING_CLI_CACHE_TTL_MS,
  resetMissingCliCacheForTest,
  resolveCliCommandAsync
} from './node-cli-command-async-resolution'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cli-async-res-'))
  tempDirs.push(dir)
  return dir
}

function writeExecutable(dir: string, name: string): string {
  const filename = process.platform === 'win32' ? `${name}.cmd` : name
  const filePath = join(dir, filename)
  writeFileSync(filePath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o755)
  }
  return filePath
}

afterEach(() => {
  resetMissingCliCacheForTest()
  fsStatControl.count = 0
  fsStatControl.beforeStat = null
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('resolveCliCommandAsync cancellation and negative caching', () => {
  it('stops admitting filesystem reads once AbortSignal aborts', async () => {
    const root = createTempDir()
    const pathEnv = Array.from({ length: 50 }, (_, index) => join(root, `missing-${index}`)).join(
      delimiter
    )

    const preAborted = new AbortController()
    preAborted.abort(new Error('already cancelled'))
    await expect(
      resolveCliCommandAsync('missing-cli-abort', {
        pathEnv,
        homePath: root,
        signal: preAborted.signal
      })
    ).rejects.toThrow('already cancelled')
    expect(fsStatControl.count).toBe(0)

    const controller = new AbortController()
    const firstStatGate = { release: () => {} }
    const firstStatEntered = new Promise<void>((resolve) => {
      fsStatControl.beforeStat = () => {
        fsStatControl.beforeStat = null
        resolve()
        return new Promise<void>((release) => {
          firstStatGate.release = release
        })
      }
    })

    const lookup = resolveCliCommandAsync('missing-cli-abort', {
      pathEnv,
      homePath: root,
      signal: controller.signal
    })
    await firstStatEntered
    expect(fsStatControl.count).toBe(1)

    controller.abort(new Error('cancelled mid-walk'))
    firstStatGate.release()
    await expect(lookup).rejects.toThrow('cancelled mid-walk')
    // Flush pending microtasks to ensure no abandoned loop keeps admitting stat calls.
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(fsStatControl.count).toBe(1)
  })

  it('deduplicates concurrent lookups without letting one aborted caller break another', async () => {
    const root = createTempDir()
    const pathEnv = Array.from({ length: 10 }, (_, index) => join(root, `dir-${index}`)).join(
      delimiter
    )

    const firstStatGate = { release: () => {} }
    const firstStatEntered = new Promise<void>((resolve) => {
      fsStatControl.beforeStat = () => {
        fsStatControl.beforeStat = null
        resolve()
        return new Promise<void>((release) => {
          firstStatGate.release = release
        })
      }
    })

    const controller = new AbortController()
    const abortedCaller = resolveCliCommandAsync('shared-missing-cli', {
      pathEnv,
      homePath: root,
      signal: controller.signal
    })
    const activeCaller = resolveCliCommandAsync('shared-missing-cli', {
      pathEnv,
      homePath: root
    })

    await firstStatEntered
    controller.abort(new Error('caller 1 cancelled'))
    await expect(abortedCaller).rejects.toThrow('caller 1 cancelled')

    firstStatGate.release()
    await expect(activeCaller).resolves.toBe('shared-missing-cli')
    const singleWalkStats = fsStatControl.count

    // A follow-up lookup within the window hits the negative cache with zero extra stats.
    await expect(
      resolveCliCommandAsync('shared-missing-cli', { pathEnv, homePath: root })
    ).resolves.toBe('shared-missing-cli')
    expect(fsStatControl.count).toBe(singleWalkStats)
  })

  it('finds a new install after TTL expiry or PATH change and never caches positive hits', async () => {
    const root = createTempDir()
    const dirA = join(root, 'bin-a')
    const dirB = join(root, 'bin-b')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })

    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    expect(await resolveCliCommandAsync('fresh-cli', { pathEnv: dirA, homePath: root })).toBe(
      'fresh-cli'
    )
    const statsAfterInitialMiss = fsStatControl.count
    expect(statsAfterInitialMiss).toBeGreaterThan(0)

    const installed = writeExecutable(dirA, 'fresh-cli')
    // Same PATH within TTL returns cached miss with zero extra stats.
    expect(await resolveCliCommandAsync('fresh-cli', { pathEnv: dirA, homePath: root })).toBe(
      'fresh-cli'
    )
    expect(fsStatControl.count).toBe(statsAfterInitialMiss)

    // Changing PATH bypasses the old key and discovers the install immediately.
    expect(
      await resolveCliCommandAsync('fresh-cli', {
        pathEnv: `${dirA}${delimiter}${dirB}`,
        homePath: root
      })
    ).toBe(installed)

    // Advancing past TTL discovers the install on the original PATH.
    now += MISSING_CLI_CACHE_TTL_MS
    expect(await resolveCliCommandAsync('fresh-cli', { pathEnv: dirA, homePath: root })).toBe(
      installed
    )

    // Positive hits are never cached: removing the executable is observed immediately.
    rmSync(installed)
    expect(await resolveCliCommandAsync('fresh-cli', { pathEnv: dirA, homePath: root })).toBe(
      'fresh-cli'
    )
  })

  it('collapses 100 and 1,000 missing-CLI lookups to a single PATH scan (N vs 10N)', async () => {
    const root = createTempDir()
    const pathEnv = Array.from({ length: 40 }, (_, index) => join(root, `mnt-${index}`)).join(
      delimiter
    )
    const options = { pathEnv, homePath: root }

    await resolveCliCommandAsync('scale-missing-cli', options)
    const oneLookupStats = fsStatControl.count
    expect(oneLookupStats).toBeGreaterThanOrEqual(40)

    const measure = async (totalLookups: number): Promise<number> => {
      resetMissingCliCacheForTest()
      fsStatControl.count = 0
      const burst = Math.min(20, totalLookups)
      const concurrent = await Promise.all(
        Array.from({ length: burst }, () => resolveCliCommandAsync('scale-missing-cli', options))
      )
      expect(concurrent.every((result) => result === 'scale-missing-cli')).toBe(true)
      for (let i = burst; i < totalLookups; i += 1) {
        expect(await resolveCliCommandAsync('scale-missing-cli', options)).toBe('scale-missing-cli')
      }
      return fsStatControl.count
    }

    const stats100 = await measure(100)
    const stats1000 = await measure(1000)

    expect(stats100).toBe(oneLookupStats)
    expect(stats1000).toBe(oneLookupStats)
  })
})
