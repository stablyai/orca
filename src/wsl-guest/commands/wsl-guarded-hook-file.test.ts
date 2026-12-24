import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { posix } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { publishGuardedHookFile } from './wsl-guarded-hook-file'

async function exchange(staged: string, dst: string): Promise<void> {
  await rename(dst, `${dst}.old`)
  await rename(staged, dst)
  await rename(`${dst}.old`, staged)
}

describe.skipIf(process.platform === 'win32')('WSL hook publication', () => {
  let home: string
  let target: string
  let src: string
  beforeEach(async () => {
    home = await mkdtemp(posix.join(tmpdir(), 'wsl-hook-race-'))
    target = posix.join(home, 'hooks.json')
    src = posix.join(home, 'staged')
    await writeFile(src, 'managed')
    await writeFile(target, 'original')
  })
  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it.each(['ordinary', 'conflicting'])(
    'retains delayed writes through a descriptor after a %s exchange',
    async (phase) => {
      const writers: FileHandle[] = []
      try {
        const publish = publishGuardedHookFile(src, target, 'original', async (staged, dst) => {
          if (phase === 'conflicting') {
            await writeFile(`${dst}.new`, 'first save')
            await rename(`${dst}.new`, dst)
          }
          writers.push(await open(dst, 'r+'))
          await exchange(staged, dst)
        })
        await (phase === 'conflicting'
          ? expect(publish).rejects.toThrow('reconcile')
          : expect(publish).resolves.toMatchObject({ published: true }))
        await rm(src)
        await writers[0].writeFile('delayed save')
        expect(await readFile(target, 'utf8')).toBe('managed')
        const backups = (await readdir(home)).filter((name) => name.endsWith('.bak'))
        expect(backups).toHaveLength(1)
        expect(await readFile(posix.join(home, backups[0]), 'utf8')).toBe('delayed save')
      } finally {
        await Promise.all(writers.map((writer) => writer.close()))
      }
    }
  )

  it('never exchanges an older save back over a newer one during conflict handling', async () => {
    const publish = publishGuardedHookFile(src, target, 'original', async (staged, dst) => {
      const first = (await readFile(dst, 'utf8')) === 'original'
      await writeFile(`${dst}.new`, first ? 'first save' : 'second save')
      await rename(`${dst}.new`, dst)
      await exchange(staged, dst)
    })
    await expect(publish).rejects.toThrow('reconcile')
    await rm(src)
    await writeFile(target, 'second save')
    const backup = (await readdir(home)).find((name) => name.endsWith('.bak'))
    expect(await readFile(posix.join(home, backup!), 'utf8')).toBe('first save')
    expect(await readFile(target, 'utf8')).toBe('second save')
  })

  it('only permits a link fallback after a definite refusal with both files intact', async () => {
    const refuse = async () => 'refused' as const
    expect(await publishGuardedHookFile(src, target, 'original', refuse)).toMatchObject({
      published: false,
      refused: true
    })
    await expect(
      publishGuardedHookFile(src, target, 'original', async (staged, dst) => {
        await exchange(staged, dst)
        return 'refused'
      })
    ).rejects.toThrow('reconcile')
    expect(await readFile(target, 'utf8')).toBe('managed')
  })

  it('replaces only the selected link and leaves earlier recovery material intact', async () => {
    const config = posix.join(home, 'config')
    const linked = posix.join(config, 'hooks.json')
    await mkdir(config)
    await symlink('../hooks.json', linked)
    await mkdir(`${linked}.orca-swap`)
    await writeFile(`${linked}.orca-swap/hooks.json`, 'previous save')
    const { published, backup } = await publishGuardedHookFile(src, linked, 'original', exchange)
    expect(published).toBe(true)
    expect(await readFile(backup!, 'utf8')).toBe('original')
    expect(await readFile(linked, 'utf8')).toBe('managed')
    expect(await readFile(target, 'utf8')).toBe('original')
    expect(await readFile(`${linked}.orca-swap/hooks.json`, 'utf8')).toBe('previous save')
  })
})
