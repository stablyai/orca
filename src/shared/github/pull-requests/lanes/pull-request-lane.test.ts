import { expect, it } from 'vitest'
import type { ProviderCheckSummary } from '../pull-request-types'
import {
  requestsViewerTeam,
  resolveGitHubPRLane,
  type GitHubPRLane,
  type GitHubPRLaneInput,
  type GitHubPRLaneViewer
} from './pull-request-lane'

const summary = (state: ProviderCheckSummary['state']): ProviderCheckSummary => ({
  state,
  total: 2,
  passed: state === 'success' ? 2 : 1,
  failed: state === 'failure' ? 1 : 0,
  pending: state === 'pending' ? 1 : 0,
  neutral: 0
})
const me: GitHubPRLaneViewer = { login: 'Viewer' }
const mine = { state: 'open', author: 'viewer', mergeable: 'MERGEABLE' } as const
const theirs = { state: 'open', author: 'teammate', mergeable: 'MERGEABLE' } as const
const requested = { ...theirs, reviewRequests: [{ login: 'VIEWER', name: null, avatarUrl: '' }] }
const teamRequested = { ...theirs, viewerTeamReviewRequested: true }
const changesBy = (changesRequestedBy: string[], requestedLogins: string[]) =>
  ({
    reviewDecision: 'CHANGES_REQUESTED',
    changesRequestedBy,
    reviewRequests: requestedLogins.map((login) => ({ login, name: null, avatarUrl: '' }))
  }) as const

it('puts each PR in the one lane that says what it waits on', () => {
  const cases: [GitHubPRLaneInput, GitHubPRLaneViewer, GitHubPRLane][] = [
    [{ ...mine, state: 'draft', checksSummary: summary('success') }, me, 'draft'],
    [{ ...theirs, state: 'draft' }, me, 'draft'],
    [{ ...requested, state: 'draft' }, me, 'your_review'],
    // A requested review wins even when the PR is broken: the review is still what's missing.
    [
      { ...requested, mergeable: 'CONFLICTING', checksSummary: summary('failure') },
      me,
      'your_review'
    ],
    [theirs, { login: null, reviewRequestedFromViewer: true }, 'your_review'],
    // A request for one of the viewer's teams waits on the viewer like a personal one, on any host.
    [{ ...teamRequested, checksSummary: summary('failure') }, me, 'your_review'],
    [teamRequested, { login: null }, 'your_review'],
    [{ ...teamRequested, state: 'draft' }, me, 'your_review'],
    [{ ...teamRequested, viewerTeamReviewRequested: false }, me, 'other'],
    [theirs, me, 'other'],
    [{ ...requested, state: 'merged' }, me, 'other'],
    [
      { ...mine, reviewDecision: 'CHANGES_REQUESTED', checksSummary: summary('success') },
      me,
      'needs_attention'
    ],
    // GitHub keeps CHANGES_REQUESTED after the author re-requests; only a reviewer not asked again is the author's move.
    [
      { ...mine, ...changesBy(['alice'], ['Alice']), checksSummary: summary('success') },
      me,
      'waiting'
    ],
    [
      { ...mine, ...changesBy(['alice', 'bob'], ['alice']), checksSummary: summary('success') },
      me,
      'needs_attention'
    ],
    [
      { ...mine, ...changesBy(['alice'], ['bob']), checksSummary: summary('success') },
      me,
      'needs_attention'
    ],
    [
      { ...mine, ...changesBy(['alice'], ['alice']), checksSummary: summary('failure') },
      me,
      'needs_attention'
    ],
    [
      { ...mine, reviewDecision: 'REVIEW_REQUIRED', mergeable: 'CONFLICTING' },
      me,
      'needs_attention'
    ],
    [
      { ...mine, reviewDecision: 'APPROVED', checksSummary: summary('failure') },
      me,
      'needs_attention'
    ],
    [
      { ...mine, mergeStateStatus: 'BEHIND', checksSummary: summary('success') },
      me,
      'needs_attention'
    ],
    [
      {
        ...mine,
        reviewDecision: 'REVIEW_REQUIRED',
        mergeStateStatus: 'BEHIND',
        checksSummary: summary('success')
      },
      me,
      'needs_attention'
    ],
    [
      { ...mine, reviewDecision: 'REVIEW_REQUIRED', checksSummary: summary('success') },
      me,
      'waiting'
    ],
    [{ ...mine, checksSummary: summary('pending') }, me, 'waiting'],
    // Checks not loaded yet must not claim ready.
    [{ ...mine, reviewDecision: 'APPROVED' }, me, 'waiting'],
    [{ ...mine, mergeable: 'UNKNOWN', checksSummary: summary('success') }, me, 'waiting'],
    [
      { ...mine, reviewDecision: 'APPROVED', checksSummary: summary('success') },
      me,
      'ready_to_merge'
    ],
    [
      { ...mine, checksSummary: summary('none') },
      { login: null, authorsAreViewer: true },
      'ready_to_merge'
    ]
  ]
  expect(cases.map(([pr, viewer]) => resolveGitHubPRLane(pr, viewer))).toEqual(
    cases.map(([, , lane]) => lane)
  )
})

it("matches requested teams to the viewer's as org/slug, ignoring case", () => {
  const viewerTeams = ['Sample-Org/Reviewers', 'other-org/platform']
  expect(requestsViewerTeam(['sample-org/reviewers'], viewerTeams)).toBe(true)
  expect(requestsViewerTeam(['sample-org/platform'], viewerTeams)).toBe(false)
  expect(requestsViewerTeam(['sample-org/reviewers-core'], viewerTeams)).toBe(false)
  expect(requestsViewerTeam(undefined, viewerTeams)).toBe(false)
})
