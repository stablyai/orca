import { describe, expect, it } from 'vitest'
import { withBackgroundNoFsmonitorArgs } from './git-background-fsmonitor-args'

describe('withBackgroundNoFsmonitorArgs', () => {
  it('prepends empty core.fsmonitor= for background git commands', () => {
    expect(withBackgroundNoFsmonitorArgs(['-C', '/repo', 'status'], 'background')).toEqual([
      '-c',
      'core.fsmonitor=',
      '-C',
      '/repo',
      'status'
    ])
  })

  it('always disables fsmonitor for worktree subcommands regardless of tier', () => {
    expect(withBackgroundNoFsmonitorArgs(['worktree', 'list'], 'interactive')).toEqual([
      '-c',
      'core.fsmonitor=',
      'worktree',
      'list'
    ])
  })

  it('leaves non-background, non-worktree commands untouched', () => {
    expect(withBackgroundNoFsmonitorArgs(['status'], 'interactive')).toEqual(['status'])
    expect(withBackgroundNoFsmonitorArgs(['--version'], 'background')).toEqual(['--version'])
  })

  it('preserves an explicit leading core.fsmonitor config override', () => {
    const args = ['-c', 'core.fsmonitor=true', 'status']
    expect(withBackgroundNoFsmonitorArgs(args, 'background')).toEqual(args)
  })
})
