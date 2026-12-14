import { describe, expect, it } from 'vitest'
import { assertGitHubFilters } from './automation-github-triggers'

describe('assertGitHubFilters', () => {
  it.each(['ci_passed', 'ci_finished', 'pr_conflicted'] as const)(
    'rejects exceptFrom on actor-less github.%s',
    (event) => {
      expect(() =>
        assertGitHubFilters({
          id: 'r1',
          source: 'github',
          event,
          subject: 'acme/web#12',
          exceptFrom: ['42']
        })
      ).toThrow('leave out from= and except=')
    }
  )

  it('rejects exceptFrom on github.workflow_finished', () => {
    expect(() =>
      assertGitHubFilters({
        id: 'r2',
        source: 'github',
        event: 'workflow_finished',
        in: ['github:1:2'],
        run: '9000000001',
        exceptFrom: ['42']
      })
    ).toThrow('github.workflow_finished takes only run= and contains=')
  })

  it('allows exceptFrom on actor-bearing GitHub events', () => {
    expect(() =>
      assertGitHubFilters({
        id: 'r3',
        source: 'github',
        event: 'pr_opened',
        in: ['acme/web'],
        exceptFrom: ['42']
      })
    ).not.toThrow()
  })
})
