import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { posix } from 'node:path'
import { expect, it } from 'vitest'
import { publishGuardedHookFile } from './wsl-guarded-hook-file'

it.skipIf(process.platform === 'win32')(
  'keeps both concurrent saves when publication and rollback each race an editor',
  async () => {
    const home = await mkdtemp(posix.join(tmpdir(), 'wsl-hook-race-'))
    const target = posix.join(home, 'hooks.json')
    const src = posix.join(home, 'staged')
    const saves = ['first save', 'second save']
    try {
      await writeFile(src, 'managed')
      await writeFile(target, 'original')
      const publish = publishGuardedHookFile(src, target, 'original', async (staged, dst) => {
        await writeFile(`${dst}.new`, saves.shift()!)
        await rename(`${dst}.new`, dst)
        await rename(dst, `${dst}.old`)
        await rename(staged, dst)
        await rename(`${dst}.old`, staged)
      })
      await expect(publish).rejects.toThrow('reconcile')
      await rm(src)
      expect(await readFile(target, 'utf8')).toBe('first save')
      expect(await readFile(`${target}.orca-swap/hooks.json`, 'utf8')).toBe('second save')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
