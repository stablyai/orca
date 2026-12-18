import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isRunnableWindowsAppExecutionAlias } from './windows-app-execution-alias'

const PE_OFFSET = 0x80
const EACCES = { code: 'EACCES' }

function peImage(subsystem: number): Uint8Array {
  const image = new Uint8Array(1024)
  const view = new DataView(image.buffer)
  image.set([0x4d, 0x5a])
  view.setUint32(0x3c, PE_OFFSET, true)
  image.set([0x50, 0x45, 0, 0], PE_OFFSET)
  view.setUint16(PE_OFFSET + 24 + 68, subsystem, true)
  return image
}

// Creating symlinks on Windows needs Developer Mode or admin rights.
describe.skipIf(process.platform === 'win32')('isRunnableWindowsAppExecutionAlias', () => {
  let dir: string

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orca-app-alias-'))
    await writeFile(path.join(dir, 'console.exe'), peImage(3))
    await writeFile(path.join(dir, 'gui.exe'), peImage(2))
    await symlink(path.join(dir, 'console.exe'), path.join(dir, 'console-alias.exe'))
    await symlink(path.join(dir, 'gui.exe'), path.join(dir, 'gui-alias.exe'))
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('accepts an alias to a console executable', async () => {
    await expect(
      isRunnableWindowsAppExecutionAlias(path.join(dir, 'console-alias.exe'), EACCES)
    ).resolves.toBe(true)
  })

  it('rejects an alias to a GUI executable', async () => {
    await expect(
      isRunnableWindowsAppExecutionAlias(path.join(dir, 'gui-alias.exe'), EACCES)
    ).resolves.toBe(false)
  })

  it('rejects a plain file that is not an alias', async () => {
    await expect(
      isRunnableWindowsAppExecutionAlias(path.join(dir, 'console.exe'), EACCES)
    ).resolves.toBe(false)
  })

  it('ignores stat errors other than EACCES', async () => {
    await expect(
      isRunnableWindowsAppExecutionAlias(path.join(dir, 'console-alias.exe'), { code: 'ENOENT' })
    ).resolves.toBe(false)
  })
})
