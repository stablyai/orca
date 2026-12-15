import { describe, expect, it } from 'vitest'
import { parseWorkspaceReferenceUrl } from './workspace-reference-identity'

describe('Bitbucket Server personal repository reference URLs', () => {
  it.each([
    'https://bitbucket.example.com/users/jdoe/repos/dotfiles/pull-requests/7',
    'https://bitbucket.example.com/users/jdoe/repos/dotfiles/pull-requests/7/overview'
  ])('parses %s as a Bitbucket pull request', (url) => {
    expect(parseWorkspaceReferenceUrl(url)).toEqual({
      provider: 'bitbucket',
      type: 'pr',
      number: 7,
      url: 'https://bitbucket.example.com/users/jdoe/repos/dotfiles/pull-requests/7'
    })
  })
})
