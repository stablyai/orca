import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPosixCommandPathLookupScript } from './posix-command-path-lookup'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('POSIX command path lookup', () => {
  // #65477: stock Fedora WSL ships no awk; Windows mounts are still skipped there.
  it.each([
    ['with awk', ''],
    ['without awk', 'awk() { return 127; };']
  ])('skips a Windows-mounted PATH entry for a later guest one %s', (_label, shadow) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-path-lookup-'))
    dirs.push(root)
    for (const dir of ['win/bin', 'share/bin', 'guest/bin']) {
      mkdirSync(join(root, dir), { recursive: true })
      writeFileSync(join(root, dir, 'tool'), '#!/bin/sh\n')
      chmodSync(join(root, dir, 'tool'), 0o755)
    }
    const mounts = join(root, 'mounts')
    const table = [
      '/dev/sdc / ext4 rw,relatime 0 0',
      `C:\\134 ${root}/win 9p rw,noatime 0 0`,
      `drvfs ${root}/share drvfs rw,noatime 0 0`,
      'none /run tmpfs rw 0 0'
    ]
    writeFileSync(mounts, `${table.join('\n')}\n`)
    const lookup = buildPosixCommandPathLookupScript(
      { kind: 'literal', value: 'tool' },
      { skipWindowsMountDirs: true, mountTable: mounts }
    )
    const path = ['win/bin', 'share/bin', 'guest/bin']
      .map((dir) => join(root, dir))
      .concat(['/usr/bin', '/bin'])
      .join(':')
    const output = execFileSync(
      'sh',
      ['-c', `${shadow}\nPATH=${path}\n${lookup}\nprintf %s "$resolved"`],
      {
        encoding: 'utf8'
      }
    )
    expect(output).toBe(join(root, 'guest/bin/tool'))
  })
})
