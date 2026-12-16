import { expect, it } from 'vitest'
import { localCnbProject } from './cnb-tasks'

it('only routes a local cnb.cool Git remote to the desktop CLI', () => {
  const repo = {
    path: '/work/demo',
    gitRemoteIdentity: {
      remoteName: 'origin',
      canonicalKey: 'cnb.cool/org/team/demo',
      remoteUrl: 'git@cnb.cool:org/team/demo.git'
    }
  }
  expect(localCnbProject(repo)).toBe('org/team/demo')
  expect(localCnbProject({ ...repo, executionHostId: 'runtime:other' })).toBeNull()
  expect(localCnbProject({ ...repo, connectionId: 'remote' })).toBeNull()
  expect(localCnbProject({ ...repo, executionHostId: 'local', connectionId: 'remote' })).toBeNull()
  expect(
    localCnbProject({
      ...repo,
      gitRemoteIdentity: { ...repo.gitRemoteIdentity, remoteUrl: 'cnb.cool:org/team/demo.git' }
    })
  ).toBe('org/team/demo')
  for (const remoteUrl of [
    'other.cnb.cool:org/demo.git',
    'https://cnb.cool.example.org/org/demo',
    'https://cnb.cool@other.example/org/demo',
    'git@cnb.cool:org/../demo',
    'git@cnb.cool:--help/demo'
  ]) {
    expect(
      localCnbProject({ ...repo, gitRemoteIdentity: { ...repo.gitRemoteIdentity, remoteUrl } })
    ).toBeNull()
  }
})
