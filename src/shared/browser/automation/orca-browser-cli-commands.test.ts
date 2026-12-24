import { describe, expect, it } from 'vitest'
import { parseOrcaBrowserCommand } from './orca-browser-cli-commands'

const pageIdOf = (command: string): string | null | undefined =>
  parseOrcaBrowserCommand(command)?.pageId

describe('parseOrcaBrowserCommand', () => {
  it('recognizes browser commands after leading global or page flags', () => {
    expect(pageIdOf('orca --json snapshot --page p1')).toBe('p1')
    expect(pageIdOf('orca --environment prod --json goto https://example.com --page=p2')).toBe('p2')
    expect(pageIdOf('orca --pairing-code ABC123 click @e1')).toBeNull()
    expect(pageIdOf('orca --page p3 snapshot')).toBe('p3')
    expect(
      parseOrcaBrowserCommand('orca --environment snapshot worktree list --page p1')
    ).toBeNull()
    expect(parseOrcaBrowserCommand('orca --page click worktree list')).toBeNull()
  })

  it('targets the last page flag, as the CLI does', () => {
    expect(pageIdOf('orca --page p1 snapshot --page p2')).toBe('p2')
    expect(pageIdOf('orca snapshot --page=p1 --page=p2')).toBe('p2')
  })

  it.each([
    ['orca --environment prod snapshot', true],
    ['orca snapshot --environment=prod', true],
    ['orca --pairing-code ABC123 click @e1', true],
    ['orca snapshot --pairing-code=ABC123', true],
    ['orca snapshot --environment local --environment prod', true],
    ['orca snapshot', false],
    ['orca --environment local snapshot', false],
    ['orca snapshot --environment=local', false]
  ])('reports whether %s runs on another host', (command, selectsOtherHost) => {
    expect(parseOrcaBrowserCommand(command)?.selectsOtherHost).toBe(selectsOtherHost)
  })
})
