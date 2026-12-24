import { describe, expect, it } from 'vitest'
import { getGitCloneFailureMessage } from './git-clone-failure-message'

describe('getGitCloneFailureMessage', () => {
  it('removes SGR sequences that use colon subparameters', () => {
    const stderr = 'fatal: \u001b[38:2::255:85:85mRepository not found\u001b[0m\n'
    expect(getGitCloneFailureMessage(stderr)).toBe('fatal: Repository not found')
  })

  it('redacts credentials split by escape sequences', () => {
    const stderr =
      'fa\u001b[4:3mtal: unable to access https:\u001b[4:3m//alice:secret@example.com/repo.git\n'
    const message = getGitCloneFailureMessage(stderr)
    expect(message).not.toContain('secret')
    expect(message).not.toContain('\u001b')
    expect(message.startsWith('fatal: unable to access https://')).toBe(true)
  })

  it('removes OSC 8 hyperlinks', () => {
    const stderr =
      'fatal: \u001b]8;;https://example.com/repo\u001b\\repository\u001b]8;;\u001b\\ not found\n'
    expect(getGitCloneFailureMessage(stderr)).toBe('fatal: repository not found')
  })

  it('explains an HTTPS sign-in the guarded clone could not prompt for', () => {
    const stderr =
      "Cloning into 'repo'...\nfatal: could not read Username for 'https://example.com': terminal prompts disabled\n"
    expect(getGitCloneFailureMessage(stderr)).toBe(
      "fatal: could not read Username for 'https://example.com': terminal prompts disabled This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, sign in with gh auth login, then run gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"
    )
  })

  it('explains GCM refusing to prompt on its own', () => {
    const stderr = 'fatal: Cannot prompt because user interactivity has been disabled.\n'
    expect(getGitCloneFailureMessage(stderr)).toBe(
      "fatal: Cannot prompt because user interactivity has been disabled. This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, sign in with gh auth login, then run gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"
    )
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

  it('adds no sign-in hint to a failure that is not about credentials', () => {
    const stderr =
      "Cloning into 'repo'...\nremote: Repository not found.\nfatal: repository not found\n"
    expect(getGitCloneFailureMessage(stderr)).toBe('fatal: repository not found')
  })

  it('keeps SSH key guidance, not the HTTPS sign-in hint, for SSH failures', () => {
    const stderr =
      'git@example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n'
    expect(getGitCloneFailureMessage(stderr)).toBe(
      'fatal: Could not read from remote repository. The clone runs non-interactively (BatchMode=yes) on the machine that will hold the repository, using the SSH keys and agent on that machine rather than the ones on this computer. A passphrase-protected key cannot prompt there, so load it into an agent on that machine (ssh-add) and retry.'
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

  it('explains an existing destination without a path', () => {
    expect(getGitCloneFailureMessage('fatal: repository exists\n')).toBe(
      'Destination already exists and is not empty. Clone into a different folder name, delete the existing folder, or add the existing repository instead.'
    )
  })
})
