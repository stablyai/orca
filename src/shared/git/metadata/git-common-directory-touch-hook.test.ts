// A caller reading a WSL share checks before every touch that the distro has not stopped since its
// read began: a touch after `wsl -t` boots it again. The common-dir read makes up to three touches.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveGitCommonDirectory } from './git-common-directory'

let root = ''

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** A linked worktree: `.git` is a file naming its admin dir, which names the common dir. */
function linkedWorktree(): string {
  root = mkdtempSync(join(tmpdir(), 'common-dir-touch-'))
  const admin = join(root, 'main', '.git', 'worktrees', 'wt')
  mkdirSync(admin, { recursive: true })
  mkdirSync(join(root, 'wt'))
  writeFileSync(join(root, 'wt', '.git'), `gitdir: ${admin}\n`)
  writeFileSync(join(admin, 'commondir'), '../..\n')
  return join(root, 'wt')
}

it('asks before each touch, and a refusal ends the read before the next one', async () => {
  const worktree = linkedWorktree()
  let touches = 0
  const stopped = new Error('stopped')
  const read = resolveGitCommonDirectory(worktree, {
    beforeTouch: () => {
      touches += 1
      if (touches === 2) {
        throw stopped
      }
    }
  })
  await expect(read).rejects.toBe(stopped)
  expect(touches).toBe(2)
})

it('reads the whole layout when every touch is allowed', async () => {
  const worktree = linkedWorktree()
  let touches = 0
  const commonDir = await resolveGitCommonDirectory(worktree, { beforeTouch: () => (touches += 1) })
  expect(commonDir).toBe(join(root, 'main', '.git'))
  expect(touches).toBe(3)
})
