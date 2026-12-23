import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatSubmodulePushFailureDetail,
  isNoUpstreamError,
  normalizeGitErrorMessage,
  runPullWithDivergenceFallback,
  stripCredentialsFromMessage
} from './git-remote-error'
import { pushHookFailureSummary } from './git-push-hook-failure'
import { isPushHookFailure } from '../../source-control/recovery/source-control-push-failure'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('stripCredentialsFromMessage', () => {
  it.each([
    ['https://user:secret@host/repo', 'https://host/repo'],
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
  it.each(['\n', '\r\n'])(
    'keeps the configured ref when pull cannot fetch its upstream (%j)',
    (eol) => {
      const error = new Error(
        [
          'Command failed: git pull',
          "Your configuration specifies to merge with the ref 'refs/heads/feature'",
          'from the remote, but no such ref was fetched.',
          ''
        ].join(eol)
      )

      expect(normalizeGitErrorMessage(error, 'pull')).toBe(
        "Your configuration specifies to merge with the ref 'refs/heads/feature' from the remote, but no such ref was fetched."
      )
    }
  )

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

  it('does not classify a rejection marker on a separate line as a stale lease rejection', () => {
    const tail = "error: failed to push some refs to 'origin'"
    const error = new Error(`Command failed: git push\n !\n [rejected] main (stale info)\n${tail}`)

    expect(normalizeGitErrorMessage(error, 'push')).toBe(tail)
  })

  it.each(['remote: stale info', 'hook: stale info'])(
    'does not classify unrelated output as a lease rejection: %s',
    (output) => {
      const tail = "error: failed to push some refs to 'origin'"
      const error = new Error(`Command failed: git push\n${output}\n${tail}`)

      expect(normalizeGitErrorMessage(error, 'push')).toBe(tail)
    }
  )

  it('preserves redacted pre-push hook output instead of the generic git tail line', () => {
    const error = new Error(
      [
        'Command failed: git push https://x-access-token:ghp_secret@github.com/acme/repo.git HEAD',
        'husky - pre-push hook failed',
        'eslint found 2 errors',
        "error: failed to push some refs to 'https://ghp_tailSecret@github.com/acme/repo.git'"
      ].join('\n')
    )

    const message = normalizeGitErrorMessage(error, 'push')

    expect(message).toContain('husky - pre-push hook failed')
    expect(message).toContain('eslint found 2 errors')
    expect(message).toContain(
      "error: failed to push some refs to 'https://github.com/acme/repo.git'"
    )
    expect(message).not.toContain('x-access-token')
    expect(message).not.toContain('ghp_secret')
    expect(message).not.toContain('ghp_tailSecret')
  })

  // Real Git 2.43 output of a husky v9 hook whose test run prints other failures' wording.
  it('blames the pre-push hook for a push it stopped, whatever its output says', () => {
    const hookStderr = [
      'fatal: Authentication failed for https://example.com/a.git',
      ' x shows permission denied for a non-fast-forward push',
      'Tests: 1 failed, 41 passed'
    ]
    const summary = "error: failed to push some refs to '/work/origin.git'"
    const normalizePush = (stderr: string[]): string =>
      normalizeGitErrorMessage(
        Object.assign(new Error(['Command failed: git push origin HEAD', ...stderr].join('\n')), {
          stdout: 'husky - pre-push script failed (code 1)\n',
          stderr: `${stderr.join('\n')}\n`
        }),
        'push'
      )

    const stoppedByHook = normalizePush([...hookStderr, summary])
    expect(stoppedByHook).toBe(
      [
        'Pre-push hook failed.',
        'husky - pre-push script failed (code 1)',
        ...hookStderr,
        summary
      ].join('\n')
    )
    expect(pushHookFailureSummary(stoppedByHook)).toBe('Pre-push hook failed.')

    const refStatus = ' ! [rejected]        HEAD -> main (fetch first)'
    expect(normalizePush([...hookStderr, 'To /work/origin.git', refStatus, summary])).toBe(
      'Push rejected: remote has newer commits (non-fast-forward). Please pull or sync first.'
    )
  })

  it('does not preserve remote pre-receive output as a push hook failure', () => {
    const error = new Error(
      [
        'Command failed: git push origin main',
        'remote: pre-receive hook declined',
        'remote: eslint failed in hosted checks',
        "error: failed to push some refs to 'origin'"
      ].join('\n')
    )

    expect(normalizeGitErrorMessage(error, 'push')).toBe(
      "error: failed to push some refs to 'origin'"
    )
  })

  // Why: the reason ranks GHnnn, remote error:, a specific ref status, then the first remote: line.
  it.each([
    [
      'GitHub rule',
      [
        'remote: error: GH013: Repository rule violations found for refs/heads/feat.        ',
        'remote: ',
        'remote: - GITHUB PUSH PROTECTION        ',
        ' ! [remote rejected] feat -> feat (push declined due to repository rule violations)'
      ],
      'error: GH013: Repository rule violations found for refs/heads/feat.\n' +
        '[remote rejected] feat -> feat (push declined due to repository rule violations)'
    ],
    [
      'GitLab protected branch',
      [
        'remote: GitLab: You are not allowed to push code to protected branches on this project.',
        ' ! [remote rejected] main -> main (pre-receive hook declined)'
      ],
      'remote: GitLab: You are not allowed to push code to protected branches on this project.\n' +
        '[remote rejected] main -> main (pre-receive hook declined)'
    ],
    [
      'Gerrit',
      [
        'remote: Processing changes: refs: 1, done    ',
        ' ! [remote rejected] HEAD -> refs/for/master (no new changes)'
      ],
      '[remote rejected] HEAD -> refs/for/master (no new changes)'
    ],
    [
      'server pre-push check',
      [
        'remote: fatal: pre-push checks failed on server',
        ' ! [remote rejected] HEAD -> feat (push declined by server policy)'
      ],
      'fatal: pre-push checks failed on server\n' +
        '[remote rejected] HEAD -> feat (push declined by server policy)'
    ]
  ])("names the server's reason when the remote rejects a ref: %s", (_name, lines, expected) => {
    const error = new Error(
      [
        'Command failed: git push --set-upstream --end-of-options origin HEAD',
        ...lines,
        "error: failed to push some refs to 'https://example.com/acme/repo.git'"
      ].join('\n')
    )

    const normalized = normalizeGitErrorMessage(error, 'push')
    expect(normalized).toBe(expected)
    expect(isPushHookFailure(normalized)).toBe(false)
  })

  // Real Git 2.55 stderr: the cause comes first, then generic consequences and advice.
  it.each([
    [
      'fetch',
      [
        "fatal: '/work/origin.git' does not appear to be a git repository",
        'fatal: Could not read from remote repository.',
        '',
        'Please make sure you have the correct access rights',
        'and the repository exists.'
      ]
    ],
    [
      'fetch',
      [
        'git@github.com: Permission denied (publickey).',
        'fatal: Could not read from remote repository.',
        '',
        'Please make sure you have the correct access rights',
        'and the repository exists.'
      ]
    ],
    [
      'push',
      [
        'Host key verification failed.',
        'fatal: Could not read from remote repository.',
        '',
        'Please make sure you have the correct access rights',
        'and the repository exists.'
      ]
    ],
    [
      'fetch',
      [
        'ERROR: Repository not found.',
        'fatal: Could not read from remote repository.',
        '',
        'and the repository exists.'
      ]
    ],
    [
      'pull',
      [
        'error: cannot pull with rebase: You have unstaged changes.',
        'error: Please commit or stash them.'
      ]
    ]
  ] as const)('shows the cause line for an unmapped %s failure', (operation, stderr) => {
    const error = new Error([`Command failed: git ${operation}`, ...stderr].join('\n'))

    expect(normalizeGitErrorMessage(error, operation)).toBe(stderr[0])
  })

  it("skips Git Credential Manager's missing-store line in favour of Git's error", () => {
    const error = new Error(
      [
        'Command failed: git push origin main',
        'fatal: No credential store has been selected.',
        '',
        'Set the GCM_CREDENTIAL_STORE environment variable or the credential.credentialStore Git configuration setting to one of the following options:',
        '',
        'See https://aka.ms/gcm/credstores for more information.',
        'remote: Permission to o/r.git denied to u.',
        "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403"
      ].join('\r\n')
    )

    expect(normalizeGitErrorMessage(error, 'push')).toBe(
      "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403"
    )
  })

  it("keeps Git Credential Manager's missing-store line when Git adds no error", () => {
    const error = new Error(
      [
        'Command failed: git fetch origin',
        'fatal: No credential store has been selected.',
        '',
        'See https://aka.ms/gcm/credstores for more information.'
      ].join('\r\n')
    )

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(
      'fatal: No credential store has been selected.'
    )
  })

  it.each([
    [
      'pull',
      [
        'error: The following untracked working tree files would be removed by merge:',
        '\ta/b.txt',
        '\tc/d.txt',
        'Please move or remove them before you merge.'
      ]
    ],
    [
      'fetch',
      [
        "error: cannot lock ref 'refs/remotes/origin/foo/bar': 'refs/remotes/origin/foo' exists; cannot create 'refs/remotes/origin/foo/bar'",
        ' ! [new branch]      foo/bar    -> origin/foo/bar  (unable to update local ref)'
      ]
    ]
  ] as const)('shows a %s error line without the indented lines after it', (operation, stderr) => {
    const error = new Error([`Command failed: git ${operation}`, ...stderr].join('\n'))

    expect(normalizeGitErrorMessage(error, operation)).toBe(stderr[0])
  })

  it.each([
    [
      'fetch',
      [
        'error: some local refs could not be updated; try running',
        " 'git remote prune origin' to remove any old, conflicting branches",
        'From /work/origin',
        ' ! [new branch]      foo/bar    -> origin/foo/bar  (unable to update local ref)'
      ],
      "error: some local refs could not be updated; try running 'git remote prune origin' to remove any old, conflicting branches"
    ],
    [
      'push',
      [
        'error: The destination you provided is not a full refname (i.e.,',
        'starting with "refs/"). We tried to guess what you meant by:',
        "error: failed to push some refs to '/work/origin'"
      ],
      'error: The destination you provided is not a full refname'
    ]
  ] as const)('completes or trims a wrapped %s error line', (operation, stderr, cause) => {
    const error = new Error([`Command failed: git ${operation}`, ...stderr].join('\n'))

    expect(normalizeGitErrorMessage(error, operation)).toBe(cause)
  })

  it.each([
    [
      'fetch',
      [
        "fatal: '/tmp/x/my(repo.git' does not appear to be a git repository",
        'fatal: Could not read from remote repository.'
      ]
    ],
    ['pull', ['error: could not apply e67757b... fix: handle empty input (wip', 'hint: Resolve']]
  ] as const)('keeps a %s cause line with an unclosed parenthesis whole', (operation, stderr) => {
    const error = new Error([`Command failed: git ${operation}`, ...stderr].join('\n'))

    expect(normalizeGitErrorMessage(error, operation)).toBe(stderr[0])
  })

  it.each([
    [
      [
        "ERROR: You're using an RSA key with SHA-1, which is no longer allowed. Please use a newer client or a different key type.",
        'Please see https://github.blog/2021-09-01-improving-git-protocol-security-github/ for more information.',
        ''
      ]
    ],
    [
      [
        'Received disconnect from 140.82.112.3 port 22:2: Too many authentication failures',
        'Disconnected from 140.82.112.3 port 22'
      ]
    ]
  ])('prefers the ssh cause over its follow-up line (%j)', (before) => {
    const error = new Error(
      [
        'Command failed: git fetch origin',
        ...before,
        'fatal: Could not read from remote repository.',
        '',
        'and the repository exists.'
      ].join('\n')
    )

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(before[0])
  })

  it.each([
    [10 * 1024, `${'x'.repeat(500)}...`],
    [10 * 1024 * 1024, 'fatal: Could not read from remote repository.']
  ])('caps a %i-char cause line and never shows a truncated one', (length, expected) => {
    const error = new Error(
      [
        'Command failed: git fetch origin',
        'x'.repeat(length),
        'fatal: Could not read from remote repository.',
        '',
        'and the repository exists.'
      ].join('\n')
    )

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(expected)
  })

  it('keeps an emoji straddling the cause-line cap whole', () => {
    const error = new Error(`fatal: ${'x'.repeat(492)}😀 tail`)

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(`fatal: ${'x'.repeat(492)}...`)
  })

  it('keeps an emoji straddling a newline-free stderr window cap whole', () => {
    const error = new Error(`x😀${'a'.repeat(65_535)}`)

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(`${'a'.repeat(500)}...`)
  })

  it('ignores the partial first line of the stderr window', () => {
    const error = new Error(
      [
        'Command failed: git fetch origin',
        ...Array.from({ length: 128 * 1024 }, () => 'remote: '),
        'fatal: Could not read from remote repository.'
      ].join('\n')
    )

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(
      'fatal: Could not read from remote repository.'
    )
  })

  it('skips gitlab-shell banner lines when finding the remote read failure cause', () => {
    // console.DisplayWarningMessage output from gitlab-shell, relayed on ssh stderr.
    const cause =
      "remote: The project you were looking for could not be found or you don't have permission to view it."
    const divider = `remote: ${'='.repeat(72)}`
    const error = new Error(
      [
        'Command failed: git fetch origin',
        'remote: ',
        divider,
        'remote: ',
        cause,
        'remote: ',
        divider,
        'remote: ',
        'fatal: Could not read from remote repository.',
        '',
        'Please make sure you have the correct access rights',
        'and the repository exists.'
      ].join('\r\n')
    )

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(cause)
  })

  it.each([
    [],
    ["Warning: Permanently added 'github.com' (ED25519) to the list of known hosts."],
    [
      '** WARNING: connection is not using a post-quantum key exchange algorithm.',
      '** This session may be vulnerable to "store now, decrypt later" attacks.',
      '** The server may need to be upgraded. See https://openssh.com/pq.html'
    ]
  ])('keeps the remote read failure line when no cause precedes it', (...before) => {
    const error = new Error(
      [
        'Command failed: git fetch origin',
        ...before,
        'fatal: Could not read from remote repository.',
        '',
        'and the repository exists.'
      ].join('\n')
    )

    expect(normalizeGitErrorMessage(error, 'fetch')).toBe(
      'fatal: Could not read from remote repository.'
    )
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

describe('isNoUpstreamError', () => {
  it('does not treat unrelated ambiguous refs as no upstream', () => {
    const error = new Error(
      "fatal: ambiguous argument 'feature': unknown revision or path not in the working tree."
    )

    expect(isNoUpstreamError(error)).toBe(false)
  })
})

describe('runPullWithDivergenceFallback', () => {
  const divergentError = new Error(
    'Command failed: git pull\n' +
      'hint: You have divergent branches and need to specify how to reconcile them.\n' +
      'fatal: Need to specify how to reconcile divergent branches.'
  )

  it('retries with merge reconciliation args on a policy error', async () => {
    const calls: string[][] = []
    const runPull = vi.fn(async (effectiveArgs: string[]) => {
      calls.push(effectiveArgs)
      if (effectiveArgs.length === 0) {
        throw divergentError
      }
      return 'retry stderr'
    })

    await expect(runPullWithDivergenceFallback([], runPull)).resolves.toBe('retry stderr')

    expect(calls).toEqual([[], ['--no-rebase']])
    expect(runPull).toHaveBeenCalledTimes(2)
  })

  it('does not retry when pull args already specify reconciliation', async () => {
    const runPull = vi.fn(async () => {
      throw divergentError
    })

    await expect(runPullWithDivergenceFallback(['--ff-only'], runPull)).rejects.toBe(divergentError)
    expect(runPull).toHaveBeenCalledTimes(1)
    expect(runPull).toHaveBeenCalledWith(['--ff-only'])
  })

  it('rethrows non-divergence errors without retrying', async () => {
    const otherError = new Error('fatal: Not possible to fast-forward, aborting.')
    const runPull = vi.fn(async () => {
      throw otherError
    })

    await expect(runPullWithDivergenceFallback([], runPull)).rejects.toBe(otherError)
    expect(runPull).toHaveBeenCalledTimes(1)
  })
})
