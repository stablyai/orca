import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createGitObjectQuarantine,
  GIT_OBJECT_QUARANTINE_DIR_PREFIX
} from './git-object-quarantine'

describe('git object quarantine cleanup', () => {
  let objects: string | undefined

  afterEach(async () => {
    if (objects) {
      await rm(objects, { recursive: true, force: true })
      objects = undefined
    }
  })

  const scratchDirs = async (dir: string): Promise<string[]> =>
    (await readdir(dir)).filter((name) => name.startsWith(GIT_OBJECT_QUARANTINE_DIR_PREFIX))

  const quarantineIn = (dir: string) =>
    createGitObjectQuarantine(async () => ({ hostPath: dir, gitPath: dir }))

  it('removes the scratch store once a command exits, even with a failing status', async () => {
    const dir = (objects = await mkdtemp(join(tmpdir(), 'orca-quarantine-')))

    await expect(
      quarantineIn(dir).run(async () => {
        throw Object.assign(new Error('fatal'), { code: 128 })
      })
    ).rejects.toThrow('fatal')

    expect(await scratchDirs(dir)).toEqual([])
  })

  it('keeps a killed command’s scratch store until its process tree has ended', async () => {
    const dir = (objects = await mkdtemp(join(tmpdir(), 'orca-quarantine-')))
    const tree = Promise.withResolvers<void>()

    await expect(
      quarantineIn(dir).run(async (_env, observeTermination) => {
        observeTermination(tree.promise)
        throw new Error('git timed out.')
      })
    ).rejects.toThrow('timed out')

    expect(await scratchDirs(dir)).toHaveLength(1)
    tree.resolve()
    await vi.waitFor(async () => expect(await scratchDirs(dir)).toEqual([]))
  })

  it('leaves an unobserved killed command’s scratch store for Git’s gc', async () => {
    const dir = (objects = await mkdtemp(join(tmpdir(), 'orca-quarantine-')))

    await expect(
      quarantineIn(dir).run(async () => {
        throw new Error('aborted')
      })
    ).rejects.toThrow('aborted')

    expect(await scratchDirs(dir)).toHaveLength(1)
  })

  it('treats a signalled child as killed even when it carries a numeric code', async () => {
    const dir = (objects = await mkdtemp(join(tmpdir(), 'orca-quarantine-')))

    await expect(
      quarantineIn(dir).run(async () => {
        throw Object.assign(new Error('terminated'), { code: 1, signal: 'SIGTERM', killed: true })
      })
    ).rejects.toThrow('terminated')

    expect(await scratchDirs(dir)).toHaveLength(1)
  })
})
