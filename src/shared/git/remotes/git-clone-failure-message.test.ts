import { describe, expect, it } from 'vitest'
import { getGitCloneFailureMessage } from './git-clone-failure-message'

describe('getGitCloneFailureMessage', () => {
  it('redacts credentials split by escape sequences', () => {
    const stderr =
      'fa\u001b[4:3mtal: unable to access https:\u001b[4:3m//alice:secret@example.com/repo.git\n'
    const message = getGitCloneFailureMessage(stderr)
    expect(message).not.toContain('secret')
    expect(message).not.toContain('\u001b')
    expect(message.startsWith('fatal: unable to access https://')).toBe(true)
  })

  it('explains a combined GCM and Git prompt refusal and keeps URL credentials scrubbed', () => {
    const stderr = [
      'fatal: Cannot prompt because user interactivity has been disabled.',
      "fatal: could not read Password for 'https://alice:secret@example.com': terminal prompts disabled",
      ''
    ].join('\n')
    expect(getGitCloneFailureMessage(stderr)).toBe(
      "fatal: could not read Password for 'https://example.com': terminal prompts disabled This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, sign in with gh auth login, then run gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"
    )
  })

  it.each([
    [
      'the requested clone path',
      { clonePath: '  /srv/my repo  ' },
      'Destination already exists and is not empty: /srv/my repo. Clone into a different folder name, delete the existing folder, or add the existing repository instead.'
    ],
    [
      'the path Git reported',
      {},
      'Destination already exists and is not empty: orca. Clone into a different folder name, delete the existing folder, or add the existing repository instead.'
    ]
  ])('explains an existing destination using %s', (_label, options, expected) => {
    const stderr = "fatal: destination path 'orca' already exists and is not an empty directory.\n"
    expect(getGitCloneFailureMessage(stderr, options)).toBe(expected)
  })

  it.each([
    ['the requested clone path', { clonePath: "/Users/sam/Sam's Projects/orca" }],
    ['the path Git reported', {}]
  ])('explains an existing destination containing an apostrophe using %s', (_label, options) => {
    const stderr =
      "fatal: destination path '/Users/sam/Sam's Projects/orca' already exists and is not an empty directory.\n"
    expect(getGitCloneFailureMessage(stderr, options)).toBe(
      "Destination already exists and is not empty: /Users/sam/Sam's Projects/orca. Clone into a different folder name, delete the existing folder, or add the existing repository instead."
    )
  })

  it('explains an existing destination without a path', () => {
    expect(getGitCloneFailureMessage('fatal: repository exists\n')).toBe(
      'Destination already exists and is not empty. Clone into a different folder name, delete the existing folder, or add the existing repository instead.'
    )
  })
})
