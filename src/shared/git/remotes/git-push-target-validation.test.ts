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
    'ext::sh -c touch% /tmp/pwned',
    'file:///tmp/repo.git',
    'ssh+git://git@github.com/fork/app.git',
    'http://ghe.example.com/fork/app.git',
    'https://user:token@ghe.example.com/fork/app.git',
    'https://-oProxyCommand=evil/fork/app.git',
    'git@-oProxyCommand=evil:fork/app.git',
    'https://ghe.example.com/fork/app.git?x=1',
    'https://ghe..example.com/fork/app.git',
    'https://ghe.example.com/fork/app.git\n'
  ])('rejects unsafe URL %j', (remoteUrl) => {
    expect(() => check(remoteUrl)).toThrow('Invalid PR push target remote URL.')
  })
})
