import { describe, expect, it } from 'vitest'
import {
  githubReferenceQuery,
  githubReferenceToken,
  splitGitHubReferenceTokens
} from './native-chat-github-reference'

describe('explicit GitHub references', () => {
  it('round trips canonical issue and PR identities without turning prose into references', () => {
    const text =
      'Compare [Issue #7](https://github.com/acme/app/issues/7) and [PR #7](https://git.acme.test/team/app/pull/7), not row #7.'
    const parts = splitGitHubReferenceTokens(text)
    expect(parts).toEqual([
      'Compare ',
      {
        token: '[Issue #7](https://github.com/acme/app/issues/7)',
        url: 'https://github.com/acme/app/issues/7'
      },
      ' and ',
      {
        token: '[PR #7](https://git.acme.test/team/app/pull/7)',
        url: 'https://git.acme.test/team/app/pull/7'
      },
      ', not row #7.'
    ])
    expect(
      parts
        .map((part) => (typeof part === 'string' ? part : githubReferenceToken(part.url)))
        .join('')
    ).toBe(text)
    expect(splitGitHubReferenceTokens('[PR #7](https://github.com/acme/app/issues/7)')).toEqual([
      '[PR #7](https://github.com/acme/app/issues/7)'
    ])
    expect(splitGitHubReferenceTokens('[Issue #7](javascript:alert)')).toEqual([
      '[Issue #7](javascript:alert)'
    ])
  })
  it('only restores Markdown links, leaving escaped links, images and code examples intact', () => {
    const token = '[Issue #7](https://github.com/acme/app/issues/7)'
    const literal = [
      `\\${token}`,
      `!${token}`,
      '',
      `    ${token}`,
      '',
      `> ~~~`,
      `> ${token}`,
      '> ~~~'
    ].join('\n')
    expect(splitGitHubReferenceTokens(`${literal}\n\n${token}`)).toEqual([
      `${literal}\n\n`,
      { token, url: 'https://github.com/acme/app/issues/7' }
    ])
  })
  it('recognizes prose queries while leaving code and embedded hashes alone', () => {
    expect(githubReferenceQuery('Fix #some title', 15)).toEqual({ from: 4, query: 'some title' })
    for (const text of [
      '`#7',
      '```ts\n#7',
      '    #7',
      '> ~~~\n> #7',
      '`work on #7',
      'https://example.com/#7',
      '\\#7',
      '# heading'
    ]) {
      expect(githubReferenceQuery(text, text.length)).toBeNull()
    }
  })
})
