import { mkdtemp, open, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { posix } from 'node:path'
import { expect, it } from 'vitest'
import { publishGuardedHookFile } from './wsl-guarded-hook-file'

it.skipIf(process.platform === 'win32')(
  'never exposes staged rules over an existing or concurrently created WSL hook file',
  async () => {
    const home = await mkdtemp(posix.join(tmpdir(), 'wsl-hook-race-'))
    const dst = posix.join(home, 'hooks.json')
    const src = posix.join(home, 'staged')
    const saved = posix.join(home, 'saved')
    try {
      await writeFile(src, 'managed')
      await writeFile(dst, 'original')
      expect(await publishGuardedHookFile(src, dst, 'original')).toBe(false)
      await writeFile(saved, 'editor')
      await rename(saved, dst)
      const writer = await open(dst, 'r+')
      try {
        expect(await publishGuardedHookFile(src, dst, 'original')).toBe(false)
        expect(await publishGuardedHookFile(src, dst, null)).toBe(false)
        await writer.writeFile('delayed save')
        expect(await readFile(dst, 'utf8')).toBe('delayed save')
      } finally {
        await writer.close()
      }
      await rename(dst, saved)
      await symlink(saved, dst)
      expect(await publishGuardedHookFile(src, dst, null)).toBe(false)
      expect(await readFile(dst, 'utf8')).toBe('delayed save')
      await rm(dst)
      expect(await publishGuardedHookFile(src, dst, null)).toBe(true)
      await rm(src)
      expect(await readFile(dst, 'utf8')).toBe('managed')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
