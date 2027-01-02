import { describe, expect, it } from 'vitest'
import { assertValidGitPushTarget } from './git-push-target-validation'

function check(remoteUrl: string): void {
  assertValidGitPushTarget({ remoteName: 'pr-fork-app', branchName: 'feature', remoteUrl })
}

describe('assertValidGitPushTarget remote URL', () => {
  it.each([
    'https://github.com/fork/app.git',
    'git@github.com:fork/app.git',
    'https://ghe.example.com/fork/app.git',
    'https://ghe.example.com:8443/fork/app.git',
    'git@ghe.example.com:fork/app.git'
  ])('accepts GitHub-shaped fork URL %s', (remoteUrl) => {
    expect(() => check(remoteUrl)).not.toThrow()
  })

  it.each([
    'git@gitlab.com:alice/forks/app.git',
    'https://gitlab.example.com:8443/gitlab/alice/app.git',
    'ssh://git@gitlab.example.com:2222/alice/app.git',
    `git@gitlab.com:${'group/'.repeat(21)}app.git`
  ])('accepts GitLab project URL %s', (remoteUrl) => {
    expect(() => check(remoteUrl)).not.toThrow()
  })

  it.each([
    'ext::sh -c touch% /tmp/pwned',
    'file:///tmp/repo.git',
    'http://ghe.example.com/fork/app.git',
    'https://user:token@ghe.example.com/fork/app.git',
    'https://-oProxyCommand=evil/fork/app.git',
    'git@-oProxyCommand=evil:fork/app.git',
    'https://ghe.example.com/fork/app.git?x=1',
    'https://ghe..example.com/fork/app.git',
    'https://ghe.example.com/fork/app.git\n',
    'https://github.com/alice/forks/app.git',
    'ssh://git@github.com/alice/app.git',
    'git@gitlab.com:alice/../app.git',
    'git@gitlab.com:alice/./app.git',
    'git@gitlab.com:alice//app.git',
    'git@gitlab.com:alice/-x/app.git',
    'https://gitlab.com/alice/%2e%2e/app.git',
    'ssh://root@gitlab.example.com/alice/app.git',
    'ssh://git@-oProxyCommand=evil/alice/app.git',
    `git@gitlab.com:${'group/'.repeat(22)}app.git`
  ])('rejects unsafe URL %j', (remoteUrl) => {
    expect(() => check(remoteUrl)).toThrow('Invalid PR push target remote URL.')
  })
})
