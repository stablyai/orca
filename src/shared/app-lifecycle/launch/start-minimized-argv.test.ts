import { expect, it } from 'vitest'
import { withoutInitialWindowPresentationArgs } from './start-minimized-argv'

it('keeps user relaunches visible without changing other process arguments', () => {
  expect(
    withoutInitialWindowPresentationArgs([
      '/opt/Orca/app.asar',
      '--orca-start-minimized',
      '--orca-background-open',
      '--user-data-dir=/tmp/profile with spaces',
      '/tmp/--orca-start-minimized-project'
    ])
  ).toEqual([
    '/opt/Orca/app.asar',
    '--user-data-dir=/tmp/profile with spaces',
    '/tmp/--orca-start-minimized-project'
  ])
})
