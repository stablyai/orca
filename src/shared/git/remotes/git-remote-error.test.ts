import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatSubmodulePushFailureDetail,
  gitFetchFailureReason,
  normalizeGitErrorMessage,
  stripCredentialsFromMessage
} from './git-remote-error'
import { parseSshGitFailureMessage } from './git-ssh-failure'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('stripCredentialsFromMessage', () => {
  it.each([
    ['https://user:secret@host/repo', 'https://host/repo'],
    [
      'https://:pat_secret@dev.azure.com/org/proj/_git/repo',
      'https://dev.azure.com/org/proj/_git/repo'
    ],
    ['https://ghp_secret:@github.com/org/repo', 'https://github.com/org/repo'],
    ['https://alice@corp.com:s3cret@gitlab.com/org/repo.git', 'https://gitlab.com/org/repo.git'],
    [
      'https://:pa@ss@host/repo ssh://:secret@host/repo ssh://alice@corp.com:s3cret@host/repo ssh://git@host:22/repo',
      'https://host/repo ssh://host/repo ssh://host/repo ssh://git@host:22/repo'
    ],
    ['https://user:pa"ss@host/repo', 'https://host/repo'],
    ['https://to"ken@host/repo', 'https://host/repo'],
    ['https://user:pa<s>s@host/repo', 'https://host/repo'],
    ["'https://user:pa'ss@host/repo'", "'https://host/repo'"],
    ['custom+git.1://user:sec:ret@host/repo', 'custom+git.1://host/repo'],
    ['SSH://git:secret@host/repo', 'SSH://host/repo'],
    ['HTTPS://token@host/repo', 'HTTPS://host/repo'],
    ['http://token@host/repo', 'http://host/repo'],
    ['ssh://git@host/repo', 'ssh://git@host/repo'],
    ['git@host:repo', 'git@host:repo'],
    ['123://user:secret@host', '123://user:secret@host'],
    ['123git+1://user:secret@host', '123git+1://host'],
    ['https://user:secret/path@host', 'https://user:secret/path@host'],
    ['https://user:secret\u00a0tail@host', 'https://user:secret\u00a0tail@host'],
    ['https://user:secret@token@host', 'https://host'],
    ['https://user:pa@ss:word@host/repo', 'https://host/repo'],
    ['ssh://user:pa@ss:word@host/repo', 'ssh://host/repo'],
    ['https://user:pa@ss:word@host?query=@other', 'https://host?query=@other'],
    ['https://user:pa@ss:word@host#fragment=@other', 'https://host#fragment=@other'],
    ['https://user:pa@ss:word@host/path@other', 'https://host/path@other'],
    ['https://user:secret?query=@host', 'https://user:secret?query=@host'],
    ['https://user:secret#fragment=@host', 'https://user:secret#fragment=@host'],
    [
      '界 https://user:secret@host/😀 ssh://git@host https://token@other',
      '界 https://host/😀 ssh://git@host https://other'
    ]
  ])('preserves URL structure when redacting %s', (input, expected) => {
    expect(stripCredentialsFromMessage(input)).toBe(expected)
  })
})

describe('normalizeGitErrorMessage', () => {
  it.each([
    'https://user:sec\x1b[1 qret@example.com/repo.git',
    'https://sec\x1b]8;;https://example.org\x07ret\x1b]8;;\x07@example.com/repo.git'
  ])('redacts ANSI-bearing URL userinfo in stale lease diagnostics: %s', (url) => {
    const error = new Error(
      [
        `Command failed: git push ${url}`,
        ' ! [rejected] main -> main (stale\x1b[31m info\x1b[m)',
        "error: failed to push some refs to 'origin'"
      ].join('\n')
    )

    expect(normalizeGitErrorMessage(error, 'push')).toBe(
      [
        'Command failed: git push https://example.com/repo.git',
        ' ! [rejected] main -> main (stale info)',
        "error: failed to push some refs to 'origin'"
      ].join('\n')
    )
  })

  // OpenSSH 9.6 stderr; ssh ends its own lines with CRLF.
  it.each([
    ['a rejected key', ['git@github.com: Permission denied (publickey).'], 'keyRejected'],
    ['an unknown host key', ['Host key verification failed.'], 'hostKeyUntrusted'],
    [
      'a changed host key',
      [
        '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @',
        'Host key for github.com has changed and you have requested strict checking.',
        'Host key verification failed.'
      ],
      'hostKeyMismatch'
    ],
    [
      'a host key marked @revoked in known_hosts',
      [
        '@       WARNING: REVOKED HOST KEY DETECTED!               @',
        'Host key verification failed.'
      ],
      'hostKeyMismatch'
    ],
    [
      'a host key listed in RevokedHostKeys',
      [
        'Host key ED25519 SHA256:lfk9CxSC revoked by file /etc/ssh/revoked_keys',
        'Host key verification failed.'
      ],
      'hostKeyMismatch'
    ],
    [
      'a changed host key with StrictHostKeyChecking=no',
      [
        '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @',
        'git@github.com: Permission denied (publickey).'
      ],
      'hostKeyMismatch'
    ]
  ])('keeps the ssh cause and classifies %s', (_case, sshLines, failure) => {
    const error = new Error(
      [
        'Command failed: git fetch --prune',
        ...sshLines.map((line) => `${line}\r`),
        'fatal: Could not read from remote repository.',
        '',
        'and the repository exists.'
      ].join('\n')
    )

    expect(parseSshGitFailureMessage(normalizeGitErrorMessage(error, 'fetch'))).toEqual({
      cause: sshLines.at(-1),
      failure
    })
  })

  it.each([
    'Rebasing (1/1)\rerror: custom merge failed\nerror: could not apply 0280d60... needs merge\n',
    'Rebasing (4/4)\rCould not apply 0280d60... needs merge'
  ])('keeps the rebase stop line of a conflicted pull: %j', (stderr) => {
    const error = Object.assign(new Error(`Command failed: git pull\n${stderr}`), {
      stdout: 'Auto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\n'
    })

    expect(normalizeGitErrorMessage(error, 'pull')).toMatch(
      /^CONFLICT \(content\): Merge conflict in a\.txt\n(?:error: c|C)ould not apply 0280d60\.\.\. needs merge$/
    )
  })
})

describe('gitFetchFailureReason', () => {
  const sshClose =
    'fatal: Could not read from remote repository.\n\nPlease make sure you have access'

  it.each([
    [
      `remote: \nremote: =====\nremote: \nremote: ERROR: You may not view it.\nremote: \n${sshClose}`,
      'remote: ERROR: You may not view it.'
    ],
    [
      `Warning: Permanently added 'h' (ED25519) to the list of known hosts.\ngit@h: Permission denied (publickey).\n${sshClose}`,
      'git@h: Permission denied (publickey).'
    ],
    [
      "remote: The 'acme' organization has enforced SAML SSO.\nfatal: unable to access 'https://h/r/': The requested URL returned error: 403",
      "remote: The 'acme' organization has enforced SAML SSO."
    ],
    [
      "fatal: could not read Password for 'https://token@h': terminal prompts disabled",
      "fatal: could not read Password for 'https://h': terminal prompts disabled"
    ],
    [
      'wsl.exe host failure (distro "U"): E_UNEXPECTED\nCommand failed: wsl.exe git fetch',
      'wsl.exe host failure (distro "U"): E_UNEXPECTED'
    ]
  ])('keeps the refusal and drops notices and credentials: %j', (message, reason) => {
    expect(gitFetchFailureReason(message)).toBe(reason)
  })
})

describe('formatSubmodulePushFailureDetail', () => {
  it.each([
    "Unable to push sub\x1b[1 qmodule 'https://user:sec\x1b[1 qret@example.com/repo.git'\n(fetch\x1b[1 q first)",
    "Submodule 'https://user:sec\x1b[1 qret@example.com/repo.git' has remote changes. Pull inside the submodule, then try again."
  ])('sanitizes raw and normalized submodule details before classification: %s', (message) => {
    expect(formatSubmodulePushFailureDetail(message)).toBe(
      "Submodule 'https://example.com/repo.git' has remote changes. Pull inside the submodule, then try again."
    )
  })
})
