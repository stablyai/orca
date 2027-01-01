import { describe, expect, it } from 'vitest'
import { normalizeWorkspaceDirInput } from './workspace-dir-input'

// Why: a path pasted with Explorer's quotes was saved as a folder name inside each repo.
describe('normalizeWorkspaceDirInput', () => {
  it.each([
    ['"C:\\Users\\me\\worktrees"', true, 'C:\\Users\\me\\worktrees'],
    ['"\\\\server\\share\\worktrees"', true, '\\\\server\\share\\worktrees'],
    ['C:\\Users\\me\\worktrees ', true, 'C:\\Users\\me\\worktrees '],
    ['"C:\\a" "C:\\b"', true, '"C:\\a" "C:\\b"'],
    ['"C:\\Users\\me\\worktrees "', true, '"C:\\Users\\me\\worktrees "'],
    ['"C:\\Users\\me\\worktrees"', false, '"C:\\Users\\me\\worktrees"']
  ])('reads %j (Windows host: %s) as %j', (typed, isWindowsHost, expected) => {
    expect(normalizeWorkspaceDirInput(typed, isWindowsHost)).toBe(expected)
  })
})
