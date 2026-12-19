import { expect, it } from 'vitest'
import { HostedReviewForBranch } from './hosted-review-params'

it('permits empty branch lookups only when an exact review reference is provided', () => {
  expect(
    HostedReviewForBranch.safeParse({
      repo: 'repo-1',
      branch: '',
      linkedGitCodePRUrl: 'https://gitcode.com/team/repo/merge_requests/12'
    }).success
  ).toBe(true)

  expect(
    HostedReviewForBranch.safeParse({
      repo: 'repo-1',
      branch: '',
      linkedGitHubPR: 42
    }).success
  ).toBe(true)

  expect(
    HostedReviewForBranch.safeParse({
      repo: 'repo-1',
      branch: ''
    }).success
  ).toBe(false)

  expect(
    HostedReviewForBranch.safeParse({
      repo: 'repo-1',
      branch: 'refs/heads/'
    }).success
  ).toBe(false)

  expect(
    HostedReviewForBranch.safeParse({
      repo: 'repo-1',
      branch: '   '
    }).success
  ).toBe(false)

  expect(
    HostedReviewForBranch.safeParse({
      repo: 'repo-1',
      branch: 'refs/heads/   '
    }).success
  ).toBe(false)

  expect(
    HostedReviewForBranch.safeParse({
      repo: 'repo-1',
      branch: '',
      linkedGitCodePRUrl: 'https://github.com/team/repo/pull/12'
    }).success
  ).toBe(false)
})
