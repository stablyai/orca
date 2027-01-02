import { describe, expect, it } from 'vitest'
import { taskCreatedIssueMatchesFilter } from './task-created-issue-filter-match'

// Why: the created-issue insert must never show a row the current search would exclude;
// any qualifier we cannot evaluate for a brand-new issue degrades to "don't insert".
const created = {
  state: 'open' as const,
  title: 'Login button broken',
  body: 'The login button does nothing on Safari.',
  labels: ['bug'],
  assigneeLogins: ['alice']
}

describe('taskCreatedIssueMatchesFilter', () => {
  it('inserts for the default issue presets a new issue satisfies', () => {
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'is:issue is:open',
        identityLogin: 'alice',
        ...created
      }).reason
    ).toBe('created-insert')
    expect(
      taskCreatedIssueMatchesFilter({
        query: '',
        identityLogin: 'alice',
        ...created
      }).reason
    ).toBe('created-insert')
  })

  it('matches assignee:@me against the created assignee list', () => {
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'assignee:@me is:issue is:open',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(true)
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'assignee:@me is:issue is:open',
        identityLogin: 'alice',
        ...created,
        assigneeLogins: []
      }).reason
    ).toBe('created-skip-filter-mismatch')
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'assignee:@me is:issue is:open',
        identityLogin: null,
        ...created
      }).reason
    ).toBe('created-skip-unknown-qualifier')
  })

  it('treats the creator as author:@me and requires an unknown author login to be the creator', () => {
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'author:@me is:issue is:open',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(true)
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'author:bob is:issue',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(false)
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'author:bob is:issue',
        identityLogin: null,
        ...created
      }).reason
    ).toBe('created-skip-unknown-qualifier')
  })

  it('requires every filtered label on the created issue', () => {
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'is:issue label:bug',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(true)
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'is:issue label:feature',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(false)
    // Why: GitHub label matching is case-insensitive for lookups.
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'is:issue label:Bug',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(true)
  })

  it('rejects PR-shaped queries for a newly created issue', () => {
    for (const query of ['is:pr is:open', 'author:@me is:pr', 'is:issue is:closed', 'is:draft']) {
      expect(
        taskCreatedIssueMatchesFilter({ query, identityLogin: 'alice', ...created }).reason
      ).toBe('created-skip-filter-mismatch')
    }
  })

  it('matches bare keywords against title or body, case-insensitively', () => {
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'button',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(true)
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'Safari Login',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(true)
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'firefox',
        identityLogin: 'alice',
        ...created
      }).match
    ).toBe(false)
  })

  it('rejects keyword tokens that only match as substrings, the way GitHub words do not match them', () => {
    // Why: GitHub tokenizes "relogin" away from "login", so a substring hit must not insert.
    for (const query of ['login', 'Safari']) {
      expect(
        taskCreatedIssueMatchesFilter({
          query,
          identityLogin: 'alice',
          state: 'open',
          title: 'Relogin loop',
          body: 'A SafariOnly quirk',
          labels: [],
          assigneeLogins: []
        }).reason,
        query
      ).toBe('created-skip-filter-mismatch')
    }
  })

  it('declines author and @me filters when the creating identity is unknown, and uses the bound account otherwise', () => {
    // Why: search resolves @me through the creating account, not the unscoped desktop viewer;
    // when that login is unknown (unreachable runtime/SSH target) identity filters decline.
    for (const query of ['author:@me is:issue', 'author:bob is:issue', 'assignee:@me is:issue']) {
      expect(
        taskCreatedIssueMatchesFilter({ query, identityLogin: null, ...created }).reason,
        query
      ).toBe('created-skip-unknown-qualifier')
    }
    // Why: a repo bound to another known account authors with that login, and search @me means it too.
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'author:ci-bot is:issue',
        identityLogin: 'ci-bot',
        ...created
      }).match
    ).toBe(true)
    // Why: a literal assignee needs no identity — the submitted list already names them.
    expect(
      taskCreatedIssueMatchesFilter({
        query: 'assignee:alice is:issue',
        identityLogin: null,
        ...created
      }).match
    ).toBe(true)
  })

  it('declines qualifiers and boolean operators it cannot evaluate', () => {
    for (const query of [
      'milestone:v1 is:issue',
      'mentions:carol is:issue',
      '-label:bug is:issue',
      'is:issue NOT login',
      'is:issue (login OR crash)',
      'is:issue "exact login phrase"',
      'is:issue reason:duplicate',
      'no:assignee is:issue',
      'is:issue label:bug,security'
    ]) {
      expect(
        taskCreatedIssueMatchesFilter({ query, identityLogin: 'alice', ...created }).reason,
        query
      ).toBe('created-skip-unknown-qualifier')
    }
  })
})
