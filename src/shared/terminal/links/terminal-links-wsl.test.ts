import { expect, it } from 'vitest'
import { isPathInsideWorktree, toWorktreeRelativePath } from './terminal-links'

it('matches WSL share aliases without merging case-distinct Linux worktrees', () => {
  const root = '\\\\wsl.localhost\\Ubuntu\\home\\u\\Repo'
  expect(isPathInsideWorktree('//wsl.localhost/Ubuntu/home/u/repo/a.ts', root)).toBe(false)
  expect(toWorktreeRelativePath('//wsl$/ubuntu/home/u/Repo/src/App.ts', root)).toBe('src/App.ts')
})

it('slices the file suffix past the whole namespaced WSL root', () => {
  const root = '//?/UNC/wsl.localhost/Ubuntu/home/u/Repo'
  const file = '\\\\.\\UNC\\wsl.localhost\\Ubuntu\\home\\u\\Repo\\src\\App.ts'
  expect(toWorktreeRelativePath(file, root)).toBe('src/App.ts')
})
