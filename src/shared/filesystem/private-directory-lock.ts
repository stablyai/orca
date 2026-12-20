import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export function privateDirectoryLock(path: string, checkParent: () => Promise<void>) {
  const token = `owner-${randomUUID()}`
  async function inspect() {
    await checkParent()
    const entry = await lstat(path, { bigint: true })
    if (!entry.isDirectory() || (process.getuid && entry.uid !== BigInt(process.getuid()))) {
      throw new Error('Unsafe private lock.')
    }
    return entry
  }
  type Entry = Awaited<ReturnType<typeof inspect>>
  let owned: Entry
  async function check(expected: Entry = owned) {
    const current = await inspect()
    if (
      current.dev !== expected.dev ||
      current.ino !== expected.ino ||
      current.birthtimeNs !== expected.birthtimeNs
    ) {
      throw new Error('Private lock replaced.')
    }
  }
  async function remove(entry: Entry, owner?: string) {
    if (owner) {
      await check(entry)
      await unlink(join(path, owner))
    }
    await check(entry)
    await rmdir(path)
  }
  return {
    async acquire() {
      await checkParent()
      await mkdir(path, { mode: 0o700 })
      owned = await inspect()
      await check()
      await writeFile(join(path, token), '', { flag: 'wx', mode: 0o600 })
      await check()
    },
    async stale(staleMs: number) {
      const entry = await inspect()
      if (Date.now() - Number(entry.mtimeMs) <= staleMs) {
        return false
      }
      const names = await readdir(path)
      if (names.length > 1 || (names.length && !/^owner-[\da-f-]{36}$/.test(names[0]))) {
        throw new Error('Unknown private lock owner.')
      }
      if ((await inspect()).mtimeNs !== entry.mtimeNs) {
        return false
      }
      await remove(entry, names[0])
      return true
    },
    async verify() {
      await check()
      if (!(await lstat(join(path, token))).isFile()) {
        throw new Error('Lost private lock owner.')
      }
      await check()
    },
    release: () => remove(owned, token)
  }
}
