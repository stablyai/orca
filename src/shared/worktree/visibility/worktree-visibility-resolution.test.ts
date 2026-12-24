import { describe, expect, it } from 'vitest'
import { shouldShowWorktree } from './worktree-visibility-resolution'

const PATH = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces\\web-feature'

const visible = (args: { forgotten?: string[] }) =>
  shouldShowWorktree({
    worktree: { path: PATH },
    ownership: 'unknown-legacy',
    repo: { forgottenWorktreePaths: args.forgotten },
    isLegacyRepoForVisibility: true,
    isSelectedCheckout: false
  })

describe('a worktree removed from Orca with its files kept', () => {
  it('stays hidden in a repo that shows every listed worktree', () => {
    expect(visible({})).toBe(true)
    expect(visible({ forgotten: [PATH] })).toBe(false)
  })
})
