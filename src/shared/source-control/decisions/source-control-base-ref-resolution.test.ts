import { expect, it } from 'vitest'
import { resolveSourceControlBaseRef } from './source-control-base-ref-resolution'

const COMMIT = '0123456789abcdef0123456789abcdef01234567'
const stacked = { state: 'open', baseRefName: 'feature-a' } as const

// Also picks the rebase and PR target.
it.each([
  ['open review over the default', { review: stacked }, 'origin/feature-a'],
  [
    'draft review over the repo base',
    { review: { ...stacked, state: 'draft' }, repoBaseRef: 'upstream/develop' },
    'upstream/feature-a'
  ],
  [
    'saved base over the review',
    { worktreeBaseRef: 'origin/picked', review: stacked },
    'origin/picked'
  ],
  [
    'review over a commit pinned from it',
    { worktreeBaseRef: COMMIT, review: { ...stacked, state: 'merged' } },
    'origin/feature-a'
  ],
  [
    'repo base saved as a local branch with a slash',
    { review: { ...stacked, baseRefName: 'release/2.0' }, repoBaseRef: 'release/2.0' },
    'release/2.0'
  ],
  ['no merged review', { review: { ...stacked, state: 'merged' } }, 'origin/main'],
  ['no closed review', { review: { ...stacked, state: 'closed' } }, 'origin/main'],
  ['repo base with no review', { repoBaseRef: 'origin/develop' }, 'origin/develop'],
  ['default base when no remote is known', { review: stacked, defaultBaseRef: 'main' }, 'main']
] as const)('resolves the base: %s', (_name, input, expected) => {
  expect(resolveSourceControlBaseRef({ defaultBaseRef: 'origin/main', ...input })).toBe(expected)
})
