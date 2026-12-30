import { expect, it } from 'vitest'
import type { TaskFolderMemberCheckout } from './task-folder-types'
import { findTaskFolderGitMemberForPath } from './task-folder-git-member-path'

const member = (kind: 'git' | 'folder', checkoutPath: string): TaskFolderMemberCheckout => ({
  memberId: checkoutPath,
  displayName: checkoutPath,
  kind,
  sourcePath: checkoutPath,
  checkoutPath,
  relativePath: checkoutPath
})

it('picks the deepest Git member holding a file, across Windows and POSIX spellings', () => {
  const windows = [
    member('git', 'C:\\ws\\task'),
    member('git', 'C:\\ws\\task\\api'),
    member('folder', 'C:\\ws\\task\\api\\docs')
  ]
  expect(findTaskFolderGitMemberForPath(windows, 'c:/ws/task/api/docs/a.md')).toEqual({
    checkoutPath: 'C:\\ws\\task\\api',
    relativePath: 'docs/a.md'
  })
  expect(findTaskFolderGitMemberForPath(windows, 'C:\\ws\\task\\api2\\x.ts')).toEqual({
    checkoutPath: 'C:\\ws\\task',
    relativePath: 'api2/x.ts'
  })
  expect(findTaskFolderGitMemberForPath([member('git', '/ws/task/api')], '/ws/task/web/x.ts')).toBe(
    null
  )
})
