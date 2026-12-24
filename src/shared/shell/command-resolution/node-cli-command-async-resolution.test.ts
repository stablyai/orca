import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCliFsReadsAsync } from './cli-fs-reads'
import { findCliCommand } from './node-cli-command-resolution'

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
  resolveCliCommandAsync,
  withCliCommandLookupPass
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

it.runIf(process.platform === 'linux')(
  'skips a CLI linked into an excluded mount and keeps searching PATH',
  async () => {
    const mount = realpathSync(createTempDir())
    const bin = createTempDir()
    const guest = createTempDir()
    symlinkSync(writeExecutable(mount, 'opencode'), join(bin, 'opencode'))
    const expected = writeExecutable(guest, 'opencode')
    const lookup = findCliCommand('opencode', { pathEnv: `${bin}:${guest}` })
    expect(await runCliFsReadsAsync(lookup, {}, (path) => !path.startsWith(`${mount}/`))).toBe(
      expected
    )
  }
)

describe('resolveCliCommandAsync cancellation', () => {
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

  it('evicts an entry when its last joiner aborts so a fresh caller succeeds immediately', async () => {
    const root = createTempDir()
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    const expectedPath = writeExecutable(binDir, 'joiner-abort-cli')
    const missingDir = join(root, 'missing')
    const pathEnv = `${missingDir}${delimiter}${binDir}`

    await withCliCommandLookupPass(async () => {
      const firstStatGate = { release: () => {} }
      let gated = false
      const firstStatEntered = new Promise<void>((resolve) => {
        fsStatControl.beforeStat = () => {
          if (gated) {
            return Promise.resolve()
          }
          gated = true
          resolve()
          return new Promise<void>((release) => {
            firstStatGate.release = release
          })
        }
      })

      const retiredController = new AbortController()
      const retiredLookup = resolveCliCommandAsync('joiner-abort-cli', {
        pathEnv,
        homePath: root,
        signal: retiredController.signal
      })
      await firstStatEntered
      expect(fsStatControl.count).toBe(1)

      retiredController.abort(new Error('retired caller'))
      await expect(retiredLookup).rejects.toThrow('retired caller')

      // Fresh callers arriving before the retired stat settles must start a clean walk and succeed.
      const freshResults = await Promise.all(
        Array.from({ length: 10 }, () =>
          resolveCliCommandAsync('joiner-abort-cli', { pathEnv, homePath: root })
        )
      )
      expect(freshResults).toEqual(Array.from({ length: 10 }, () => expectedPath))

      const statsBeforeOldRelease = fsStatControl.count
      firstStatGate.release()
      await new Promise<void>((resolve) => queueMicrotask(resolve))
      await new Promise<void>((resolve) => queueMicrotask(resolve))
      expect(fsStatControl.count).toBe(statsBeforeOldRelease)
    })
  })

  it('keeps a shared in-flight walk alive when peers abort while one caller remains', async () => {
    const root = createTempDir()
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })
    const expectedPath = writeExecutable(binDir, 'surviving-peer-cli')

    await withCliCommandLookupPass(async () => {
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

      const survivor = resolveCliCommandAsync('surviving-peer-cli', {
        pathEnv: binDir,
        homePath: root
      })
      await firstStatEntered

      const peerControllers = Array.from({ length: 50 }, () => new AbortController())
      const peerLookups = peerControllers.map((controller) =>
        resolveCliCommandAsync('surviving-peer-cli', {
          pathEnv: binDir,
          homePath: root,
          signal: controller.signal
        })
      )
      peerControllers.forEach((controller, index) =>
        controller.abort(new Error(`peer-${index}-aborted`))
      )
      const peerResults = await Promise.allSettled(peerLookups)
      expect(peerResults.every((result) => result.status === 'rejected')).toBe(true)

      firstStatGate.release()
      await expect(survivor).resolves.toBe(expectedPath)
      expect(fsStatControl.count).toBe(1)
    })
  })

  it('partitions pass-scoped sharing by lookupScope and clears every cached entry when the pass ends', async () => {
    const root = createTempDir()
    const binDir = join(root, 'bin')
    mkdirSync(binDir, { recursive: true })

    await withCliCommandLookupPass(async () => {
      const genericMiss = await resolveCliCommandAsync('scoped-cli', {
        pathEnv: binDir,
        homePath: root
      })
      expect(genericMiss).toBe('scoped-cli')

      const installedPath = writeExecutable(binDir, 'scoped-cli')
      // Distinct lookupScope must not inherit the generic miss from the same pass.
      const scopedHit = await resolveCliCommandAsync('scoped-cli', {
        pathEnv: binDir,
        homePath: root,
        lookupScope: 'opt-in'
      })
      expect(scopedHit).toBe(installedPath)
    })

    // Outside the ended pass, a fresh generic lookup sees the executable immediately.
    const launchHit = await resolveCliCommandAsync('scoped-cli', {
      pathEnv: binDir,
      homePath: root
    })
    expect(launchHit).toBe(
      join(binDir, process.platform === 'win32' ? 'scoped-cli.cmd' : 'scoped-cli')
    )
  })
})
