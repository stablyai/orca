import { expect, it } from 'vitest'
import { findRuntimeWorkspaceFileOwner } from './runtime-workspace-file-owner'

it('routes the real path to its deeper local workspace when the supplied spelling has a different owner', () => {
  const owner = findRuntimeWorkspaceFileOwner(
    [
      { workspaceId: 'outer', rootPath: '/tmp', executionHostId: 'local' },
      { workspaceId: 'inner', rootPath: '/private/tmp/project', executionHostId: 'local' }
    ],
    '/tmp/project/plan.notes',
    'local',
    '/private/tmp/project/plan.notes'
  )
  expect(owner?.workspaceId).toBe('inner')
  expect(owner?.relativePath).toBe('plan.notes')
})
