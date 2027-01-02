import { describe, expect, it } from 'vitest'
import { createdWorktreeTakeOver } from './created-worktree-take-over'

describe('createdWorktreeTakeOver', () => {
  it('names the new workspace, its project and its starting agent', () => {
    expect(
      createdWorktreeTakeOver({
        id: 'wt-1',
        name: 'Fix relay reconnect',
        project: 'Orca',
        agents: ['Codex']
      })
    ).toEqual({
      workspace: { id: 'wt-1', name: 'Fix relay reconnect', project: 'Orca' },
      agents: ['Codex']
    })
  })

  it('leaves out the host fields a local workspace does not have', () => {
    const takeOver = createdWorktreeTakeOver({ id: 'wt-2', name: 'Folderless' })
    expect(takeOver.workspace).not.toHaveProperty('computer')
    expect(takeOver.workspace).not.toHaveProperty('environment')
    expect(takeOver.agents).toEqual([])
  })

  it('keeps the paired computer and environment when the workspace runs there', () => {
    expect(
      createdWorktreeTakeOver({
        id: 'wt-3',
        name: 'Remote fix',
        computer: 'Build Mac',
        environment: 'env-7'
      }).workspace
    ).toEqual({
      id: 'wt-3',
      name: 'Remote fix',
      computer: 'Build Mac',
      environment: 'env-7'
    })
  })
})
