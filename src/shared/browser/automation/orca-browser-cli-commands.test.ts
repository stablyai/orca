import { describe, expect, it } from 'vitest'
import { parseOrcaBrowserCommand } from './orca-browser-cli-commands'

describe('parseOrcaBrowserCommand', () => {
  it('recognizes browser commands after leading global or page flags', () => {
    expect(parseOrcaBrowserCommand('orca --json snapshot --page p1')).toEqual({ pageId: 'p1' })
    expect(
      parseOrcaBrowserCommand('orca --environment prod --json goto https://example.com --page=p2')
    ).toEqual({ pageId: 'p2' })
    expect(parseOrcaBrowserCommand('orca --pairing-code ABC123 click @e1')).toEqual({
      pageId: null
    })
    expect(parseOrcaBrowserCommand('orca --page p3 snapshot')).toEqual({ pageId: 'p3' })
    expect(
      parseOrcaBrowserCommand('orca --environment snapshot worktree list --page p1')
    ).toBeNull()
    expect(parseOrcaBrowserCommand('orca --page click worktree list')).toBeNull()
  })

  it('targets the last page flag, as the CLI does', () => {
    expect(parseOrcaBrowserCommand('orca --page p1 snapshot --page p2')).toEqual({ pageId: 'p2' })
    expect(parseOrcaBrowserCommand('orca snapshot --page=p1 --page=p2')).toEqual({ pageId: 'p2' })
  })
})
