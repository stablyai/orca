import { expect, it } from 'vitest'
import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import { botFoldLiveStatus, countLiveBotWorkspaces } from './bot-sidebar-workspaces'

it('marks a folded bot for work that needs you or is running, never for a failure', () => {
  const foldMark = (...statuses: WorktreeStatus[]) =>
    botFoldLiveStatus(countLiveBotWorkspaces(statuses))
  expect(foldMark('failed', 'done')).toBeNull()
  expect(foldMark('failed', 'monitoring')).toBe('working')
  expect(foldMark('failed', 'working', 'permission')).toBe('permission')
})
