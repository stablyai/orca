import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createWslGuestRootObserver, wslGuestRootMarkerCommand } from './wsl-guest-root-marker'

const BOOT_ID = '0f8c2d4e-1a2b-4c3d-8e9f-0123456789ab'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Runs the marker as the pane bootstrap does, with its own stat line, and reads the marker back. */
function markerFor(comm: string, shadow: string): { root: unknown; args: string } {
  const proc = mkdtempSync(join(tmpdir(), 'orca-guest-root-'))
  dirs.push(proc)
  mkdirSync(join(proc, 'sys', 'kernel', 'random'), { recursive: true })
  writeFileSync(join(proc, 'sys', 'kernel', 'random', 'boot_id'), `${BOOT_ID}\n`)
  writeFileSync(
    join(proc, 'fields'),
    `S 0 1 1 0 -1 4194560 100 0 0 0 0 0 0 0 20 0 1 0 4242 1000 50\n`
  )
  const script = [
    shadow,
    `mkdir -p "${proc}/$$"`,
    `printf '%s (%s) %s' "$$" ${JSON.stringify(comm)} "$(cat "${proc}/fields")" > "${proc}/$$/stat"`,
    `printf '\\n' >> "${proc}/$$/stat"`,
    'set -- first second',
    wslGuestRootMarkerCommand(proc),
    'printf "|%s" "$#"'
  ].join('\n')
  const output = execFileSync('sh', ['-c', script], { encoding: 'utf8' })
  let root: unknown = null
  createWslGuestRootObserver((found) => (root = found))(output)
  return { root, args: output.slice(output.lastIndexOf('|') + 1) }
}

describe.skipIf(process.platform === 'win32')('WSL guest root marker', () => {
  // #65477: stock Fedora WSL ships no awk.
  it.each([
    ['with awk', ''],
    ['without awk', 'awk() { return 127; };']
  ])('names the root shell start past any comm %s', (_label, shadow) => {
    for (const comm of ['sh', 'my (sh) 9 9', 'x) S 1 2 3']) {
      const { root, args } = markerFor(comm, shadow)
      expect(root).toMatchObject({ startTime: `${BOOT_ID}:4242` })
      // The bootstrap's own arguments survive for the login shell it execs.
      expect(args).toBe('2')
    }
  })
})
