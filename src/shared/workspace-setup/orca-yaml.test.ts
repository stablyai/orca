import { expect, it } from 'vitest'
import { normalizeOrcaWorktreeStartDir, parseOrcaYaml } from './orca-yaml'

it('parses a worktree-relative startDir and normalizes its spelling', () => {
  expect(parseOrcaYaml('worktree:\n  startDir: game_core_cn\n')).toMatchObject({
    worktree: { startDir: 'game_core_cn' }
  })
  expect(parseOrcaYaml('worktree:\n  startDir: ./apps/web/\n')?.worktree?.startDir).toBe('apps/web')
  expect(parseOrcaYaml('worktree:\n  startDir: apps\\web\n')?.worktree?.startDir).toBe('apps/web')
})

it('rejects escaping, absolute, empty-segment and .git start directories', () => {
  for (const value of [
    '/absolute',
    'C:\\\\drive',
    '..',
    '../parent',
    'apps/../other',
    '.',
    'apps/./web',
    'apps//web',
    '.git',
    'nested/.GIT',
    123
  ]) {
    expect(normalizeOrcaWorktreeStartDir(value)).toBeUndefined()
  }
})

it('leaves shared directory parsing unchanged', () => {
  expect(
    parseOrcaYaml('worktree:\n  sharedDirectories:\n    - .GIT\n    - cache\n')?.worktree
      ?.sharedDirectories
  ).toEqual(['.GIT', 'cache'])
})
