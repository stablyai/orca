import { expect, it } from 'vitest'
import { getGitHubTaskKind, scopeGitHubTaskSearch } from './task-github-search'
import {
  parseTaskQuery,
  serializeTaskQuery,
  stripRepoQualifiers,
  withQualifier
} from './task-query'

it('routes PR-only GitHub filters to pull requests without rewriting them', () => {
  for (const filter of [
    'draft:true',
    'draft:false',
    'is:unmerged',
    'base:main',
    'head:fix/login',
    'review:changes_requested',
    'review:approved',
    'user-review-requested:@me',
    'team-review-requested:acme/dev',
    // Why: commit status only matches PRs, so these must not stay scoped to issues.
    'status:failure',
    'status:success',
    'status:pending'
  ]) {
    const query = `is:open ${filter}`
    expect(scopeGitHubTaskSearch(query, 'issues')).toBe(`is:pr ${query}`)
    expect(getGitHubTaskKind(null, query)).toBe('prs')
    expect(parseTaskQuery(query).freeText).toBe(filter)
  }
  expect(scopeGitHubTaskSearch('is:issue review:approved', 'issues')).toBe(
    'is:issue review:approved'
  )
  for (const text of [
    '"review:approved"',
    '-review:approved',
    'is:open NOT ( review:approved )',
    'review:later',
    'draft:maybe',
    'status:500',
    'base:',
    'head:',
    'draft:true OR label:bug',
    'review:approved OR label:bug'
  ]) {
    expect(scopeGitHubTaskSearch(text, 'issues')).toBe(`is:issue ${text}`)
  }
})

it('routes linked:pr to issues from the pull requests tab', () => {
  // Why: GitHub's linked:pr matches issues linked to a pull request, never pull requests.
  expect(scopeGitHubTaskSearch('is:open linked:pr', 'prs')).toBe('is:issue is:open linked:pr')
  expect(getGitHubTaskKind(null, 'is:open linked:pr')).toBe('issues')
  expect(scopeGitHubTaskSearch('linked:pr OR label:bug', 'prs')).toBe(
    'is:pr linked:pr OR label:bug'
  )
})

it('routes an issue closure reason to issues from the pull requests tab', () => {
  // Why: reason:completed and reason:"not planned" only match closed issues; scoped to PRs they found nothing.
  expect(scopeGitHubTaskSearch('reason:completed', 'prs')).toBe('is:issue reason:completed')
  expect(scopeGitHubTaskSearch('reason:"not planned"', 'prs')).toBe('is:issue reason:"not planned"')
})

it('round-trips a Boolean group while stripping a top-level repo filter', () => {
  // Why: extracting an operand from the group changes the meaning of the GitHub search.
  const query = parseTaskQuery(
    stripRepoQualifiers('repo:o/p is:pr is:open (label:bug OR  label:"help wanted")')
  )
  expect(query).toMatchObject({
    state: 'open',
    labels: [],
    freeText: '(label:bug OR  label:"help wanted")'
  })
  expect(serializeTaskQuery(query)).toBe('is:pr is:open (label:bug OR  label:"help wanted")')
})

it('double-quotes single-quoted phrases inside a Boolean group', () => {
  expect(stripRepoQualifiers("repo:o/p ('bar baz' OR (label:'help wanted' don't))")).toBe(
    `("bar baz" OR (label:"help wanted" don't))`
  )
})

it('round-trips labels containing a mid-word apostrophe', () => {
  const query = withQualifier('is:pr', 'labels', ["won't-fix", 'bug'])
  expect(parseTaskQuery(query).labels).toEqual(["won't-fix", 'bug'])
  expect(parseTaskQuery("don't is:open").state).toBe('open')
})

it.each([
  [`QA's "needs review"`, String.raw`"QA's \"needs review\""`],
  ['foo"bar', String.raw`"foo\"bar"`],
  [String.raw`a\b c`, String.raw`"a\\b c"`],
  ['a b\\', String.raw`"a b\\"`],
  ["foo-'bar", `"foo-'bar"`],
  ["'rush", `"'rush"`]
])('round-trips the label %s without changing trailing free text', (label, serializedLabel) => {
  const query = withQualifier('is:issue zebra', 'labels', [label])
  const parsed = { scope: 'issue', labels: [label], freeText: 'zebra' }
  expect(query).toBe(`is:issue label:${serializedLabel} zebra`)
  expect(parseTaskQuery(query)).toMatchObject(parsed)
  expect(parseTaskQuery(stripRepoQualifiers(`repo:o/p ${query}`))).toMatchObject(parsed)
})

it.each([
  [String.raw`label:"a b\" zebra`, ['a b\\'], 'zebra'],
  [String.raw`label:"C:\dir\" zebra`, ['C:\\dir\\'], 'zebra'],
  [String.raw`label:'a b\' zebra`, ['a b\\'], 'zebra'],
  [
    String.raw`label:'it\'s \a \\b' label:path\name zebra`,
    [String.raw`it's \a \b`, String.raw`path\name`],
    'zebra'
  ],
  [String.raw`label:"unfinished\\path`, [String.raw`unfinished\\path`], '']
])('parses the hand-written or legacy query %s', (query, labels, freeText) => {
  const expected = { labels, freeText }
  expect(parseTaskQuery(query)).toMatchObject(expected)
  expect(parseTaskQuery(stripRepoQualifiers(`repo:o/p ${query}`))).toMatchObject(expected)
})

it('round-trips a label list with a quoted name', () => {
  // GitHub matches either label; quoting the whole list would name one label that doesn't exist.
  const query = 'is:issue label:"help wanted",bug -label:bug,"needs triage" zebra'
  expect(serializeTaskQuery(parseTaskQuery(stripRepoQualifiers(`repo:o/p ${query}`)))).toBe(query)
  expect(parseTaskQuery('label:"p1","p2"').labels).toEqual(['p1,p2'])
})

it('removes repo filters without turning quoted search text into filters', () => {
  const query = stripRepoQualifiers(
    'repo:owner/project "repo:literal/name" "is:closed" label:"help wanted" REPO:"other/project"'
  )
  expect(query).toBe('"repo:literal/name" "is:closed" label:"help wanted"')
  expect(parseTaskQuery(query).state).toBeNull()
  // GitHub search only honors double-quoted phrases.
  expect(stripRepoQualifiers("'tab bar' -label:'needs triage' repo:a/b")).toBe(
    '"tab bar" -label:"needs triage"'
  )
  const mixedQuotes = `'a" is:closed "b' label:'x" is:merged "y'`
  const mixedQuery = stripRepoQualifiers(`repo:o/p ${mixedQuotes}`)
  expect(mixedQuery).toBe(mixedQuotes)
  expect(parseTaskQuery(mixedQuery)).toMatchObject({ state: null, labels: ['x" is:merged "y'] })
})

it('keeps an explicit closed state on a draft PR search', () => {
  expect(parseTaskQuery('is:pr is:draft is:closed')).toMatchObject({
    scope: 'pr',
    state: 'closed',
    draft: true
  })
  expect(parseTaskQuery('is:pr is:closed is:draft').state).toBe('closed')
  // Toggling an unrelated filter must not rewrite closed drafts as open.
  expect(withQualifier('is:pr is:draft is:closed', 'labels', ['bug'])).toBe(
    'is:pr is:closed is:draft label:bug'
  )
  // With no explicit state, draft still implies open.
  expect(parseTaskQuery('is:draft').state).toBe('open')
})
