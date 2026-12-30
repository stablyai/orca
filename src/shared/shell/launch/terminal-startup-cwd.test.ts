import { mkdirSync, mkdtempSync, rmdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { composeWorktreeId } from '../../worktree/id'
import {
  requestsCwdOutsideWorkspaceRoot,
  resolveTerminalStartupCwdForWorkspace
} from './terminal-startup-cwd'

it.skipIf(process.platform === 'win32')(
  'keeps the literal trailing space in a POSIX terminal startup directory',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-terminal-cwd-'))
    const plain = join(root, 'docs')
    const intended = join(root, 'docs ')
    try {
      mkdirSync(plain)
      mkdirSync(intended)
      const directoryExists = (path: string): boolean => {
        try {
          return statSync(path).isDirectory()
        } catch {
          return false
        }
      }
      const resolve = (requestedCwd: string) =>
        resolveTerminalStartupCwdForWorkspace({
          workspaceId: composeWorktreeId('fixture', root),
          requestedCwd,
          missingDirFallback: { directoryExists }
        })

      expect(resolve(intended)).toBe(intended)
      expect(resolve('docs ')).toBe(intended)
      expect(resolve(plain)).toBe(plain)
      expect(requestsCwdOutsideWorkspaceRoot(plain, intended)).toBe(true)
      rmdirSync(plain)
      expect(resolve(intended)).toBe(intended)
      expect(resolve(join(root, 'missing'))).toBe(root)
      expect(resolve('   ')).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
