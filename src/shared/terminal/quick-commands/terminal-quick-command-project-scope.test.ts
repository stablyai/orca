import { describe, expect, it } from 'vitest'
import { terminalQuickCommandMatchesWorkspaceProject } from './terminal-quick-command-project-scope'
import type { TerminalQuickCommand } from './terminal-quick-command-types'

function repoCommand(repoId: string): TerminalQuickCommand {
  return {
    id: `qc-${repoId}`,
    label: 'Test',
    command: 'pnpm test',
    appendEnter: true,
    scope: { type: 'repo', repoId }
  }
}

describe('terminalQuickCommandMatchesWorkspaceProject', () => {
  it('matches another checkout of the same project on the same host', () => {
    const matched = terminalQuickCommandMatchesWorkspaceProject(repoCommand('checkout-1'), {
      commandHostId: 'local',
      targetHostId: 'local',
      targetRepoId: 'checkout-2',
      projectHostSetups: [
        { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-1' },
        { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-2' }
      ]
    })
    expect(matched).toBe(true)
  })

  it('rejects a repo belonging to a different project', () => {
    const matched = terminalQuickCommandMatchesWorkspaceProject(repoCommand('checkout-1'), {
      commandHostId: 'local',
      targetHostId: 'local',
      targetRepoId: 'other-repo',
      projectHostSetups: [
        { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-1' },
        { hostId: 'local', projectId: 'proj-2', repoId: 'other-repo' }
      ]
    })
    expect(matched).toBe(false)
  })

  it('does not match across repos when a repoId maps ambiguously to multiple projects', () => {
    const matched = terminalQuickCommandMatchesWorkspaceProject(repoCommand('checkout-1'), {
      commandHostId: 'local',
      targetHostId: 'local',
      targetRepoId: 'checkout-2',
      projectHostSetups: [
        { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-1' },
        { hostId: 'local', projectId: 'proj-2', repoId: 'checkout-1' },
        { hostId: 'local', projectId: 'proj-1', repoId: 'checkout-2' }
      ]
    })
    expect(matched).toBe(false)
  })

  it('matches an SSH workspace against a command saved on the settings host for the same project', () => {
    const matched = terminalQuickCommandMatchesWorkspaceProject(repoCommand('local-repo'), {
      commandHostId: 'local',
      targetHostId: 'ssh:box',
      targetRepoId: 'ssh-repo',
      projectHostSetups: [
        { hostId: 'local', projectId: 'proj-1', repoId: 'local-repo' },
        { hostId: 'ssh:box', projectId: 'proj-1', repoId: 'ssh-repo' }
      ]
    })
    expect(matched).toBe(true)
  })

  it('falls back to exact repoId matching when project setups are empty', () => {
    expect(
      terminalQuickCommandMatchesWorkspaceProject(repoCommand('checkout-1'), {
        commandHostId: 'local',
        targetHostId: 'local',
        targetRepoId: 'checkout-1',
        projectHostSetups: []
      })
    ).toBe(true)
    expect(
      terminalQuickCommandMatchesWorkspaceProject(repoCommand('checkout-1'), {
        commandHostId: 'local',
        targetHostId: 'local',
        targetRepoId: 'checkout-2',
        projectHostSetups: []
      })
    ).toBe(false)
  })
})
