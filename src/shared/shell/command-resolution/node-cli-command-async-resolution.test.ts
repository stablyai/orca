import { mkdtempSync, rmSync } from 'node:fs'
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

import { resolveCliCommandAsync } from './node-cli-command-async-resolution'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cli-async-res-'))
  tempDirs.push(dir)
  return dir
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
})
