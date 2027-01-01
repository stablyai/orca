import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildPosixCommandPathLookupScript } from './posix-command-path-lookup'

function createExecutable(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, name)
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n')
  chmodSync(filePath, 0o755)
  return filePath
}

describe.skipIf(process.platform === 'win32')('buildPosixCommandPathLookupScript', () => {
  it('skips drvfs/9p Windows mounts without relying on unquoted word splitting (zsh NO_SH_WORD_SPLIT / IFS=)', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-posix-lookup-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const winC = join(root, 'mnt', 'c')
    const winD = join(root, 'mnt', 'd')
    const guestBin = join(root, 'usr', 'local', 'bin')
    createExecutable(join(winC, 'npm'), 'codex')
    createExecutable(join(winD, 'tools'), 'codex')
    const guestCodex = createExecutable(guestBin, 'codex')

    const mountTable = join(root, 'mounts')
    writeFileSync(mountTable, `C:\\ ${winC} drvfs rw 0 0\nD:\\ ${winD} 9p rw 0 0\n`)

    const lookup = buildPosixCommandPathLookupScript(
      { kind: 'literal', value: 'codex' },
      { skipWindowsMountDirs: true, mountTable }
    )
    // First populate _orca_win_mounts under normal IFS (like zsh's read), then disable unquoted
    // word splitting with IFS= (isolating zsh's default NO_SH_WORD_SPLIT on the mount walk).
    const script = [
      `PATH=${JSON.stringify(guestBin)}`,
      lookup,
      'IFS=',
      `PATH=${JSON.stringify(`${join(winC, 'npm')}:${join(winD, 'tools')}:${guestBin}`)}`,
      lookup,
      `printf '%s' "$resolved"`
    ].join('\n')
    const out = execFileSync('/bin/sh', ['-c', script], {
      env: {},
      encoding: 'utf-8'
    })

    expect(out).toBe(guestCodex)
  })

  it('preserves Linux directories that only share a mount path prefix', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-posix-lookup-prefix-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const winC = join(root, 'mnt', 'c')
    const linuxSibling = join(root, 'mnt', 'cat', 'bin')
    const siblingCodex = createExecutable(linuxSibling, 'codex')

    const mountTable = join(root, 'mounts')
    writeFileSync(mountTable, `C:\\ ${winC} drvfs rw 0 0\n`)

    const lookup = buildPosixCommandPathLookupScript(
      { kind: 'literal', value: 'codex' },
      { skipWindowsMountDirs: true, mountTable }
    )
    const out = execFileSync('/bin/sh', ['-c', `${lookup}\nprintf '%s' "$resolved"`], {
      env: { PATH: linuxSibling },
      encoding: 'utf-8'
    })

    expect(out).toBe(siblingCodex)
  })

  it('expands leading ~/ against HOME without matching relative paths when HOME is unset', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-posix-lookup-home-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const homeDir = join(root, 'home', 'alice')
    const binPath = createExecutable(join(homeDir, 'bin'), 'my-agent')
    const lookup = buildPosixCommandPathLookupScript({ kind: 'literal', value: '~/bin/my-agent' })

    const resolved = execFileSync('/bin/sh', ['-c', `${lookup}\nprintf '%s' "$resolved"`], {
      cwd: root,
      env: { HOME: homeDir, PATH: '' },
      encoding: 'utf-8'
    })
    expect(resolved).toBe(binPath)

    const withoutHome = execFileSync('/bin/sh', ['-c', `${lookup}\nprintf '%s' "$resolved"`], {
      cwd: homeDir,
      env: { PATH: '' },
      encoding: 'utf-8'
    })
    expect(withoutHome).toBe('')
  })
})
