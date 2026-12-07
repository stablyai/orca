import * as fs from 'node:fs/promises'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stageOwnedStartupCommand } from './startup-command-owned-staging'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, open: vi.fn(actual.open), unlink: vi.fn(actual.unlink) }
})
const actual = await vi.importActual<typeof fs>('node:fs/promises')

describe.skipIf(process.platform === 'win32')('asynchronous owned staging retirement', () => {
  let directory: string
  beforeEach(() => {
    directory = realpathSync(mkdtempSync(join(tmpdir(), 'owned-async-')))
    vi.mocked(fs.open).mockImplementation(actual.open)
    vi.mocked(fs.unlink).mockImplementation(actual.unlink)
  })
  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  it.each(['open', 'stat', 'write'] as const)(
    'retires late %s completion without blocking unrelated event-loop progress',
    async (operation) => {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let current = true
      let held: fs.FileHandle | undefined
      vi.mocked(fs.open).mockImplementationOnce(async (...args) => {
        const file = await actual.open(...args)
        held = file
        if (operation === 'open') {
          entered.resolve()
          await release.promise
        } else if (operation === 'stat') {
          const stat = file.stat.bind(file)
          vi.spyOn(file, 'stat').mockImplementationOnce(async () => {
            const identity = await stat()
            entered.resolve()
            await release.promise
            return identity
          })
        } else {
          const write = file.writeFile.bind(file)
          vi.spyOn(file, 'writeFile').mockImplementationOnce(async (...input) => {
            await write(...input)
            entered.resolve()
            await release.promise
          })
        }
        return file
      })
      const pending = stageOwnedStartupCommand({
        command: 'x'.repeat(4096),
        shellPath: '/bin/bash',
        directory,
        isCurrent: () => current
      })
      const rejected = expect(pending).rejects.toMatchObject({ cleanupStatus: 'removed' })
      await entered.promise
      try {
        const unrelated = await new Promise<string>((resolve) =>
          setImmediate(() => resolve('progress'))
        )
        expect(unrelated).toBe('progress')
        expect(await actual.readdir(directory)).toHaveLength(1)
        current = false
      } finally {
        release.resolve()
      }
      await rejected
      expect(await actual.readdir(directory)).toEqual([])
      expect(held?.fd).toBe(-1)
    }
  )

  it('latches one asynchronous cleanup promise and closes its held descriptor once', async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let held: fs.FileHandle | undefined
    vi.mocked(fs.open).mockImplementationOnce(async (...args) => {
      held = await actual.open(...args)
      return held
    })
    const staged = await stageOwnedStartupCommand({
      command: 'x'.repeat(4096),
      shellPath: '/bin/bash',
      directory,
      isCurrent: () => true
    })
    vi.mocked(fs.unlink).mockImplementationOnce(async (path) => {
      entered.resolve()
      await release.promise
      await actual.unlink(path)
    })
    const first = staged.cleanup()
    await entered.promise
    try {
      expect(staged.cleanup()).toBe(first)
      expect(held?.fd).toBeGreaterThanOrEqual(0)
    } finally {
      release.resolve()
    }
    await expect(first).resolves.toBe('removed')
    expect(held?.fd).toBe(-1)
    await actual.writeFile(staged.scriptPath!, 'unrelated')
    await expect(staged.cleanup()).resolves.toBe('removed')
    expect(await actual.readFile(staged.scriptPath!, 'utf8')).toBe('unrelated')
  })

  it('preserves unknown after close failure and never retries against a replacement', async () => {
    let held: fs.FileHandle | undefined
    vi.mocked(fs.open).mockImplementationOnce(async (...args) => {
      held = await actual.open(...args)
      const close = held.close.bind(held)
      vi.spyOn(held, 'close').mockImplementationOnce(async () => {
        await close()
        throw new Error('fixture close uncertainty')
      })
      return held
    })
    const staged = await stageOwnedStartupCommand({
      command: 'x'.repeat(4096),
      shellPath: '/bin/bash',
      directory,
      isCurrent: () => true
    })
    await expect(staged.cleanup()).resolves.toBe('unknown')
    expect(held?.fd).toBe(-1)
    await actual.writeFile(staged.scriptPath!, 'replacement')
    await expect(staged.cleanup()).resolves.toBe('unknown')
    expect(await actual.readFile(staged.scriptPath!, 'utf8')).toBe('replacement')
  })
})
