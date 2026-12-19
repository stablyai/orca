import { expect, it } from 'vitest'
import { offersAndroidDevice } from './android-project-sharing'

it('matches project identity across checkouts, with exact paired-peer overrides for folders', () => {
  const local = new Set(['git.example/org/product'])
  const context = { workspace: 'repo::/different/checkout', project: 'git.example/org/product' }
  expect(offersAndroidDevice(undefined, context, 'desktop', local)).toBe(true)
  expect(
    offersAndroidDevice(
      undefined,
      { ...context, project: 'git.example/fork/product' },
      'desktop',
      local
    )
  ).toBe(false)
  const grant = {
    mode: 'workspaces' as const,
    workspaces: [{ peer: 'desktop', workspace: context.workspace }]
  }
  expect(offersAndroidDevice(grant, { workspace: context.workspace }, 'desktop', local)).toBe(true)
  expect(offersAndroidDevice(grant, context, 'other', local)).toBe(false)
  expect(offersAndroidDevice(grant, { ...context, workspace: 'other' }, 'desktop', local)).toBe(
    false
  )
  expect(offersAndroidDevice({ mode: 'hidden' }, context, 'desktop', local)).toBe(false)
})
