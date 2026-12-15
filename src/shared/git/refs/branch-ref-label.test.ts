import { expect, it } from 'vitest'
import { branchRefLabels } from './branch-ref-label'

it.each([
  {
    namespace: 'branch',
    refs: [
      'refs/heads/origin/main',
      'refs/heads/refs/heads/origin/main',
      'refs/remotes/origin/main'
    ]
  },
  { namespace: 'tag', refs: ['refs/heads/refs/tags/v1', 'refs/tags/v1'] }
])('keeps labels unique when a short branch name matches a full $namespace ref', ({ refs }) => {
  expect(new Set(branchRefLabels(refs).values()).size).toBe(refs.length)
})

it('keeps short labels for refs without a collision', () => {
  expect([
    ...branchRefLabels(['refs/heads/main', 'refs/remotes/origin/feature', 'refs/tags/v1']).values()
  ]).toEqual(['main', 'origin/feature', 'refs/tags/v1'])
})
