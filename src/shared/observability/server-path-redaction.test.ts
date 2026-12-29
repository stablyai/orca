import { expect, it } from 'vitest'
import { redactAttributes } from './redactor'

it('redacts projectRoot and taskFolderRoot values as server paths', () => {
  expect(
    redactAttributes(
      {
        projectRoot: 'C:\\Users\\John Smith\\repo',
        taskFolderRoot: '/Users/Jane Doe/tasks/fix'
      },
      'server'
    )
  ).toEqual({
    projectRoot: '[redacted:path]',
    taskFolderRoot: '[redacted:path]'
  })
})
